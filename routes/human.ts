import { createMiddleware } from "hono/factory";
import { credentialFromAccess } from "../auth/access";
import type { Credential } from "../auth/credential";
import type { Participant } from "../db/participants";
import { getWorkspace } from "../workspace";

export type HumanEnv = { Bindings: Env; Variables: { credential: Credential; participant: Participant } };

/**
 * Cloudflare Access の JWT を検証して、人間の参加者を決める。エージェント用以外のすべてのパスに付ける。
 * 初めて来た人は、ここで参加者として作られる。
 */
export const requireAccess = createMiddleware<HumanEnv>(async (c, next) => {
  const { ACCESS_TEAM_DOMAIN: teamDomain, ACCESS_AUD: aud } = c.env;
  // 設定がないときに素通しにならないよう、先に止める。
  if (!teamDomain || !aud) return c.text("ACCESS_TEAM_DOMAIN と ACCESS_AUD が設定されていない", 500);

  const credential = await credentialFromAccess(c.req.raw, { teamDomain, aud });
  if (!credential) return c.text("Unauthorized", 401);

  const participant = await getWorkspace(c.env).whoami(credential);
  if (!participant) return c.text("Forbidden", 403);

  c.set("credential", credential);
  c.set("participant", participant);
  await next();
});
