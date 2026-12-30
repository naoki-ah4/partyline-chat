import { expect, test } from "vitest";
import { access, createWorkspace, unwrap } from "../test/workspace";

const naoki = access("sub-naoki", "naoki@example.com");
const guest = access("sub-guest", "guest@example.com");
const forbidden = { ok: false, error: "forbidden" };

/** general に naoki(admin)、guest、hermes がいる。 */
const setup = async () => {
  const context = createWorkspace();
  const { workspace, addAgent } = context;
  await workspace.whoami(naoki);
  const guestId = (await workspace.whoami(guest))!.id;
  const hermes = await addAgent("hermes");
  const roomId = unwrap(await workspace.createRoom(naoki, { name: "general" })).room.id;
  for (const participantId of [guestId, hermes.id]) unwrap(await workspace.setMember(naoki, { roomId, participantId, member: true }));
  const say = async (credential: Parameters<typeof workspace.post>[0], body: string) => unwrap(await workspace.post(credential, { roomId, body })).id;
  const bodies = async () => unwrap(await workspace.history(naoki, { roomId, limit: 50 })).messages.map(({ body }) => body);
  return { ...context, roomId, hermes, say, bodies };
};

test("取り消すと、本文とメンションが消え、履歴にも出ない。全員に知らせる", async () => {
  const { workspace, sql, connect, roomId, hermes, say, bodies } = await setup();
  await say(naoki, "前");
  const id = await say(naoki, "@hermes 書きか");
  const connections = [await connect(guest), await connect(hermes.credential)];

  expect(await workspace.retract(naoki, { messageId: id })).toEqual({ ok: true });

  expect(await bodies()).toEqual(["前"]);
  expect(await sql("SELECT body FROM messages WHERE id = ?", id)).toEqual([{ body: "" }]);
  expect(await sql("SELECT * FROM mentions WHERE message_id = ?", id)).toEqual([]);
  for (const connection of connections) expect(await connection.next()).toEqual({ type: "retracted", messages: [{ id, roomId }] });
});

test("切れていた相手には届かず、繋いだときに取り消しを知らせる", async () => {
  const { workspace, connect, roomId, hermes, say } = await setup();
  const before = await say(naoki, "前");
  const direct = await say(naoki, "@hermes 書きか");
  const broadcast = await say(naoki, "@agents 書きか");
  for (const messageId of [direct, broadcast]) unwrap(await workspace.retract(naoki, { messageId }));

  for (const credential of [hermes.credential, guest]) {
    const { opening } = await connect(credential, before);
    expect(opening.map(({ type }) => type)).toEqual(["hello", "retracted", "caught_up"]);
    expect(opening[1].messages).toEqual(expect.arrayContaining([{ id: direct, roomId }, { id: broadcast, roomId }]));
  }
});

test("未読の件数から外れる。既読位置だったものを取り消しても、位置は保たれる", async () => {
  const { workspace, roomId, say } = await setup();
  const first = await say(naoki, "1");
  const second = await say(naoki, "2");
  const reading = async () => unwrap(await workspace.listRooms(guest)).rooms[0]!.reading;
  unwrap(await workspace.markRead(guest, { roomId, messageId: first }));

  unwrap(await workspace.retract(naoki, { messageId: first }));
  expect(await reading()).toMatchObject({ readUpTo: first, unread: 1 });
  unwrap(await workspace.retract(naoki, { messageId: second }));
  expect(await reading()).toMatchObject({ readUpTo: first, unread: 0 });
});

test("取り消せるのは、人間が自分で書いたものだけ。admin でも他人のものは取り消せない", async () => {
  const { workspace, roomId, hermes, say, bodies } = await setup();
  const own = await say(guest, "guest");
  const agent = await say(hermes.credential, "hermes");

  expect(await workspace.retract(naoki, { messageId: own })).toEqual(forbidden);
  expect(await workspace.retract(naoki, { messageId: agent })).toEqual(forbidden);
  expect(await workspace.retract(hermes.credential, { messageId: agent })).toEqual(forbidden);
  expect(await workspace.retract(access("sub-other", "other@example.com"), { messageId: own })).toEqual({ ok: false, error: "not_found" });

  unwrap(await workspace.updateRoom(naoki, { roomId, archived: true }));
  expect(await workspace.retract(guest, { messageId: own })).toEqual(forbidden);
  expect((await bodies()).slice(0, 2)).toEqual(["guest", "hermes"]);
});

test("もう一度取り消しても成功する。WebSocket からも取り消せる", async () => {
  const { connect, say } = await setup();
  const messageId = await say(naoki, "a");
  const connection = await connect(naoki);

  for (const id of [1, 2]) {
    connection.send({ type: "retract", id, messageId });
    expect((await connection.next()).type).toBe("retracted");
    expect(await connection.next()).toEqual({ type: "result", id, result: { ok: true } });
  }
});
