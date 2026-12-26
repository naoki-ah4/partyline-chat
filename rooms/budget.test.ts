import { expect, test } from "vitest";
import { access, createWorkspace, unwrap } from "../test/workspace";
import { remaining } from "./budget";

const naoki = access("sub-naoki", "naoki@example.com");
const settings = { capacity: 5, refillIntervalMs: 600_000 };
const MINUTE = 60_000;

test.each([
  ["まだ使っていなければ満タン", { wakeTokens: null, wakeUpdatedAt: null }, 0, 5, 0],
  ["間隔に届かなければ戻らない", { wakeTokens: 0, wakeUpdatedAt: 0 }, 9 * MINUTE, 0, 0],
  ["間隔ちょうどで1回分戻る", { wakeTokens: 0, wakeUpdatedAt: 0 }, 10 * MINUTE, 1, 10 * MINUTE],
  ["端数の時間は次に持ち越す", { wakeTokens: 1, wakeUpdatedAt: 0 }, 25 * MINUTE, 3, 20 * MINUTE],
  ["上限は超えない", { wakeTokens: 4, wakeUpdatedAt: 0 }, 100 * MINUTE, 5, 100 * MINUTE],
  ["時計が戻っても減らない", { wakeTokens: 2, wakeUpdatedAt: 10 * MINUTE }, 0, 2, 10 * MINUTE],
])("%s", (_name, wake, now, tokens, updatedAt) => {
  expect(remaining(wake, settings, now)).toEqual({ tokens, updatedAt });
});

test("上限を下げると、残りも上限まで下がる", () => {
  expect(remaining({ wakeTokens: 4, wakeUpdatedAt: 0 }, { ...settings, capacity: 2 }, 0).tokens).toBe(2);
});

test("間隔が 0 なら、時間では戻らない", () => {
  expect(remaining({ wakeTokens: 1, wakeUpdatedAt: 0 }, { ...settings, refillIntervalMs: 0 }, 1000 * MINUTE).tokens).toBe(1);
});

/** naoki(admin)、hermes、claude、muse が general にいる。予算の上限は2。 */
const setup = async () => {
  const context = createWorkspace();
  const { workspace, sql, addAgent } = context;
  await sql("INSERT INTO settings (key, value) VALUES ('wake_capacity', '2')");
  const roomId = unwrap(await workspace.createRoom(naoki, { name: "general" })).room.id;
  const hermes = await addAgent("hermes");
  const claude = await addAgent("claude");
  const muse = await addAgent("muse");
  for (const agent of [hermes, claude, muse]) await workspace.setMember(naoki, { roomId, participantId: agent.id, member: true });

  /** 投稿して、届いた宛先と届かなかった宛先の handle を返す。 */
  const say = async (credential: Parameters<typeof workspace.post>[0], body: string, room = roomId) => {
    const result = unwrap(await workspace.post(credential, { roomId: room, body }));
    return { id: result.id, mentioned: result.mentioned.map((to) => to.handle), suppressed: result.suppressed.map((to) => to.handle) };
  };
  return { ...context, roomId, hermes, claude, muse, say };
};

test("予算を使い切ると、エージェントには届かなくなる。本文は残る", async () => {
  const { sql, connect, hermes, claude, say } = await setup();
  const toClaude = await connect(claude.credential);
  const toHuman = await connect(naoki);

  expect(await say(hermes.credential, "@claude 1")).toMatchObject({ mentioned: ["claude"], suppressed: [] });
  expect(await say(hermes.credential, "@claude 2")).toMatchObject({ mentioned: ["claude"], suppressed: [] });
  const third = await say(hermes.credential, "@claude 3");

  expect(third).toMatchObject({ mentioned: [], suppressed: ["claude"] });
  expect((await toClaude.drain()).map((frame: any) => frame.message.body)).toEqual(["@claude 1", "@claude 2"]);
  expect((await toHuman.drain()).map((frame: any) => frame.message.body)).toEqual(["@claude 1", "@claude 2", "@claude 3"]);
  expect(await sql("SELECT count(*) AS n FROM mentions WHERE message_id = ?", third.id)).toEqual([{ n: 0 }]);
});

