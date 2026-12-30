import { DurableObject } from "cloudflare:workers";
import { eq, max } from "drizzle-orm";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import { safeParse, type InferOutput } from "valibot";
import {
  createAttachment,
  discardAttachment,
  getAttachment,
  type AttachmentInput,
  type CreateAttachmentInput,
} from "./attachments/attachments";
import type { Credential } from "./auth/credential";
import { generateToken, hashToken } from "./auth/token";
import { CATCH_UP_LIMIT, ClientFrame, CLOSE_UNAUTHENTICATED, credentialOf, FIRST_CURSOR, type ServerFrame } from "./connection";
import { createIdGenerator, Ulid } from "./db/ids";
import migrations from "./db/migrations";
import { resolveParticipant, type Participant } from "./db/participants";
import * as schema from "./db/schema";
import { ensureSystemParticipant } from "./db/system";
import { missedBy, recipientsOf } from "./messages/delivery";
import { history, post, toViews, type HistoryInput, type PostInput } from "./messages/messages";
import { markRead, type MarkReadInput } from "./messages/reading";
import { recentlyRetracted, retract, type RetractInput } from "./messages/retraction";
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
import { humansIn, type WorkingInput } from "./rooms/working";
import {
  createRoom,
  listRooms,
  openDm,
  setMember,
  updateRoom,
  type CreateRoomInput,
  type OpenDmInput,
  type SetMemberInput,
  type UpdateRoomInput,
} from "./rooms/rooms";
import { getSettings, updateSettings, type UpdateSettingsInput } from "./settings/settings";

/**
 * 接続に持たせるデータ。Credential のほかに、エージェントがいま作業しているルームを持つ。
 * 接続は deploy をまたいで残ることがあるので、形を変えるときは、前の形も読めるようにする。
 */
