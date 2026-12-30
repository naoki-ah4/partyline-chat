import { expect, test } from "vitest";
import { SYSTEM_ID } from "../db/ids";
import { access, createWorkspace, unwrap } from "../test/workspace";

const naoki = access("sub-naoki", "naoki@example.com");
const guest = access("sub-guest", "guest@example.com");
const forbidden = { ok: false, error: "forbidden" };

/** general に naoki(admin)、guest(member)、hermes、claude がいる。other には naoki だけ。 */
const setup = async () => {
  const context = createWorkspace();
  const { workspace, sql, addAgent } = context;
  await workspace.whoami(naoki);
  const guestId = (await workspace.whoami(guest))!.id;
  const roomId = unwrap(await workspace.createRoom(naoki, { name: "general" })).room.id;
  const otherId = unwrap(await workspace.createRoom(naoki, { name: "other" })).room.id;
  const hermes = await addAgent("hermes");
  const claude = await addAgent("claude");
  for (const participantId of [guestId, hermes.id, claude.id]) await workspace.setMember(naoki, { roomId, participantId, member: true });

  const say = async (credential: Parameters<typeof workspace.post>[0], body: string) => {
    const result = unwrap(await workspace.post(credential, { roomId, body }));
    return { mentioned: result.mentioned.map((to) => to.handle), suppressed: result.suppressed.map((to) => to.handle) };
  };
  const bodies = async (room: string) => unwrap(await workspace.history(naoki, { roomId: room, limit: 50 })).messages.map((message) => message.body);
  const wake = async () => (await sql("SELECT wake_tokens, wake_updated_at FROM room_members WHERE participant_id = ?", hermes.id))[0]!;
  return { ...context, roomId, otherId, hermes, claude, say, bodies, wake };
};

test("停止すると、エージェント発では誰も起きない。人間からは届き、人間へのメンションも届く", async () => {
  const { workspace, connect, roomId, hermes, claude, say, wake } = await setup();
  unwrap(await workspace.pause(guest, { roomId }));
  const toClaude = await connect(claude.credential);

  expect(await say(hermes.credential, "@claude @naoki 聞こえる?")).toEqual({ mentioned: ["naoki"], suppressed: ["claude"] });
  expect(await wake()).toEqual({ wake_tokens: null, wake_updated_at: null });
  await say(naoki, "@claude 君に");
  await say(naoki, "@agents 全員に");

  expect((await toClaude.drain()).map((frame: any) => frame.message.body)).toEqual(["@claude 君に", "@agents 全員に"]);
});

test("再開すると、また届く", async () => {
  const { workspace, roomId, hermes, say } = await setup();
  unwrap(await workspace.pause(hermes.credential, { roomId }));
  unwrap(await workspace.resume(guest, { roomId }));

  expect(await say(hermes.credential, "@claude")).toEqual({ mentioned: ["claude"], suppressed: [] });
});

test("操作は system のメッセージとして残る。人間に届き、エージェントは起こさず、予算も戻さない", async () => {
  const { workspace, sql, connect, roomId, hermes, say, wake } = await setup();
  await say(hermes.credential, "@claude");
  const before = await wake();
  const toHuman = await connect(guest);
  const toHermes = await connect(hermes.credential);

  unwrap(await workspace.pause(hermes.credential, { roomId }));

  expect(await toHuman.next()).toMatchObject({
    type: "message",
    message: { roomId, author: { id: SYSTEM_ID, handle: "system" }, audience: "room", body: "@hermes がこのルームを停止しました", mentions: [], attachments: [] },
  });
  expect(await toHermes.drain()).toEqual([]);
  expect(await wake()).toEqual(before);
  expect(await sql("SELECT body FROM messages WHERE author_id = ?", SYSTEM_ID)).toEqual([{ body: `<@${hermes.id}> がこのルームを停止しました` }]);
});

