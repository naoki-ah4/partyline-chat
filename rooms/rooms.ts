import { and, eq, inArray, max, or } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import * as v from "valibot";
import { SYSTEM_ID, Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import * as schema from "../db/schema";
import { readPausedAt } from "../db/settings";
import { readingOf } from "../messages/reading";
import { fail, ok } from "../result";
import { record } from "./control";
import { joinedRoomIds } from "./membership";

type Db = DrizzleSqliteDODatabase<typeof schema>;

const isDmName = (name: string) => /^[0-9A-Z]{26}:[0-9A-Z]{26}$/.test(name);

/** dm と同じ形の名前は使えない。そのルームがあると、その2人が dm を開けなくなる。 */
const RoomName = v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(64), v.check((name) => !isDmName(name)));

export const CreateRoomInput = v.object({ name: RoomName });

export const UpdateRoomInput = v.object({
  roomId: Ulid,
  name: v.optional(RoomName),
  archived: v.optional(v.boolean()),
});

export const OpenDmInput = v.object({
  /** 相手。 */
  participantId: Ulid,
});

export const SetMemberInput = v.object({
  roomId: Ulid,
  participantId: Ulid,
  /** true なら参加させる。false なら外す。 */
  member: v.boolean(),
});

/** dm の `name` に入れる値。どちらから開いても同じになるように、ID を小さい順に並べる。 */
const dmName = (...pair: [string, string]) => pair.sort().join(":");

/** ルームを作る。admin のみ。作った本人は最初からメンバーになる。 */
export const createRoom = (db: Db, actor: Participant, { name }: v.InferOutput<typeof CreateRoomInput>, nextId: () => string) => {
  if (actor.role !== "admin") return fail("forbidden");

  return db.transaction((tx) => {
    if (isDmName(name)) return fail("invalid");
    const taken = tx.select().from(schema.rooms).where(eq(schema.rooms.name, name)).get();
    if (taken) return fail("conflict");

    const room = tx.insert(schema.rooms).values({ id: nextId(), name }).returning().get();
    tx.insert(schema.roomMembers).values({ roomId: room.id, participantId: actor.id }).run();
    return ok({ room });
  });
};

/**
 * ルームの名前を変える、アーカイブする、アーカイブを解く。admin のみ。dm は変えられない。
 * 変わったことだけを記録に残す。`records` は、残した記録のメッセージ ID。
 */
export const updateRoom = (db: Db, actor: Participant, { roomId, name, archived }: v.InferOutput<typeof UpdateRoomInput>, nextId: () => string, now: number) => {
  if (actor.role !== "admin") return fail("forbidden");

  return db.transaction((tx) => {
    const room = tx.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).get();
    if (!room) return fail("not_found");
    if (room.kind === "dm") return fail("forbidden");

    const records: string[] = [];
    if (name !== undefined && name !== room.name) {
      if (isDmName(name)) return fail("invalid");
      if (tx.select().from(schema.rooms).where(eq(schema.rooms.name, name)).get()) return fail("conflict");
      tx.update(schema.rooms).set({ name }).where(eq(schema.rooms.id, roomId)).run();
      records.push(record(tx, roomId, `<@${actor.id}> がルーム名を「${room.name}」から「${name}」に変更しました`, nextId));
    }
    if (archived !== undefined && archived !== (room.archivedAt !== null)) {
      tx.update(schema.rooms).set({ archivedAt: archived ? now : null }).where(eq(schema.rooms.id, roomId)).run();
      records.push(record(tx, roomId, `<@${actor.id}> がこのルーム${archived ? "をアーカイブしました" : "のアーカイブを解除しました"}`, nextId));
    }
    return ok({ records });
  });
};

/** 相手との dm を開く。なければ作る。始められるのは人間だけ。エージェント同士が、人間から見えない所で会話しないように。 */
export const openDm = (db: Db, actor: Participant, { participantId }: v.InferOutput<typeof OpenDmInput>, nextId: () => string) => {
  if (actor.kind !== "human" || participantId === actor.id || participantId === SYSTEM_ID) return fail("forbidden");

  return db.transaction((tx) => {
    const name = dmName(actor.id, participantId);
    const existing = tx.select().from(schema.rooms).where(eq(schema.rooms.name, name)).get();
    if (existing) return ok({ roomId: existing.id });

    const target = tx.select().from(schema.participants).where(eq(schema.participants.id, participantId)).get();
    if (!target) return fail("not_found");
    if (target.disabledAt !== null) return fail("conflict");

    const roomId = nextId();
    tx.insert(schema.rooms).values({ id: roomId, kind: "dm", name }).run();
    tx.insert(schema.roomMembers)
      .values([actor.id, participantId].map((id) => ({ roomId, participantId: id })))
      .run();
    return ok({ roomId });
  });
};

/** 参加者をルームに参加させる、または外す。admin のみ。dm の2人は変えられない。 */
export const setMember = (db: Db, actor: Participant, { roomId, participantId, member }: v.InferOutput<typeof SetMemberInput>) => {
  if (actor.role !== "admin" || participantId === SYSTEM_ID) return fail("forbidden");

  return db.transaction((tx) => {
    const room = tx.select().from(schema.rooms).where(eq(schema.rooms.id, roomId)).get();
    const participant = tx.select().from(schema.participants).where(eq(schema.participants.id, participantId)).get();
    if (!room || !participant) return fail("not_found");
    if (room.kind === "dm") return fail("forbidden");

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
 * ルームの一覧。admin にはすべて、それ以外には参加しているルームだけを返す。dm は admin にも、自分のものだけを返す。
 * dm には名前の代わりに、相手の `peerId` を付ける。
 * 直下の `paused` は非常停止。各ルームの `paused` は、そのルームだけの停止を表す。
 * `reading` は、自分の既読の状態。参加していなければ null。
 * `joinedAfter` は、自分が参加した(無効化を解かれた)時点で最新だったメッセージの ID。これが変わったら、その前の分は続けて届いていない。
 */
export const listRooms = (db: Db, actor: Participant) => {
  const memberships = db.select().from(schema.roomMembers).all();
  const own = new Map(memberships.filter((row) => row.participantId === actor.id).map((row) => [row.roomId, row]));
  const rooms =
    actor.role === "admin"
      ? db
          .select()
          .from(schema.rooms)
          .where(or(eq(schema.rooms.kind, "room"), inArray(schema.rooms.id, joinedRoomIds(db, actor.id))))
          .all()
      : db.select().from(schema.rooms).where(inArray(schema.rooms.id, joinedRoomIds(db, actor.id))).all();

  return ok({
    paused: readPausedAt(db) !== null,
    rooms: rooms.map((room) => {
      const members = memberships.filter((row) => row.roomId === room.id).map((row) => row.participantId);
      return {
        id: room.id,
        ...(room.kind === "dm" ? { kind: room.kind, peerId: members.find((id) => id !== actor.id)! } : { kind: room.kind, name: room.name }),
        paused: room.pausedAt !== null,
        archived: room.archivedAt !== null,
        joined: own.has(room.id),
        joinedAfter: own.get(room.id)?.joinedAfterId ?? null,
        reading: own.has(room.id) ? readingOf(db, own.get(room.id)!) : null,
        members,
      };
    }),
  });
};
