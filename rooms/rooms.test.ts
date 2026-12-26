import { expect, test } from "vitest";
import { SYSTEM_ID } from "../db/ids";
import { access, createWorkspace } from "../test/workspace";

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
      { id: general.room.id, name: "general", paused: false, archived: false, joined: true, joinedAfter: null, members: expect.arrayContaining([me.id, agent.id]) },
      { id: secret.room.id, name: "secret", paused: false, archived: false, joined: false, joinedAfter: null, members: [] },
    ],
  });
  expect(await workspace.listRooms(agent.credential)).toMatchObject({ rooms: [{ name: "general", joined: true }] });
  expect(await workspace.listRooms(guest)).toEqual({ ok: true, paused: false, rooms: [] });
});
