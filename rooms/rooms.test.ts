import { expect, test } from "vitest";
import { SYSTEM_ID } from "../db/ids";
import { access, createWorkspace, unwrap } from "../test/workspace";

const admin = access("sub-admin", "admin@example.com");
const guest = access("sub-guest", "guest@example.com");

test("admin がルームを作ると、本人がメンバーになる", async () => {
  const { workspace, sql } = createWorkspace();
  const me = await workspace.whoami(admin);

  const result = await workspace.createRoom(admin, { name: "general" });

  expect(result).toMatchObject({ ok: true, room: { name: "general" } });
  expect(await sql("SELECT participant_id FROM room_members")).toEqual([{ participant_id: me!.id }]);
});

test("admin でなければルームを作れない", async () => {
  const { workspace, addAgent } = createWorkspace();
  await workspace.whoami(admin);
  const agent = await addAgent("hermes");

  expect(await workspace.createRoom(guest, { name: "general" })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.createRoom(agent.credential, { name: "general" })).toEqual({ ok: false, error: "forbidden" });
});

test("認証できなければ何もしない", async () => {
  const { workspace, sql } = createWorkspace();

  const result = await workspace.createRoom({ kind: "token", hash: "unknown" }, { name: "general" });

  expect(result).toEqual({ ok: false, error: "unauthenticated" });
  expect(await sql("SELECT count(*) AS n FROM rooms")).toEqual([{ n: 0 }]);
});

test("同じ名前のルームは作れない", async () => {
  const { workspace } = createWorkspace();
  await workspace.createRoom(admin, { name: "general" });

  expect(await workspace.createRoom(admin, { name: "general" })).toEqual({ ok: false, error: "conflict" });
});

test("参加者をルームに入れて、外す", async () => {
  const { workspace, sql, addAgent } = createWorkspace();
  const created = await workspace.createRoom(admin, { name: "general" });
  if (!created.ok) throw new Error(created.error);
  const agent = await addAgent("hermes");
  const input = { roomId: created.room.id, participantId: agent.id };
  const isMember = async () => (await sql("SELECT 1 FROM room_members WHERE participant_id = ?", agent.id)).length === 1;

  expect(await workspace.setMember(admin, { ...input, member: true })).toEqual({ ok: true });
  expect(await workspace.setMember(admin, { ...input, member: true })).toEqual({ ok: true });
  expect(await isMember()).toBe(true);

  expect(await workspace.setMember(admin, { ...input, member: false })).toEqual({ ok: true });
  expect(await isMember()).toBe(false);
});

test("メンバーの変更は admin だけ。system は入れられない", async () => {
  const { workspace, addAgent } = createWorkspace();
  const created = await workspace.createRoom(admin, { name: "general" });
  if (!created.ok) throw new Error(created.error);
  const agent = await addAgent("hermes");
  const roomId = created.room.id;

  expect(await workspace.setMember(guest, { roomId, participantId: agent.id, member: true })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.setMember(admin, { roomId, participantId: SYSTEM_ID, member: true })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.setMember(admin, { roomId, participantId: roomId, member: true })).toEqual({ ok: false, error: "not_found" });
});

test("ルームの一覧。admin にはすべて、それ以外には参加しているルームだけ", async () => {
  const { workspace, addAgent } = createWorkspace();
  const me = (await workspace.whoami(admin))!;
  const general = await workspace.createRoom(admin, { name: "general" });
  const secret = await workspace.createRoom(admin, { name: "secret" });
  if (!general.ok || !secret.ok) throw new Error("ルームを作れない");
  const agent = await addAgent("hermes");
  await workspace.setMember(admin, { roomId: general.room.id, participantId: agent.id, member: true });
  await workspace.setMember(admin, { roomId: secret.room.id, participantId: me.id, member: false });

  expect(await workspace.listRooms(admin)).toEqual({
    ok: true,
    paused: false,
    rooms: [
      { id: general.room.id, kind: "room", name: "general", paused: false, archived: false, joined: true, joinedAfter: null, members: expect.arrayContaining([me.id, agent.id]), reading: { readUpTo: null, unread: 0, asOf: null } },
      { id: secret.room.id, kind: "room", name: "secret", paused: false, archived: false, joined: false, joinedAfter: null, members: [], reading: null },
    ],
  });
  expect(await workspace.listRooms(agent.credential)).toMatchObject({ rooms: [{ name: "general", joined: true }] });
  expect(await workspace.listRooms(guest)).toEqual({ ok: true, paused: false, rooms: [] });
});