type Attachment = Credential & { working?: string[] };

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
      this.nextId = createIdGenerator(this.latestMessageId() ?? "");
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

    // 接続を受け入れる前に、送るものをすべて用意する。途中で失敗しても、使われない接続が残らないように。
    const after = safeParse(Ulid, new URL(request.url).searchParams.get("after"));
    const missed = after.success ? missedBy(this.db, participant, after.output, CATCH_UP_LIMIT + 1) : [];
    const more = missed.length > CATCH_UP_LIMIT;
    const retracted = after.success ? recentlyRetracted(this.db, participant) : [];
    const messages = toViews(this.db, missed.slice(0, CATCH_UP_LIMIT));
    const latest = this.latestMessageId() ?? FIRST_CURSOR;
    const cursor = more ? messages.at(-1)!.id : after.success && after.output > latest ? after.output : latest;

    const { 0: client, 1: server } = new WebSocketPair();
    // 誰の接続かはタグに持たせる。Credential は、フレームのたびに確かめ直すために添えておく。
    this.ctx.acceptWebSocket(server, [participant.id]);
    server.serializeAttachment(credential);
    this.send(server, { type: "hello", participant: { id: participant.id, kind: participant.kind, handle: participant.handle } });
    if (retracted.length > 0) this.send(server, { type: "retracted", messages: retracted });
    for (const message of messages) this.send(server, { type: "message", message });
    if (participant.kind === "human") {
      for (const [roomId, participantIds] of this.workingAgents()) {
        if (humansIn(this.db, roomId).includes(participant.id)) this.send(server, { type: "working", roomId, participantIds });
      }
    }
    this.send(server, { type: "caught_up", cursor, more });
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
    let result: ReturnType<typeof this.handle>;
    try {
      result = this.handle(ws, credential, input);
    } catch (error) {
      // 返事をしないと、相手はいつまでも待つことになる。
      console.error(error);
      result = fail("internal");
    }
    if (!result.ok && result.error === "unauthenticated") {
      ws.close(CLOSE_UNAUTHENTICATED, "unauthenticated");
      return;
    }
    this.send(ws, { type: "result", id: input.id, result });
  }

  /** 作業中のエージェントの接続が切れたら、作業中ではなくなったものとして知らせる。 */
  override webSocketClose(ws: WebSocket) {
    this.changeWorking(ws, []);
  }

  override webSocketError(ws: WebSocket) {
    this.changeWorking(ws, []);
  }

  private handle(ws: WebSocket, credential: Credential, frame: InferOutput<typeof ClientFrame>) {
    switch (frame.type) {
      case "post":
        return this.post(credential, frame);
      case "history":
        return this.history(credential, frame);
      case "read":
        return this.markRead(credential, frame);
      case "retract":
        return this.retract(credential, frame);
      case "working":
        return this.setWorking(ws, credential, frame);
      case "pause":
        return this.pause(credential, frame);
      case "resume":
        return this.resume(credential, frame);
      case "refill":
        return this.refill(credential, frame);
    }
  }

  private setWorking(ws: WebSocket, credential: Credential, { roomIds }: InferOutput<typeof WorkingInput>) {
    return this.as(credential, (actor) => {
      if (actor.kind !== "agent") return fail("forbidden");
      const joined = new Set(this.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.participantId, actor.id)).all().map(({ roomId }) => roomId));
      // 前の接続が、切れたことに気付かれずに残っていることがある。最後に知らせてきた接続だけを信じる。
      for (const other of this.ctx.getWebSockets(actor.id)) if (other !== ws) this.changeWorking(other, []);
      this.changeWorking(ws, roomIds.filter((roomId) => joined.has(roomId)));
      return ok({});
    });
  }

  /** 接続が作業しているルームを変え、変わったルームの人間に知らせる。 */
  private changeWorking(ws: WebSocket, roomIds: string[]) {
    const attachment = ws.deserializeAttachment() as Attachment;
    const before = attachment.working ?? [];
    const changed = [...before.filter((roomId) => !roomIds.includes(roomId)), ...roomIds.filter((roomId) => !before.includes(roomId))];
    if (changed.length === 0) return;
    ws.serializeAttachment({ ...attachment, working: roomIds } satisfies Attachment);
    const agents = this.workingAgents();
    for (const roomId of changed) {
      const frame = { type: "working", roomId, participantIds: agents.get(roomId) ?? [] } as const;
      for (const humanId of humansIn(this.db, roomId)) {
        for (const human of this.ctx.getWebSockets(humanId)) this.send(human, frame);
      }
    }
  }

  /** ルームごとの、作業しているエージェントの ID。 */
  private workingAgents() {
    const agents = new Map<string, string[]>();
    for (const ws of this.ctx.getWebSockets()) {
      const { working = [] } = ws.deserializeAttachment() as Attachment;
      const [participantId] = this.ctx.getTags(ws);
      for (const roomId of working) agents.set(roomId, [...new Set([...(agents.get(roomId) ?? []), participantId!])]);
    }
    return agents;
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

  /** 添付の情報を記録する。中身は Worker が R2 に置く。 */
  createAttachment(credential: Credential, input: InferOutput<typeof CreateAttachmentInput>) {
    return this.as(credential, (actor) => createAttachment(this.db, actor, input, this.nextId));
  }

  discardAttachment(credential: Credential, input: InferOutput<typeof AttachmentInput>) {
    return this.as(credential, (actor) => discardAttachment(this.db, actor, input));
  }

  getAttachment(credential: Credential, input: InferOutput<typeof AttachmentInput>) {
    return this.as(credential, (reader) => getAttachment(this.db, reader, input));
  }

  history(credential: Credential, input: InferOutput<typeof HistoryInput>) {
    return this.as(credential, (reader) => history(this.db, reader, input));
  }

  /** メッセージを取り消し、ルームのメンバー全員に知らせる。履歴で読んだだけのエージェントもいるので、宛先には限らない。 */
  retract(credential: Credential, input: InferOutput<typeof RetractInput>) {
    return this.as(credential, (actor) => {
      const result = retract(this.db, actor, input, Date.now());
      if (!result.ok) return result;
      const members = this.db.select().from(schema.roomMembers).where(eq(schema.roomMembers.roomId, result.roomId)).all();
      for (const { participantId } of members) {
        for (const ws of this.ctx.getWebSockets(participantId)) this.send(ws, { type: "retracted", messages: [{ id: input.messageId, roomId: result.roomId }] });
      }
      return ok({});
    });
  }

  /** 既読位置を進め、同じ参加者のすべての接続に知らせる。 */
  markRead(credential: Credential, input: InferOutput<typeof MarkReadInput>) {
    return this.as(credential, (reader) => {
      const result = markRead(this.db, reader, input);
      if (!result.ok) return result;
      for (const ws of this.ctx.getWebSockets(reader.id)) this.send(ws, { type: "read", roomId: input.roomId, reading: result.reading });
      return ok({});
    });
  }

  listRooms(credential: Credential) {
    return this.as(credential, (actor) => listRooms(this.db, actor));
  }

  createRoom(credential: Credential, input: InferOutput<typeof CreateRoomInput>) {
    return this.as(credential, (actor) => createRoom(this.db, actor, input, this.nextId));
  }

  updateRoom(credential: Credential, input: InferOutput<typeof UpdateRoomInput>) {
    return this.deliverRecords(this.as(credential, (actor) => updateRoom(this.db, actor, input, this.nextId, Date.now())));
  }

  openDm(credential: Credential, input: InferOutput<typeof OpenDmInput>) {
    return this.as(credential, (actor) => openDm(this.db, actor, input, this.nextId));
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

  getSettings(credential: Credential) {
    return this.as(credential, (actor) => getSettings(this.db, actor));
  }

  updateSettings(credential: Credential, input: InferOutput<typeof UpdateSettingsInput>) {
    return this.as(credential, (actor) => updateSettings(this.db, actor, input));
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

  private latestMessageId() {
    return this.db.select({ id: max(schema.messages.id) }).from(schema.messages).get()?.id ?? null;
  }

  /**
   * 保存したメッセージを、届ける相手の接続に送る。
   * 保存は済んでいるので、ここで失敗しても操作の失敗にはしない。届かなかった分は、追いつきで取れる。
   */
  private deliver(messageId: string) {
    try {
      this.broadcast(messageId);
    } catch (error) {
      console.error(error);
    }
  }

  private broadcast(messageId: string) {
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

/** 唯一の Workspace を取得する。Durable Object を取るときは必ずここを通す。 */
export const getWorkspace = (env: Env) =>
  env.WORKSPACE.get(env.WORKSPACE.idFromName("default"), { locationHint: "apac" });
