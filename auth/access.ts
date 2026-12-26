import { Jwt } from "hono/utils/jwt";
import type { HonoJsonWebKey } from "hono/utils/jwt/jws";
import type { Credential } from "./credential";

export type AccessConfig = {
  /** Zero Trust のチームのドメイン。例: `example.cloudflareaccess.com` */
  teamDomain: string;
  /** Access のアプリケーションの AUD タグ。 */
  aud: string;
};

type FetchKeys = (url: string) => Promise<HonoJsonWebKey[]>;

const KEYS_TTL_MS = 60 * 60 * 1000;
const cache = new Map<string, { keys: HonoJsonWebKey[]; fetchedAt: number }>();

const fetchKeys: FetchKeys = async (url) => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Access の公開鍵を取得できない: ${response.status}`);
  const { keys } = await response.json<{ keys: HonoJsonWebKey[] }>();
  return keys;
};

const cachedKeys = async (url: string, fetcher: FetchKeys, refresh: boolean) => {
  const cached = cache.get(url);
  if (cached && !refresh && Date.now() - cached.fetchedAt < KEYS_TTL_MS) return cached.keys;
  const keys = await fetcher(url);
  cache.set(url, { keys, fetchedAt: Date.now() });
  return keys;
};

/**
 * Cloudflare Access の JWT を検証して Credential を作る。
 * JWT がない、検証に失敗した、`sub` か `email` が空(Service Token など)のいずれでも null を返す。
 */
export const credentialFromAccess = async (
  request: Request,
  config: AccessConfig,
  fetcher: FetchKeys = fetchKeys,
): Promise<Credential | null> => {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;

  const issuer = `https://${config.teamDomain}`;
  const url = `${issuer}/cdn-cgi/access/certs`;
  const verify = async (refresh: boolean) =>
    Jwt.verifyWithJwks(token, {
      keys: await cachedKeys(url, fetcher, refresh),
      verification: { iss: issuer, aud: config.aud, exp: true, nbf: true },
      allowedAlgorithms: ["RS256"],
    });

  // Access は鍵を定期的に入れ替える。手元の鍵で失敗したら、取り直してもう一度だけ試す。
  const payload = await verify(false).catch(() => verify(true).catch(() => null));
  if (!payload) return null;

  const { sub, email } = payload;
  if (typeof sub !== "string" || sub === "" || typeof email !== "string" || email === "") return null;
  return { kind: "access", sub, email: email.toLowerCase() };
};

/** テスト用。公開鍵のキャッシュを空にする。 */
export const clearAccessKeysCache = () => cache.clear();
