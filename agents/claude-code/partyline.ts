import { setTimeout as sleep } from "node:timers/promises";
import { createConnection, type Status } from "../../chat/connection";
import type { HistoryResult, Me, MessageView, Outcome, ParticipantView, PostResult, Room, Rooms } from "../../chat/types";

const TIMEOUT_MS = 10_000;
/** 添付の取得は、大きなファイルもあるので長く待つ。 */
const DOWNLOAD_TIMEOUT_MS = 120_000;
const RETRY_MS = 3_000;
const GET_ATTEMPTS = 5;
/** 届いたかどうか分からない投稿を、履歴から探す件数。 */
const RECENT = 30;

const isConnectionFailure = (error: string) => error === "not_connected" || error === "disconnected";

type Options = {
  url: string;
  token: string;
  cursor: string | null;
  onStatus: (status: Status) => void;
  onHello: (me: Me) => void;
  onCaughtUp: (cursor: string) => void;
  onMessage: (message: MessageView) => void;
  onRetracted: (messages: { id: string; roomId: string }[]) => void;
};

/** partyline との通信。WebSocket で受け取り、一覧だけは HTTP で取る。 */
export const connectPartyline = ({ url, token, cursor, onStatus, onHello, onCaughtUp, onMessage, onRetracted }: Options) => {
  const headers = { Authorization: `Bearer ${token}` };
  let me: Me | null = null;
  let working: string[] = [];

  const get = async <T extends object>(path: string): Promise<Outcome<T>> => {
    try {
      const response = await fetch(new URL(`/agent/api${path}`, url), { headers, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS) });
      return (await response.json()) as Outcome<T>;
    } catch {
      return { ok: false, error: "disconnected" };
    }
  };
  const getWithRetry = async <T extends object>(path: string): Promise<Outcome<T>> => {
    for (let attempt = 1; ; attempt++) {
      const result = await get<T>(path);
      if (result.ok || !isConnectionFailure(result.error) || attempt === GET_ATTEMPTS) return result;
      await sleep(RETRY_MS);
    }
  };

  /** 繋がっていて、追いつきも終わっている間だけ解決している。 */
  let setOnline = () => {};
  let online = new Promise<void>((resolve) => (setOnline = resolve));

  const connection = createConnection({
    cursor,
    open: (after) => {
      const target = new URL("/agent/ws", url);
      target.protocol = target.protocol.replace("http", "ws");
      if (after) target.searchParams.set("after", after);
      // ヘッダーを渡せるのは Node の WebSocket だけで、DOM の型にはない。
      return new WebSocket(target, { headers } as unknown as string[]);
    },
    // トークンが失効したか、参加者が無効にされた。繋ぎ直しても戻らない。
    diagnose: async () => {
      const result = await get<Rooms>("/rooms");
      return !result.ok && result.error === "unauthenticated" ? "signed_out" : "retry";
    },
    onStatus(status) {
      if (status === "online") {
        setOnline();
        reportWorking();
      } else online = new Promise((resolve) => (setOnline = resolve));
      onStatus(status);
    },
    onHello(participant) {
      me = participant;
      onHello(participant);
    },
    onCaughtUp,
    onMessage,
    onRetracted,
  });

  /** 画面の表示のためだけなので、届かなくても気にしない。繋ぎ直したときに、もう一度送る。 */
  const reportWorking = () => void connection.request({ type: "working", roomIds: working });

  /** 送って、返事を受け取る。切れていれば待ち、返事の前に切れたら送り直す。何度送っても同じ結果になるものだけに使う。 */
  const ask = async <T extends object>(frame: { type: string } & Record<string, unknown>): Promise<Outcome<T>> => {
    for (;;) {
      await online;
      const result = await connection.request<T>(frame);
      if (result.ok || !isConnectionFailure(result.error)) return result;
      await sleep(RETRY_MS);
    }
  };

  const history = (roomId: string, range: { before?: string; after?: string; limit?: number }) => ask<HistoryResult>({ type: "history", roomId, ...range });

  return {
    start: connection.start,
    stop: connection.stop,
    history,
    /** いま作業しているルームのすべてを知らせる。 */
    setWorking(roomIds: string[]) {
      if (roomIds.length === working.length && roomIds.every((roomId) => working.includes(roomId))) return;
      working = roomIds;
      reportWorking();
    },
    /** 添付の中身。読めないか、何度試しても取れなければ null。 */
    async download(attachmentId: string): Promise<Uint8Array | null> {
      for (let attempt = 1; attempt <= GET_ATTEMPTS; attempt++) {
        try {
          const response = await fetch(new URL(`/agent/api/files/${attachmentId}`, url), { headers, redirect: "error", signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
          if (response.ok) return new Uint8Array(await response.arrayBuffer());
          if (response.status < 500) return null;
        } catch {
          // 繋がらなかった。少し待って、もう一度試す。
        }
        if (attempt < GET_ATTEMPTS) await sleep(RETRY_MS);
      }
      return null;
    },
    rooms: async (): Promise<Room[] | null> => {
      const result = await getWithRetry<Rooms>("/rooms");
      return result.ok ? result.rooms : null;
    },
    participants: async (): Promise<ParticipantView[] | null> => {
      const result = await getWithRetry<{ participants: ParticipantView[] }>("/participants");
      return result.ok ? result.participants : null;
    },
    /** 投稿する。切れていれば、繋がるまで待って送る。 */
    async post(roomId: string, body: string): Promise<Outcome<PostResult>> {
      for (;;) {
        await online;
        const result = await connection.request<PostResult>({ type: "post", roomId, body });
        if (result.ok || !isConnectionFailure(result.error)) return result;
        await sleep(RETRY_MS);
        if (result.error === "not_connected") continue;
        // 返事の前に切れたら、届いているかもしれない。二重に投稿しないように、送り直す前に確かめる。
        const recent = await history(roomId, { limit: RECENT });
        if (!recent.ok) return recent;
        const sent = recent.messages.findLast((message) => message.author.id === me?.id && message.body === body);
        if (sent) return { ok: true, id: sent.id, mentioned: [], unresolved: [], suppressed: [] };
      }
    },
  };
};

export type Partyline = ReturnType<typeof connectPartyline>;
