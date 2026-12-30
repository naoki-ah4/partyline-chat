import { runInDurableObject } from "cloudflare:test";
import { ulid } from "ulid";
import { expect, test } from "vitest";
import { access, createWorkspace, unwrap } from "../test/workspace";
import { pickResponder } from "./handoff";

const naoki = access("sub-naoki", "naoki@example.com");

/** admin の naoki と、エージェントの hermes と claude-code がいるルームを用意する。 */
const setup = async () => {
  const context = createWorkspace();
  const { workspace, addAgent } = context;
  const human = (await workspace.whoami(naoki))!;
  const roomId = unwrap(await workspace.createRoom(naoki, { name: "general" })).room.id;
  const hermes = await addAgent("hermes");
  const claude = await addAgent("claude-code");
  for (const agent of [hermes, claude]) await workspace.setMember(naoki, { roomId, participantId: agent.id, member: true });

  const say = async (credential: Parameters<typeof workspace.post>[0], body: string) => unwrap(await workspace.post(credential, { roomId, body }));
  const reached = async (body: string) => (await say(naoki, body)).mentioned.map(({ id }) => id);
  /** 投稿の時刻をさかのぼった、エージェントのメッセージを DB に直接入れる。 */
  const backdated = (authorId: string, ageMs: number) =>
    context.sql("INSERT INTO messages (id, room_id, author_id, body) VALUES (?, ?, ?, '昔の返事')", ulid(Date.now() - ageMs), roomId, authorId);
  /** その場の Workspace の DB で、届け先を選ぶ。 */
  const pick = (agentIds: string[], random: number) =>
    runInDurableObject(workspace, (instance) => pickResponder((instance as unknown as { db: Parameters<typeof pickResponder>[0] }).db, roomId, agentIds, Date.now(), () => random));
  return { ...context, roomId, human, hermes, claude, say, reached, backdated, pick };
};

test("@ のない人間の投稿は、エージェントの誰か1人に届く", async () => {
  const { hermes, claude, reached, sql } = await setup();

  const ids = await reached("誰か答えて");

  expect(ids).toHaveLength(1);
  expect([hermes.id, claude.id]).toContain(ids[0]);
  expect(await sql("SELECT count(*) AS n FROM mentions")).toEqual([{ n: 1 }]);
});

test("最後に返事したエージェントに届き続ける", async () => {
  const { claude, say, reached } = await setup();
  await say(naoki, "@claude-code 最初の質問");
  await say(claude.credential, "答え");

  for (let n = 0; n < 5; n++) expect(await reached(`続き ${n}`)).toEqual([claude.id]);
});

test("メンションすると、その相手が次からの届け先になる", async () => {
  const { hermes, claude, say, reached } = await setup();
  await say(claude.credential, "答え");
  expect(await reached("続き")).toEqual([claude.id]);

  expect(await reached("@hermes そっちはどう思う?")).toEqual([hermes.id]);
  await say(hermes.credential, "答え");
  expect(await reached("続き")).toEqual([hermes.id]);
});

test("メンション、一括指令、該当しない @名前 があれば、選んで足すことはしない", async () => {
  const { human, hermes, reached, say } = await setup();

  expect(await reached(`@${human.handle} 自分宛てのメモ`)).toEqual([human.id]);
  expect(await reached("@hermes これ見て")).toEqual([hermes.id]);
  expect(await reached("@nobody いる?")).toEqual([]);
  expect((await say(naoki, "@agents 状況を報告して")).mentioned).toEqual([]);
});

test("エージェントが @ なしで書いても、誰にも届かない", async () => {
  const { hermes, say } = await setup();

  expect((await say(hermes.credential, "独り言")).mentioned).toEqual([]);
});

test("最後に返事したエージェントがいなくなったら、残ったエージェントから選ぶ", async () => {
  const { workspace, roomId, hermes, claude, say, reached } = await setup();
  await say(claude.credential, "答え");

  await workspace.setMember(naoki, { roomId, participantId: claude.id, member: false });
  expect(await reached("続き")).toEqual([hermes.id]);

  await workspace.setMember(naoki, { roomId, participantId: claude.id, member: true });
  await say(claude.credential, "戻った");
  await workspace.updateParticipant(naoki, { participantId: claude.id, disabled: true });
  expect(await reached("続き")).toEqual([hermes.id]);
});

test("エージェントがいないルームでは、誰にも届かない", async () => {
  const { workspace } = await setup();
  const roomId = unwrap(await workspace.createRoom(naoki, { name: "humans" })).room.id;

  expect(unwrap(await workspace.post(naoki, { roomId, body: "誰か" })).mentioned).toEqual([]);
});

test("最後の返事から間が空いていなければ、そのエージェントを選ぶ", async () => {
  const { hermes, claude, backdated, pick } = await setup();
  await backdated(claude.id, 60_000);

  expect(await pick([hermes.id, claude.id], 0)).toBe(claude.id);
});

test("間が空いていたら、ランダムに選び直す", async () => {
  const { hermes, claude, backdated, pick } = await setup();
  await backdated(claude.id, 2 * 60 * 60_000);

  expect(await pick([hermes.id, claude.id], 0)).toBe(hermes.id);
  expect(await pick([hermes.id, claude.id], 0.999)).toBe(claude.id);
});

test("間の長さは設定で変えられる。0 なら毎回選び直す", async () => {
  const { workspace, hermes, claude, backdated, pick } = await setup();
  await backdated(claude.id, 60_000);

  unwrap(await workspace.updateSettings(naoki, { handoffIdleSec: 30 }));
  expect(await pick([hermes.id, claude.id], 0)).toBe(hermes.id);

  unwrap(await workspace.updateSettings(naoki, { handoffIdleSec: 0 }));
  expect(await pick([hermes.id, claude.id], 0)).toBe(hermes.id);

  unwrap(await workspace.updateSettings(naoki, { handoffIdleSec: 120 }));
  expect(await pick([hermes.id, claude.id], 0)).toBe(claude.id);
});

test("取り消された返事は、最後の返事に数えない", async () => {
  const { hermes, claude, say, pick, sql } = await setup();
  await say(hermes.credential, "先の答え");
  const last = (await say(claude.credential, "後の答え")).id;
  // エージェントは取り消せないので、取り消された状態を DB に直接作る。
  await sql("UPDATE messages SET retracted_at = ?, body = '' WHERE id = ?", Date.now(), last);

  expect(await pick([hermes.id, claude.id], 0.999)).toBe(hermes.id);
});
