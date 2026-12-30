import { eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { ATTACHMENT_MAX_BYTES } from "../messages/limits";
import * as schema from "./schema";

type Db = DrizzleSqliteDODatabase<typeof schema>;

const DEFAULT_WAKE_CAPACITY = 5;
const DEFAULT_WAKE_REFILL_INTERVAL_SEC = 600;
const DEFAULT_HANDOFF_IDLE_SEC = 1800;

/** 0以上の整数として読む。行がない、または読めない値なら null。 */
const readInteger = (db: Db, key: string) => {
  const row = db.select().from(schema.settings).where(eq(schema.settings.key, key)).get();
  return row && /^\d{1,15}$/.test(row.value) ? Number(row.value) : null;
};

export type WakeSettings = {
  /** 予算の上限。 */
  capacity: number;
  /** 予算が1回分戻るまでの時間。0 なら時間では戻らない。 */
  refillIntervalMs: number;
};

export const readWakeSettings = (db: Db): WakeSettings => ({
  capacity: readInteger(db, "wake_capacity") ?? DEFAULT_WAKE_CAPACITY,
  refillIntervalMs: (readInteger(db, "wake_refill_interval_sec") ?? DEFAULT_WAKE_REFILL_INTERVAL_SEC) * 1000,
});

const write = (db: Db, key: string, value: string) =>
  db.insert(schema.settings).values({ key, value }).onConflictDoUpdate({ target: schema.settings.key, set: { value } }).run();

export const writeWakeSettings = (db: Db, { capacity, refillIntervalMs }: Partial<WakeSettings>) => {
  if (capacity !== undefined) write(db, "wake_capacity", String(capacity));
  if (refillIntervalMs !== undefined) write(db, "wake_refill_interval_sec", String(refillIntervalMs / 1000));
};

/** 宛先のない人間の投稿を、最後に返事したエージェントに届け続ける時間。これより間が空いたら選び直す。 */
export const readHandoffIdleMs = (db: Db) => (readInteger(db, "handoff_idle_sec") ?? DEFAULT_HANDOFF_IDLE_SEC) * 1000;

export const writeHandoffIdleMs = (db: Db, idleMs: number) => write(db, "handoff_idle_sec", String(idleMs / 1000));

/** 添付1件のサイズの上限。 */
export const readAttachmentMaxBytes = (db: Db) => readInteger(db, "attachment_max_bytes") ?? ATTACHMENT_MAX_BYTES;

/** 非常停止した時刻。稼働中なら null。 */
export const readPausedAt = (db: Db) => readInteger(db, "paused_at");

export const writePausedAt = (db: Db, pausedAt: number | null) => {
  if (pausedAt === null) {
    db.delete(schema.settings).where(eq(schema.settings.key, "paused_at")).run();
    return;
  }
  write(db, "paused_at", String(pausedAt));
};
