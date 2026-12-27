import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { configDefaults, defineConfig } from "vitest/config";

// wrangler.jsonc が要求する secret の、テスト用の値。
Object.assign(process.env, { ACCESS_TEAM_DOMAIN: "team.cloudflareaccess.com", ACCESS_AUD: "aud-tag" });

export default defineConfig({
  // `agents/` は Workers ではなく Node で動くので、それぞれのパッケージで実行する。
  test: { exclude: [...configDefaults.exclude, "agents/**"] },
  define: { __DEV_ACCESS_EMAIL__: JSON.stringify("") },
  plugins: [cloudflareTest({ main: "./test/worker.ts", wrangler: { configPath: "./wrangler.jsonc" } })],
});
