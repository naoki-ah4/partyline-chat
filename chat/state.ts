import { SYSTEM_ID } from "../db/ids";
import type { Status } from "./connection";
import type { Me, MessageView, ParticipantView, Reading, Reason, Room } from "./types";

/**
 * 1つのルームについて、手元にあるメッセージ。
 * 古い順で、最初のものから最新までの間に抜けはない。さらに古いものは、先頭の ID より前を取れば続く。
 */
export type Timeline = {
  messages: MessageView[];
  /** 履歴を1回でも取ったか。取るまでは、繋いだ後に届いた分しか入っていない。 */
  loaded: boolean;
  hasOlder: boolean;
  /** 履歴の取得に失敗した理由。 */
  error: Reason | null;
};

export type Notice = { kind: "error" | "info"; text: string };
/** 入力欄に付けた添付。`key` は画面の中だけで使う。アップロードが済むと `id` が入る。 */
export type PendingAttachment = { key: string; name: string; size: number; status: "uploading" | "ready" | "failed"; id?: string };
export type ComposerState = {
  text: string;
  sending: boolean;
  notice: Notice | null;
  attachments: PendingAttachment[];
  /** 取り消した本文を入力欄に戻した回数と、その本文の終わり。変わったら、そこから書き直せるようにする。 */
  restored?: { count: number; end: number };
};

export type ChatState = {
  status: Status;
  me: Me | null;
  /** ルームと参加者は、最初の取得が終わるまで null。 */
  rooms: Room[] | null;
  participants: ParticipantView[] | null;
  /** 非常停止中か。 */
  paused: boolean;
  timelines: Record<string, Timeline>;
  /** 入力欄。返事を待つ間にルームを移っても、戻ったときに続きから始められるよう、画面の部品ではなくここで持つ。 */
  composers: Record<string, ComposerState>;
  /** ログインが切れているか。WebSocket は、ログインが切れても繋がったままのことがある。 */
  signedOut: boolean;
  /** 参加しているルームの、既読の状態。件数は `unreadCount` で求める。 */
  readings: Record<string, Reading>;
  /** 「ここから未読」の線。このルームの、`after` より後が未読だった。読んだあとも、見ている間は残す。 */
  divider: { roomId: string; after: string } | null;
  /** ルームごとの、作業しているエージェントの ID。 */
  working: Record<string, string[]>;
};

export const initialState: ChatState = {
  status: "connecting",
  me: null,
  rooms: null,
  participants: null,
  paused: false,
  timelines: {},
  composers: {},
  signedOut: false,
  readings: {},
  divider: null,
  working: {},
};

export const emptyTimeline: Timeline = { messages: [], loaded: false, hasOlder: false, error: null };

export const emptyComposer: ComposerState = { text: "", sending: false, notice: null, attachments: [] };

export const changeComposer = (state: ChatState, roomId: string, change: Partial<ComposerState>): ChatState => ({
  ...state,
  composers: { ...state.composers, [roomId]: { ...(state.composers[roomId] ?? emptyComposer), ...change } },
});

/** ID で重複を除き、ID 順に並べる。追いつきと履歴では、同じメッセージが重なって届く。 */
export const mergeMessages = (current: MessageView[], incoming: MessageView[]) => {
  const last = current.at(-1);
  const known = new Set(current.map((message) => message.id));
  const added = incoming.filter((message) => !known.has(message.id) && known.add(message.id));
  if (added.length === 0) return current;
  const merged = [...current, ...added];
  const inOrder = added.length === 1 && (!last || last.id < added[0]!.id);
  return inOrder ? merged : merged.sort((a, b) => (a.id < b.id ? -1 : 1));
};

const withTimeline = (state: ChatState, roomId: string, change: (timeline: Timeline) => Timeline): ChatState => ({
  ...state,
  timelines: { ...state.timelines, [roomId]: change(state.timelines[roomId] ?? emptyTimeline) },
});

/** 届いたメッセージを足す。 */
export const receiveMessage = (state: ChatState, message: MessageView): ChatState => {
  if (state.timelines[message.roomId]?.messages.some(({ id }) => id === message.id)) return state;
  return withTimeline(state, message.roomId, (timeline) => ({ ...timeline, messages: mergeMessages(timeline.messages, [message]) }));
};

/** 取り消されたメッセージを除く。 */
export const removeMessages = (state: ChatState, removed: { id: string; roomId: string }[]) =>
  removed.reduce((next, { id, roomId }) => {
    if (!next.timelines[roomId]?.messages.some((message) => message.id === id)) return next;
    return withTimeline(next, roomId, (timeline) => ({ ...timeline, messages: timeline.messages.filter((message) => message.id !== id) }));
  }, state);

