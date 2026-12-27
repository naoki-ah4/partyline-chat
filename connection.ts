import * as v from "valibot";
import type { Credential } from "./auth/credential";
import type { Participant } from "./db/participants";
import { HistoryInput, PostInput, type MessageView } from "./messages/messages";
import { MarkReadInput, type Reading } from "./messages/reading";
import { RetractInput } from "./messages/retraction";
import { PauseInput, RefillInput, ResumeInput } from "./rooms/control";
import { WorkingInput } from "./rooms/working";

// WebSocket のプロトコル。フレームはすべて JSON。人間とエージェントで共通。
//
// サーバーから:
//   { type: "hello", participant }     接続した直後に1回
//   { type: "caught_up", cursor, more } hello と追いつきの後に1回。cursor は、次に繋ぐときの after に使う ID
//   { type: "message", message }       届けるメッセージ。形は history が返すものと同じ
//   { type: "result", id, result }     クライアントのフレームへの返事。id は送られてきたものをそのまま返す
//   { type: "read", roomId, reading } 自分の既読の状態が変わった。別の端末で読んだときにも届く
//   { type: "retracted", messages }   メッセージが取り消された。中身は { id, roomId } の配列。after を付けて繋いだ直後にも、最近の分が届く
//   { type: "working", roomId, participantIds } ルームで作業しているエージェントが変わった。人間にだけ届く
// クライアントから:
//   { type: "post", id, roomId, body }
//   { type: "history", id, roomId?, after?, before?, limit? }
//   { type: "read", id, roomId, messageId }
//   { type: "retract", id, messageId }        自分のメッセージを取り消す。人間だけ
//   { type: "working", id, roomIds }          エージェントが、いま作業しているルームのすべてを知らせる
//   { type: "pause" | "resume", id, roomId }   roomId が null なら全ルーム
//   { type: "refill", id, roomId }
//
// 接続するときに `?after=<メッセージ ID>` を付けると、それより後に届くはずだった分を先に送る。
// caught_up の more が true なら、まだ続きがある。cursor を after に付けて繋ぎ直すと、続きから届く。

/** Worker が Durable Object に Credential を渡すためのヘッダー。外から来た同名のヘッダーは、Worker が必ず上書きする。 */
const CREDENTIAL_HEADER = "X-Partyline-Credential";

/** WebSocket の upgrade を Durable Object に回すリクエストを作る。 */
export const withCredential = (request: Request, credential: Credential) => {
  const headers = new Headers(request.headers);
  headers.set(CREDENTIAL_HEADER, encodeURIComponent(JSON.stringify(credential)));
  return new Request(request, { headers });
};

export const credentialOf = (request: Request): Credential | null => {
  const value = request.headers.get(CREDENTIAL_HEADER);
  return value ? JSON.parse(decodeURIComponent(value)) : null;
};

const FrameId = v.union([v.string(), v.number()]);

export const ClientFrame = v.variant("type", [
  v.object({ type: v.literal("post"), id: FrameId, ...PostInput.entries }),
  v.object({ type: v.literal("history"), id: FrameId, ...HistoryInput.entries }),
  v.object({ type: v.literal("read"), id: FrameId, ...MarkReadInput.entries }),
  v.object({ type: v.literal("retract"), id: FrameId, ...RetractInput.entries }),
  v.object({ type: v.literal("working"), id: FrameId, ...WorkingInput.entries }),
  v.object({ type: v.literal("pause"), id: FrameId, ...PauseInput.entries }),
  v.object({ type: v.literal("resume"), id: FrameId, ...ResumeInput.entries }),
  v.object({ type: v.literal("refill"), id: FrameId, ...RefillInput.entries }),
]);

export type ServerFrame =
  | { type: "hello"; participant: Pick<Participant, "id" | "kind" | "handle"> }
  | { type: "caught_up"; cursor: string; more: boolean }
  | { type: "message"; message: MessageView }
  | { type: "read"; roomId: string; reading: Reading }
  | { type: "retracted"; messages: { id: string; roomId: string }[] }
  | { type: "working"; roomId: string; participantIds: string[] }
  | { type: "result"; id: string | number | null; result: object };

/** 接続のたびに、追いつきで送る件数の上限。足りない分は、繋ぎ直して続きを取る。 */
export const CATCH_UP_LIMIT = 200;

/** どの ID よりも小さい ID。まだメッセージが1つもないときの cursor に使う。 */
export const FIRST_CURSOR = "0".repeat(26);

/** 認証できなくなった接続を閉じるときのコード。 */
export const CLOSE_UNAUTHENTICATED = 4401;
