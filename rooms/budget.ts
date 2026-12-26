import { and, eq, isNotNull, sql } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as schema from "../db/schema";
import { readWakeSettings, type WakeSettings } from "../db/settings";

// エージェントが他のエージェントを起こせる回数の予算。ルームとエージェントの組ごとに持つ。

type Db = DrizzleSqliteDODatabase<typeof schema>;
type Wake = Pick<typeof schema.roomMembers.$inferSelect, "wakeTokens" | "wakeUpdatedAt">;

/**
 * 時間で戻った分を足した、今の残り予算。
 * `updatedAt` は、次に戻る分を数え始める時刻。戻った回数分だけ進めるので、端数の時間は失われない。
 */
export const remaining = ({ wakeTokens, wakeUpdatedAt }: Wake, { capacity, refillIntervalMs }: WakeSettings, now: number) => {
  if (wakeTokens === null) return { tokens: capacity, updatedAt: now };

  const since = wakeUpdatedAt ?? now;
  const refilled = refillIntervalMs > 0 ? Math.max(0, Math.floor((now - since) / refillIntervalMs)) : 0;
  const tokens = wakeTokens + refilled;
  return tokens >= capacity ? { tokens: capacity, updatedAt: now } : { tokens, updatedAt: since + refilled * refillIntervalMs };
};

/** 予算を最大 `wanted` まで使い、使えた数を返す。 */
export const spend = (db: Db, roomId: string, participantId: string, wanted: number, now: number) => {
  if (wanted === 0) return 0;

  const target = and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.participantId, participantId));
  const member = db.select().from(schema.roomMembers).where(target).get();
  if (!member) return 0;

  const { tokens, updatedAt } = remaining(member, readWakeSettings(db), now);
  const spent = Math.min(wanted, Math.floor(tokens));
  if (spent > 0) db.update(schema.roomMembers).set({ wakeTokens: tokens - spent, wakeUpdatedAt: updatedAt }).where(target).run();
  return spent;
};

/** ルームの全エージェントの予算を満タンにする。 */
export const refillRoom = (db: Db, roomId: string) => {
  db.update(schema.roomMembers)
    .set({ wakeTokens: null, wakeUpdatedAt: null })
    .where(and(eq(schema.roomMembers.roomId, roomId), isNotNull(schema.roomMembers.wakeTokens)))
    .run();
};

/** 時間での回復の起点を後ろにずらす。停止していた時間を、回復に数えないために使う。 */
export const postponeRefill = (db: Db, roomId: string, ms: number) => {
  if (ms <= 0) return;
  db.update(schema.roomMembers)
    .set({ wakeUpdatedAt: sql`${schema.roomMembers.wakeUpdatedAt} + ${ms}` })
    .where(and(eq(schema.roomMembers.roomId, roomId), isNotNull(schema.roomMembers.wakeUpdatedAt)))
    .run();
};