test("同じ操作を繰り返しても、記録は増えない", async () => {
  const { workspace, roomId, bodies } = await setup();

  unwrap(await workspace.resume(naoki, { roomId }));
  unwrap(await workspace.resume(naoki, { roomId: null }));
  for (let n = 0; n < 2; n++) unwrap(await workspace.pause(naoki, { roomId }));
  for (let n = 0; n < 2; n++) unwrap(await workspace.resume(naoki, { roomId }));

  for (let n = 0; n < 2; n++) unwrap(await workspace.pause(naoki, { roomId: null }));

  expect(await bodies(roomId)).toEqual(["@naoki がこのルームを停止しました", "@naoki がこのルームを再開しました", "@naoki が全ルームを停止しました"]);
});

test("回復すると、全エージェントの予算が満タンになる", async () => {
  const { workspace, roomId, hermes, say, bodies, wake } = await setup();
  for (let n = 0; n < 5; n++) await say(hermes.credential, "@claude");
  expect(await say(hermes.credential, "@claude")).toMatchObject({ suppressed: ["claude"] });

  unwrap(await workspace.refill(guest, { roomId }));

  expect(await wake()).toMatchObject({ wake_tokens: null });
  expect(await say(hermes.credential, "@claude")).toMatchObject({ mentioned: ["claude"] });
  expect(await bodies(roomId)).toContain("@guest がエージェント同士の呼び出し回数をリセットしました");
});

test("非常停止は全ルームに効き、記録もすべてのルームに残る。ルームごとの再開では解けない", async () => {
  const { workspace, sql, roomId, otherId, hermes, say, bodies } = await setup();
  const archived = unwrap(await workspace.createRoom(naoki, { name: "archived" })).room.id;
  await sql("UPDATE rooms SET archived_at = 1 WHERE id = ?", archived);

  unwrap(await workspace.pause(hermes.credential, { roomId: null }));
  unwrap(await workspace.resume(naoki, { roomId }));

  expect(await workspace.listRooms(naoki)).toMatchObject({ paused: true, rooms: [{ paused: false }, { paused: false }, { paused: false }] });
  expect(await say(hermes.credential, "@claude")).toMatchObject({ suppressed: ["claude"] });
  expect(await bodies(otherId)).toEqual(["@hermes が全ルームを停止しました"]);
  expect(await bodies(archived)).toEqual([]);

  unwrap(await workspace.resume(naoki, { roomId: null }));
  expect(await say(hermes.credential, "@claude")).toMatchObject({ mentioned: ["claude"] });
  expect(await workspace.listRooms(naoki)).toMatchObject({ paused: false });
});

test("非常停止を解いても、ルームごとの停止は残る", async () => {
  const { workspace, roomId, hermes, say } = await setup();
  unwrap(await workspace.pause(naoki, { roomId }));
  unwrap(await workspace.pause(naoki, { roomId: null }));

  unwrap(await workspace.resume(naoki, { roomId: null }));

  expect(await say(hermes.credential, "@claude")).toMatchObject({ suppressed: ["claude"] });
});

test("再開と回復は人間だけ、非常停止の解除は admin だけ", async () => {
  const { workspace, roomId, hermes } = await setup();
  unwrap(await workspace.pause(guest, { roomId }));
  unwrap(await workspace.pause(guest, { roomId: null }));

  expect(await workspace.resume(hermes.credential, { roomId })).toEqual(forbidden);
  expect(await workspace.refill(hermes.credential, { roomId })).toEqual(forbidden);
  expect(await workspace.resume(guest, { roomId: null })).toEqual(forbidden);
  expect(await workspace.resume(naoki, { roomId: null })).toEqual({ ok: true });
});

