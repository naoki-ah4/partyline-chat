import { expect, test } from "vitest";
import { access, createWorkspace, unwrap } from "../test/workspace";

const naoki = access("sub-naoki", "naoki@example.com");
const guest = access("sub-guest", "guest@example.com");

/** admin の naoki と、エージェントの hermes がいるルームを用意する。 */
const setup = async () => {
  const context = createWorkspace();
  const { workspace, addAgent } = context;
  await workspace.whoami(naoki);
  const roomId = unwrap(await workspace.createRoom(naoki, { name: "general" })).room.id;
  const hermes = await addAgent("hermes");
  await workspace.setMember(naoki, { roomId, participantId: hermes.id, member: true });
  const upload = async (credential = naoki, filename = "memo.txt") =>
    unwrap(await workspace.createAttachment(credential, { filename, contentType: "text/plain", size: 5 })).attachment;
  return { ...context, roomId, hermes, upload };
};

test("投稿に添付を付けると、履歴と配信で添付の情報が届く。本文は空でもよい", async () => {
  const { workspace, roomId, hermes, upload, connect } = await setup();
  const socket = await connect(hermes.credential);
  const first = await upload(naoki, "a.txt");
  const second = await upload(naoki, "b.txt");

  const id = unwrap(await workspace.post(naoki, { roomId, body: "@hermes 見て", attachmentIds: [second.id, first.id] })).id;

  const expected = [
    { id: first.id, filename: "a.txt", contentType: "text/plain", size: 5 },
    { id: second.id, filename: "b.txt", contentType: "text/plain", size: 5 },
  ];
  expect(unwrap(await workspace.history(hermes.credential, { roomId, limit: 50 })).messages).toMatchObject([{ id, attachments: expected }]);
  expect(await socket.next()).toMatchObject({ type: "message", message: { id, attachments: expected } });

  const imageOnly = await upload();
  expect(await workspace.post(naoki, { roomId, body: "", attachmentIds: [imageOnly.id] })).toMatchObject({ ok: true });
  expect(await workspace.post(naoki, { roomId, body: "  " })).toEqual({ ok: false, error: "invalid" });
});

test("他の人が上げたもの、もう投稿したもの、ないものは付けられない。何も書かずに失敗する", async () => {
  const { workspace, roomId, hermes, upload, sql } = await setup();
  await workspace.whoami(guest);
  const theirs = await upload(guest);
  const used = await upload();
  unwrap(await workspace.post(naoki, { roomId, body: "1つ目", attachmentIds: [used.id] }));
  const mine = await upload();
  const before = await sql("SELECT count(*) AS n FROM messages");

  for (const attachmentIds of [[theirs.id], [used.id], [mine.id, "01ARZ3NDEKTSV4RRFFQ69G5FAV"]]) {
    expect(await workspace.post(naoki, { roomId, body: "@hermes 2つ目", attachmentIds })).toEqual({ ok: false, error: "invalid" });
  }
  expect(await sql("SELECT count(*) AS n FROM messages")).toEqual(before);
  expect(await sql("SELECT message_id FROM attachments WHERE id = ?", mine.id)).toEqual([{ message_id: null }]);
  expect(await sql("SELECT wake_tokens FROM room_members WHERE participant_id = ?", hermes.id)).toEqual([{ wake_tokens: null }]);
});

test("読めるのは、ルームのメンバーだけ。取り消したメッセージの添付は読めない", async () => {
  const { workspace, roomId, hermes, upload } = await setup();
  await workspace.whoami(guest);
  const attachment = await upload();
  const attachmentId = attachment.id;

  expect(await workspace.getAttachment(naoki, { attachmentId })).toEqual({ ok: true, attachment });
  expect(await workspace.getAttachment(hermes.credential, { attachmentId })).toEqual({ ok: false, error: "not_found" });

  const messageId = unwrap(await workspace.post(naoki, { roomId, body: "どうぞ", attachmentIds: [attachmentId] })).id;
  expect(await workspace.getAttachment(hermes.credential, { attachmentId })).toEqual({ ok: true, attachment });
  expect(await workspace.getAttachment(guest, { attachmentId })).toEqual({ ok: false, error: "not_found" });

  unwrap(await workspace.retract(naoki, { messageId }));
  expect(await workspace.getAttachment(naoki, { attachmentId })).toEqual({ ok: false, error: "not_found" });
});

test("上限より大きいものは記録しない。上限は設定で変えられる", async () => {
  const { workspace, sql } = await setup();

  expect(await workspace.createAttachment(naoki, { filename: "big.bin", contentType: "", size: 10 * 1024 * 1024 + 1 })).toEqual({ ok: false, error: "invalid" });
  await sql("INSERT INTO settings (key, value) VALUES ('attachment_max_bytes', '100')");
  expect(await workspace.createAttachment(naoki, { filename: "small.bin", contentType: "", size: 101 })).toEqual({ ok: false, error: "invalid" });
  expect(await workspace.createAttachment(naoki, { filename: "small.bin", contentType: "", size: 100 })).toMatchObject({ ok: true });
});

test("投稿していない添付は、アップロードした人だけが取り消せる", async () => {
  const { workspace, roomId, upload, sql } = await setup();
  await workspace.whoami(guest);
  const pending = await upload();
  const posted = await upload();
  unwrap(await workspace.post(naoki, { roomId, body: "付けた", attachmentIds: [posted.id] }));

  unwrap(await workspace.discardAttachment(guest, { attachmentId: pending.id }));
  unwrap(await workspace.discardAttachment(naoki, { attachmentId: posted.id }));
  expect(await sql("SELECT id FROM attachments ORDER BY id")).toEqual([{ id: pending.id }, { id: posted.id }]);

  unwrap(await workspace.discardAttachment(naoki, { attachmentId: pending.id }));
  expect(await sql("SELECT id FROM attachments")).toEqual([{ id: posted.id }]);
});
