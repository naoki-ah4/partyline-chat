import { expect, test } from "vitest";
import { access, createWorkspace, unwrap } from "../test/workspace";

const admin = access("sub-admin", "admin@example.com");
const guest = access("sub-guest", "guest@example.com");

const setup = async () => {
  const context = createWorkspace();
  const { workspace, addAgent } = context;
  await workspace.whoami(admin);
  const guestId = (await workspace.whoami(guest))!.id;
  const roomId = unwrap(await workspace.createRoom(admin, { name: "general" })).room.id;
  const hermes = await addAgent("hermes");
  await workspace.setMember(admin, { roomId, participantId: hermes.id, member: true });
  const say = async (credential: Parameters<typeof workspace.post>[0], body = "x") => unwrap(await workspace.post(credential, { roomId, body })).id;
  const reading = async (credential: Parameters<typeof workspace.post>[0]) => unwrap(await workspace.listRooms(credential)).rooms.find(({ id }) => id === roomId)?.reading;
  return { ...context, roomId, guestId, hermes, say, reading };
};

test("未読には、自分の発言と停止の記録を数えない", async () => {
  const { workspace, roomId, hermes, say, reading } = await setup();
  await say(admin);
  const first = await say(hermes.credential);
  const second = await say(hermes.credential);
  await workspace.pause(admin, { roomId });

  expect(await reading(admin)).toMatchObject({ readUpTo: null, unread: 2 });
  expect(await workspace.markRead(admin, { roomId, messageId: first })).toEqual({ ok: true });
  expect(await reading(admin)).toMatchObject({ readUpTo: first, unread: 1 });
  await workspace.markRead(admin, { roomId, messageId: second });
  await workspace.markRead(admin, { roomId, messageId: first });
  expect(await reading(admin)).toMatchObject({ readUpTo: second, unread: 0 });
});

test("後から参加した人には、参加する前の分を未読にしない", async () => {
  const { workspace, roomId, guestId, hermes, say, reading } = await setup();
  await say(hermes.credential);
  await workspace.setMember(admin, { roomId, participantId: guestId, member: true });
  expect(await reading(guest)).toMatchObject({ unread: 0 });
  await say(hermes.credential);
  expect(await reading(guest)).toMatchObject({ unread: 1 });
});

test("参加していないルームや、別のルームのメッセージでは進められない", async () => {
  const { workspace, roomId, say } = await setup();
  const messageId = await say(admin);
  const other = unwrap(await workspace.createRoom(admin, { name: "other" })).room.id;
  expect(await workspace.markRead(guest, { roomId, messageId })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.markRead(admin, { roomId: other, messageId })).toEqual({ ok: false, error: "not_found" });
});

test("読むと、同じ人のほかの接続にも届く。他の人には届かない", async () => {
  const { connect, roomId, hermes, say } = await setup();
  const messageId = await say(hermes.credential);
  const phone = await connect(admin);
  const laptop = await connect(admin);
  const agent = await connect(hermes.credential);

  phone.send({ type: "read", id: 1, roomId, messageId });

  expect(await laptop.next()).toEqual({ type: "read", roomId, reading: { readUpTo: messageId, unread: 0, asOf: messageId } });
  expect(await agent.drain()).toEqual([]);
});
