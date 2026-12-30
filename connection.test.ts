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

test("繋ぐと、自分が誰かと、次に繋ぐときのカーソルが届く", async () => {
  const { connect, human, hermes, say } = await setup();

  expect((await connect(naoki)).opening).toEqual([
    { type: "hello", participant: { id: human.id, kind: "human", handle: "naoki" } },
    { type: "caught_up", cursor: "0".repeat(26), more: false },
  ]);
  const latest = await say(naoki, "誰宛てでもない話");
  expect((await connect(hermes.credential)).opening).toMatchObject([
    { type: "hello", participant: { kind: "agent", handle: "hermes" } },
    { type: "caught_up", cursor: latest, more: false },
  ]);
});

test("認証できなければ繋がらない", async () => {
  const { connect } = await setup();

  await expect(connect({ kind: "token", hash: "unknown" })).rejects.toThrow("401");
});

test("人間には、ルームのすべてのメッセージが届く", async () => {
  const { connect, hermes, say } = await setup();
  const socket = await connect(naoki);

  const id = await say(hermes.credential, "独り言");

  expect(await socket.next()).toMatchObject({ type: "message", message: { id, body: "独り言", author: { handle: "hermes" } } });
});

test("エージェントには、自分へのメンションと一括指令だけが届く", async () => {
  const { connect, human, hermes, claude, say } = await setup();
  const toHermes = await connect(hermes.credential);
  const toClaude = await connect(claude.credential);

  await say(naoki, `@${human.handle} 人間宛ての話`);
  const mention = await say(naoki, "@hermes これ見て");
  const broadcast = await say(naoki, "@agents 状況を報告して");
  await say(hermes.credential, "@hermes 自分宛てのメモ");

  expect((await toHermes.drain()).map((frame: any) => frame.message.id)).toEqual([mention, broadcast]);
  expect((await toClaude.drain()).map((frame: any) => frame.message.id)).toEqual([broadcast]);
});

test("ルームのメンバーでなければ届かない", async () => {
  const { connect, say } = await setup();
  const socket = await connect(guest);

  await say(naoki, "@agents 状況を報告して");

  expect(await socket.drain()).toEqual([]);
});

test("同じ参加者が複数繋いでいれば、すべてに届く", async () => {
  const { connect, say } = await setup();
  const first = await connect(naoki);
  const second = await connect(naoki);

  const id = await say(naoki, "やあ");

  expect(await first.next()).toMatchObject({ message: { id } });
  expect(await second.next()).toMatchObject({ message: { id } });
});

test("フレームで投稿し、履歴を取る", async () => {
  const { connect, roomId, hermes } = await setup();
  const socket = await connect(hermes.credential);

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

  socket.send("{壊れた JSON");
  expect(await socket.next()).toEqual({ type: "result", id: null, result: { ok: false, error: "invalid" } });
  socket.send({ type: "post", id: 7, roomId, body: "" });
  expect(await socket.next()).toEqual({ type: "result", id: 7, result: { ok: false, error: "invalid" } });
  socket.send({ type: "post", id: 8, roomId, body: "まだ繋がってる" });
  expect(await socket.next()).toMatchObject({ type: "message" });
});

/** 追いつきで届いたメッセージの ID。 */
const caughtUp = (socket: { opening: any[] }) => socket.opening.filter((frame) => frame.type === "message").map((frame) => frame.message.id);

test("after を付けて繋ぐと、届くはずだった分だけが先に届く", async () => {
  const { workspace, connect, human, hermes, say } = await setup();
  const seen = await say(naoki, "@hermes 1つ目");
  const talk = await say(naoki, `@${human.handle} 人間宛ての話`);
  const mention = await say(naoki, "@hermes 2つ目");
  const broadcast = await say(naoki, "@agents 全員に");
  const own = await say(hermes.credential, "@hermes 自分宛てのメモ");
  // 読み手がいないルームの話は、宛先に関係なく届かない。
  const other = unwrap(await workspace.createRoom(naoki, { name: "other" })).room.id;
  const hidden = unwrap(await workspace.post(naoki, { roomId: other, body: "@agents 秘密の話" })).id;
  await workspace.setMember(naoki, { roomId: other, participantId: human.id, member: false });

  const toHermes = await connect(hermes.credential, seen);
  const toHuman = await connect(naoki, seen);

  expect(caughtUp(toHermes)).toEqual([mention, broadcast]);
  expect(caughtUp(toHuman)).toEqual([talk, mention, broadcast, own]);
  expect(toHermes.opening.at(-1)).toEqual({ type: "caught_up", cursor: hidden, more: false });
});

test("ルームに入る前の一括指令では、追いつきでも起こされない", async () => {
  const { workspace, connect, roomId, addAgent, say } = await setup();
  const seen = await say(naoki, "最初");
  await say(naoki, "@agents 昔の指令");
  const muse = await addAgent("muse");
  await workspace.setMember(naoki, { roomId, participantId: muse.id, member: true });
  const fresh = await say(naoki, "@agents 新しい指令");

  expect(caughtUp(await connect(muse.credential, seen))).toEqual([fresh]);

  // いない間の分は、入り直しても届かない。履歴としては読める。
  await workspace.setMember(naoki, { roomId, participantId: muse.id, member: false });
  await say(naoki, "@agents いない間の指令");
  await workspace.setMember(naoki, { roomId, participantId: muse.id, member: true });
  expect(caughtUp(await connect(muse.credential, fresh))).toEqual([]);
  expect(unwrap(await workspace.history(muse.credential, { roomId, limit: 50 })).messages).toHaveLength(4);
});

