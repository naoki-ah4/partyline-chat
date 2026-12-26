import { DurableObject } from "cloudflare:workers";
import { eq, max } from "drizzle-orm";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { safeParse, type InferOutput } from "valibot";
import type { Credential } from "./auth/credential";
import { generateToken, hashToken } from "./auth/token";
import { CATCH_UP_LIMIT, ClientFrame, CLOSE_UNAUTHENTICATED, credentialOf } from "./connection";
import { createIdGenerator, Ulid } from "./db/ids";
import migrations from "./db/migrations";
import { resolveParticipant, type Participant } from "./db/participants";
import * as schema from "./db/schema";
import { ensureSystemParticipant } from "./db/system";
import { missedBy, recipientsOf } from "./messages/delivery";
import { history, post, toViews, type HistoryInput, type MessageView, type PostInput } from "./messages/messages";
import {
  createParticipant,
  listParticipants,
  updateParticipant,
  updateProfile,
  type CreateParticipantInput,
  type UpdateParticipantInput,
  type UpdateProfileInput,
} from "./participants/participants";
import { issueToken, revokeToken, type IssueTokenInput, type RevokeTokenInput } from "./participants/tokens";
import { fail, ok, type Failure } from "./result";
import { pause, refill, resume, type PauseInput, type RefillInput, type ResumeInput } from "./rooms/control";
import { createRoom, listRooms, setMember, type CreateRoomInput, type SetMemberInput } from "./rooms/rooms";

