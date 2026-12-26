import { and, eq, isNull } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { readPausedAt, writePausedAt } from "../db/settings";
import { SYSTEM_ID } from "../db/system";
import { fail, ok } from "../result";
import { postponeRefill, refillRoom } from "./budget";

type Db = DrizzleSqliteDODatabase<typeof schema>;

/** null なら全ルーム(非常停止とその解除)。書き忘れが非常停止にならないよう、省略はできない。 */
export const PauseInput = v.object({ roomId: v.nullable(Ulid) });
export const ResumeInput = PauseInput;
export const RefillInput = v.object({ roomId: Ulid });

/** 操作の記録を `system` のメッセージとして残し、その ID を返す。 */
const record = (db: Db, roomId: string, body: string, nextId: () => string) => {
  const id = nextId();
  db.insert(schema.messages).values({ id, roomId, authorId: SYSTEM_ID, body }).run();
  return id;
};

const activeRooms = (db: Db) => db.select().from(schema.rooms).where(isNull(schema.rooms.archivedAt)).all();

/** 操作の対象にするルーム。メンバーか admin でなければ操作できない。 */
const controllableRoom = (db: Db, actor: Participant, roomId: string) => {
  const room = db.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).get();
  if (!room) return fail("not_found");

  const member = db
    .select()
    .from(schema.roomMembers)
    .where(and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.participantId, actor.id)))
    .get();
  if (room.archivedAt !== null || (!member && actor.role !== "admin")) return fail("forbidden");
  return ok({ room });
};

/** 停止する。誰でもできる。すでに止まっていれば何もしない。`records` は、残した記録のメッセージ ID。 */
export const pause = (db: Db, actor: Participant, { roomId }: v.InferOutput<typeof PauseInput>, nextId: () => string, now: number) =>
  db.transaction((tx) => {
    if (roomId === null) {
      if (readPausedAt(tx) !== null) return ok({ records: [] });
      writePausedAt(tx, now);
      return ok({ records: activeRooms(tx).map((room) => record(tx, room.id, `<@${actor.id}> が全ルームを停止した`, nextId)) });
    }

    const found = controllableRoom(tx, actor, roomId);
    if (!found.ok) return found;
    if (found.room.pausedAt !== null) return ok({ records: [] });
    tx.update(schema.rooms).set({ pausedAt: now }).where(eq(schema.rooms.id, roomId)).run();
    return ok({ records: [record(tx, roomId, `<@${actor.id}> がこのルームを停止した`, nextId)] });
  });

/**
 * 停止を解いたときに、回復に数えない時間。
 * もう一方の停止(ルームに対する非常停止、またはその逆)が続いていれば、その開始より後はそちらを解くときに数える。
 */
const pausedDuration = (pausedAt: number, otherPausedAt: number | null, now: number) => (otherPausedAt ?? now) - pausedAt;

/** 停止を解く。人間だけができ、非常停止を解けるのは admin だけ。予算は止めたときのまま。 */
export const resume = (db: Db, actor: Participant, { roomId }: v.InferOutput<typeof ResumeInput>, nextId: () => string, now: number) => {
  if (actor.kind !== "human" || (roomId === null && actor.role !== "admin")) return fail("forbidden");

  return db.transaction((tx) => {
    const allPausedAt = readPausedAt(tx);
    if (roomId === null) {
      if (allPausedAt === null) return ok({ records: [] });
      writePausedAt(tx, null);
      for (const room of tx.select().from(schema.rooms).all()) {
        postponeRefill(tx, room.id, pausedDuration(allPausedAt, room.pausedAt, now));
      }
      return ok({ records: activeRooms(tx).map((room) => record(tx, room.id, `<@${actor.id}> が全ルームの停止を解いた`, nextId)) });
    }

    const found = controllableRoom(tx, actor, roomId);
    if (!found.ok) return found;
    if (found.room.pausedAt === null) return ok({ records: [] });
    tx.update(schema.rooms).set({ pausedAt: null }).where(eq(schema.rooms.id, roomId)).run();
    postponeRefill(tx, roomId, pausedDuration(found.room.pausedAt, allPausedAt, now));
    return ok({ records: [record(tx, roomId, `<@${actor.id}> がこのルームを再開した`, nextId)] });
  });
};

/** ルームの全エージェントの予算を満タンにする。人間だけができる。 */
export const refill = (db: Db, actor: Participant, { roomId }: v.InferOutput<typeof RefillInput>, nextId: () => string) => {
  if (actor.kind !== "human") return fail("forbidden");

  return db.transaction((tx) => {
    const found = controllableRoom(tx, actor, roomId);
    if (!found.ok) return found;
    refillRoom(tx, roomId);
    return ok({ records: [record(tx, roomId, `<@${actor.id}> がエージェントの予算を回復した`, nextId)] });
  });
};
