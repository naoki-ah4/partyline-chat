import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { Jwt } from "hono/utils/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import { afterEach, expect, test, vi } from "vitest";
import { clearAccessKeysCache } from "../auth/access";
import { createWorkspace } from "../test/workspace";
import { getWorkspace } from "../workspace";
import { agent } from "./agent";
import { human, requireAccess, type HumanEnv } from "./human";

const pair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const publicJwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as HonoJsonWebKey), kid: "key-1" };
const privateJwk = { ...((await crypto.subtle.exportKey("jwk", pair.privateKey)) as HonoJsonWebKey), kid: "key-1" };

const app = new Hono<HumanEnv>()
  .use(requireAccess)
  .get("/", (c) => c.json(c.var.participant))
  .route("/human", human);

const jwtFor = (sub: string, email: string) => {
  const now = Math.floor(Date.now() / 1000);
  return Jwt.sign(
    { iss: `https://${env.ACCESS_TEAM_DOMAIN}`, aud: [env.ACCESS_AUD], sub, email, iat: now, nbf: now, exp: now + 60 },
    privateJwk,
    "RS256",
  );
};
const get = (headers: Record<string, string> = {}, bindings: Partial<Env> = env) => app.request("/", { headers }, bindings);

vi.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ keys: [publicJwk] }));
afterEach(clearAccessKeysCache);

test("JWT があれば通し、初めての人は参加者として作る", async () => {
  const response = await get({ "Cf-Access-Jwt-Assertion": await jwtFor("sub-naoki", "naoki@example.com") });

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ kind: "human", role: "admin", handle: "naoki" });
});

test("JWT がなければ 401。メールアドレスのヘッダーだけでは通さない", async () => {
  expect((await get()).status).toBe(401);
  expect((await get({ "Cf-Access-Authenticated-User-Email": "naoki@example.com" })).status).toBe(401);
  expect((await get({ "Cf-Access-Jwt-Assertion": "not-a-jwt" })).status).toBe(401);
});

test("無効にされた人は 403", async () => {
  const headers = { "Cf-Access-Jwt-Assertion": await jwtFor("sub-guest", "guest@example.com") };
  const guest = await (await get(headers)).json<{ id: string }>();
  await createWorkspace(getWorkspace(env)).sql("UPDATE participants SET disabled_at = 1 WHERE id = ?", guest.id);

  expect((await get(headers)).status).toBe(403);
});

test("Access の設定がなければ、誰も通さずに 500", async () => {
  const headers = { "Cf-Access-Jwt-Assertion": await jwtFor("sub-naoki", "naoki@example.com") };

  expect((await get(headers, { ...env, ACCESS_AUD: "" })).status).toBe(500);
});

const ORIGIN = "https://partyline.example.com";

