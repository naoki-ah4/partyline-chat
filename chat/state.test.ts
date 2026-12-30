import { expect, test } from "vitest";
import { SYSTEM_ID } from "../db/ids";
import { initialState, markRead, mergeMessages, receiveHistory, receiveMessage, receiveReading, receiveRooms, removeMessages, restoreBody, startViewing, unreadCount, type ChatState } from "./state";
import type { MessageView, Room } from "./types";

const message = (id: string, { roomId = "r1", author = "a1" } = {}): MessageView => ({
  id,
  roomId,
  author: { id: author, handle: author },
  audience: "room",
  body: id,
  mentions: [],
  attachments: [],
});
const room = (id: string, joined = true): Room => ({ id, kind: "room", name: id, paused: false, archived: false, joined, joinedAfter: null, members: [], reading: joined ? { readUpTo: null, unread: 0, asOf: null } : null });
const ids = (state: ChatState, roomId = "r1") => state.timelines[roomId]?.messages.map(({ id }) => id);

test("重なって届いたメッセージは1つにまとめ、ID 順に並べる", () => {
  const merged = mergeMessages([message("3"), message("5")], [message("1"), message("3"), message("4"), message("4")]);
  expect(merged.map(({ id }) => id)).toEqual(["1", "3", "4", "5"]);
});

test("増えるものがなければ、同じ配列を返す", () => {
  const current = [message("1")];
  expect(mergeMessages(current, [message("1")])).toBe(current);
});

test("履歴より先に届いたメッセージは、履歴と繋がる", () => {
  const live = receiveMessage(initialState, message("3"));
  expect(live.timelines.r1?.loaded).toBe(false);
  const loaded = receiveHistory(live, "r1", [message("1"), message("2"), message("3")], 50);
  expect(ids(loaded)).toEqual(["1", "2", "3"]);
  expect(loaded.timelines.r1).toMatchObject({ loaded: true, hasOlder: false });
});

test("要求した件数ちょうどなら、まだ古いものがあるとみなす", () => {
  expect(receiveHistory(initialState, "r1", [message("1"), message("2")], 2).timelines.r1?.hasOlder).toBe(true);
});

test("見ていないルームへの、他の人の発言だけを新着に数える", () => {
  const me = { ...initialState, me: { id: "me", kind: "human" as const, handle: "me" } };
  let state = receiveReading(me, "r1", { readUpTo: "0", unread: 3, asOf: "1" });
  state = receiveMessage(state, message("1"));
  state = receiveMessage(state, message("2"));
  state = receiveMessage(state, message("2"));
  state = receiveMessage(state, message("3", { author: "me" }));
  state = receiveMessage(state, message("4", { author: SYSTEM_ID }));
  expect(unreadCount(state, "r1")).toBe(4);
  expect(unreadCount(markRead(state, "r1"), "r1")).toBe(0);
});

test("既読の状態は、一覧と知らせのどちらが先に届いても、進んでいる方になる", () => {
  const listed = (reading: Room["reading"]) => ({ rooms: [{ ...room("r1"), reading }], paused: false });
  let state = receiveRooms(initialState, listed({ readUpTo: "1", unread: 2, asOf: "3" }));
  state = receiveMessage(state, message("4"));
  // 4 が届く前に作られた一覧と、届いた後に作られた一覧。
  expect(unreadCount(receiveRooms(state, listed({ readUpTo: "1", unread: 2, asOf: "3" })), "r1")).toBe(3);
  expect(unreadCount(receiveRooms(state, listed({ readUpTo: "1", unread: 3, asOf: "4" })), "r1")).toBe(3);
  // 読んだことがサーバーに届く前に作られた一覧で、未読に戻らない。
  const read = markRead(state, "r1");
  expect(unreadCount(receiveRooms(read, listed({ readUpTo: "1", unread: 3, asOf: "4" })), "r1")).toBe(0);
  // 別の端末で読んだ。
  expect(unreadCount(receiveReading(state, "r1", { readUpTo: "4", unread: 0, asOf: "4" }), "r1")).toBe(0);
});

test("見始めたときに未読があれば、読んでいた所に線を引く。なければ、前の線をそのままにする", () => {
  let state = receiveReading(initialState, "r1", { readUpTo: "1", unread: 0, asOf: "1" });
  state = receiveMessage(receiveMessage(state, message("1")), message("2"));
  state = startViewing(state, "r1");
  expect(state.divider).toEqual({ roomId: "r1", after: "1" });
  expect(unreadCount(state, "r1")).toBe(0);
  expect(startViewing(state, "r1")).toBe(state);
});

test("参加していないルームのメッセージは捨てる", () => {
  let state = receiveMessage(initialState, message("1"));
  state = receiveMessage(state, message("2", { roomId: "r2" }));
  state = receiveRooms(state, { rooms: [room("r1"), room("r2", false)], paused: true });
  expect(Object.keys(state.timelines)).toEqual(["r1"]);
  expect(Object.keys(state.readings)).toEqual(["r1"]);
  expect(state.paused).toBe(true);
});

test("外れてから参加し直したルームは、抜けた分があるので読み直す", () => {
  let state = receiveRooms(initialState, { rooms: [room("r1")], paused: false });
  state = receiveHistory(state, "r1", [message("1")], 50);
  expect(ids(receiveRooms(state, { rooms: [room("r1")], paused: false }))).toEqual(["1"]);
  state = receiveRooms(state, { rooms: [{ ...room("r1"), joinedAfter: "2" }], paused: false });
  expect(state.timelines.r1).toBeUndefined();
});

test("取り消されたメッセージを除く。手元になければ、同じ状態を返す", () => {
  const state = receiveHistory(initialState, "r1", [message("1"), message("2")], 50);
  expect(ids(removeMessages(state, [{ id: "1", roomId: "r1" }]))).toEqual(["2"]);
  expect(removeMessages(state, [{ id: "9", roomId: "r1" }, { id: "1", roomId: "r2" }])).toBe(state);
});

test("取り消しで未読だけが減った状態も受け取る", () => {
  const state = receiveReading(initialState, "r1", { readUpTo: "1", unread: 2, asOf: "3" });
  expect(unreadCount(receiveReading(state, "r1", { readUpTo: "1", unread: 1, asOf: "3" }), "r1")).toBe(1);
});

test("取り消した本文は、書きかけの前に戻す", () => {
  const once = restoreBody(initialState, "r1", "書きか");
  expect(once.composers.r1).toMatchObject({ text: "書きか", restored: { count: 1, end: 3 } });
  expect(restoreBody(once, "r1", "前").composers.r1).toMatchObject({ text: "前\n書きか", restored: { count: 2, end: 1 } });
});
