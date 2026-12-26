import { DurableObject } from "cloudflare:workers";
import { drizzle, type DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { migrate } from "drizzle-orm/durable-sqlite/migrator";
import migrations from "./db/migrations";
import * as schema from "./db/schema";
import { ensureSystemParticipant } from "./db/system";

/** ワークスペース全体の状態を持つ Durable Object。インスタンスは1つだけ。 */
export class Workspace extends DurableObject<Env> {
  private readonly db: DrizzleSqliteDODatabase<typeof schema>;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.db = drizzle(ctx.storage, { schema });
    ctx.blockConcurrencyWhile(async () => {
      await migrate(this.db, migrations);
      ensureSystemParticipant(this.db);
    });
  }
}

/** 唯一の Workspace を取得する。Durable Object を取るときは必ずここを通す。 */
export const getWorkspace = (env: Env) =>
  env.WORKSPACE.get(env.WORKSPACE.idFromName("default"), { locationHint: "apac" });
