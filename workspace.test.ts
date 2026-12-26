import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { expect, test } from "vitest";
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
