import { SYSTEM_ID } from "../db/ids";
import { api, diagnose, uploadFile } from "./api";
import { createConnection } from "./connection";
import { explain } from "./errors";
import { changeComposer, emptyTimeline, failHistory, initialState, emptyComposer, markRead, receiveHistory, receiveMessage, receiveReading, receiveRooms, removeMessages, restoreBody, startViewing, type ChatState, type ComposerState } from "./state";
import type { HistoryResult, MessageView, PostResult } from "./types";

const HISTORY_LIMIT = 50;
/** 既読位置をサーバーに送る間隔。次々に届いても、書き込みが増えすぎないように。 */
const READ_INTERVAL_MS = 3_000;
const REFRESH_RETRY_MIN_MS = 1_000;
const REFRESH_RETRY_MAX_MS = 30_000;

/** 画面全体で1つ持つ、チャットの状態と操作。React からは `useSyncExternalStore` で読む。 */
export const createChatClient = () => {
  let state = initialState;
  const listeners = new Set<() => void>();
  /** いま開いているルーム。 */
  let current: string | null = null;
  /** いま開いているルームを、見始めたか。一覧と履歴の両方が揃うまでは、どこから未読かが分からない。 */
  let viewing = false;
  /** 既読位置を、まだサーバーに送っていないルーム。 */
  const unsent = new Set<string>();
  let readTimer: ReturnType<typeof setTimeout> | undefined;
  const loading = new Set<string>();
  let refreshing: Promise<void> | null = null;
  let refreshAgain = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let refreshFailures = 0;

  const update = (next: ChatState) => {
    if (next === state) return;
    state = next;
    for (const listener of listeners) listener();
  };

  /** 見ているルームの、届いている分を既読にする。 */
  const read = () => {
    if (!current || document.visibilityState !== "visible") return;
    if (!state.timelines[current]?.loaded || !state.readings[current]) return;
    const before = state.readings[current];
    update(viewing ? markRead(state, current) : startViewing(state, current));
    viewing = true;
    if (state.readings[current] === before) return;
    unsent.add(current);
    if (!readTimer) sendReads();
  };

  const sendReads = () => {
    clearTimeout(readTimer);
    readTimer = undefined;
    if (unsent.size === 0) return;
    for (const roomId of [...unsent]) {
      unsent.delete(roomId);
      const messageId = state.readings[roomId]?.readUpTo;
      if (!messageId) continue;
      void connection.request({ type: "read", roomId, messageId }).then((result) => {
        // 切れていたら、繋ぎ直したときに送る。
        if (!result.ok && (result.error === "not_connected" || result.error === "disconnected")) unsent.add(roomId);
      });
    }
    readTimer = setTimeout(sendReads, READ_INTERVAL_MS);
  };

  const connection = createConnection({
    open: (after) => new WebSocket(`/human/ws${after ? `?after=${after}` : ""}`),
    diagnose,
    onStatus(status) {
      update({ ...state, status });
      if (status !== "online") return;
      void refresh();
      if (current) void loadLatest(current);
      sendReads();
    },
    // 切れている間に終わった作業は、知らせが届かない。繋ぎ直すたびに、いったん空にする。
    onHello: (me) => update({ ...state, me, working: {} }),
    onMessage(message) {
      update(receiveMessage(state, message));
      if (message.roomId === current) read();
      // 停止や再開は `system` の記録として届く。参加していないはずのルームや知らない参加者は、一覧を取ったあとに変わったもの。
      const known =
        state.rooms?.some((room) => room.id === message.roomId && room.joined) && state.participants?.some(({ id }) => id === message.author.id);
      if (message.author.id === SYSTEM_ID || !known) void refresh();
    },
    onRetracted(messages) {
      update(removeMessages(state, messages));
      // 未読の件数は、サーバーが数え直す。
      void refresh();
    },
    onWorking: (roomId, participantIds) => update({ ...state, working: { ...state.working, [roomId]: participantIds } }),
    onRead: (roomId, reading) => update(receiveReading(state, roomId, reading)),
  });

  /** ルームと参加者の一覧を取り直す。取得中に呼ばれたら、終わってからもう一度取る。 */
  const refresh = (): Promise<void> => {
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    clearTimeout(refreshTimer);
    refreshing = (async () => {
      do {
        refreshAgain = false;
        const [rooms, participants] = await Promise.all([api.rooms(), api.participants()]);
        let next = state;
        if (rooms.ok) next = receiveRooms(next, rooms);
        if (participants.ok) next = { ...next, participants: participants.participants };
        const errors = [rooms, participants].flatMap((result) => (result.ok ? [] : [result.error]));
        update({ ...next, signedOut: errors.includes("unauthenticated") });
        read();
        refreshFailures = errors.length > 0 ? refreshFailures + 1 : 0;
      } while (refreshAgain);
      refreshing = null;
      if (state.status !== "online") return;
      // 参加し直したルームは、読み直すために捨てられている。
      if (current && state.rooms?.some((room) => room.id === current && room.joined)) void loadLatest(current);
      if (refreshFailures > 0 && !state.signedOut) {
        refreshTimer = setTimeout(refresh, Math.min(REFRESH_RETRY_MAX_MS, REFRESH_RETRY_MIN_MS * 2 ** (refreshFailures - 1)));
      }
    })();
    return refreshing;
  };

  const loadHistory = async (roomId: string, before?: string): Promise<void> => {
    if (loading.has(roomId)) return;
    loading.add(roomId);
    const base = state.timelines[roomId];
    const result = await connection.request<HistoryResult>({ type: "history", roomId, before, limit: HISTORY_LIMIT });
    loading.delete(roomId);
    // 待っている間に、参加し直して手元の分が捨てられていれば、続きにはならない。最新から取り直す。
    if (before && base?.loaded && !state.timelines[roomId]?.loaded) return loadHistory(roomId);
    if (result.ok) {
      update(receiveHistory(state, roomId, result.messages, HISTORY_LIMIT));
      read();
    }
    // 切れただけなら、繋ぎ直したときに取り直す。
    else if (result.error !== "disconnected" && result.error !== "not_connected") update(failHistory(state, roomId, result.error));
  };

  const loadLatest = async (roomId: string) => {
    if (!state.timelines[roomId]?.loaded) await loadHistory(roomId);
  };

  const onVisible = () => {
    if (document.visibilityState !== "visible") {
      // 離れている間に届いた分には、戻ったときに線を引き直す。
      viewing = false;
      sendReads();
      return;
    }
    read();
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
        clearTimeout(refreshTimer);
        clearTimeout(readTimer);
        readTimer = undefined;
        document.removeEventListener("visibilitychange", onVisible);
        window.removeEventListener("online", connection.wake);
      };
    },
    refresh,
    /** ルームを開く。戻り値を呼ぶと閉じる。 */
    openRoom(roomId: string) {
      current = roomId;
      viewing = false;
      update({ ...state, divider: null });
      read();
      if (state.status === "online") void loadLatest(roomId);
      return () => {
        if (current === roomId) current = null;
      };
    },
    /** 履歴の取得に失敗したあとに、もう一度取る。 */
    retryHistory(roomId: string) {
      return state.timelines[roomId]?.loaded ? this.loadOlder(roomId) : loadLatest(roomId);
    },
    loadOlder(roomId: string) {
      const { messages, hasOlder } = state.timelines[roomId] ?? emptyTimeline;
      return hasOlder ? loadHistory(roomId, messages[0]?.id) : Promise.resolve();
    },
    changeComposer: (roomId: string, change: Partial<ComposerState>) => update(changeComposer(state, roomId, change)),
    post: (roomId: string, body: string, attachmentIds: string[] = []) =>
      connection.request<PostResult>({ type: "post", roomId, body, ...(attachmentIds.length > 0 && { attachmentIds }) }),
    /** 選んだファイルを入力欄に付け、アップロードする。待つ間に別のルームへ移っても、結果はそのルームの入力欄に残る。 */
    attach(roomId: string, files: File[]) {
      const added = files.map((file) => ({ file, key: `${Date.now()}-${Math.random()}` }));
      const change = (key: string, next: Partial<ComposerState["attachments"][number]>) => {
        const { attachments } = state.composers[roomId] ?? emptyComposer;
        update(changeComposer(state, roomId, { attachments: attachments.map((item) => (item.key === key ? { ...item, ...next } : item)) }));
      };
      const { attachments } = state.composers[roomId] ?? emptyComposer;
      update(
        changeComposer(state, roomId, {
          attachments: [...attachments, ...added.map(({ file, key }) => ({ key, name: file.name, size: file.size, status: "uploading" as const }))],
        }),
      );
      for (const { file, key } of added) {
        void uploadFile(file).then((result) => {
          change(key, result.ok ? { status: "ready", id: result.attachment.id } : { status: "failed" });
          if (!result.ok) {
            const text = `${file.name} をアップロードできませんでした。${result.error === "invalid" ? "大きすぎる可能性があります。" : explain(result.error)}`;
            update(changeComposer(state, roomId, { notice: { kind: "error", text } }));
          }
        });
      }
    },
    /** 入力欄から添付を外す。上げ終えた中身はサーバーに残るが、投稿しなければ誰にも見えない。 */
    detach(roomId: string, ...keys: string[]) {
      const { attachments } = state.composers[roomId] ?? emptyComposer;
      update(changeComposer(state, roomId, { attachments: attachments.filter((item) => !keys.includes(item.key)) }));
    },
    /** 自分のメッセージを取り消す。添付は入力欄に戻せないので、添付付きのメッセージにはこちらを使う。 */
    async retract({ id, roomId }: MessageView) {
      const result = await connection.request({ type: "retract", messageId: id });
      if (result.ok) return;
      const text =
        result.error === "disconnected"
          ? "接続が切れたため、取り消せたか確認できませんでした。再接続後に、メッセージが残っていないか確認してください。"
          : explain(result.error, { not_connected: "接続していないため、取り消せませんでした。" });
      update(changeComposer(state, roomId, { notice: { kind: "error", text } }));
    },
    /** 自分のメッセージを取り消し、本文を入力欄に戻す。 */
    async rewrite({ id, roomId, body }: MessageView) {
      if ((state.composers[roomId] ?? emptyComposer).sending) return;
      // 待っている間に書いたり送ったりした分と、戻す本文が混ざらないようにする。
      update(changeComposer(state, roomId, { sending: true, notice: null }));
      const result = await connection.request({ type: "retract", messageId: id });
      // 返事の前に切れたときは、取り消せているかもしれない。本文を失わないように、入力欄には戻す。
      const lost = !result.ok && result.error === "disconnected";
      if (result.ok || lost) update(restoreBody(state, roomId, body));
      const text = result.ok
        ? null
        : lost
          ? "接続が切れたため、取り消せたか確認できませんでした。再接続後に、元のメッセージが残っていないか確認してください。"
          : explain(result.error, { not_connected: "接続していないため、取り消せませんでした。" });
      update(changeComposer(state, roomId, { sending: false, notice: text ? { kind: "error", text } : null }));
    },
    /** 停止と再開。roomId が null なら全ルーム。結果は `system` の記録が届いて画面に反映されるが、ルームが1つもなければ記録もないので、ここでも取り直す。 */
    async control(type: "pause" | "resume" | "refill", roomId: string | null) {
      const result = await connection.request({ type, roomId });
      if (result.ok) void refresh();
      return result;
    },
  };
};

export type ChatClient = ReturnType<typeof createChatClient>;
