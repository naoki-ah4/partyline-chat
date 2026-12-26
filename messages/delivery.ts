import { and, asc, eq, exists, gt, inArray, isNull, ne, or } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";

type Db = DrizzleSqliteDODatabase<typeof schema>;
type Message = typeof schema.messages.$inferSelect;

// 誰に届けるかの決まり。
// - 人間には、参加しているルームのすべてのメッセージを届ける。
// - エージェントには、自分へのメンションと一括指令だけを届ける。自分が書いたものは届けない。

/** メッセージを届ける相手の参加者 ID。 */
export const recipientsOf = (db: Db, message: Message) => {
  const members = db
    .select({ id: schema.participants.id, kind: schema.participants.kind })
    .from(schema.roomMembers)
    .innerJoin(schema.participants, eq(schema.participants.id, schema.roomMembers.participantId))
    .where(and(eq(schema.roomMembers.roomId, message.roomId), isNull(schema.participants.disabledAt)))
    .all();
  const mentioned = new Set(
    db
      .select()
      .from(schema.mentions)
      .where(eq(schema.mentions.messageId, message.id))
      .all()
      .map((mention) => mention.participantId),
  );

  return members
    .filter(({ id, kind }) => kind === "human" || (id !== message.authorId && (message.audience === "agents" || mentioned.has(id))))
    .map(({ id }) => id);
};

/** `after` より後のメッセージのうち、この参加者に届けるはずだったものを古い順に返す。 */
export const missedBy = (db: Db, reader: Participant, after: string, limit: number) => {
  const joined = db
    .select({ roomId: schema.roomMembers.roomId })
    .from(schema.roomMembers)
    .where(eq(schema.roomMembers.participantId, reader.id))
    .all()
    .map((row) => row.roomId);
  if (joined.length === 0) return [];

  const addressed = or(
    eq(schema.messages.audience, "agents"),
    exists(
      db
        .select()
        .from(schema.mentions)
        .where(and(eq(schema.mentions.messageId, schema.messages.id), eq(schema.mentions.participantId, reader.id))),
    ),
  );

  return db
    .select()
    .from(schema.messages)
    .where(
      and(
        inArray(schema.messages.roomId, joined),
        gt(schema.messages.id, after),
        reader.kind === "human" ? undefined : and(ne(schema.messages.authorId, reader.id), addressed),
      ),
    )
    .orderBy(asc(schema.messages.id))
    .limit(limit)
    .all();
};