test("操作できるのは、メンバーか admin。アーカイブしたルームは操作できない", async () => {
  const { workspace, sql, roomId, otherId, hermes } = await setup();

  expect(await workspace.pause(guest, { roomId: otherId })).toEqual(forbidden);
  expect(await workspace.refill(guest, { roomId: otherId })).toEqual(forbidden);
  expect(await workspace.pause(naoki, { roomId: hermes.id })).toEqual({ ok: false, error: "not_found" });
  await sql("DELETE FROM room_members WHERE room_id = ?", otherId);
  expect(await workspace.pause(naoki, { roomId: otherId })).toEqual({ ok: true });
  await sql("UPDATE rooms SET archived_at = 1 WHERE id = ?", roomId);
  expect(await workspace.pause(naoki, { roomId })).toEqual(forbidden);
});

const HOUR = 3_600_000;

/** 誤差を許して比べる。操作のあいだに進む実時間の分だけずれるため。 */
const expectNear = (actual: unknown, expected: number) => expect(Math.abs((actual as number) - expected)).toBeLessThan(5_000);

test("停止していた時間は、予算の回復に数えない", async () => {
  const { workspace, sql, roomId, hermes, say, wake } = await setup();
  for (let n = 0; n < 5; n++) await say(hermes.credential, "@claude");
  unwrap(await workspace.pause(naoki, { roomId }));
  // 使い切って5分後に停止し、そのまま10時間経ったことにする。
  const now = Date.now();
  await sql("UPDATE room_members SET wake_updated_at = ? WHERE participant_id = ?", now - 10 * HOUR - 300_000, hermes.id);
  await sql("UPDATE rooms SET paused_at = ? WHERE id = ?", now - 10 * HOUR, roomId);

  unwrap(await workspace.resume(naoki, { roomId }));

  expectNear((await wake()).wake_updated_at, now - 300_000);
  expect(await say(hermes.credential, "@claude")).toMatchObject({ suppressed: ["claude"] });
});

test.each([
  ["ルームが先に止まり、先に解ける", 4, 3, "room"],
  ["ルームが先に止まり、後に解ける", 4, 3, "all"],
  ["非常停止が先で、先に解ける", 3, 4, "all"],
  ["非常停止が先で、後に解ける", 3, 4, "room"],
] as const)("停止が重なっても、二重に数えない: %s", async (_name, roomHours, allHours, first) => {
  const { workspace, sql, roomId, hermes, say, wake } = await setup();
  await say(hermes.credential, "@claude");
  unwrap(await workspace.pause(naoki, { roomId }));
  unwrap(await workspace.pause(naoki, { roomId: null }));
  const now = Date.now();
  await sql("UPDATE room_members SET wake_updated_at = ? WHERE participant_id = ?", now - 5 * HOUR, hermes.id);
  await sql("UPDATE rooms SET paused_at = ? WHERE id = ?", now - roomHours * HOUR, roomId);
  await sql("UPDATE settings SET value = ? WHERE key = 'paused_at'", String(now - allHours * HOUR));

  for (const target of first === "room" ? [roomId, null] : [null, roomId]) unwrap(await workspace.resume(naoki, { roomId: target }));

  // 止まっていたのは合わせて4時間。使ってから止まるまでの1時間だけが、回復に数えられる。
  expectNear((await wake()).wake_updated_at, now - HOUR);
});

test("フレームで停止、再開、回復する。roomId を書き忘れても非常停止にはならない", async () => {
  const { connect, roomId, hermes } = await setup();
  const socket = await connect(hermes.credential);

  socket.send({ type: "pause", id: 1 });
  expect(await socket.next()).toEqual({ type: "result", id: 1, result: { ok: false, error: "invalid" } });
  socket.send({ type: "pause", id: 2, roomId });
  expect(await socket.next()).toEqual({ type: "result", id: 2, result: { ok: true } });
  socket.send({ type: "resume", id: 3, roomId });
  expect(await socket.next()).toEqual({ type: "result", id: 3, result: forbidden });

  const admin = await connect(naoki);
  for (const [id, type] of [[4, "resume"], [5, "refill"]] as const) {
    admin.send({ type, id, roomId });
    expect(await admin.next()).toMatchObject({ type: "message", message: { author: { handle: "system" } } });
    expect(await admin.next()).toEqual({ type: "result", id, result: { ok: true } });
  }
});
