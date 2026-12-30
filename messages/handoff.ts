import { and, desc, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { decodeTime } from "ulid";
import * as schema from "../db/schema";
import { readHandoffIdleMs } from "../db/settings";

type Db = DrizzleSqliteDODatabase<typeof schema>;

/**
 * 宛先のない人間の投稿を届けるエージェントを選ぶ。`agentIds` は、そのルームで今届けられるエージェント。
 * ルームで最後に返事したエージェントがまだ届けられる相手で、間が空きすぎていなければ、そのエージェント。
 * そうでなければ、`agentIds` からランダムに選ぶ。エージェントがいなければ null。
 */
export const pickResponder = (db: Db, roomId: string, agentIds: string[], now: number, random: () => number) => {
  if (agentIds.length === 0) return null;

  const last = db
    .select({ id: schema.messages.id, authorId: schema.messages.authorId })
    .from(schema.messages)
    .innerJoin(schema.participants, eq(schema.participants.id, schema.messages.authorId))
    .where(and(eq(schema.messages.roomId, roomId), eq(schema.participants.kind, "agent"), isNull(schema.messages.retractedAt)))
    .orderBy(desc(schema.messages.id))
    .limit(1)
    .get();
  if (last && agentIds.includes(last.authorId) && now - decodeTime(last.id) < readHandoffIdleMs(db)) return last.authorId;

  return agentIds[Math.min(Math.floor(random() * agentIds.length), agentIds.length - 1)]!;
};
