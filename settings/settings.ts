import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import type { Participant } from "../db/participants";
import type * as schema from "../db/schema";
import { readHandoffIdleMs, readWakeSettings, writeHandoffIdleMs, writeWakeSettings } from "../db/settings";
import { fail, ok } from "../result";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const UpdateSettingsInput = v.object({
  /** エージェントが他のエージェントを起こせる回数の上限。0 なら起こせない。 */
  wakeCapacity: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100))),
  /** 1回分戻るまでの秒数。0 なら時間では戻らない。 */
  wakeRefillIntervalSec: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(86_400))),
  /** 宛先のない投稿を、最後に返事したエージェントに届け続ける秒数。0 なら毎回選び直す。 */
  handoffIdleSec: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(86_400))),
});

/** ワークスペースの設定。admin のみ。 */
export const getSettings = (db: Db, actor: Participant) => {
  if (actor.role !== "admin") return fail("forbidden");
  const { capacity, refillIntervalMs } = readWakeSettings(db);
  return ok({ settings: { wakeCapacity: capacity, wakeRefillIntervalSec: refillIntervalMs / 1000, handoffIdleSec: readHandoffIdleMs(db) / 1000 } });
};

/** 渡された項目だけを変え、変えたあとの設定を返す。admin のみ。 */
export const updateSettings = (db: Db, actor: Participant, { wakeCapacity, wakeRefillIntervalSec, handoffIdleSec }: v.InferOutput<typeof UpdateSettingsInput>) => {
  if (actor.role !== "admin") return fail("forbidden");
  return db.transaction((tx) => {
    writeWakeSettings(tx, { capacity: wakeCapacity, refillIntervalMs: wakeRefillIntervalSec === undefined ? undefined : wakeRefillIntervalSec * 1000 });
    if (handoffIdleSec !== undefined) writeHandoffIdleMs(tx, handoffIdleSec * 1000);
    return getSettings(tx, actor);
  });
};
