import { Jwt } from "hono/utils/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import { beforeEach, expect, test, vi } from "vitest";
import { clearAccessKeysCache, credentialFromAccess } from "./access";

const config = { teamDomain: "team.cloudflareaccess.com", aud: "aud-tag" };
const now = () => Math.floor(Date.now() / 1000);

const createKey = async (kid: string) => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = { ...((await crypto.subtle.exportKey("jwk", pair.publicKey)) as HonoJsonWebKey), kid };
  const privateJwk = { ...((await crypto.subtle.exportKey("jwk", pair.privateKey)) as HonoJsonWebKey), kid };
  return { jwk, privateJwk };
};

const key = await createKey("key-1");
const otherKey = await createKey("key-2");

const claims = (overrides: Record<string, unknown> = {}) => ({
  iss: "https://team.cloudflareaccess.com",
  aud: ["aud-tag"],
  sub: "user-1",
  email: "Naoki@Example.com",
  iat: now(),
  nbf: now(),
  exp: now() + 60,
  ...overrides,
});

const requestWith = async (payload: Record<string, unknown>, signer = key) =>
  new Request("https://example.com", {
    headers: { "Cf-Access-Jwt-Assertion": await Jwt.sign(payload, signer.privateJwk, "RS256") },
  });

const serve = (...keys: HonoJsonWebKey[]) => vi.fn(async () => keys);

beforeEach(clearAccessKeysCache);

test("正しい JWT から sub と email を取り出す。email は小文字に揃える", async () => {
  const fetcher = serve(key.jwk);

  expect(await credentialFromAccess(await requestWith(claims()), config, fetcher)).toEqual({
    kind: "access",
    sub: "user-1",
    email: "naoki@example.com",
  });
  expect(fetcher).toHaveBeenCalledWith("https://team.cloudflareaccess.com/cdn-cgi/access/certs");
});

test("JWT がなければ null", async () => {
  expect(await credentialFromAccess(new Request("https://example.com"), config, serve(key.jwk))).toBeNull();
});

test.each([
  ["aud が違う", { aud: ["other"] }],
  ["iss が違う", { iss: "https://evil.cloudflareaccess.com" }],
  ["期限が切れている", { exp: now() - 10 }],
  ["sub が空(Service Token)", { sub: "" }],
  ["email がない", { email: undefined }],
])("%s ときは null", async (_name, overrides) => {
  expect(await credentialFromAccess(await requestWith(claims(overrides)), config, serve(key.jwk))).toBeNull();
});

test("別の鍵で署名された JWT は null", async () => {
  const forged = await requestWith(claims(), { ...otherKey, privateJwk: { ...otherKey.privateJwk, kid: "key-1" } });

  expect(await credentialFromAccess(forged, config, serve(key.jwk))).toBeNull();
});

test("公開鍵は使い回し、知らない鍵で署名されていたら取り直す", async () => {
  const fetcher = vi.fn<() => Promise<HonoJsonWebKey[]>>().mockResolvedValueOnce([key.jwk]).mockResolvedValue([key.jwk, otherKey.jwk]);

  await credentialFromAccess(await requestWith(claims()), config, fetcher);
  await credentialFromAccess(await requestWith(claims()), config, fetcher);
  expect(fetcher).toHaveBeenCalledTimes(1);

  expect(await credentialFromAccess(await requestWith(claims(), otherKey), config, fetcher)).not.toBeNull();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
