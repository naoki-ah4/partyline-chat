import { vValidator } from "@hono/valibot-validator";
import { Hono } from "hono";
import type { Credential } from "../auth/credential";
import { credentialFromBearer } from "../auth/token";
import { PostInput } from "../messages/messages";
import { fail } from "../result";
import { getWorkspace } from "../workspace";
import { respond } from "./respond";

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
  .post("/api/messages", vValidator("json", PostInput), async (c) =>
    respond(c, await getWorkspace(c.env).post(c.var.credential, c.req.valid("json"))),
  );
