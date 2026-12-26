import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { beforeAll, expect, test } from "vitest";
import { access, createWorkspace } from "../test/workspace";
import { getWorkspace } from "../workspace";
import { agent } from "./agent";
import { requireAccess, type HumanEnv } from "./human";

const naoki = access("sub-naoki", "naoki@example.com");
const { workspace, sql, addAgent } = createWorkspace(getWorkspace(env));
let roomId: string;
let hermes: Awaited<ReturnType<typeof addAgent>>;

beforeAll(async () => {
  const created = await workspace.createRoom(naoki, { name: "general" });
  if (!created.ok) throw new Error(created.error);
  roomId = created.room.id;
  hermes = await addAgent("hermes");
  await workspace.setMember(naoki, { roomId, participantId: hermes.id, member: true });
});

const postMessage = (body: unknown, token?: string) =>
  agent.request(
    "/api/messages",
    {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token && { Authorization: `Bearer ${token}` }) },
      body: JSON.stringify(body),
    },
    env,
  );

test("トークンを付けて投稿できる", async () => {
  const response = await postMessage({ roomId, body: "@naoki 終わったよ" }, hermes.token);

  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, mentioned: [{ handle: "naoki" }], unresolved: [], suppressed: [] });
  expect(await sql("SELECT author_id FROM messages")).toEqual([{ author_id: hermes.id }]);
});

test("トークンがない、または知らないトークンなら 401", async () => {
  expect((await postMessage({ roomId, body: "やあ" })).status).toBe(401);

  const response = await postMessage({ roomId, body: "やあ" }, "pl_unknown");
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ ok: false, error: "unauthenticated" });
});

test("メンバーでないルームへの投稿は 403", async () => {
  const outsider = await addAgent("outsider");

  expect((await postMessage({ roomId, body: "やあ" }, outsider.token)).status).toBe(403);
});

test.each([
  ["本文がない", { roomId: "01JG0000000000000000000000" }],
  ["本文が空白だけ", { roomId: "01JG0000000000000000000000", body: "  \n" }],
  ["ルームの ID の形が違う", { roomId: "general", body: "やあ" }],
])("%s なら 400", async (_name, body) => {
  const response = await postMessage(body, hermes.token);

  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ ok: false, error: "invalid" });
});

test("トークンを付けて WebSocket で繋げる", async () => {
  const upgrade = (token: string) => agent.request("/ws", { headers: { Upgrade: "websocket", Authorization: `Bearer ${token}` } }, env);

  const response = await upgrade(hermes.token);
  expect(response.status).toBe(101);
  const ws = response.webSocket!;
  const hello = new Promise((resolve) => ws.addEventListener("message", (event) => resolve(JSON.parse(event.data as string))));
  ws.accept();
  expect(await hello).toMatchObject({ type: "hello", participant: { handle: "hermes" } });

  expect((await upgrade("pl_unknown")).status).toBe(401);
});

test("外から Credential のヘッダーを付けても、なりすませない", async () => {
  const forged = encodeURIComponent(JSON.stringify(naoki));
  const response = await agent.request(
    "/ws",
    { headers: { Upgrade: "websocket", Authorization: "Bearer pl_unknown", "X-Partyline-Credential": forged } },
    env,
  );

  expect(response.status).toBe(401);
});

test("エージェントは停止できる。再開のルートはない", async () => {
  const send = (path: string) => agent.request(path, { method: "POST", headers: { Authorization: `Bearer ${hermes.token}` } }, env);

  expect((await send(`/api/rooms/${roomId}/pause`)).status).toBe(200);
  expect((await send("/api/pause")).status).toBe(200);
  expect(await workspace.listRooms(naoki)).toMatchObject({ paused: true, rooms: [{ paused: true }] });
  expect((await send(`/api/rooms/${roomId}/resume`)).status).toBe(404);
  expect((await send("/api/resume")).status).toBe(404);
});

test("知らないパスは 404。後ろにある Access の検証には進まない", async () => {
  const app = new Hono<HumanEnv>().route("/agent", agent).use(requireAccess);
  const response = await app.request("/agent/api/unknown", { headers: { Authorization: `Bearer ${hermes.token}` } }, env);

  expect(response.status).toBe(404);
  expect(await response.json()).toEqual({ ok: false, error: "not_found" });
});

test("JSON として読めない本文は 400", async () => {
  const response = await agent.request(
    "/api/messages",
    { method: "POST", headers: { Authorization: `Bearer ${hermes.token}`, "Content-Type": "application/json" }, body: "{壊れた JSON" },
    env,
  );

  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ ok: false, error: "invalid" });
});
