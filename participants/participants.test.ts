import { expect, test } from "vitest";
import { SYSTEM_ID } from "../db/system";
import { access, createWorkspace, unwrap } from "../test/workspace";

const admin = access("sub-admin", "admin@example.com");
const guest = access("sub-guest", "guest@example.com");

const setup = async () => {
  const context = createWorkspace();
  const adminId = (await context.workspace.whoami(admin))!.id;
  const guestId = (await context.workspace.whoami(guest))!.id;
  return { ...context, adminId, guestId };
};

test("admin がエージェントを作る。表示名は省略すると handle になる", async () => {
  const { workspace, sql } = await setup();

  const { participant } = unwrap(await workspace.createParticipant(admin, { handle: "hermes", description: "調べ物が得意" }));

  expect(participant).toMatchObject({ kind: "agent", role: "member", handle: "hermes" });
  expect(await sql("SELECT display_name, description FROM profiles WHERE participant_id = ?", participant.id)).toEqual([
    { display_name: "hermes", description: "調べ物が得意" },
  ]);
});

test("エージェントを作れるのは admin だけ。同じ handle は作れない", async () => {
  const { workspace } = await setup();

  expect(await workspace.createParticipant(guest, { handle: "hermes" })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.createParticipant(admin, { handle: "guest" })).toEqual({ ok: false, error: "conflict" });
});

test("一覧に system は出ない。メールアドレスとトークンは admin にだけ見える", async () => {
  const { workspace } = await setup();
  const { participant } = unwrap(await workspace.createParticipant(admin, { handle: "hermes" }));
  const issued = unwrap(await workspace.issueToken(admin, { participantId: participant.id, label: "自宅" }));

  const forAdmin = unwrap(await workspace.listParticipants(admin));
  const forGuest = unwrap(await workspace.listParticipants(guest));

  expect(forAdmin.participants.map((row) => row.handle).sort()).toEqual(["admin", "guest", "hermes"]);
  expect(forAdmin.participants.find((row) => row.handle === "hermes")).toMatchObject({
    kind: "agent",
    disabled: false,
    displayName: "hermes",
    email: null,
    tokens: [{ id: issued.id, label: "自宅", revoked: false }],
  });
  expect(forAdmin.participants.find((row) => row.handle === "guest")).toMatchObject({ email: "guest@example.com" });
  for (const row of forGuest.participants) {
    expect(row).not.toHaveProperty("email");
    expect(row).not.toHaveProperty("tokens");
  }
});

test("handle を変える。使われている名前には変えられない", async () => {
  const { workspace, guestId } = await setup();

  expect(await workspace.updateParticipant(admin, { participantId: guestId, handle: "visitor" })).toMatchObject({
    ok: true,
    participant: { handle: "visitor" },
  });
  expect(await workspace.updateParticipant(admin, { participantId: guestId, handle: "visitor" })).toMatchObject({ ok: true });
  expect(await workspace.updateParticipant(admin, { participantId: guestId, handle: "admin" })).toEqual({ ok: false, error: "conflict" });
});

test("参加者を変えられるのは admin だけ。system は変えられない", async () => {
  const { workspace, guestId } = await setup();

  expect(await workspace.updateParticipant(guest, { participantId: guestId, handle: "visitor" })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.updateParticipant(admin, { participantId: SYSTEM_ID, handle: "robot" })).toEqual({ ok: false, error: "forbidden" });
});

test("エージェントは admin にできない", async () => {
  const { workspace } = await setup();
  const { participant } = unwrap(await workspace.createParticipant(admin, { handle: "hermes" }));

  expect(await workspace.updateParticipant(admin, { participantId: participant.id, role: "admin" })).toEqual({ ok: false, error: "invalid" });
});

test("最後の admin は、降格も無効化もできない", async () => {
  const { workspace, adminId, guestId } = await setup();

  expect(await workspace.updateParticipant(admin, { participantId: adminId, role: "member" })).toEqual({ ok: false, error: "conflict" });
  expect(await workspace.updateParticipant(admin, { participantId: adminId, disabled: true })).toEqual({ ok: false, error: "conflict" });

  unwrap(await workspace.updateParticipant(admin, { participantId: guestId, role: "admin" }));
  expect(await workspace.updateParticipant(guest, { participantId: adminId, role: "member" })).toMatchObject({ ok: true });
  expect(await workspace.updateParticipant(guest, { participantId: guestId, disabled: true })).toEqual({ ok: false, error: "conflict" });
});

test("無効にすると認証できなくなり、戻すとまた通る", async () => {
  const { workspace, guestId } = await setup();

  unwrap(await workspace.updateParticipant(admin, { participantId: guestId, disabled: true }));
  expect(await workspace.whoami(guest)).toBeNull();

  unwrap(await workspace.updateParticipant(admin, { participantId: guestId, disabled: false }));
  expect(await workspace.whoami(guest)).toMatchObject({ id: guestId });
});

test("人間は自分のプロフィールだけを変えられる", async () => {
  const { workspace, adminId, guestId } = await setup();

  expect(await workspace.updateProfile(guest, { participantId: guestId, displayName: "ゲスト", avatarUrl: "https://example.com/a.png" })).toMatchObject({
    ok: true,
    profile: { displayName: "ゲスト", description: null, avatarUrl: "https://example.com/a.png" },
  });
  expect(await workspace.updateProfile(guest, { participantId: guestId, avatarUrl: null })).toMatchObject({
    profile: { displayName: "ゲスト", avatarUrl: null },
  });
  expect(await workspace.updateProfile(guest, { participantId: guestId })).toMatchObject({ profile: { displayName: "ゲスト" } });
  expect(await workspace.updateProfile(guest, { participantId: adminId, displayName: "乗っ取り" })).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.updateProfile(admin, { participantId: guestId, displayName: "勝手に" })).toEqual({ ok: false, error: "forbidden" });
});

test("エージェントのプロフィールは admin が変える。本人には変えられない", async () => {
  const { workspace, addAgent } = await setup();
  const hermes = await addAgent("hermes");
  const input = { participantId: hermes.id, description: "調べ物が得意" };

  expect(await workspace.updateProfile(admin, input)).toMatchObject({ ok: true, profile: { description: "調べ物が得意" } });
  expect(await workspace.updateProfile(hermes.credential, input)).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.updateProfile(guest, input)).toEqual({ ok: false, error: "forbidden" });
  expect(await workspace.updateProfile(admin, { participantId: SYSTEM_ID, displayName: "x" })).toEqual({ ok: false, error: "forbidden" });
});

test("無効にした admin は、最後の admin を降ろすときの頭数に入らない", async () => {
  const { workspace, adminId, guestId } = await setup();
  unwrap(await workspace.updateParticipant(admin, { participantId: guestId, role: "admin" }));
  unwrap(await workspace.updateParticipant(admin, { participantId: guestId, disabled: true }));

  expect(await workspace.updateParticipant(admin, { participantId: adminId, role: "member" })).toEqual({ ok: false, error: "conflict" });
});
