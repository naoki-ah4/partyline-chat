import { expect, test } from "vitest";
import { SYSTEM_ID } from "../db/ids";
import { initialState, markSeen, mergeMessages, receiveHistory, receiveMessage, receiveRooms, type ChatState } from "./state";
import type { MessageView, Room } from "./types";

const message = (id: string, { roomId = "r1", author = "a1" } = {}): MessageView => ({
  id,
  roomId,
  author: { id: author, handle: author },
  audience: "room",
  body: id,
  mentions: [],
});
const room = (id: string, joined = true): Room => ({ id, kind: "room", name: id, paused: false, archived: false, joined, joinedAfter: null, members: [] });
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
  const live = receiveMessage(initialState, message("3"), true);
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
  let state = receiveMessage(me, message("1"), true);
  state = receiveMessage(state, message("2"), false);
  state = receiveMessage(state, message("2"), false);
  state = receiveMessage(state, message("3", { author: "me" }), false);
  state = receiveMessage(state, message("4", { author: SYSTEM_ID }), false);
  expect(state.unread).toEqual({ r1: 1 });
  expect(markSeen(state, "r1").unread).toEqual({});
});

test("参加していないルームのメッセージは捨てる", () => {
  let state = receiveMessage(initialState, message("1"), false);
  state = receiveMessage(state, message("2", { roomId: "r2" }), false);
  state = receiveRooms(state, { rooms: [room("r1"), room("r2", false)], paused: true });
  expect(Object.keys(state.timelines)).toEqual(["r1"]);
  expect(state.unread).toEqual({ r1: 1 });
  expect(state.paused).toBe(true);
});

test("外れてから参加し直したルームは、抜けた分があるので読み直す", () => {
  let state = receiveRooms(initialState, { rooms: [room("r1")], paused: false });
  state = receiveHistory(state, "r1", [message("1")], 50);
  expect(ids(receiveRooms(state, { rooms: [room("r1")], paused: false }))).toEqual(["1"]);
  state = receiveRooms(state, { rooms: [{ ...room("r1"), joinedAfter: "2" }], paused: false });
  expect(state.timelines.r1).toBeUndefined();
});