/** admin、もう1人の人間、エージェント2体を用意する。 */
const setupDm = async () => {
  const context = createWorkspace();
  const adminId = (await context.workspace.whoami(admin))!.id;
  const guestId = (await context.workspace.whoami(guest))!.id;
  const hermes = await context.addAgent("hermes");
  const muse = await context.addAgent("muse");
  return { ...context, adminId, guestId, hermes, muse };
};

test("DM は、どちらから開いても同じものになる", async () => {
  const { workspace, sql, adminId, guestId } = await setupDm();

  const opened = unwrap(await workspace.openDm(guest, { participantId: adminId }));

  expect(await workspace.openDm(admin, { participantId: guestId })).toEqual(opened);
  expect(await sql("SELECT kind FROM rooms")).toEqual([{ kind: "dm" }]);
  expect(unwrap(await workspace.listRooms(guest)).rooms).toMatchObject([{ id: opened.roomId, kind: "dm", peerId: adminId, joined: true }]);
  expect(unwrap(await workspace.listRooms(admin)).rooms).toMatchObject([{ peerId: guestId }]);
  expect(unwrap(await workspace.listRooms(admin)).rooms[0]).not.toHaveProperty("name");
});

test("DM を始められるのは人間だけで、相手は自分以外の有効な参加者に限る", async () => {
  const { workspace, adminId, guestId, hermes, muse } = await setupDm();
  await workspace.updateParticipant(admin, { participantId: muse.id, disabled: true });

  expect(await workspace.openDm(hermes.credential, { participantId: adminId })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.openDm(guest, { participantId: guestId })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.openDm(guest, { participantId: SYSTEM_ID })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.openDm(guest, { participantId: muse.id })).toEqual({ ok: false, error: "conflict" });
  expect(await workspace.openDm(guest, { participantId: "01ARZ3NDEKTSV4RRFFQ69G5FAV" })).toEqual({ ok: false, error: "not_found" });
});

test("他の人の DM は、admin でも見えず、入れず、操作もできない", async () => {
  const { workspace, adminId, hermes } = await setupDm();
  const { roomId } = unwrap(await workspace.openDm(guest, { participantId: hermes.id }));
  const forbidden = { ok: false, error: "forbidden" };

  expect(unwrap(await workspace.listRooms(admin)).rooms).toEqual([]);
  expect(await workspace.history(admin, { roomId, limit: 50 })).toEqual(forbidden);
  expect(await workspace.post(admin, { roomId, body: "x" })).toEqual(forbidden);
  expect(await workspace.setMember(admin, { roomId, participantId: adminId, member: true })).toEqual(forbidden);
  expect(await workspace.setMember(admin, { roomId, participantId: hermes.id, member: false })).toEqual(forbidden);
  expect(await workspace.pause(admin, { roomId })).toEqual(forbidden);
  expect(await workspace.refill(guest, { roomId })).toEqual(forbidden);
});

test("DM と同じ形の名前では、ルームを作れない", async () => {
  const { workspace, adminId, guestId } = await setupDm();

  expect(await workspace.createRoom(admin, { name: [adminId, guestId].sort().join(":") })).toEqual({ ok: false, error: "invalid" });
});

test("非常停止の記録は、DM には残さない", async () => {
  const { workspace, sql, hermes } = await setupDm();
  await workspace.openDm(guest, { participantId: hermes.id });

  unwrap(await workspace.pause(admin, { roomId: null }));

  expect(await sql("SELECT id FROM messages")).toEqual([]);
});

const forbidden = { ok: false, error: "forbidden" };