/** 取り消した本文を入力欄に戻す。書きかけがあれば、その前に足す。 */
export const restoreBody = (state: ChatState, roomId: string, body: string): ChatState => {
  const { text, restored } = state.composers[roomId] ?? emptyComposer;
  return changeComposer(state, roomId, { text: text.trim() ? `${body}\n${text}` : body, restored: { count: (restored?.count ?? 0) + 1, end: body.length } });
};

/** 取得した履歴を足す。`limit` は要求した件数で、それより少なければ、もう古いものはない。 */
export const receiveHistory = (state: ChatState, roomId: string, messages: MessageView[], limit: number) =>
  withTimeline(state, roomId, (timeline) => ({
    messages: mergeMessages(timeline.messages, messages),
    loaded: true,
    hasOlder: messages.length === limit,
    error: null,
  }));

export const failHistory = (state: ChatState, roomId: string, error: Reason) => withTimeline(state, roomId, (timeline) => ({ ...timeline, error }));

const later = (a: string | null, b: string | null) => ((a ?? "") > (b ?? "") ? a : b);

/** `after` より後の、未読に数えるメッセージ。自分の発言と、停止などの記録は数えない。 */
export const unreadAfter = (state: ChatState, roomId: string, after: string | null) =>
  (state.timelines[roomId]?.messages ?? []).filter(({ id, author }) => id > (after ?? "") && author.id !== SYSTEM_ID && author.id !== state.me?.id);

/** 未読の件数。サーバーが数えた分に、その後に届いた分を足す。 */
export const unreadCount = (state: ChatState, roomId: string) => {
  const reading = state.readings[roomId];
  return reading ? reading.unread + unreadAfter(state, roomId, later(reading.asOf, reading.readUpTo)).length : 0;
};

/** 既読の状態は、一覧と WebSocket の両方から、順不同で届く。進んでいる方を採る。同じなら、取り消しで件数だけが減っていることがあるので、届いた方を採る。 */
const newer = (current: Reading | undefined, incoming: Reading) => {
  if (!current || (incoming.readUpTo ?? "") > (current.readUpTo ?? "")) return incoming;
  return incoming.readUpTo === current.readUpTo && (incoming.asOf ?? "") >= (current.asOf ?? "") ? incoming : current;
};

export const receiveReading = (state: ChatState, roomId: string, reading: Reading): ChatState => ({
  ...state,
  readings: { ...state.readings, [roomId]: newer(state.readings[roomId], reading) },
});

/** 手元にある分を、すべて読んだことにする。変わらなければ、同じ状態を返す。 */
export const markRead = (state: ChatState, roomId: string): ChatState => {
  const reading = state.readings[roomId];
  const latest = state.timelines[roomId]?.messages.at(-1)?.id;
  if (!reading || !latest || latest <= (reading.readUpTo ?? "")) return state;
  return { ...state, readings: { ...state.readings, [roomId]: { readUpTo: latest, unread: 0, asOf: latest } } };
};

/** ルームを見始めたとき。未読があれば、その先頭に線を引いてから、読んだことにする。 */
export const startViewing = (state: ChatState, roomId: string): ChatState => {
  if (unreadCount(state, roomId) === 0) return markRead(state, roomId);
  return markRead({ ...state, divider: { roomId, after: state.readings[roomId]!.readUpTo ?? "" } }, roomId);
};

/**
 * ルームの一覧を差し替える。
 * 参加していないルームと、参加し直したルームのメッセージは捨てる。外れていた間の分が、抜けたまま残らないように。
 */
export const receiveRooms = (state: ChatState, { rooms, paused }: { rooms: Room[]; paused: boolean }): ChatState => {
  const previous = new Map(state.rooms?.map((room) => [room.id, room]));
  const continuing = new Set(
    rooms
      .filter((room) => {
        const before = previous.get(room.id);
        return room.joined && (!before?.joined || before.joinedAfter === room.joinedAfter);
      })
      .map((room) => room.id),
  );
  const keep = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([roomId]) => continuing.has(roomId)));
  const readings = Object.fromEntries(
    rooms.flatMap(({ id, reading }) => (reading ? [[id, newer(continuing.has(id) ? state.readings[id] : undefined, reading)]] : [])),
  );
  return { ...state, rooms, paused, timelines: keep(state.timelines), readings };
};
