import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";

/**
 * テストごとに、空の Workspace を新しく作る。
 * ストレージはテストファイルの中で共有されるので、テスト同士が影響しないように別のインスタンスを使う。
 */
export const createWorkspace = () => {
  const workspace = env.WORKSPACE.get(env.WORKSPACE.newUniqueId());
  const sql = (query: string, ...params: unknown[]) =>
    runInDurableObject(workspace, (_instance, state) => state.storage.sql.exec(query, ...params).toArray());
  return { workspace, sql };
};
