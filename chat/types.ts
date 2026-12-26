import type { Failure } from "../result";
import type { ServerFrame, Workspace } from "../workspace";

// 画面が扱うデータの型。サーバーの戻り値から取るので、形が変われば型チェックで気付ける。

type Success<T> = Extract<Awaited<T>, { ok: true }>;
type ResultOf<Method extends "post" | "history" | "listRooms" | "listParticipants"> = Success<ReturnType<Workspace[Method]>>;

export type { MessageView } from "../messages/messages";
export type Rooms = ResultOf<"listRooms">;
export type Room = Rooms["rooms"][number];
export type ParticipantView = ResultOf<"listParticipants">["participants"][number];
export type Me = Extract<ServerFrame, { type: "hello" }>["participant"];
export type PostResult = ResultOf<"post">;
export type HistoryResult = ResultOf<"history">;

/**
 * サーバーに届く前後の失敗。
 * `not_connected` は、繋がっていないので送らなかった。`disconnected` は、返事を受け取れず、届いたかどうか分からない。
 */
export type Reason = Failure["error"] | "not_connected" | "disconnected";
export type Outcome<T extends object = object> = (T & { ok: true }) | { ok: false; error: Reason };