test("ルーム名を変えると、記録が残ってメンバーに届く", async () => {
  const { workspace, connect } = createWorkspace();
  const roomId = unwrap(await workspace.createRoom(admin, { name: "general" })).room.id;
  const connection = await connect(admin);

  expect(await workspace.updateRoom(admin, { roomId, name: "雑談" })).toEqual({ ok: true });

  expect(await connection.next()).toMatchObject({
    type: "message",
    message: { roomId, author: { id: SYSTEM_ID }, body: "@admin がルーム名を「general」から「雑談」に変更しました" },
  });
  expect(unwrap(await workspace.listRooms(admin)).rooms).toMatchObject([{ id: roomId, name: "雑談" }]);
});

test("アーカイブすると投稿できなくなり、解除すると戻る。履歴は残る", async () => {
  const { workspace } = createWorkspace();
  const roomId = unwrap(await workspace.createRoom(admin, { name: "general" })).room.id;
  unwrap(await workspace.post(admin, { roomId, body: "前" }));

  unwrap(await workspace.updateRoom(admin, { roomId, archived: true }));
  expect(await workspace.post(admin, { roomId, body: "中" })).toEqual(forbidden);
  expect(unwrap(await workspace.listRooms(admin)).rooms).toMatchObject([{ id: roomId, archived: true, joined: true }]);

  unwrap(await workspace.updateRoom(admin, { roomId, archived: false }));
  unwrap(await workspace.post(admin, { roomId, body: "後" }));
  expect(unwrap(await workspace.history(admin, { roomId, limit: 50 })).messages.map(({ body }) => body)).toEqual([
    "前",
    "@admin がこのルームをアーカイブしました",
    "@admin がこのルームのアーカイブを解除しました",
    "後",
  ]);
});

test("変わらない変更は、成功するが記録を残さない", async () => {
  const { workspace } = createWorkspace();
  const roomId = unwrap(await workspace.createRoom(admin, { name: "general" })).room.id;

  expect(await workspace.updateRoom(admin, { roomId, name: "general", archived: false })).toEqual({ ok: true });

  expect(unwrap(await workspace.history(admin, { roomId, limit: 50 })).messages).toEqual([]);
});

test("ルーム名は、他のルームと同じにも、dm と同じ形にもできない。失敗したら何も変えない", async () => {
  const { workspace } = createWorkspace();
  const roomId = unwrap(await workspace.createRoom(admin, { name: "general" })).room.id;
  unwrap(await workspace.createRoom(admin, { name: "other" }));

  expect(await workspace.updateRoom(admin, { roomId, name: "other", archived: true })).toEqual({ ok: false, error: "conflict" });
  expect(await workspace.updateRoom(admin, { roomId, name: `${SYSTEM_ID}:${SYSTEM_ID}` })).toEqual({ ok: false, error: "invalid" });

  expect(unwrap(await workspace.listRooms(admin)).rooms.find(({ id }) => id === roomId)).toMatchObject({ name: "general", archived: false });
});

test("ルームを変えられるのは admin だけ。dm は admin にも変えられない", async () => {
  const { workspace, addAgent } = createWorkspace();
  const roomId = unwrap(await workspace.createRoom(admin, { name: "general" })).room.id;
  const guestId = (await workspace.whoami(guest))!.id;
  const agent = await addAgent("hermes");
  for (const participantId of [guestId, agent.id]) unwrap(await workspace.setMember(admin, { roomId, participantId, member: true }));
  const dm = unwrap(await workspace.openDm(admin, { participantId: agent.id })).roomId;

  expect(await workspace.updateRoom(guest, { roomId, name: "x" })).toEqual(forbidden);
  expect(await workspace.updateRoom(agent.credential, { roomId, archived: true })).toEqual(forbidden);
  expect(await workspace.updateRoom(admin, { roomId: dm, archived: true })).toEqual(forbidden);
  expect(await workspace.updateRoom(admin, { roomId: agent.id, name: "x" })).toEqual({ ok: false, error: "not_found" });
});
