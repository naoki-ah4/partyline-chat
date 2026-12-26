import { and, eq, inArray, max } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { SYSTEM_ID, Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { readPausedAt } from "../db/settings";
import { fail, ok } from "../result";
import { joinedRoomIds } from "./membership";

type Db = DrizzleSqliteDODatabase<typeof schema>;

export const CreateRoomInput = v.object({
  name: v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64)),
});

export const SetMemberInput = v.object({
  roomId: Ulid,
  participantId: Ulid,
  /** true なら参加させる。false なら外す。 */
  member: v.boolean(),
});

/** ルームを作る。admin のみ。作った本人は最初からメンバーになる。 */
export const createRoom = (db: Db, actor: Participant, { name }: v.InferOutput<typeof CreateRoomInput>, nextId: () => string) => {
  if (actor.role !== "admin") return fail("forbidden");

  return db.transaction((tx) => {
    const taken = tx.select().from(schema.rooms).where(eq(schema.rooms.name, name)).get();
    if (taken) return fail("conflict");

    const room = tx.insert(schema.rooms).values({ id: nextId(), name }).returning().get();
    tx.insert(schema.roomMembers).values({ roomId: room.id, participantId: actor.id }).run();
    return ok({ room });
  });
};

/** 参加者をルームに参加させる、または外す。admin のみ。 */
export const setMember = (db: Db, actor: Participant, { roomId, participantId, member }: v.InferOutput<typeof SetMemberInput>) => {
  if (actor.role !== "admin" || participantId === SYSTEM_ID) return fail("forbidden");

  return db.transaction((tx) => {
    const room = tx.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).get();
    const participant = tx.select().from(schema.participants).where(eq(schema.participants.id, participantId)).get();
    if (!room || !participant) return fail("not_found");

    if (member) {
      const latest = tx.select({ id: max(schema.messages.id) }).from(schema.messages).get();
      tx.insert(schema.roomMembers).values({ roomId, participantId, joinedAfterId: latest?.id }).onConflictDoNothing().run();
    } else {
      tx.delete(schema.roomMembers)
        .where(and(eq(schema.roomMembers.roomId, roomId), eq(schema.roomMembers.participantId, participantId)))
        .run();
    }
    return ok({});
  });
};

/**
 * ルームの一覧。admin にはすべて、それ以外には参加しているルームだけを返す。
 * 直下の `paused` は非常停止。各ルームの `paused` は、そのルームだけの停止を表す。
 * `joinedAfter` は、自分が参加した(無効化を解かれた)時点で最新だったメッセージの ID。これが変わったら、その前の分は続けて届いていない。
 */
export const listRooms = (db: Db, actor: Participant) => {
  const memberships = db.select().from(schema.roomMembers).all();
  const own = new Map(memberships.filter((row) => row.participantId === actor.id).map((row) => [row.roomId, row]));
  const rooms =
    actor.role === "admin"
      ? db.select().from(schema.rooms).all()
      : db.select().from(schema.rooms).where(inArray(schema.rooms.id, joinedRoomIds(db, actor.id))).all();

  return ok({
    paused: readPausedAt(db) !== null,
    rooms: rooms.map((room) => ({
      id: room.id,
      name: room.name,
      paused: room.pausedAt !== null,
      archived: room.archivedAt !== null,
      joined: own.has(room.id),
      joinedAfter: own.get(room.id)?.joinedAfterId ?? null,
      members: memberships.filter((row) => row.roomId === room.id).map((row) => row.participantId),
    })),
  });
};