/** naoki(admin)として `/human/api` を呼ぶ。 */
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = { Origin: ORIGIN }) =>
  app.request(
    `${ORIGIN}/human/api${path}`,
    {
      method,
      headers: { "Cf-Access-Jwt-Assertion": await jwtFor("sub-naoki", "naoki@example.com"), "Content-Type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    env,
  );

test("エージェントを作り、トークンを発行し、ルームに入れると、そのエージェントが投稿できる", async () => {
  const { participant } = await (await call("POST", "/participants", { handle: "hermes" })).json<{ participant: { id: string } }>();
  const { token } = await (await call("POST", `/participants/${participant.id}/tokens`, { label: "自宅" })).json<{ token: string }>();
  const { room } = await (await call("POST", "/rooms", { name: "general" })).json<{ room: { id: string } }>();
  expect((await call("PUT", `/rooms/${room.id}/members/${participant.id}`)).status).toBe(200);

  const asAgent = (path: string, init: RequestInit = {}) =>
    agent.request(path, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" } }, env);
  const rooms = await (await asAgent("/api/rooms")).json<{ rooms: { id: string; name: string }[] }>();
  expect(rooms.rooms).toMatchObject([{ id: room.id, name: "general" }]);

  const posted = await asAgent("/api/messages", { method: "POST", body: JSON.stringify({ roomId: room.id, body: "@naoki 繋がったよ" }) });
  expect(await posted.json()).toMatchObject({ ok: true, mentioned: [{ handle: "naoki" }] });

  expect((await call("DELETE", `/rooms/${room.id}/members/${participant.id}`)).status).toBe(200);
  expect((await asAgent("/api/rooms")).status).toBe(200);
  expect((await asAgent("/api/messages", { method: "POST", body: JSON.stringify({ roomId: room.id, body: "まだいる?" }) })).status).toBe(403);
});

test("参加者とプロフィールを変える", async () => {
  const { participant } = await (await call("POST", "/participants", { handle: "muse" })).json<{ participant: { id: string } }>();

  expect(await (await call("PATCH", `/participants/${participant.id}`, { handle: "muse-2" })).json()).toMatchObject({
    participant: { handle: "muse-2" },
  });
  expect(await (await call("PATCH", `/participants/${participant.id}/profile`, { description: "絵を描く" })).json()).toMatchObject({
    profile: { description: "絵を描く" },
  });
  expect((await call("PATCH", `/participants/${participant.id}`, { role: "admin" })).status).toBe(400);

  const list = await (await call("GET", "/participants")).json<{ participants: { handle: string }[] }>();
  expect(list.participants.map((row) => row.handle)).toContain("muse-2");
});

test("入力が合わなければ、どこが違うかを付けて 400", async () => {
  const response = await call("POST", "/participants", { handle: "Not Valid" });

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ ok: false, error: "invalid", issues: [{ path: "handle" }] });
  expect((await call("PATCH", "/participants/not-an-id", { handle: "x" })).status).toBe(400);
});

test("他のオリジンからの変更は通さない。読み取りは通す", async () => {
  expect((await call("POST", "/rooms", { name: "evil" }, { Origin: "https://evil.example.com" })).status).toBe(403);
  expect((await call("POST", "/rooms", { name: "evil" }, {})).status).toBe(403);
  expect((await call("GET", "/rooms", undefined, {})).status).toBe(200);
});

test("WebSocket は、同じオリジンからだけ繋げる", async () => {
  const upgrade = async (origin?: string) =>
    app.request(
      `${ORIGIN}/human/ws`,
      {
        headers: {
          "Cf-Access-Jwt-Assertion": await jwtFor("sub-naoki", "naoki@example.com"),
          Upgrade: "websocket",
          ...(origin && { Origin: origin }),
        },
      },
      env,
    );

  expect((await upgrade(ORIGIN)).status).toBe(101);
  expect((await upgrade("https://evil.example.com")).status).toBe(403);
  expect((await upgrade()).status).toBe(403);
});

test("停止、再開、回復と、非常停止の操作", async () => {
  const { room } = await (await call("POST", "/rooms", { name: "control" })).json<{ room: { id: string } }>();
  const state = async () => {
    const list = await (await call("GET", "/rooms")).json<{ paused: boolean; rooms: { id: string; paused: boolean }[] }>();
    return { all: list.paused, room: list.rooms.find((row) => row.id === room.id)!.paused };
  };

  expect((await call("POST", `/rooms/${room.id}/pause`)).status).toBe(200);
  expect(await state()).toEqual({ all: false, room: true });
  expect((await call("POST", `/rooms/${room.id}/resume`)).status).toBe(200);
  expect((await call("POST", `/rooms/${room.id}/refill`)).status).toBe(200);
  expect((await call("POST", "/pause")).status).toBe(200);
  expect(await state()).toEqual({ all: true, room: false });
  expect((await call("POST", "/resume")).status).toBe(200);
  expect(await state()).toEqual({ all: false, room: false });
});

test("何も変えない変更は、成功にせず 400", async () => {
  const { participant } = await (await call("POST", "/participants", { handle: "Dots" })).json<{ participant: { id: string; handle: string } }>();
  expect(participant.handle).toBe("dots");

  expect((await call("PATCH", `/participants/${participant.id}`, { disable: true })).status).toBe(400);
  expect((await call("PATCH", `/participants/${participant.id}`, { disabled: true }, { Origin: ORIGIN, "Content-Type": "text/plain" })).status).toBe(400);
  expect((await call("PATCH", `/participants/${participant.id}/profile`, {})).status).toBe(400);
  expect((await call("PATCH", `/participants/${participant.id}`, { disabled: true })).status).toBe(200);
});

test("見つからないときは 404、重なるときは 409", async () => {
  expect((await call("DELETE", "/tokens/01JG0000000000000000000000")).status).toBe(404);
  expect((await call("POST", "/participants", { handle: "naoki" })).status).toBe(409);
});

test("ルームの名前とアーカイブを変える。空の変更や、知らない項目は 400", async () => {
  const { room } = await (await call("POST", "/rooms", { name: "before" })).json<{ room: { id: string } }>();

  expect((await call("PATCH", `/rooms/${room.id}`, { name: " after ", archived: true })).status).toBe(200);
  const { rooms } = await (await call("GET", "/rooms")).json<{ rooms: { id: string }[] }>();
  expect(rooms.find(({ id }) => id === room.id)).toMatchObject({ name: "after", archived: true });

  for (const body of [{}, { name: "" }, { archive: true }]) expect((await call("PATCH", `/rooms/${room.id}`, body)).status).toBe(400);
});

test("設定を読んで変える。範囲の外は 400", async () => {
  expect((await call("PATCH", "/settings", { wakeCapacity: 3, wakeRefillIntervalSec: 60, handoffIdleSec: 120 })).status).toBe(200);
  expect(await (await call("GET", "/settings")).json()).toMatchObject({ settings: { wakeCapacity: 3, wakeRefillIntervalSec: 60, handoffIdleSec: 120 } });

  for (const body of [{}, { wakeCapacity: -1 }, { wakeCapacity: 101 }, { wakeCapacity: 1.5 }, { wakeRefillIntervalSec: 86_401 }, { handoffIdleSec: -1 }, { handoffIdleSec: 86_401 }]) {
    expect((await call("PATCH", "/settings", body)).status).toBe(400);
  }
});

test("添付をアップロードして投稿すると、ルームのメンバーだけが中身を取れる", async () => {
  const send = async (name: string, body: string | Uint8Array<ArrayBuffer>, type: string) => {
    const bytes = typeof body === "string" ? new TextEncoder().encode(body) : body;
    const headers = { "Cf-Access-Jwt-Assertion": await jwtFor("sub-naoki", "naoki@example.com"), Origin: ORIGIN, "Content-Type": type, "Content-Length": String(bytes.length) };
    return app.request(`${ORIGIN}/human/api/files?name=${encodeURIComponent(name)}`, { method: "POST", headers, body: bytes }, env);
  };
  const uploaded = await send("メモ.txt", "こんにちは", "text/plain");
  expect(uploaded.status).toBe(200);
  const { attachment } = await uploaded.json<{ attachment: { id: string } }>();
  expect(attachment).toMatchObject({ filename: "メモ.txt", contentType: "text/plain", size: new TextEncoder().encode("こんにちは").length });
  const image = (await (await send("a.png", new Uint8Array([137, 80, 78, 71]), "image/png")).json<{ attachment: { id: string } }>()).attachment;

  const { participant } = await (await call("POST", "/participants", { handle: "reader" })).json<{ participant: { id: string } }>();
  const { token } = await (await call("POST", `/participants/${participant.id}/tokens`, {})).json<{ token: string }>();
  const { room } = await (await call("POST", "/rooms", { name: "files" })).json<{ room: { id: string } }>();
  const asAgent = (id: string) => agent.request(`/api/files/${id}`, { headers: { Authorization: `Bearer ${token}` } }, env);

  // 投稿する前は、アップロードした人だけが読める。
  expect((await call("GET", `/files/${attachment.id}`)).status).toBe(200);
  expect((await asAgent(attachment.id)).status).toBe(404);

  expect((await call("PUT", `/rooms/${room.id}/members/${participant.id}`)).status).toBe(200);
  const workspace = getWorkspace(env);
  expect(await workspace.post({ kind: "access", sub: "sub-naoki", email: "naoki@example.com" }, { roomId: room.id, body: "", attachmentIds: [attachment.id, image.id] })).toMatchObject({ ok: true });

  const file = await asAgent(attachment.id);
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("こんにちは");
  expect(file.headers.get("Content-Type")).toBe("application/octet-stream");
  expect(file.headers.get("Content-Disposition")).toBe(`attachment; filename*=UTF-8''${encodeURIComponent("メモ.txt")}`);
  expect(file.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(file.headers.get("Cache-Control")).toBe("no-store");
  const shown = await call("GET", `/files/${image.id}`);
  expect(shown.headers.get("Content-Type")).toBe("image/png");
  expect(shown.headers.get("Content-Disposition")).toBe("inline; filename*=UTF-8''a.png");

  expect((await call("DELETE", `/rooms/${room.id}/members/${participant.id}`)).status).toBe(200);
  expect((await asAgent(attachment.id)).status).toBe(404);
});

test("添付は、名前が使えないか、大きすぎるか、長さが合わなければ受け付けない", async () => {
  const send = async (query: string, body: BodyInit, headers: Record<string, string> = {}) =>
    app.request(`${ORIGIN}/human/api/files${query}`, { method: "POST", body, headers: { "Cf-Access-Jwt-Assertion": await jwtFor("sub-naoki", "naoki@example.com"), Origin: ORIGIN, ...headers } }, env);
  const { sql } = createWorkspace(getWorkspace(env));
  const before = await sql("SELECT count(*) AS n FROM attachments");

  expect((await send("", "x", { "Content-Length": "1" })).status).toBe(400);
  expect((await send("?name=a%2Fb", "x", { "Content-Length": "1" })).status).toBe(400);
  expect((await send("?name=big.bin", new Uint8Array(10 * 1024 * 1024 + 1), { "Content-Length": String(10 * 1024 * 1024 + 1) })).status).toBe(400);
  expect((await send("?name=s.bin", "x")).status).toBe(400);
  // 申告より短い本文は、R2 に置けずに失敗する。記録も残さない。
  expect((await send("?name=short.bin", "abc", { "Content-Length": "10" })).status).toBe(400);
  expect(await sql("SELECT count(*) AS n FROM attachments")).toEqual(before);
  // 他のサイトからは上げさせない。
  expect((await send("?name=a.txt", "x", { "Content-Length": "1", Origin: "https://evil.example.com" })).status).toBe(403);
});
