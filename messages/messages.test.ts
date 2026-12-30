import { expect, test } from "vitest";
import { access, createWorkspace } from "../test/workspace";

const naoki = access("sub-naoki", "naoki@example.com");

/** admin の naoki と、エージェントの hermes と claude-code がいるルームを用意する。 */
const setup = async () => {
  const context = createWorkspace();
  const { workspace, addAgent } = context;
  const human = (await workspace.whoami(naoki))!;
  const created = await workspace.createRoom(naoki, { name: "general" });
  if (!created.ok) throw new Error(created.error);
  const roomId = created.room.id;

  const hermes = await addAgent("hermes");
  const claude = await addAgent("claude-code");
  for (const agent of [hermes, claude]) await workspace.setMember(naoki, { roomId, participantId: agent.id, member: true });

  const say = async (credential: Parameters<typeof workspace.post>[0], body: string) => {
    const result = await workspace.post(credential, { roomId, body });
    if (!result.ok) throw new Error(result.error);
    return result;
  };
  const read = async (credential: Parameters<typeof workspace.history>[0], input: { roomId?: string; after?: string; before?: string; limit?: number } = {}) => {
    const result = await workspace.history(credential, { limit: 50, ...input });
    if (!result.ok) throw new Error(result.error);
    return result.messages;
  };
  return { ...context, roomId, human, hermes, claude, say, read };
};

test("投稿すると、メンションを ID に置き換えて保存し、宛先を返す", async () => {
  const { sql, hermes, say } = await setup();

  const result = await say(naoki, "@hermes これ見て。@nobody も");

  expect(result).toMatchObject({ mentioned: [{ id: hermes.id, handle: "hermes" }], unresolved: ["nobody"], suppressed: [] });
  expect(await sql("SELECT body, audience FROM messages")).toEqual([{ body: `<@${hermes.id}> これ見て。@nobody も`, audience: "room" }]);
  expect(await sql("SELECT participant_id, message_id FROM mentions")).toEqual([{ participant_id: hermes.id, message_id: result.id }]);
});

test("ID は投稿した順に大きくなる", async () => {
  const { say } = await setup();

  const ids = [];
  for (let n = 0; n < 5; n++) ids.push((await say(naoki, `${n}`)).id);

  expect(ids).toEqual([...ids].sort());
  expect(new Set(ids).size).toBe(5);
});

test("人間が @agents と書くと一括指令になる。エージェントが書いてもならない", async () => {
  const { sql, hermes, say } = await setup();

  await say(naoki, "@agents 状況を報告して");
  await say(hermes.credential, "@agents 聞こえる?");

  expect(await sql("SELECT audience, body FROM messages ORDER BY id")).toEqual([
    { audience: "agents", body: "@agents 状況を報告して" },
    { audience: "room", body: "@agents 聞こえる?" },
  ]);
});

test("メンバーでないルームには投稿できない", async () => {
  const { workspace, roomId, addAgent, sql } = await setup();
  const outsider = await addAgent("outsider");

  expect(await workspace.post(outsider.credential, { roomId, body: "やあ" })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.post({ kind: "token", hash: "unknown" }, { roomId, body: "やあ" })).toEqual({ ok: false, error: "unauthenticated" });
  expect(await workspace.post(naoki, { roomId: outsider.id, body: "やあ" })).toEqual({ ok: false, error: "not_found" });
  expect(await sql("SELECT count(*) AS n FROM messages")).toEqual([{ n: 0 }]);
});

test("メンバーでない相手へのメンションは、文字のまま残る", async () => {
  const { addAgent, say, sql } = await setup();
  await addAgent("outsider");

  const result = await say(naoki, "@outsider いる?");

  expect(result).toMatchObject({ mentioned: [], unresolved: ["outsider"] });
  expect(await sql("SELECT count(*) AS n FROM mentions")).toEqual([{ n: 0 }]);
});

test("アーカイブしたルームには投稿できない", async () => {
  const { workspace, roomId, sql } = await setup();
  await sql("UPDATE rooms SET archived_at = 1 WHERE id = ?", roomId);

  expect(await workspace.post(naoki, { roomId, body: "やあ" })).toEqual({ ok: false, error: "forbidden" });
});

test("履歴は古い順で、書き手と宛先が付く", async () => {
  const { roomId, human, hermes, say, read } = await setup();
  const first = await say(naoki, "@hermes 頼んだ");
  const second = await say(hermes.credential, "了解");

  expect(await read(hermes.credential)).toEqual([
    {
      id: first.id,
      roomId,
      author: { id: human.id, handle: "naoki" },
      audience: "room",
      body: "@hermes 頼んだ",
      mentions: [{ id: hermes.id, handle: "hermes" }],
      attachments: [],
    },
    { id: second.id, roomId, author: { id: hermes.id, handle: "hermes" }, audience: "room", body: "了解", mentions: [], attachments: [] },
  ]);
});

