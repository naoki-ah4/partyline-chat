import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import type { Participant } from "../db/participants";
import type * as schema from "../db/schema";
import { readWakeSettings, writeWakeSettings } from "../db/settings";
import { fail, ok } from "../result";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const UpdateSettingsInput = v.object({
  /** エージェントが他のエージェントを起こせる回数の上限。0 なら起こせない。 */
  wakeCapacity: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100))),
  /** 1回分戻るまでの秒数。0 なら時間では戻らない。 */
  wakeRefillIntervalSec: v.optional(v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(86_400))),
});

/** ワークスペースの設定。admin のみ。 */
export const getSettings = (db: Db, actor: Participant) => {
  if (actor.role !== "admin") return fail("forbidden");
  const { capacity, refillIntervalMs } = readWakeSettings(db);
  return ok({ settings: { wakeCapacity: capacity, wakeRefillIntervalSec: refillIntervalMs / 1000 } });
};

/** 渡された項目だけを変え、変えたあとの設定を返す。admin のみ。 */
export const updateSettings = (db: Db, actor: Participant, { wakeCapacity, wakeRefillIntervalSec }: v.InferOutput<typeof UpdateSettingsInput>) => {
  if (actor.role !== "admin") return fail("forbidden");
  return db.transaction((tx) => {
    writeWakeSettings(tx, { capacity: wakeCapacity, refillIntervalMs: wakeRefillIntervalSec === undefined ? undefined : wakeRefillIntervalSec * 1000 });
    return getSettings(tx, actor);
  });
};
