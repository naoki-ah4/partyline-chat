import { Hono } from "hono";
import * as v from "valibot";
import type { Credential } from "../auth/credential";
import { credentialFromBearer } from "../auth/token";
import { withCredential } from "../connection";
import { Ulid } from "../db/ids";
import { PostInput } from "../messages/messages";
import { fail } from "../result";
import { getWorkspace } from "../workspace";
import { download, fileParam } from "./files";
import { respond, respondError } from "./respond";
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
  // エージェントにできるのは停止まで。再開と回復は人間だけができる。
  .post("/api/pause", async (c) => respond(c, await getWorkspace(c.env).pause(c.var.credential, { roomId: null })))
  .post("/api/rooms/:roomId/pause", validate("param", v.object({ roomId: Ulid })), async (c) =>
    respond(c, await getWorkspace(c.env).pause(c.var.credential, c.req.valid("param"))),
  )
  .get("/ws", (c) => getWorkspace(c.env).fetch(withCredential(c.req.raw, c.var.credential)))
  .get("/api/rooms", async (c) => respond(c, await getWorkspace(c.env).listRooms(c.var.credential)))
  // エージェントからのアップロードは、まだ受け付けない。
  .get("/api/files/:attachmentId", fileParam, download)
  .get("/api/participants", async (c) => respond(c, await getWorkspace(c.env).listParticipants(c.var.credential)))
  // ここで止めないと、後ろに付けた Access の検証に進み、トークンが正しくても 401 になる。
  .all("*", (c) => respond(c, fail("not_found")))
  .onError(respondError);
