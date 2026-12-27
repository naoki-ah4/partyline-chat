import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { fail, ok } from "../result";
import { isMember, joinedRoomIds } from "../rooms/membership";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const RetractInput = v.object({ messageId: Ulid });

/** 繋いだときに知らせる件数の上限。 */
const RECENT_LIMIT = 100;

/**
 * 自分のメッセージを取り消す。人間だけができる。本文とメンションを消すので、まだ届いていない相手には届かなくなる。
 * すでに取り消したものなら、何もせずに成功する。
 */
export const retract = (db: Db, actor: Participant, { messageId }: v.InferOutput<typeof RetractInput>, now: number) => {
  if (actor.kind !== "human") return fail("forbidden");

  return db.transaction((tx) => {
    const message = tx.select().from(schema.messages).where(eq(schema.messages.id, messageId)).get();
    // 読めないルームのメッセージは、あるかどうかも教えない。
    if (!message || !isMember(tx, message.roomId, actor.id)) return fail("not_found");
    const room = tx.select().from(schema.rooms).where(eq(schema.rooms.id, message.roomId)).get()!;
    if (message.authorId !== actor.id || room.archivedAt !== null) return fail("forbidden");

    if (message.retractedAt === null) {
      tx.delete(schema.mentions).where(eq(schema.mentions.messageId, messageId)).run();
      tx.update(schema.messages).set({ body: "", retractedAt: now }).where(eq(schema.messages.id, messageId)).run();
    }
    return ok({ roomId: message.roomId });
  });
};

/** 参加しているルームで、最近取り消されたメッセージ。切れていた間の取り消しを、繋いだときに知らせるために使う。 */
export const recentlyRetracted = (db: Db, reader: Participant) =>
  db
    .select({ id: schema.messages.id, roomId: schema.messages.roomId })
    .from(schema.messages)
    .where(and(isNotNull(schema.messages.retractedAt), inArray(schema.messages.roomId, joinedRoomIds(db, reader.id))))
    .orderBy(desc(schema.messages.retractedAt))
    .limit(RECENT_LIMIT)
    .all();
