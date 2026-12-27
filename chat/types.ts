import type { ServerFrame } from "../connection";
import type { history, post } from "../messages/messages";
import type { listParticipants } from "../participants/participants";
import type { Failure } from "../result";
import type { listRooms } from "../rooms/rooms";
import type { getSettings } from "../settings/settings";

// クライアント(画面と `agents/`)が扱うデータの型。サーバーの戻り値から取るので、形が変われば型チェックで気付ける。

type ResultOf<Method extends (...args: any[]) => unknown> = Extract<ReturnType<Method>, { ok: true }>;

export type { MessageView } from "../messages/messages";
export type { Reading } from "../messages/reading";
export type Rooms = ResultOf<typeof listRooms>;
export type Room = Rooms["rooms"][number];
export type ParticipantView = ResultOf<typeof listParticipants>["participants"][number];
export type Me = Extract<ServerFrame, { type: "hello" }>["participant"];
export type Settings = ResultOf<typeof getSettings>["settings"];
export type PostResult = ResultOf<typeof post>;
export type HistoryResult = ResultOf<typeof history>;

/**
 * サーバーに届く前後の失敗。
 * `not_connected` は、繋がっていないので送らなかった。`disconnected` は、返事を受け取れず、届いたかどうか分からない。
 */
export type Reason = Failure["error"] | "not_connected" | "disconnected";
export type Outcome<T extends object = object> = (T & { ok: true }) | { ok: false; error: Reason };