/** ワークスペース全体の状態を持つ Durable Object。インスタンスは1つだけ。 */
export class Workspace extends DurableObject<Env> {
  private readonly db: DrizzleSqliteDODatabase<typeof schema>;
  private nextId = createIdGenerator();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema });
    ctx.blockConcurrencyWhile(async () => {
      await migrate(this.db, migrations);
      ensureSystemParticipant(this.db);
      const last = this.db.select({ id: max(schema.messages.id) }).from(schema.messages).get();
      this.nextId = createIdGenerator(last?.id ?? "");
    });
    // 接続を保つための ping には、Durable Object を起こさずに返事をする。
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  /** WebSocket の upgrade を受ける。Credential は Worker がヘッダーで渡す。 */
  override async fetch(request: Request) {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Upgrade Required", { status: 426 });

    const credential = credentialOf(request);
    const participant = credential && resolveParticipant(this.db, credential, this.nextId);
    if (!participant) return new Response("Unauthorized", { status: 401 });

    const { 0: client, 1: server } = new WebSocketPair();
    // 誰の接続かはタグに持たせる。Credential は、フレームのたびに確かめ直すために添えておく。
    this.ctx.acceptWebSocket(server, [participant.id]);
    server.serializeAttachment(credential);
    this.send(server, { type: "hello", participant: { id: participant.id, kind: participant.kind, handle: participant.handle } });

    const after = safeParse(Ulid, new URL(request.url).searchParams.get("after"));
    if (after.success) {
      for (const message of toViews(this.db, missedBy(this.db, participant, after.output, CATCH_UP_LIMIT))) {
        this.send(server, { type: "message", message });
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer) {
    const credential: Credential = ws.deserializeAttachment();
    let json: unknown;
    try {
      json = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
    } catch {
      json = null;
    }
    const frame = safeParse(ClientFrame, json);
    if (!frame.success) {
      const id = (json as { id?: unknown } | null)?.id;
      this.send(ws, { type: "result", id: typeof id === "string" || typeof id === "number" ? id : null, result: fail("invalid") });
      return;
    }

    const input = frame.output;
    const result = this.handle(credential, input);
    if (!result.ok && result.error === "unauthenticated") {
      ws.close(CLOSE_UNAUTHENTICATED, "unauthenticated");
      return;
    }
    this.send(ws, { type: "result", id: input.id, result });
  }

  private handle(credential: Credential, frame: InferOutput<typeof ClientFrame>) {
    switch (frame.type) {
      case "post":
        return this.post(credential, frame);
      case "history":
        return this.history(credential, frame);
      case "pause":
        return this.pause(credential, frame);
      case "resume":
        return this.resume(credential, frame);
      case "refill":
        return this.refill(credential, frame);
    }
  }

  /** Credential が指す参加者を返す。認証できなければ null。 */
  whoami(credential: Credential) {
    return resolveParticipant(this.db, credential, this.nextId);
  }

  post(credential: Credential, input: InferOutput<typeof PostInput>) {
    const result = this.as(credential, (author) => post(this.db, author, input, this.nextId, Date.now()));
    if (result.ok) this.deliver(result.id);
    return result;
  }

  history(credential: Credential, input: InferOutput<typeof HistoryInput>) {
    return this.as(credential, (reader) => history(this.db, reader, input));
  }

  listRooms(credential: Credential) {
    return this.as(credential, (actor) => listRooms(this.db, actor));
  }

  createRoom(credential: Credential, input: InferOutput<typeof CreateRoomInput>) {
    return this.as(credential, (actor) => createRoom(this.db, actor, input, this.nextId));
  }

  setMember(credential: Credential, input: InferOutput<typeof SetMemberInput>) {
    return this.as(credential, (actor) => setMember(this.db, actor, input));
  }

  /** ルームを停止する。roomId が null なら、全ルームを止める非常停止。 */
  pause(credential: Credential, input: InferOutput<typeof PauseInput>) {
    return this.deliverRecords(this.as(credential, (actor) => pause(this.db, actor, input, this.nextId, Date.now())));
  }

  resume(credential: Credential, input: InferOutput<typeof ResumeInput>) {
    return this.deliverRecords(this.as(credential, (actor) => resume(this.db, actor, input, this.nextId, Date.now())));
  }

  refill(credential: Credential, input: InferOutput<typeof RefillInput>) {
    return this.deliverRecords(this.as(credential, (actor) => refill(this.db, actor, input, this.nextId)));
  }

  listParticipants(credential: Credential) {
    return this.as(credential, (actor) => listParticipants(this.db, actor));
  }

  createParticipant(credential: Credential, input: InferOutput<typeof CreateParticipantInput>) {
    return this.as(credential, (actor) => createParticipant(this.db, actor, input, this.nextId));
  }

  updateParticipant(credential: Credential, input: InferOutput<typeof UpdateParticipantInput>) {
    const result = this.as(credential, (actor) => updateParticipant(this.db, actor, input, Date.now()));
    if (result.ok) this.dropUnauthenticated(input.participantId);
    return result;
  }

  updateProfile(credential: Credential, input: InferOutput<typeof UpdateProfileInput>) {
    return this.as(credential, (actor) => updateProfile(this.db, actor, input));
  }

  async issueToken(credential: Credential, input: InferOutput<typeof IssueTokenInput>) {
    const token = generateToken();
    const secret = { token, hash: await hashToken(token) };
    return this.as(credential, (actor) => issueToken(this.db, actor, input, secret, this.nextId));
  }

  revokeToken(credential: Credential, input: InferOutput<typeof RevokeTokenInput>) {
    const result = this.as(credential, (actor) => revokeToken(this.db, actor, input, Date.now()));
    if (result.ok) this.dropUnauthenticated();
    return result;
  }

  /** 保存したメッセージを、届ける相手の接続に送る。 */
  private deliver(messageId: string) {
    const row = this.db.select().from(schema.messages).where(eq(schema.messages.id, messageId)).get();
    if (!row) return;
    const [message] = toViews(this.db, [row]);
    for (const participantId of recipientsOf(this.db, row)) {
      for (const ws of this.ctx.getWebSockets(participantId)) this.send(ws, { type: "message", message: message! });
    }
  }

  /** 操作の記録を配信し、呼び出し元には成否だけを返す。 */
  private deliverRecords(result: { ok: true; records: string[] } | Failure) {
    if (!result.ok) return result;
    for (const messageId of result.records) this.deliver(messageId);
    return ok({});
  }

  /** 認証できなくなった接続を閉じる。無効化やトークンの失効のあとに呼ぶ。 */
  private dropUnauthenticated(participantId?: string) {
    for (const ws of this.ctx.getWebSockets(participantId)) {
      if (!resolveParticipant(this.db, ws.deserializeAttachment(), this.nextId)) ws.close(CLOSE_UNAUTHENTICATED, "unauthenticated");
    }
  }

  private send(ws: WebSocket, frame: ServerFrame) {
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // 相手がすでに切れている。届かなかった分は、次に繋いだときの追いつきで取る。
    }
  }

  /** Credential が指す参加者として操作を行う。認証できなければ、操作せずに失敗を返す。 */
  private as<T>(credential: Credential, run: (actor: Participant) => T): T | Failure {
    const actor = resolveParticipant(this.db, credential, this.nextId);
    return actor ? run(actor) : fail("unauthenticated");
  }
}

type ServerFrame =
  | { type: "hello"; participant: Pick<Participant, "id" | "kind" | "handle"> }
  | { type: "message"; message: MessageView }
  | { type: "result"; id: string | number | null; result: object };

/** 唯一の Workspace を取得する。Durable Object を取るときは必ずここを通す。 */
export const getWorkspace = (env: Env) =>
  env.WORKSPACE.get(env.WORKSPACE.idFromName("default"), { locationHint: "apac" });
