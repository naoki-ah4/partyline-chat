import { expect, test } from "vitest";
import { credentialFromBearer, generateToken, hashToken } from "./token";

test("トークンは毎回違い、URL に置ける文字だけでできている", () => {
  const tokens = new Set(Array.from({ length: 100 }, generateToken));

  expect(tokens.size).toBe(100);
  for (const token of tokens) expect(token).toMatch(/^pl_[A-Za-z0-9_-]{43}$/);
});

test("ハッシュは SHA-256 の16進表記", async () => {
  expect(await hashToken("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("Bearer のトークンから Credential を作る", async () => {
  const request = new Request("https://example.com", { headers: { Authorization: "Bearer abc" } });

  expect(await credentialFromBearer(request)).toEqual({ kind: "token", hash: await hashToken("abc") });
});

test.each([
  ["ヘッダーがない", undefined],
  ["Bearer ではない", "Basic abc"],
  ["トークンが空", "Bearer "],
])("%s ときは null", async (_name, authorization) => {
  const request = new Request("https://example.com", { headers: authorization ? { Authorization: authorization } : {} });

  expect(await credentialFromBearer(request)).toBeNull();
});
