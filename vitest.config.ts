import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 実装と隣接させたテストだけを拾う。
    // ドメインは外部依存が無いので Workers ランタイムは要らず、node で十分速い。
    // infra 層（D1 や fetch を触る層）のテストを足すときは
    // @cloudflare/vitest-pool-workers の導入を検討する。
    include: ["src/**/*.spec.ts"],
    environment: "node",
  },
});
