import { expect, test } from "vitest";
import { hashToken } from "./auth/token";
import { access, createWorkspace, unwrap } from "./test/workspace";

const naoki = access("sub-naoki", "naoki@example.com");
const guest = access("sub-guest", "guest@example.com");

/** naoki(admin)、hermes、claude-code が general にいる。guest はどのルームにもいない。 */
const setup = async () => {
  const context = createWorkspace();
  const { workspace, addAgent } = context;
  const human = (await workspace.whoami(naoki))!;
  await workspace.whoami(guest);
  const roomId = unwrap(await workspace.createRoom(naoki, { name: "general" })).room.id;
  const hermes = await addAgent("hermes");
  const claude = await addAgent("claude-code");
  for (const agent of [hermes, claude]) await workspace.setMember(naoki, { roomId, participantId: agent.id, member: true });
  const say = async (credential: Parameters<typeof workspace.post>[0], body: string) => unwrap(await workspace.post(credential, { roomId, body })).id;
  return { ...context, roomId, human, hermes, claude, say };
};

test("繋ぐと、自分が誰かが最初に届く", async () => {
  const { connect, human, hermes } = await setup();

  expect(await (await connect(naoki)).next()).toEqual({ type: "hello", participant: { id: human.id, kind: "human", handle: "naoki" } });
  expect(await (await connect(hermes.credential)).next()).toMatchObject({ type: "hello", participant: { kind: "agent", handle: "hermes" } });
});

test("認証できなければ繋がらない", async () => {
  const { connect } = await setup();

  await expect(connect({ kind: "token", hash: "unknown" })).rejects.toThrow("401");
});

test("人間には、ルームのすべてのメッセージが届く", async () => {
  const { connect, hermes, say } = await setup();
  const socket = await connect(naoki);
  await socket.next();

  const id = await say(hermes.credential, "独り言");

  expect(await socket.next()).toMatchObject({ type: "message", message: { id, body: "独り言", author: { handle: "hermes" } } });
});

test("エージェントには、自分へのメンションと一括指令だけが届く", async () => {
  const { connect, hermes, claude, say } = await setup();
  const toHermes = await connect(hermes.credential);
  const toClaude = await connect(claude.credential);
  await toHermes.next();
  await toClaude.next();

  await say(naoki, "誰宛てでもない話");
  const mention = await say(naoki, "@hermes これ見て");
  const broadcast = await say(naoki, "@agents 状況を報告して");
  await say(hermes.credential, "@hermes 自分宛てのメモ");

  expect((await toHermes.drain()).map((frame: any) => frame.message.id)).toEqual([mention, broadcast]);
  expect((await toClaude.drain()).map((frame: any) => frame.message.id)).toEqual([broadcast]);
});

test("ルームのメンバーでなければ届かない", async () => {
  const { connect, say } = await setup();
  const socket = await connect(guest);
  await socket.next();

  await say(naoki, "@agents 状況を報告して");

  expect(await socket.drain()).toEqual([]);
});

test("同じ参加者が複数繋いでいれば、すべてに届く", async () => {
  const { connect, say } = await setup();
  const first = await connect(naoki);
  const second = await connect(naoki);
  await first.next();
  await second.next();

  const id = await say(naoki, "やあ");

  expect(await first.next()).toMatchObject({ message: { id } });
  expect(await second.next()).toMatchObject({ message: { id } });
});

test("フレームで投稿し、履歴を取る", async () => {
  const { connect, roomId, hermes } = await setup();
  const socket = await connect(hermes.credential);
  await socket.next();

  socket.send({ type: "post", id: 1, roomId, body: "@naoki 終わったよ" });
  const posted = await socket.next();
  socket.send({ type: "history", id: "h", roomId });
  const listed = await socket.next();

  expect(posted).toMatchObject({ type: "result", id: 1, result: { ok: true, mentioned: [{ handle: "naoki" }] } });
  expect(listed).toMatchObject({ type: "result", id: "h", result: { ok: true, messages: [{ id: posted.result.id, body: "@naoki 終わったよ" }] } });
});

test("読めないフレームには invalid を返し、接続は保つ", async () => {
  const { connect, roomId } = await setup();
  const socket = await connect(naoki);
  await socket.next();

  socket.send("{壊れた JSON");
  expect(await socket.next()).toEqual({ type: "result", id: null, result: { ok: false, error: "invalid" } });
  socket.send({ type: "post", id: 7, roomId, body: "" });
  expect(await socket.next()).toEqual({ type: "result", id: 7, result: { ok: false, error: "invalid" } });
  socket.send({ type: "post", id: 8, roomId, body: "まだ繋がってる" });
  expect(await socket.next()).toMatchObject({ type: "message" });
});

test("after を付けて繋ぐと、届くはずだった分が先に届く", async () => {
  const { connect, hermes, say } = await setup();
  const seen = await say(naoki, "@hermes 1つ目");
  await say(naoki, "関係ない話");
  const missed = await say(naoki, "@hermes 2つ目");

  const toHermes = await connect(hermes.credential, seen);
  const toHuman = await connect(naoki, seen);

  expect((await toHermes.drain()).map((frame: any) => frame.message?.id ?? frame.type)).toEqual(["hello", missed]);
  expect((await toHuman.drain()).map((frame: any) => frame.message?.body ?? frame.type)).toEqual(["hello", "関係ない話", "@hermes 2つ目"]);
});

test("トークンを失効させると、そのトークンの接続が切れる", async () => {
  const { workspace, connect, hermes, claude } = await setup();
  const issued = unwrap(await workspace.issueToken(naoki, { participantId: hermes.id }));
  const revoked = await connect({ kind: "token", hash: await hashToken(issued.token) });
  const kept = await connect(hermes.credential);
  const other = await connect(claude.credential);
  for (const socket of [revoked, kept, other]) await socket.next();

  await workspace.revokeToken(naoki, { tokenId: issued.id });

  expect(await revoked.next()).toEqual({ type: "close", code: 4401 });
  expect(await kept.drain()).toEqual([]);
  expect(await other.drain()).toEqual([]);
});

test("無効にされた参加者の接続は切れる", async () => {
  const { workspace, connect, hermes } = await setup();
  const socket = await connect(hermes.credential);
  await socket.next();

  await workspace.updateParticipant(naoki, { participantId: hermes.id, disabled: true });

  expect(await socket.next()).toEqual({ type: "close", code: 4401 });
});
