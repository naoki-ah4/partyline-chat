import { createApp } from "crossbuck";
import { Hono } from "hono";
import { Document, pages, root } from "./pages";
import { agent } from "./routes/agent";
import { human, requireAccess } from "./routes/human";
import { respondError } from "./routes/respond";

export { Workspace } from "./workspace";

export default new Hono<{ Bindings: Env }>()
  .route("/agent", agent)
  // ここから下は、すべて Cloudflare Access の JWT を要求する。
  .use(requireAccess)
  .route("/human", human)
  // 画面を他のサイトの中に埋め込ませない。見えない画面の上で、停止や再開を押させられないように。
  .use(async (c, next) => {
    await next();
    c.header("Content-Security-Policy", "frame-ancestors 'none'");
    c.header("X-Frame-Options", "DENY");
  })
  .route("/", createApp(pages, { root, document: Document }))
  .onError(respondError);
