import { expect, test } from "vitest";
import { access, createWorkspace, unwrap } from "../test/workspace";

const admin = access("sub-admin", "admin@example.com");
const guest = access("sub-guest", "guest@example.com");

test("設定がなければ既定値を返し、渡した項目だけを変える", async () => {
  const { workspace } = createWorkspace();
  await workspace.whoami(admin);

  expect(await workspace.getSettings(admin)).toEqual({ ok: true, settings: { wakeCapacity: 5, wakeRefillIntervalSec: 600, handoffIdleSec: 1800 } });
  expect(await workspace.updateSettings(admin, { wakeCapacity: 2 })).toEqual({ ok: true, settings: { wakeCapacity: 2, wakeRefillIntervalSec: 600, handoffIdleSec: 1800 } });
  expect(await workspace.updateSettings(admin, { wakeRefillIntervalSec: 0 })).toEqual({ ok: true, settings: { wakeCapacity: 2, wakeRefillIntervalSec: 0, handoffIdleSec: 1800 } });
  expect(await workspace.updateSettings(admin, { handoffIdleSec: 60 })).toEqual({ ok: true, settings: { wakeCapacity: 2, wakeRefillIntervalSec: 0, handoffIdleSec: 60 } });
  expect(await workspace.getSettings(admin)).toEqual({ ok: true, settings: { wakeCapacity: 2, wakeRefillIntervalSec: 0, handoffIdleSec: 60 } });
});

test("admin でなければ、見ることも変えることもできない", async () => {
  const { workspace, addAgent } = createWorkspace();
  await workspace.whoami(admin);
  const agent = await addAgent("hermes");

  for (const credential of [guest, agent.credential]) {
    expect(await workspace.getSettings(credential)).toEqual({ ok: false, error: "forbidden" });
    expect(await workspace.updateSettings(credential, { wakeCapacity: 100 })).toEqual({ ok: false, error: "forbidden" });
  }
});

test("上限を変えると、次の投稿から効く", async () => {
  const { workspace, addAgent } = createWorkspace();
  const roomId = unwrap(await workspace.createRoom(admin, { name: "general" })).room.id;
  const hermes = await addAgent("hermes");
  const claude = await addAgent("claude");
  for (const { id } of [hermes, claude]) unwrap(await workspace.setMember(admin, { roomId, participantId: id, member: true }));
  const reached = async () => unwrap(await workspace.post(hermes.credential, { roomId, body: "@claude" })).mentioned.length;

  unwrap(await workspace.updateSettings(admin, { wakeCapacity: 0 }));
  expect(await reached()).toBe(0);

  unwrap(await workspace.updateSettings(admin, { wakeCapacity: 2 }));
  expect([await reached(), await reached(), await reached()]).toEqual([1, 1, 0]);

  // 使い切っていても、上限を下げて増えることはない。
  unwrap(await workspace.updateSettings(admin, { wakeCapacity: 1 }));
  expect(await reached()).toBe(0);
});