test("無効にされていた間の一括指令では、戻したあとも起こされない", async () => {
  const { workspace, connect, hermes, say } = await setup();
  const seen = await say(naoki, "@hermes 最初");
  unwrap(await workspace.updateParticipant(naoki, { participantId: hermes.id, disabled: true }));
  await say(naoki, "@agents 無効の間の指令");
  unwrap(await workspace.updateParticipant(naoki, { participantId: hermes.id, disabled: false }));
  const fresh = await say(naoki, "@agents 新しい指令");

  expect(caughtUp(await connect(hermes.credential, seen))).toEqual([fresh]);
});

test("溜まった分が多ければ200件で区切り、cursor で続きを取れる", async () => {
  const { connect, workspace, hermes, say } = await setup();
  const ids: string[] = [];
  for (let n = 0; n < 251; n++) ids.push(await say(naoki, `@hermes ${n}`));

  const first = await connect(hermes.credential, ids[0]);
  expect(caughtUp(first)).toEqual(ids.slice(1, 201));
  expect(first.opening.at(-1)).toEqual({ type: "caught_up", cursor: ids[200], more: true });

  const second = await connect(hermes.credential, ids[200]);
  expect(caughtUp(second)).toEqual(ids.slice(201));
  expect(second.opening.at(-1)).toEqual({ type: "caught_up", cursor: ids[250], more: false });

  expect(unwrap(await workspace.history(naoki, { limit: 200 })).messages.map((message) => message.id)).toEqual(ids.slice(51));
});

test("処理の途中で例外が起きても、返事が返り、接続は保たれる", async () => {
  const { sql, connect, roomId } = await setup();
  const socket = await connect(naoki);
  await sql("ALTER TABLE messages RENAME TO broken");

  socket.send({ type: "history", id: 1, roomId });
  expect(await socket.next()).toEqual({ type: "result", id: 1, result: { ok: false, error: "internal" } });

  await sql("ALTER TABLE broken RENAME TO messages");
  socket.send({ type: "history", id: 2, roomId });
  expect(await socket.next()).toMatchObject({ type: "result", id: 2, result: { ok: true } });
});

test("トークンを失効させると、そのトークンの接続が切れる", async () => {
  const { workspace, connect, hermes, claude } = await setup();
  const issued = unwrap(await workspace.issueToken(naoki, { participantId: hermes.id }));
  const revoked = await connect({ kind: "token", hash: await hashToken(issued.token) });
  const kept = await connect(hermes.credential);
  const other = await connect(claude.credential);

  await workspace.revokeToken(naoki, { tokenId: issued.id });

  expect(await revoked.next()).toEqual({ type: "close", code: 4401 });
  expect(await kept.drain()).toEqual([]);
  expect(await other.drain()).toEqual([]);
});

test("無効にされた参加者の接続は切れる", async () => {
  const { workspace, connect, hermes } = await setup();
  const socket = await connect(hermes.credential);

  await workspace.updateParticipant(naoki, { participantId: hermes.id, disabled: true });

  expect(await socket.next()).toEqual({ type: "close", code: 4401 });
});

test("繋いだあとに認証できなくなっていれば、フレームを受けたときに切る", async () => {
  const { sql, connect, roomId, hermes } = await setup();
  const socket = await connect(hermes.credential);
  await sql("UPDATE participants SET disabled_at = 1 WHERE id = ?", hermes.id);

  socket.send({ type: "post", id: 1, roomId, body: "まだ書ける?" });

  expect(await socket.next()).toEqual({ type: "close", code: 4401 });
  expect(await sql("SELECT count(*) AS n FROM messages")).toEqual([{ n: 0 }]);
});

test("作業中かどうかは、ルームの人間に届く。後から繋いでも分かり、エージェントの接続が切れると消える", async () => {
  const { connect, workspace, roomId, hermes, claude } = await setup();
  const before = await connect(naoki);
  const outsider = await connect(guest);
  const other = await connect(claude.credential);
  const agent = await connect(hermes.credential);
  const elsewhere = unwrap(await workspace.createRoom(naoki, { name: "hermes がいない" })).room.id;

  agent.send({ type: "working", id: 1, roomIds: [roomId, elsewhere] });

  const working = { type: "working", roomId, participantIds: [hermes.id] };
  expect(await before.next()).toEqual(working);
  expect((await connect(naoki)).opening).toContainEqual(working);
  agent.ws.close();
  expect(await before.next()).toEqual({ ...working, participantIds: [] });
  expect([await outsider.drain(), await other.drain()]).toEqual([[], []]);
});

test("作業中と言ったまま残っている古い接続より、新しい接続を信じる。人間は使えない", async () => {
  const { connect, roomId, hermes } = await setup();
  const viewer = await connect(naoki);
  const stale = await connect(hermes.credential);
  stale.send({ type: "working", id: 1, roomIds: [roomId] });
  expect(await viewer.next()).toMatchObject({ participantIds: [hermes.id] });

  const fresh = await connect(hermes.credential);
  fresh.send({ type: "working", id: 1, roomIds: [] });
  expect(await viewer.next()).toMatchObject({ type: "working", participantIds: [] });

  viewer.send({ type: "working", id: 2, roomIds: [roomId] });
  expect(await viewer.next()).toEqual({ type: "result", id: 2, result: { ok: false, error: "forbidden" } });
});
