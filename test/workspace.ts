import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { ulid } from "ulid";
import { generateToken, hashToken } from "../auth/token";
import type { Credential } from "../auth/credential";
import { withCredential } from "../connection";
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

  /**
   * WebSocket で繋ぐ。`opening` は、繋いだ直後に届く `hello` から `caught_up` まで。
   * `next()` は、その後に届いたフレームを順に1つずつ返す。
   */
  const connect = async (credential: Credential, after?: string) => {
    const url = `https://partyline.example.com/ws${after ? `?after=${after}` : ""}`;
    const response = await workspace.fetch(withCredential(new Request(url, { headers: { Upgrade: "websocket" } }), credential));
    const ws = response.webSocket;
    if (!ws) throw new Error(`繋がらない: ${response.status}`);

    const frames: unknown[] = [];
    const waiting: ((frame: unknown) => void)[] = [];
    const push = (frame: unknown) => {
      const resolve = waiting.shift();
      if (resolve) resolve(frame);
      else frames.push(frame);
    };
    ws.addEventListener("message", (event) => push(JSON.parse(event.data as string)));
    ws.addEventListener("close", (event) => push({ type: "close", code: event.code }));
    ws.accept();

    const next = () => new Promise<any>((resolve) => (frames.length > 0 ? resolve(frames.shift()) : waiting.push(resolve)));
    const send = (frame: unknown) => ws.send(typeof frame === "string" ? frame : JSON.stringify(frame));
    /** これまでに届いたフレームをすべて返す。届くはずのないものが来ていないかを見るのに使う。 */
    const drain = async () => {
      // Durable Object との往復を1回挟んで、送信済みのフレームが届くのを待つ。
      await sql("SELECT 1");
      return frames.splice(0);
    };
    const opening = [await next()];
    while (opening.at(-1).type !== "caught_up") opening.push(await next());
    return { ws, opening, next, send, drain };
  };

  return { workspace, sql, addAgent, connect };
};
