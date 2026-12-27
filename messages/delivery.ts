import { and, asc, eq, exists, getTableColumns, gt, isNull, ne, or } from "drizzle-orm";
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

/**
 * `after` より後のメッセージのうち、この参加者に届けるはずだったものを古い順に返す。
 * ルームに参加する前のものは含めない。昔の一括指令で、あとから入ったエージェントを起こさないため。
 */
export const missedBy = (db: Db, reader: Participant, after: string, limit: number) => {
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
    .select(getTableColumns(schema.messages))
    .from(schema.messages)
    .innerJoin(schema.roomMembers, and(eq(schema.roomMembers.roomId, schema.messages.roomId), eq(schema.roomMembers.participantId, reader.id)))
    .where(
      and(
        gt(schema.messages.id, after),
        isNull(schema.messages.retractedAt),
        or(isNull(schema.roomMembers.joinedAfterId), gt(schema.messages.id, schema.roomMembers.joinedAfterId)),
        reader.kind === "human" ? undefined : and(ne(schema.messages.authorId, reader.id), addressed),
      ),
    )
    .orderBy(asc(schema.messages.id))
    .limit(limit)
    .all();
};
