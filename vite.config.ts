import path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { crossbuck } from "crossbuck/vite";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ command, mode }) => {
  const serving = command === "serve";
  const app = crossbuck({ pages: "./pages.tsx", server: "./server.ts", client: "./client.ts" });
  // crossbuck の開発サーバーは Node で動き、Durable Object を使えない。開発でも Worker の実行環境で動かすため、リクエストは cloudflare() に受けさせる。
  // 代わりに消える pages.tsx の監視は、開発サーバーを起動し直して補う。
  if (serving) {
    app.configureServer = (server) => {
      const pagesFile = path.resolve(server.config.root, "pages.tsx");
      server.watcher.on("change", (file) => void (path.resolve(file) === pagesFile && server.restart()));
    };
  }

  return {
    plugins: [react(), app, cloudflare({ viteEnvironment: { name: "ssr" } })],
    // ページは import.meta.glob で読むので、依存の走査から漏れる。開いてから見つかると作り直しになり、最初の表示が失敗する。
    environments: { ssr: { optimizeDeps: { entries: ["pages/**/*.tsx"] } } },
    define: {
      // 開発サーバーで、Access の JWT の代わりに使うメールアドレス。ビルドでは必ず空にし、抜け道のコードごと消す。
      __DEV_ACCESS_EMAIL__: JSON.stringify(serving ? (loadEnv(mode, process.cwd(), "DEV_ACCESS_EMAIL").DEV_ACCESS_EMAIL ?? "") : ""),
    },
  };
});
