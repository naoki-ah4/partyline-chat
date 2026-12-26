import type { Credential } from "./credential";

const PREFIX = "pl_";

const toHex = (bytes: Uint8Array) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/** エージェント用のトークンを作る。平文を返すのはここだけ。 */
export const generateToken = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return PREFIX + btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};

/** 保存と照合に使うハッシュ(SHA-256 の16進表記)。 */
export const hashToken = async (token: string) =>
  toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))));

/** `Authorization: Bearer` のトークンから Credential を作る。ヘッダーがなければ null。 */
export const credentialFromBearer = async (request: Request): Promise<Credential | null> => {
  const match = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/);
  if (!match) return null;
  return { kind: "token", hash: await hashToken(match[1]!) };
};
