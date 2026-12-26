import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { ulid } from "ulid";
import { generateToken, hashToken } from "../auth/token";
import type { Workspace } from "../workspace";

/** 人間の Credential を作る。 */
export const access = (sub: string, email: string) => ({ kind: "access", sub, email }) as const;

/** 成功した結果を取り出す。失敗していたら、その場でテストを落とす。 */
export const unwrap = <T extends { ok: boolean }>(result: T) => {
  if (!result.ok) throw new Error(JSON.stringify(result));
  return result as Extract<T, { ok: true }>;
};

/**
 * テスト用に Workspace を用意する。`stub` を渡さなければ、空の Workspace を新しく作る。
 * ストレージはテストファイルの中で共有されるので、テスト同士が影響しないように別のインスタンスを使う。
 */
export const createWorkspace = (stub?: DurableObjectStub<Workspace>) => {
  const workspace = stub ?? env.WORKSPACE.get(env.WORKSPACE.newUniqueId());
  const sql = (query: string, ...params: unknown[]) =>
    runInDurableObject(workspace, (_instance, state) => state.storage.sql.exec(query, ...params).toArray());

  /** エージェントとそのトークンを、DB に直接作る。 */
  const addAgent = async (handle: string) => {
    const id = ulid();
    const token = generateToken();
    const hash = await hashToken(token);
    await sql("INSERT INTO participants (id, kind, handle) VALUES (?, 'agent', ?)", id, handle);
    await sql("INSERT INTO profiles (participant_id, display_name) VALUES (?, ?)", id, handle);
    await sql("INSERT INTO tokens (id, participant_id, token_hash) VALUES (?, ?, ?)", ulid(), id, hash);
    return { id, token, credential: { kind: "token", hash } as const };
  };

  return { workspace, sql, addAgent };
};
