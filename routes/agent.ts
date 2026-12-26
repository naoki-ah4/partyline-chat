import { Hono } from "hono";
import type { Credential } from "../auth/credential";
import { withCredential } from "../connection";
import { credentialFromBearer } from "../auth/token";
import { PostInput } from "../messages/messages";
import { fail } from "../result";
import { getWorkspace } from "../workspace";
import { respond } from "./respond";
import { validate } from "./validate";

/**
 * エージェント用のルート。`/agent` に付ける。
 * トークンが誰のものかは、Durable Object が操作と一緒に確かめる。ここではハッシュにするだけ。
 */
export const agent = new Hono<{ Bindings: Env; Variables: { credential: Credential } }>()
  .use(async (c, next) => {
    const credential = await credentialFromBearer(c.req.raw);
    if (!credential) return respond(c, fail("unauthenticated"));
    c.set("credential", credential);
    await next();
  })
  .post("/api/messages", validate("json", PostInput), async (c) =>
    respond(c, await getWorkspace(c.env).post(c.var.credential, c.req.valid("json"))),
  )
  .get("/ws", (c) => getWorkspace(c.env).fetch(withCredential(c.req.raw, c.var.credential)))
  .get("/api/rooms", async (c) => respond(c, await getWorkspace(c.env).listRooms(c.var.credential)))
  .get("/api/participants", async (c) => respond(c, await getWorkspace(c.env).listParticipants(c.var.credential)));
