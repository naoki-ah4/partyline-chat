import { DurableObject } from "cloudflare:workers";
import { max } from "drizzle-orm";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import type { Credential } from "./auth/credential";
import { createIdGenerator } from "./db/ids";
import migrations from "./db/migrations";
import { resolveParticipant, type Participant } from "./db/participants";
import * as schema from "./db/schema";
import { ensureSystemParticipant } from "./db/system";
import { history, post, type HistoryInput, type PostInput } from "./messages/messages";
import { fail, type Failure } from "./result";
import { createRoom, setMember, type CreateRoomInput, type SetMemberInput } from "./rooms/rooms";
import type { InferOutput } from "valibot";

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
  }

  /** Credential が指す参加者を返す。認証できなければ null。 */
  whoami(credential: Credential) {
    return resolveParticipant(this.db, credential, this.nextId);
  }

  post(credential: Credential, input: InferOutput<typeof PostInput>) {
    return this.as(credential, (author) => post(this.db, author, input, this.nextId));
  }

  history(credential: Credential, input: InferOutput<typeof HistoryInput>) {
    return this.as(credential, (reader) => history(this.db, reader, input));
  }

  createRoom(credential: Credential, input: InferOutput<typeof CreateRoomInput>) {
    return this.as(credential, (actor) => createRoom(this.db, actor, input, this.nextId));
  }

  setMember(credential: Credential, input: InferOutput<typeof SetMemberInput>) {
    return this.as(credential, (actor) => setMember(this.db, actor, input));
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
