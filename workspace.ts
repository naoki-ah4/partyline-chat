import { DurableObject } from "cloudflare:workers";
import { max } from "drizzle-orm";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import type { Credential } from "./auth/credential";
import { createIdGenerator } from "./db/ids";
import migrations from "./db/migrations";
import { resolveParticipant } from "./db/participants";
import * as schema from "./db/schema";
import { ensureSystemParticipant } from "./db/system";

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
}

/** 唯一の Workspace を取得する。Durable Object を取るときは必ずここを通す。 */
export const getWorkspace = (env: Env) =>
  env.WORKSPACE.get(env.WORKSPACE.idFromName("default"), { locationHint: "apac" });
