import { expect, test } from "vitest";
import { hashToken } from "../auth/token";
import { SYSTEM_ID } from "../db/system";
import { access, createWorkspace } from "../test/workspace";

const admin = access("sub-admin", "admin@example.com");
const guest = access("sub-guest", "guest@example.com");

const setup = async () => {
  const context = createWorkspace();
  const { workspace } = context;
  const adminId = (await workspace.whoami(admin))!.id;
  await workspace.whoami(guest);
  const result = await workspace.createParticipant(admin, { handle: "hermes" });
  if (!result.ok) throw new Error(result.error);
  return { ...context, adminId, hermesId: result.participant.id };
};

test("発行したトークンで、そのエージェントとして認証できる", async () => {
  const { workspace, sql, hermesId } = await setup();

  const issued = await workspace.issueToken(admin, { participantId: hermesId });
  if (!issued.ok) throw new Error(issued.error);

  expect(issued.token).toMatch(/^pl_/);
  expect(await workspace.whoami({ kind: "token", hash: await hashToken(issued.token) })).toMatchObject({ id: hermesId });
  // 保存するのはハッシュだけ。
  expect(JSON.stringify(await sql("SELECT * FROM tokens"))).not.toContain(issued.token);
});

test("失効させたトークンでは認証できない", async () => {
  const { workspace, hermesId } = await setup();
  const issued = await workspace.issueToken(admin, { participantId: hermesId });
  if (!issued.ok) throw new Error(issued.error);
  const credential = { kind: "token", hash: await hashToken(issued.token) } as const;

  expect(await workspace.revokeToken(admin, { tokenId: issued.id })).toEqual({ ok: true });
  expect(await workspace.revokeToken(admin, { tokenId: issued.id })).toEqual({ ok: true });

  expect(await workspace.whoami(credential)).toBeNull();
});

test("発行と失効は admin だけ。相手はエージェントに限る", async () => {
  const { workspace, sql, adminId, hermesId } = await setup();
  const issued = await workspace.issueToken(admin, { participantId: hermesId });
  if (!issued.ok) throw new Error(issued.error);

  expect(await workspace.issueToken(guest, { participantId: hermesId })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.revokeToken(guest, { tokenId: issued.id })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.issueToken(admin, { participantId: adminId })).toEqual({ ok: false, error: "invalid" });
  expect(await workspace.issueToken(admin, { participantId: SYSTEM_ID })).toEqual({ ok: false, error: "invalid" });
  expect(await workspace.issueToken(admin, { participantId: issued.id })).toEqual({ ok: false, error: "not_found" });
  expect(await workspace.revokeToken(admin, { tokenId: hermesId })).toEqual({ ok: false, error: "not_found" });
  expect(await sql("SELECT count(*) AS n FROM tokens")).toEqual([{ n: 1 }]);
});
