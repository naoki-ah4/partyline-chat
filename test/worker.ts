// テスト用の Worker の入口。crossbuck の画面は Vite のプラグインがないと読み込めないので、
// Durable Object だけを公開する。

export { Workspace } from "../workspace";

export default { fetch: () => new Response(null, { status: 404 }) } satisfies ExportedHandler<Env>;
