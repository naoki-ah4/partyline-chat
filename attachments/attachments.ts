import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { readAttachmentMaxBytes } from "../db/settings";
import { fail, ok } from "../result";
import { isMember } from "../rooms/membership";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const CreateAttachmentInput = v.object({
  /** パスの区切りと制御文字は使えない。保存先のキーには使わないが、受け取った側がそのままファイル名にするため。 */
  filename: v.pipe(v.string(), v.minLength(1), v.maxLength(255), v.regex(/^[^\/\\\x00-\x1f\x7f]+$/), v.check((name) => name !== "." && name !== "..")),
  contentType: v.pipe(v.string(), v.maxLength(255)),
  size: v.pipe(v.number(), v.integer(), v.minValue(0)),
});

export const AttachmentInput = v.object({ attachmentId: Ulid });

/**
 * 添付の情報を記録する。中身は、このあと Worker が R2 に置く。
 * 投稿に紐づくまでは、アップロードした人だけが読める。
 */
export const createAttachment = (db: Db, actor: Participant, input: v.InferOutput<typeof CreateAttachmentInput>, nextId: () => string) => {
  if (input.size > readAttachmentMaxBytes(db)) return fail("invalid");
  const id = nextId();
  db.insert(schema.attachments).values({ id, uploaderId: actor.id, ...input }).run();
  return ok({ attachment: { id, ...input } });
};

/** R2 に置けなかった添付の記録を消す。投稿に紐づいていないものだけ。 */
export const discardAttachment = (db: Db, actor: Participant, { attachmentId }: v.InferOutput<typeof AttachmentInput>) => {
  db.delete(schema.attachments)
    .where(and(eq(schema.attachments.id, attachmentId), eq(schema.attachments.uploaderId, actor.id), isNull(schema.attachments.messageId)))
    .run();
  return ok({});
};

/**
 * 添付の情報。読めるのは、紐づいたメッセージのルームのメンバーだけ。取り消されたメッセージの添付は読めない。
 * 投稿に紐づく前なら、アップロードした人だけ。読めないものは、あるかどうかも教えない。
 */
export const getAttachment = (db: Db, reader: Participant, { attachmentId }: v.InferOutput<typeof AttachmentInput>) => {
  const row = db.select().from(schema.attachments).where(eq(schema.attachments.id, attachmentId)).get();
  if (!row) return fail("not_found");
  if (row.messageId === null) return row.uploaderId === reader.id ? ok({ attachment: toView(row) }) : fail("not_found");

  const message = db.select().from(schema.messages).where(eq(schema.messages.id, row.messageId)).get()!;
  if (message.retractedAt !== null || !isMember(db, message.roomId, reader.id)) return fail("not_found");
  return ok({ attachment: toView(row) });
};

/** どの添付も、この書き手がアップロードし、まだ投稿に紐づいていないものか。 */
export const canAttach = (db: Db, author: Participant, attachmentIds: string[]) => {
  if (attachmentIds.length === 0) return true;
  const ids = JSON.stringify(attachmentIds);
  const usable = db
    .select({ id: schema.attachments.id })
    .from(schema.attachments)
    .where(
      and(
        inArray(schema.attachments.id, sql`(SELECT value FROM json_each(${ids}))`),
        eq(schema.attachments.uploaderId, author.id),
        isNull(schema.attachments.messageId),
      ),
    )
    .all();
  return usable.length === attachmentIds.length;
};

/** 投稿に添付を紐づける。先に `canAttach` で確かめておくこと。 */
export const attach = (db: Db, messageId: string, attachmentIds: string[]) => {
  if (attachmentIds.length === 0) return;
  const ids = JSON.stringify(attachmentIds);
  db.update(schema.attachments).set({ messageId }).where(inArray(schema.attachments.id, sql`(SELECT value FROM json_each(${ids}))`)).run();
};

type Row = typeof schema.attachments.$inferSelect;
const toView = ({ id, filename, contentType, size }: Row) => ({ id, filename, contentType, size });

/** メッセージごとの添付。ID は1つの JSON にまとめて渡す。1つずつ渡すと、パラメータの上限(100個)を超える。 */
export const attachmentsOf = (db: Db, messageIds: string[]) => {
  const ids = JSON.stringify(messageIds);
  const rows = db
    .select()
    .from(schema.attachments)
    .where(inArray(schema.attachments.messageId, sql`(SELECT value FROM json_each(${ids}))`))
    .orderBy(schema.attachments.id)
    .all();
  const byMessage = new Map<string, AttachmentView[]>();
  for (const row of rows) byMessage.set(row.messageId!, [...(byMessage.get(row.messageId!) ?? []), toView(row)]);
  return byMessage;
};

export type AttachmentView = ReturnType<typeof toView>;
