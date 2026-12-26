import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import * as v from "valibot";
import { credentialFromAccess } from "../auth/access";
import type { Credential } from "../auth/credential";
import { withCredential } from "../connection";
import { Ulid } from "../db/ids";
import type { Participant } from "../db/participants";
import { CreateParticipantInput, UpdateParticipantInput, UpdateProfileInput } from "../participants/participants";
import { IssueTokenInput } from "../participants/tokens";
import { fail } from "../result";
import { CreateRoomInput } from "../rooms/rooms";
import { getWorkspace } from "../workspace";
import { respond } from "./respond";
import { validate } from "./validate";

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

/**
 * 状態を変えるリクエストは、同じオリジンの画面から来たものだけを通す。
 * ブラウザは Access の cookie を自動で送るので、他のサイトから操作を送り込まれないようにする。
 */
const requireSameOrigin = createMiddleware(async (c, next) => {
  // WebSocket の upgrade は GET だが、繋がれば書き込めるので変更と同じに扱う。
  const safe = (c.req.method === "GET" || c.req.method === "HEAD") && c.req.header("Upgrade") === undefined;
  if (!safe && c.req.header("Origin") !== new URL(c.req.url).origin) return respond(c, fail("forbidden"));
  await next();
});

const participantParam = validate("param", v.object({ participantId: Ulid }));
const roomParam = validate("param", v.object({ roomId: Ulid }));
const memberParam = validate("param", v.object({ roomId: Ulid, participantId: Ulid }));

/** 人間用のルート。`/human` に付ける。`requireAccess` の後ろに置くこと。 */
export const human = new Hono<HumanEnv>()
  .use(requireSameOrigin)
  .get("/ws", (c) => getWorkspace(c.env).fetch(withCredential(c.req.raw, c.var.credential)))
  .get("/api/participants", async (c) => respond(c, await getWorkspace(c.env).listParticipants(c.var.credential)))
  .post("/api/participants", validate("json", CreateParticipantInput), async (c) =>
    respond(c, await getWorkspace(c.env).createParticipant(c.var.credential, c.req.valid("json"))),
  )
  .patch("/api/participants/:participantId", participantParam, validate("json", v.omit(UpdateParticipantInput, ["participantId"])), async (c) =>
    respond(c, await getWorkspace(c.env).updateParticipant(c.var.credential, { ...c.req.valid("json"), ...c.req.valid("param") })),
  )
  .patch("/api/participants/:participantId/profile", participantParam, validate("json", v.omit(UpdateProfileInput, ["participantId"])), async (c) =>
    respond(c, await getWorkspace(c.env).updateProfile(c.var.credential, { ...c.req.valid("json"), ...c.req.valid("param") })),
  )
  .post("/api/participants/:participantId/tokens", participantParam, validate("json", v.omit(IssueTokenInput, ["participantId"])), async (c) =>
    respond(c, await getWorkspace(c.env).issueToken(c.var.credential, { ...c.req.valid("json"), ...c.req.valid("param") })),
  )
  .delete("/api/tokens/:tokenId", validate("param", v.object({ tokenId: Ulid })), async (c) =>
    respond(c, await getWorkspace(c.env).revokeToken(c.var.credential, c.req.valid("param"))),
  )
  .get("/api/rooms", async (c) => respond(c, await getWorkspace(c.env).listRooms(c.var.credential)))
  .post("/api/rooms", validate("json", CreateRoomInput), async (c) =>
    respond(c, await getWorkspace(c.env).createRoom(c.var.credential, c.req.valid("json"))),
  )
  // /api/pause と /api/resume は、全ルームに対する非常停止とその解除。
  .post("/api/pause", async (c) => respond(c, await getWorkspace(c.env).pause(c.var.credential, { roomId: null })))
  .post("/api/resume", async (c) => respond(c, await getWorkspace(c.env).resume(c.var.credential, { roomId: null })))
  .post("/api/rooms/:roomId/pause", roomParam, async (c) =>
    respond(c, await getWorkspace(c.env).pause(c.var.credential, c.req.valid("param"))),
  )
  .post("/api/rooms/:roomId/resume", roomParam, async (c) =>
    respond(c, await getWorkspace(c.env).resume(c.var.credential, c.req.valid("param"))),
  )
  .post("/api/rooms/:roomId/refill", roomParam, async (c) =>
    respond(c, await getWorkspace(c.env).refill(c.var.credential, c.req.valid("param"))),
  )
  .put("/api/rooms/:roomId/members/:participantId", memberParam, async (c) =>
    respond(c, await getWorkspace(c.env).setMember(c.var.credential, { ...c.req.valid("param"), member: true })),
  )
  .delete("/api/rooms/:roomId/members/:participantId", memberParam, async (c) =>
    respond(c, await getWorkspace(c.env).setMember(c.var.credential, { ...c.req.valid("param"), member: false })),
  );
