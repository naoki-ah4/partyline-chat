import { and, eq, gt, isNull, lt, max, notInArray, or } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { SYSTEM_ID, Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { fail, ok } from "../result";

type Db = DrizzleSqliteDODatabase<typeof schema>;

/** 未読を数える上限。これ以上は「たくさん」としか見せないので、数えない。 */
const UNREAD_LIMIT = 100;

export const MarkReadInput = v.object({
  roomId: Ulid,
  /** ここまで読んだ。 */
  messageId: Ulid,
});

/** 参加者から見た、1つのルームの既読の状態。 */
export type Reading = {
  /** ここまでは読んだ。参加する前の分も、読んだものとして扱う。null なら、まだ何も読んでいない。 */
  readUpTo: string | null;
  /** 未読の件数。自分の発言と、停止などの記録は数えない。 */
  unread: number;
  /** 件数を数えた時点で最新だったメッセージの ID。これより後は、数に入っていない。 */
  asOf: string | null;
};

type Membership = Pick<typeof schema.roomMembers.$inferSelect, "roomId" | "participantId" | "lastReadId" | "joinedAfterId">;

export const readingOf = (db: Db, { roomId, participantId, lastReadId, joinedAfterId }: Membership): Reading => {
  const readUpTo = (lastReadId ?? "") > (joinedAfterId ?? "") ? lastReadId : joinedAfterId;
  const unread = db
    .select({ id: schema.messages.id })
    .from(schema.messages)
    .where(
      and(
        eq(schema.messages.roomId, roomId),
        isNull(schema.messages.retractedAt),
        readUpTo ? gt(schema.messages.id, readUpTo) : undefined,
        notInArray(schema.messages.authorId, [participantId, SYSTEM_ID]),
      ),
    )
    .limit(UNREAD_LIMIT)
    .all().length;
  const latest = db.select({ id: max(schema.messages.id) }).from(schema.messages).where(eq(schema.messages.roomId, roomId)).get();
  return { readUpTo, unread, asOf: latest?.id ?? null };
};

/** 既読位置を進める。別の端末から遅れて届くことがあるので、戻しはしない。 */
export const markRead = (db: Db, reader: Participant, { roomId, messageId }: v.InferOutput<typeof MarkReadInput>) =>
  db.transaction((tx) => {
    const own = and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.participantId, reader.id));
    if (!tx.select().from(schema.roomMembers).where(own).get()) return fail("forbidden");
    const message = tx.select().from(schema.messages).where(and(eq(schema.messages.id, messageId), eq(schema.messages.roomId, roomId))).get();
    if (!message) return fail("not_found");

    tx.update(schema.roomMembers)
      .set({ lastReadId: messageId })
      .where(and(own, or(isNull(schema.roomMembers.lastReadId), lt(schema.roomMembers.lastReadId, messageId))))
      .run();
    return ok({ reading: readingOf(tx, tx.select().from(schema.roomMembers).where(own).get()!) });
  });