test("届かなかった分は、繋ぎ直しても届かない", async () => {
  const { connect, hermes, claude, say } = await setup();
  const first = await say(hermes.credential, "@claude @muse 使い切る");
  await say(hermes.credential, "@claude 届かない");

  const toClaude = await connect(claude.credential, first.id);

  expect(toClaude.opening.map((frame) => frame.type)).toEqual(["hello", "caught_up"]);
});

test("予算が足りなければ、先に書いた相手から足りる分だけ届ける", async () => {
  const { hermes, say } = await setup();

  expect(await say(hermes.credential, "@muse だけ")).toMatchObject({ mentioned: ["muse"] });
  expect(await say(hermes.credential, "@muse と @claude")).toMatchObject({ mentioned: ["muse"], suppressed: ["claude"] });
});

test("人間へのメンションと自分へのメンションは、予算を使わない", async () => {
  const { hermes, say } = await setup();

  // 自分には届かないので、届いた宛先にも入らない。
  for (let n = 0; n < 3; n++) expect(await say(hermes.credential, "@naoki @hermes 報告")).toMatchObject({ mentioned: ["naoki"], suppressed: [] });
  expect(await say(hermes.credential, "@claude @muse")).toMatchObject({ mentioned: ["claude", "muse"], suppressed: [] });

  expect(await say(hermes.credential, "@claude @naoki")).toMatchObject({ mentioned: ["naoki"], suppressed: ["claude"] });
});

test("予算は、ルームとエージェントの組ごとに別", async () => {
  const { workspace, hermes, claude, muse, say } = await setup();
  const other = unwrap(await workspace.createRoom(naoki, { name: "other" })).room.id;
  for (const agent of [hermes, claude]) await workspace.setMember(naoki, { roomId: other, participantId: agent.id, member: true });

  await say(hermes.credential, "@claude @muse");

  expect(await say(hermes.credential, "@claude")).toMatchObject({ suppressed: ["claude"] });
  expect(await say(muse.credential, "@claude")).toMatchObject({ mentioned: ["claude"] });
  expect(await say(hermes.credential, "@claude", other)).toMatchObject({ mentioned: ["claude"] });
});

test("人間が発言すると、そのルームの予算だけが満タンに戻る", async () => {
  const { workspace, hermes, claude, say } = await setup();
  const other = unwrap(await workspace.createRoom(naoki, { name: "other" })).room.id;
  for (const agent of [hermes, claude]) await workspace.setMember(naoki, { roomId: other, participantId: agent.id, member: true });
  await say(hermes.credential, "@claude @muse");
  for (let n = 0; n < 2; n++) await say(hermes.credential, "@claude", other);

  await say(naoki, "続けて");

  expect(await say(hermes.credential, "@claude @muse")).toMatchObject({ mentioned: ["claude", "muse"], suppressed: [] });
  expect(await say(hermes.credential, "@claude", other)).toMatchObject({ suppressed: ["claude"] });
});

test("エージェントの発言では戻らない", async () => {
  const { hermes, claude, say } = await setup();
  await say(hermes.credential, "@claude @muse");

  await say(claude.credential, "了解");

  expect(await say(hermes.credential, "@claude")).toMatchObject({ suppressed: ["claude"] });
});

test("時間が経つと1回分ずつ戻る", async () => {
  const { sql, hermes, say } = await setup();
  await say(hermes.credential, "@claude @muse");

  await sql("UPDATE room_members SET wake_updated_at = wake_updated_at - 600000 WHERE participant_id = ?", hermes.id);

  expect(await say(hermes.credential, "@claude @muse")).toMatchObject({ mentioned: ["claude"], suppressed: ["muse"] });
});

test("設定の値が読めなければ、既定値を使う", async () => {
  const { sql, hermes, say } = await setup();
  await sql("UPDATE settings SET value = 'たくさん' WHERE key = 'wake_capacity'");

  for (let n = 0; n < 5; n++) expect(await say(hermes.credential, "@claude")).toMatchObject({ mentioned: ["claude"] });
  expect(await say(hermes.credential, "@claude")).toMatchObject({ suppressed: ["claude"] });
});
