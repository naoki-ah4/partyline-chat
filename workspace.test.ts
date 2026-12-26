import { expect, test } from "vitest";
import { SYSTEM_ID } from "./db/system";
import { createWorkspace } from "./test/workspace";

test("起動するとすべてのテーブルができる", async () => {
  const { sql } = createWorkspace();

  const tables = (await sql("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")).map((row) => row.name);

  expect(tables).toEqual(
    expect.arrayContaining([
      "attachments",
      "mentions",
      "messages",
      "participants",
      "profiles",
      "room_members",
      "rooms",
      "settings",
      "tokens",
    ]),
  );
});

test("起動するとサーバー自身を表す参加者が1つだけある", async () => {
  const { sql } = createWorkspace();

  const rows = await sql(
    `SELECT p.id, p.kind, p.role, p.handle, p.access_sub, p.email, f.display_name
     FROM participants p JOIN profiles f ON f.participant_id = p.id
     WHERE p.kind = 'system'`,
  );

  expect(rows).toEqual([
    {
      id: SYSTEM_ID,
      kind: "system",
      role: "member",
      handle: "system",
      access_sub: null,
      email: null,
      display_name: "partyline",
    },
  ]);
});

test("admin になれるのは人間だけ", async () => {
  const { sql } = createWorkspace();
  const insertAdmin = (kind: string) =>
    sql("INSERT INTO participants (id, kind, role, handle) VALUES (?, ?, 'admin', ?)", `id-${kind}`, kind, `handle-${kind}`);

  await expect(insertAdmin("agent")).rejects.toThrow(/CHECK constraint failed/);
  await expect(insertAdmin("system")).rejects.toThrow(/CHECK constraint failed/);
  await expect(insertAdmin("human")).resolves.toEqual([]);
});