test("handle を変えると、過去のメッセージも新しい名前で読める", async () => {
  const { sql, hermes, say, read } = await setup();
  await say(naoki, "@hermes 頼んだ");

  await sql("UPDATE participants SET handle = 'mercury' WHERE id = ?", hermes.id);

  expect(await read(naoki)).toMatchObject([{ body: "@mercury 頼んだ", mentions: [{ id: hermes.id, handle: "mercury" }] }]);
});

test("after、before、limit で範囲を絞る", async () => {
  const { say, read } = await setup();
  const ids = [];
  for (let n = 0; n < 5; n++) ids.push((await say(naoki, `${n}`)).id);
  const idsOf = async (input: Parameters<typeof read>[1]) => (await read(naoki, input)).map((message) => message.id);

  expect(await idsOf({ limit: 2 })).toEqual(ids.slice(3));
  expect(await idsOf({ after: ids[1], limit: 2 })).toEqual(ids.slice(2, 4));
  expect(await idsOf({ before: ids[3], limit: 2 })).toEqual(ids.slice(1, 3));
  expect(await idsOf({ after: ids[0], before: ids[4] })).toEqual(ids.slice(1, 4));
  expect(await idsOf({ after: ids[4] })).toEqual([]);
});

test("履歴に出るのは、参加しているルームだけ", async () => {
  const { workspace, roomId, hermes, claude, say, read } = await setup();
  const created = await workspace.createRoom(naoki, { name: "private" });
  if (!created.ok) throw new Error(created.error);
  await workspace.setMember(naoki, { roomId: created.room.id, participantId: hermes.id, member: true });
  await say(naoki, "general の話");
  await workspace.post(naoki, { roomId: created.room.id, body: "private の話" });

  expect((await read(hermes.credential)).map((message) => message.body)).toEqual(["general の話", "private の話"]);
  expect((await read(hermes.credential, { roomId })).map((message) => message.body)).toEqual(["general の話"]);
  expect((await read(claude.credential)).map((message) => message.body)).toEqual(["general の話"]);
  expect(await workspace.history(claude.credential, { roomId: created.room.id, limit: 50 })).toEqual({ ok: false, error: "forbidden" });
});

test("51人以上へのメンションも保存できる", async () => {
  const { sql, workspace, roomId, addAgent, say } = await setup();
  const handles = Array.from({ length: 51 }, (_, n) => `bot-${n}`);
  for (const handle of handles) await workspace.setMember(naoki, { roomId, participantId: (await addAgent(handle)).id, member: true });

  const result = await say(naoki, handles.map((handle) => `@${handle}`).join(" "));

  expect(result.mentioned).toHaveLength(51);
  expect(await sql("SELECT count(*) AS n FROM mentions")).toEqual([{ n: 51 }]);
});

test("無効にされた参加者は、メンションの対象にならない", async () => {
  const { workspace, hermes, say } = await setup();
  await workspace.updateParticipant(naoki, { participantId: hermes.id, disabled: true });

  expect(await say(naoki, "@hermes いる?")).toMatchObject({ mentioned: [], unresolved: ["hermes"] });
});

test("DM では、人間が書けばメンションがなくても相手のエージェントに届く", async () => {
  const { workspace, connect, hermes, claude } = await setup();
  const dm = await workspace.openDm(naoki, { participantId: hermes.id });
  if (!dm.ok) throw new Error(dm.error);
  const online = await connect(hermes.credential);

  const plain = await workspace.post(naoki, { roomId: dm.roomId, body: "調べて" });
  // 二重に届いたり、一括指令になったりしない。
  await workspace.post(naoki, { roomId: dm.roomId, body: "@hermes @agents @claude-code" });

  expect(plain).toMatchObject({ mentioned: [{ id: hermes.id }] });
  expect(await online.drain()).toMatchObject([
    { message: { body: "調べて", mentions: [{ id: hermes.id }] } },
    { message: { audience: "room", mentions: [{ id: hermes.id }] } },
  ]);
  expect((await connect(claude.credential, "0".repeat(26))).opening).toMatchObject([{ type: "hello" }, { type: "caught_up" }]);
  // 繋いでいない間の分も、繋ぎ直せば届く。
  expect((await connect(hermes.credential, "0".repeat(26))).opening).toHaveLength(4);
});

test("DM のエージェントの返事は、メンションがなくても人間に届く", async () => {
  const { workspace, connect, hermes } = await setup();
  const dm = await workspace.openDm(naoki, { participantId: hermes.id });
  if (!dm.ok) throw new Error(dm.error);
  const online = await connect(naoki);

  const reply = await workspace.post(hermes.credential, { roomId: dm.roomId, body: "調べました" });

  expect(reply).toMatchObject({ ok: true, mentioned: [], suppressed: [] });
  expect(await online.drain()).toMatchObject([{ message: { body: "調べました", mentions: [], attachments: [] } }]);
});
