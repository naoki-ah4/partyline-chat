import { expect, test } from "vitest";
import { createWorkspace } from "../test/workspace";
import { isValidHandle } from "./participants";

const access = (sub: string, email: string) => ({ kind: "access", sub, email }) as const;

test("最初にログインした人間は admin、2人目からは member", async () => {
  const { workspace, sql } = createWorkspace();

  const first = await workspace.whoami(access("sub-1", "naoki@example.com"));
  const second = await workspace.whoami(access("sub-2", "guest@example.com"));

  expect(first).toMatchObject({ kind: "human", role: "admin", handle: "naoki", email: "naoki@example.com" });
  expect(second).toMatchObject({ kind: "human", role: "member", handle: "guest" });
  expect(await sql("SELECT display_name FROM profiles WHERE participant_id = ?", first!.id)).toEqual([{ display_name: "naoki" }]);
});

test("同じ sub なら同じ参加者", async () => {
  const { workspace, sql } = createWorkspace();

  const first = await workspace.whoami(access("sub-1", "naoki@example.com"));
  const again = await workspace.whoami(access("sub-1", "naoki@example.com"));

  expect(again!.id).toBe(first!.id);
  expect(await sql("SELECT count(*) AS n FROM participants WHERE kind = 'human'")).toEqual([{ n: 1 }]);
});

test("sub が変わっても email が同じなら同じ参加者として繋ぎ直す", async () => {
  const { workspace, sql } = createWorkspace();

  const before = await workspace.whoami(access("sub-old", "naoki@example.com"));
  const after = await workspace.whoami(access("sub-new", "naoki@example.com"));

  expect(after).toMatchObject({ id: before!.id, role: "admin", accessSub: "sub-new" });
  expect((await workspace.whoami(access("sub-new", "naoki@example.com")))!.id).toBe(before!.id);
});

test("handle が重なるときは番号を付ける", async () => {
  const { workspace, sql } = createWorkspace();

  await workspace.whoami(access("sub-1", "naoki@example.com"));
  const second = await workspace.whoami(access("sub-2", "naoki@example.org"));
  const third = await workspace.whoami(access("sub-3", "Naoki@example.net"));

  expect([second!.handle, third!.handle]).toEqual(["naoki-2", "naoki-3"]);
});

test.each([
  ["記号を含む", "first.last+tag@example.com", "first-last-tag"],
  ["予約語と同じ", "agents@example.com", "user-agents"],
  ["system と同じ", "system@example.com", "user-system"],
  ["長すぎる", `${"a".repeat(40)}@example.com`, "a".repeat(32)],
  ["記号だけ", "+++@example.com", "user"],
])("メールアドレスが%s ときも使える handle になる", async (_name, email, handle) => {
  const participant = await createWorkspace().workspace.whoami(access("sub-1", email));

  expect(participant!.handle).toBe(handle);
  expect(isValidHandle(participant!.handle)).toBe(true);
});

test("無効にされた人間は認証できない。email が同じでも作り直されない", async () => {
  const { workspace, sql } = createWorkspace();
  await workspace.whoami(access("sub-admin", "admin@example.com"));
  const guest = await workspace.whoami(access("sub-guest", "guest@example.com"));
  await sql("UPDATE participants SET disabled_at = 1 WHERE id = ?", guest!.id);

  expect(await workspace.whoami(access("sub-guest", "guest@example.com"))).toBeNull();
  expect(await workspace.whoami(access("sub-guest-new", "guest@example.com"))).toBeNull();
  expect(await sql("SELECT count(*) AS n FROM participants WHERE kind = 'human'")).toEqual([{ n: 2 }]);
});

test("トークンのハッシュからエージェントを引く", async () => {
  const { workspace, sql } = createWorkspace();
  await sql("INSERT INTO participants (id, kind, handle) VALUES ('agent-1', 'agent', 'hermes')");
  await sql("INSERT INTO tokens (id, participant_id, token_hash) VALUES ('token-1', 'agent-1', 'hash-1')");

  expect(await workspace.whoami({ kind: "token", hash: "hash-1" })).toMatchObject({ id: "agent-1", handle: "hermes" });
  expect(await workspace.whoami({ kind: "token", hash: "unknown" })).toBeNull();
});

test.each([
  ["失効したトークン", "UPDATE tokens SET revoked_at = 1"],
  ["無効にされたエージェントのトークン", "UPDATE participants SET disabled_at = 1 WHERE id = 'agent-1'"],
])("%sでは認証できない", async (_name, change) => {
  const { workspace, sql } = createWorkspace();
  await sql("INSERT INTO participants (id, kind, handle) VALUES ('agent-1', 'agent', 'hermes')");
  await sql("INSERT INTO tokens (id, participant_id, token_hash) VALUES ('token-1', 'agent-1', 'hash-1')");
  await sql(change);

  expect(await workspace.whoami({ kind: "token", hash: "hash-1" })).toBeNull();
});

test("エージェント以外に紐づいたトークンでは認証できない", async () => {
  const { workspace, sql } = createWorkspace();
  const human = await workspace.whoami(access("sub-1", "naoki@example.com"));
  await sql("INSERT INTO tokens (id, participant_id, token_hash) VALUES ('token-h', ?, 'hash-h')", human!.id);
  await sql("INSERT INTO tokens (id, participant_id, token_hash) VALUES ('token-s', '00000000000000000000000000', 'hash-s')");

  expect(await workspace.whoami({ kind: "token", hash: "hash-h" })).toBeNull();
  expect(await workspace.whoami({ kind: "token", hash: "hash-s" })).toBeNull();
});
