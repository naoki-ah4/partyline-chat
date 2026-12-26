import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { Jwt } from "hono/utils/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import { afterEach, expect, test, vi } from "vitest";
import { clearAccessKeysCache } from "../auth/access";
import { createWorkspace } from "../test/workspace";
import { getWorkspace } from "../workspace";
import { requireAccess, type HumanEnv } from "./human";

const pair = (await crypto.subtle.generateKey(
  { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
  true,
  ["sign", "verify"],
)) as CryptoKeyPair;
const publicJwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as HonoJsonWebKey), kid: "key-1" };
const privateJwk = { ...((await crypto.subtle.exportKey("jwk", pair.privateKey)) as HonoJsonWebKey), kid: "key-1" };

const app = new Hono<HumanEnv>().use(requireAccess).get("/", (c) => c.json(c.var.participant));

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
