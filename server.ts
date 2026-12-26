import { createApp } from "crossbuck";
import { Hono } from "hono";
import { Document, pages, root } from "./pages";
import { agent } from "./routes/agent";
import { requireAccess } from "./routes/human";

export { Workspace } from "./workspace";

export default new Hono<{ Bindings: Env }>()
  .route("/agent", agent)
  // ここから下は、すべて Cloudflare Access の JWT を要求する。
  .use(requireAccess)
  .route("/", createApp(pages, { root, document: Document }));
