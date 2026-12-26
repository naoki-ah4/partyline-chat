import { SYSTEM_ID } from "../db/ids";
import { api, diagnose } from "./api";
import { createConnection } from "./connection";
import { emptyTimeline, failHistory, initialState, markSeen, receiveHistory, receiveMessage, receiveRooms, type ChatState } from "./state";
import type { HistoryResult, PostResult } from "./types";

const HISTORY_LIMIT = 50;

/** 画面全体で1つ持つ、チャットの状態と操作。React からは `useSyncExternalStore` で読む。 */
export const createChatClient = () => {
  let state = initialState;
  const listeners = new Set<() => void>();
  /** いま開いているルーム。 */
  let current: string | null = null;
  const loading = new Set<string>();
  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;
  /** ルームごとの書きかけの本文。ルームを移っても消えないようにする。 */
  const drafts = new Map<string, string>();

  const update = (next: ChatState) => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  const connection = createConnection({
    open: (after) => new WebSocket(`/human/ws${after ? `?after=${after}` : ""}`),
    diagnose,
    onStatus(status) {
      update({ ...state, status });
      if (status !== "online") return;
      void refresh();
      if (current) void loadLatest(current);
    },
    onHello: (me) => update({ ...state, me }),
    onMessage(message) {
      update(receiveMessage(state, message, message.roomId === current && document.visibilityState === "visible"));
      // 停止や再開は `system` の記録として届く。知らないルームや参加者は、一覧を取ったあとに増えたもの。
      const known =
        state.rooms?.some((room) => room.id === message.roomId) && state.participants?.some(({ id }) => id === message.author.id);
      if (message.author.id === SYSTEM_ID || !known) void refresh();
    },
  });

  /** ルームと参加者の一覧を取り直す。取得中に呼ばれたら、終わってからもう一度取る。 */
  const refresh = (): Promise<void> => {
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    refreshing = (async () => {
      do {
        refreshAgain = false;
        const [rooms, participants] = await Promise.all([api.rooms(), api.participants()]);
        let next = state;
        if (rooms.ok) next = receiveRooms(next, rooms);
        if (participants.ok) next = { ...next, participants: participants.participants };
        update(next);
      } while (refreshAgain);
      refreshing = null;
    })();
    return refreshing;
  };

  const loadHistory = async (roomId: string, before?: string) => {
    if (loading.has(roomId)) return;
    loading.add(roomId);
    const result = await connection.request<HistoryResult>({ type: "history", roomId, before, limit: HISTORY_LIMIT });
    loading.delete(roomId);
    if (result.ok) update(receiveHistory(state, roomId, result.messages, HISTORY_LIMIT));
    // 切れただけなら、繋ぎ直したときに取り直す。
    else if (result.error !== "disconnected") update(failHistory(state, roomId, result.error));
  };

  const loadLatest = async (roomId: string) => {
    if (!state.timelines[roomId]?.loaded) await loadHistory(roomId);
  };

  const onVisible = () => {
    if (document.visibilityState !== "visible") return;
    if (current) update(markSeen(state, current));
    connection.wake();
    if (state.status === "online") void refresh();
  };

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** 繋ぎ始める。戻り値を呼ぶと止まる。 */
    start() {
      connection.start();
      document.addEventListener("visibilitychange", onVisible);
      window.addEventListener("online", connection.wake);
      return () => {
        connection.stop();
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("online", connection.wake);
      };
    },
    refresh,
    /** ルームを開く。戻り値を呼ぶと閉じる。 */
    openRoom(roomId: string) {
      current = roomId;
      update(markSeen(state, roomId));
      if (state.status === "online") void loadLatest(roomId);
      return () => {
        if (current === roomId) current = null;
      };
    },
    loadLatest,
    loadOlder(roomId: string) {
      const { messages, hasOlder } = state.timelines[roomId] ?? emptyTimeline;
      return hasOlder ? loadHistory(roomId, messages[0]?.id) : Promise.resolve();
    },
    drafts,
    post: (roomId: string, body: string) => connection.request<PostResult>({ type: "post", roomId, body }),
    /** 停止と再開。roomId が null なら全ルーム。結果は `system` の記録が届いて画面に反映されるが、ルームが1つもなければ記録もないので、ここでも取り直す。 */
    async control(type: "pause" | "resume" | "refill", roomId: string | null) {
      const result = await connection.request({ type, roomId });
      if (result.ok) void refresh();
      return result;
    },
  };
};

export type ChatClient = ReturnType<typeof createChatClient>;
