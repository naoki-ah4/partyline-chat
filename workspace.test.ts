import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, test } from "vitest";
import { SYSTEM_ID } from "./db/system";
import { getWorkspace } from "./workspace";

test("起動するとすべてのテーブルができる", async () => {
  const tables = await runInDurableObject(getWorkspace(env), (_instance, state) =>
    state.storage.sql
      .exec<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .toArray()
      .map((row) => row.name),
  );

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
  const rows = await runInDurableObject(getWorkspace(env), (_instance, state) =>
    state.storage.sql
      .exec(
        `SELECT p.id, p.kind, p.role, p.handle, p.access_sub, p.email, f.display_name
         FROM participants p JOIN profiles f ON f.participant_id = p.id
         WHERE p.kind = 'system'`,
      )
      .toArray(),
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
  const insertAdmin = (kind: string) =>
    runInDurableObject(getWorkspace(env), (_instance, state) => {
      state.storage.sql.exec(
        "INSERT INTO participants (id, kind, role, handle) VALUES (?, ?, 'admin', ?)",
        `id-${kind}`,
        kind,
        `handle-${kind}`,
      );
    });

  await expect(insertAdmin("agent")).rejects.toThrow(/CHECK constraint failed/);
  await expect(insertAdmin("system")).rejects.toThrow(/CHECK constraint failed/);
  await expect(insertAdmin("human")).resolves.toBeUndefined();
});
