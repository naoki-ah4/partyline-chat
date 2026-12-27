import type { ServerFrame } from "../connection";
import type { Me, MessageView, Outcome, Reading } from "./types";

/** signed_out は Access のログイン切れ、disabled は参加者の無効化。どちらも、繋ぎ直しても戻らない。 */
export type Status = "connecting" | "online" | "offline" | "signed_out" | "disabled";

/** 繋がらなかった理由を調べた結果。`retry` は、待って繋ぎ直せばよいもの。 */
export type Diagnosis = "retry" | "signed_out" | "disabled";

const PING_INTERVAL_MS = 30_000;
/** 返事や接続を待つ時間の上限。 */
const TIMEOUT_MS = 10_000;
const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;

type Options = {
  /** WebSocket を開く。`after` があれば、その ID より後から追いつく。 */
  open: (after: string | null) => WebSocket;
  /** 繋がらなかったときに、繋ぎ直して戻る見込みがあるかを調べる。 */
  diagnose: () => Promise<Diagnosis>;
  /** 最初に繋ぐときの位置。省略すると、過去の分は届かない。 */
  cursor?: string | null;
  /** 追いつきが終わったとき。`cursor` までは、すべて届いている。 */
  onCaughtUp?: (cursor: string) => void;
  onStatus: (status: Status) => void;
  onHello: (me: Me) => void;
  onMessage: (message: MessageView) => void;
  /** 自分の既読の状態が変わったとき。 */
  onRead?: (roomId: string, reading: Reading) => void;
  /** メッセージが取り消されたとき。繋ぎ直すと、すでに知らせた分ももう一度届く。 */
  onRetracted?: (messages: { id: string; roomId: string }[]) => void;
  /** ルームで作業しているエージェントが変わったとき。繋いだ直後は、作業している所の分だけが届く。 */
  onWorking?: (roomId: string, participantIds: string[]) => void;
};

/**
 * サーバーとの WebSocket を保つ。切れたら、最後に受け取った位置から繋ぎ直す。
 * `online` になるのは、追いつきがすべて終わってから。
 */
export const createConnection = ({ open, diagnose, cursor = null, onCaughtUp, onStatus, onHello, onMessage, onRead, onRetracted, onWorking }: Options) => {
  let socket: WebSocket | null = null;
  let running = false;
  let caughtUp = false;
  let failures = 0;
  let nextFrameId = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  /** 何かが届くのを待つ期限。過ぎたら、切れたものとして扱う。 */
  let deadline: ReturnType<typeof setTimeout> | undefined;
  const pending = new Map<number, (outcome: Outcome<any>) => void>();

  /** 今の接続を手放す。閉じるのを待たないのは、回線が死んでいると close の通知がなかなか来ないため。 */
  const release = () => {
    const closing = socket;
    socket = null;
    caughtUp = false;
    clearInterval(pingTimer);
    clearTimeout(deadline);
    clearTimeout(retryTimer);
    for (const resolve of pending.values()) resolve({ ok: false, error: "disconnected" });
    pending.clear();
    closing?.close();
  };

  const lose = async () => {
    release();
    onStatus("offline");
    const diagnosis = await diagnose();
    // 調べている間に、止められたか、別のきっかけで繋ぎ直されていれば任せる。
    if (!running || socket) return;
    if (diagnosis !== "retry") {
      running = false;
      onStatus(diagnosis);
      return;
    }
    const wait = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** failures++);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, wait * (0.5 + Math.random() / 2));
  };

  const expectFrame = () => {
    clearTimeout(deadline);
    deadline = setTimeout(lose, TIMEOUT_MS);
  };

  const ping = () => {
    socket!.send("ping");
    expectFrame();
  };

  const connect = () => {
    release();
    const ws = open(cursor);
    socket = ws;
    expectFrame();
    ws.addEventListener("message", (event) => {
      if (socket !== ws) return;
      clearTimeout(deadline);
      if (event.data !== "pong") receive(JSON.parse(event.data));
    });
    ws.addEventListener("close", () => {
      if (socket === ws) void lose();
    });
  };

  const receive = (frame: ServerFrame) => {
    switch (frame.type) {
      case "hello":
        onHello(frame.participant);
        expectFrame();
        return;
      case "message":
        // 追いつきの途中では進めない。途中で切れたときに、残りを飛ばしてしまうため。
        if (caughtUp && (cursor === null || cursor < frame.message.id)) cursor = frame.message.id;
        else if (!caughtUp) expectFrame();
        onMessage(frame.message);
        return;
      case "caught_up":
        cursor = frame.cursor;
        if (frame.more) {
          connect();
          return;
        }
        caughtUp = true;
        onCaughtUp?.(cursor);
        failures = 0;
        pingTimer = setInterval(ping, PING_INTERVAL_MS);
        onStatus("online");
        return;
      case "read":
        onRead?.(frame.roomId, frame.reading);
        return;
      case "retracted":
        if (!caughtUp) expectFrame();
        onRetracted?.(frame.messages);
        return;
      case "working":
        onWorking?.(frame.roomId, frame.participantIds);
        return;
      case "result": {
        const id = frame.id as number;
        pending.get(id)?.(frame.result as Outcome);
        pending.delete(id);
      }
    }
  };

  return {
    start() {
      if (running) return;
      running = true;
      onStatus("connecting");
      connect();
    },
    stop() {
      running = false;
      release();
    },
    /** 画面に戻ったときや回線が戻ったときに呼ぶ。待っていれば今すぐ繋ぎ、繋がっていれば生きているかを確かめる。 */
    wake() {
      if (!running) return;
      if (!socket) connect();
      else if (caughtUp) ping();
    },
    /** フレームを送って返事を待つ。繋がっていなければ、送らずに `not_connected` を返す。 */
    request<T extends object>(frame: { type: string } & Record<string, unknown>): Promise<Outcome<T>> {
      const ws = socket;
      if (!ws || !caughtUp) return Promise.resolve({ ok: false, error: "not_connected" });
      const id = ++nextFrameId;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        ws.send(JSON.stringify({ ...frame, id }));
        expectFrame();
      });
    },
  };
};

export type Connection = ReturnType<typeof createConnection>;
