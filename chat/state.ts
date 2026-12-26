import { SYSTEM_ID } from "../db/ids";
import type { Status } from "./connection";
import type { Me, MessageView, ParticipantView, Reason, Room } from "./types";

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

export type ChatState = {
  status: Status;
  me: Me | null;
  /** ルームと参加者は、最初の取得が終わるまで null。 */
  rooms: Room[] | null;
  participants: ParticipantView[] | null;
  /** 非常停止中か。 */
  paused: boolean;
  timelines: Record<string, Timeline>;
  /** この画面を開いてから届いて、まだ見ていない件数。 */
  unread: Record<string, number>;
};

export const initialState: ChatState = {
  status: "connecting",
  me: null,
  rooms: null,
  participants: null,
  paused: false,
  timelines: {},
  unread: {},
};

export const emptyTimeline: Timeline = { messages: [], loaded: false, hasOlder: false, error: null };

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

/** 届いたメッセージを足す。`seen` は、いま見ているルームに届いたか。 */
export const receiveMessage = (state: ChatState, message: MessageView, seen: boolean): ChatState => {
  if (state.timelines[message.roomId]?.messages.some(({ id }) => id === message.id)) return state;

  const next = withTimeline(state, message.roomId, (timeline) => ({ ...timeline, messages: mergeMessages(timeline.messages, [message]) }));
  if (seen || message.author.id === SYSTEM_ID || message.author.id === state.me?.id) return next;
  return { ...next, unread: { ...next.unread, [message.roomId]: (next.unread[message.roomId] ?? 0) + 1 } };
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

export const markSeen = (state: ChatState, roomId: string): ChatState => {
  if (!state.unread[roomId]) return state;
  const { [roomId]: _seen, ...unread } = state.unread;
  return { ...state, unread };
};

/** ルームの一覧を差し替える。参加していないルームのメッセージは捨てる。外れていた間の分が抜けたまま残らないように。 */
export const receiveRooms = (state: ChatState, { rooms, paused }: { rooms: Room[]; paused: boolean }): ChatState => {
  const joined = new Set(rooms.filter((room) => room.joined).map((room) => room.id));
  const keep = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([roomId]) => joined.has(roomId)));
  return { ...state, rooms, paused, timelines: keep(state.timelines), unread: keep(state.unread) };
};
