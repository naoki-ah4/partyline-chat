import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createConnection, type Diagnosis } from "./connection";

/** 手元で動かす WebSocket。サーバーの側は `receive` と `drop` で演じる。 */
class FakeSocket extends EventTarget {
  sent: string[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
  receive(frame: object | "pong") {
    this.dispatchEvent(new MessageEvent("message", { data: frame === "pong" ? frame : JSON.stringify(frame) }));
  }
  drop() {
    this.dispatchEvent(new Event("close"));
  }
}

const setup = (diagnosis: Diagnosis = "retry") => {
  const sockets: FakeSocket[] = [];
  const cursors: (string | null)[] = [];
  const statuses: string[] = [];
  const messages: string[] = [];
  const connection = createConnection({
    open(after) {
      cursors.push(after);
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket as unknown as WebSocket;
    },
    diagnose: async () => diagnosis,
    onStatus: (status) => statuses.push(status),
    onHello: () => {},
    onMessage: (message) => messages.push(message.id),
  });
  const caughtUp = (cursor: string, more = false) => sockets.at(-1)!.receive({ type: "caught_up", cursor, more });
  const message = (id: string) => sockets.at(-1)!.receive({ type: "message", message: { id } });
  return { connection, sockets, cursors, statuses, messages, caughtUp, message };
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("切れたら、最後に受け取ったメッセージの続きから繋ぎ直す", async () => {
  const { connection, sockets, cursors, statuses, caughtUp, message } = setup();
  connection.start();
  caughtUp("05");
  message("07");
  sockets[0]!.drop();
  await vi.advanceTimersByTimeAsync(1_000);
  expect(cursors).toEqual([null, "07"]);
  caughtUp("07");
  expect(statuses).toEqual(["connecting", "online", "offline", "online"]);
});

test("続きがあるあいだは繋ぎ直して取り、終わるまで online にしない", () => {
  const { connection, sockets, cursors, statuses, messages, caughtUp, message } = setup();
  connection.start();
  message("01");
  caughtUp("01", true);
  expect(sockets[0]!.closed).toBe(true);
  expect(statuses).toEqual(["connecting"]);
  message("02");
  caughtUp("02");
  expect(cursors).toEqual([null, "01"]);
  expect(messages).toEqual(["01", "02"]);
  expect(statuses).toEqual(["connecting", "online"]);
});

test("追いつきの途中で切れたら、カーソルは進めない", async () => {
  const { connection, sockets, cursors, caughtUp, message } = setup();
  connection.start();
  caughtUp("05");
  sockets[0]!.drop();
  await vi.advanceTimersByTimeAsync(1_000);
  // 追いつきの最中に、もっと新しいものが届いてから切れる。
  message("06");
  message("99");
  sockets[1]!.drop();
  await vi.advanceTimersByTimeAsync(2_000);
  expect(cursors).toEqual([null, "05", "05"]);
});

test("ping に返事がなければ、close を待たずに繋ぎ直す", async () => {
  const { connection, sockets, statuses, caughtUp } = setup();
  connection.start();
  caughtUp("05");
  await vi.advanceTimersByTimeAsync(30_000);
  expect(sockets[0]!.sent).toEqual(["ping"]);
  sockets[0]!.receive("pong");
  await vi.advanceTimersByTimeAsync(29_000);
  expect(statuses.at(-1)).toBe("online");
  await vi.advanceTimersByTimeAsync(1_000 + 10_000 + 1_000);
  expect(sockets).toHaveLength(2);
});

test("ログイン切れや無効化なら、繋ぎ直しをやめる", async () => {
  const { connection, sockets, statuses } = setup("signed_out");
  connection.start();
  sockets[0]!.drop();
  await vi.advanceTimersByTimeAsync(60_000);
  connection.wake();
  expect(sockets).toHaveLength(1);
  expect(statuses.at(-1)).toBe("signed_out");
});

test("返事は、送ったフレームの id で対応づける", async () => {
  const { connection, sockets, caughtUp } = setup();
  connection.start();
  expect(await connection.request({ type: "post" })).toEqual({ ok: false, error: "not_connected" });
  caughtUp("05");
  const first = connection.request({ type: "post" });
  const second = connection.request({ type: "history" });
  const [a, b] = sockets[0]!.sent.map((data) => JSON.parse(data).id);
  sockets[0]!.receive({ type: "result", id: b, result: { ok: true, name: "second" } });
  sockets[0]!.receive({ type: "result", id: a, result: { ok: true, name: "first" } });
  expect(await first).toMatchObject({ name: "first" });
  expect(await second).toMatchObject({ name: "second" });
});

test("返事の前に切れたら、待っている側に知らせる", async () => {
  const { connection, sockets, caughtUp } = setup();
  connection.start();
  caughtUp("05");
  const posting = connection.request({ type: "post" });
  sockets[0]!.drop();
  expect(await posting).toEqual({ ok: false, error: "disconnected" });
});

test("待っているあいだに画面へ戻ったら、すぐに繋ぐ", async () => {
  const { connection, sockets, caughtUp } = setup();
  connection.start();
  caughtUp("05");
  sockets[0]!.drop();
  await vi.advanceTimersByTimeAsync(0);
  connection.wake();
  expect(sockets).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(sockets).toHaveLength(2);
});

test("止めたら、もう繋がない", async () => {
  const { connection, sockets } = setup();
  connection.start();
  connection.stop();
  sockets[0]!.drop();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sockets).toHaveLength(1);
});

test("前回の位置を渡すと、そこから追いつき、終わった位置を知らせる", () => {
  const opened: (string | null)[] = [];
  const done: string[] = [];
  const socket = new FakeSocket();
  const connection = createConnection({
    cursor: "3",
    open(after) {
      opened.push(after);
      return socket as unknown as WebSocket;
    },
    diagnose: async () => "retry",
    onCaughtUp: (cursor) => done.push(cursor),
    onStatus: () => {},
    onHello: () => {},
    onMessage: () => {},
  });
  connection.start();
  socket.receive({ type: "caught_up", cursor: "5", more: false });
  expect([opened, done]).toEqual([["3"], ["5"]]);
  connection.stop();
});
