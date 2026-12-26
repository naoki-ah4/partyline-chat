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
  .route("/", createApp(pages, { root, document: Document }))
  .onError(respondError);
