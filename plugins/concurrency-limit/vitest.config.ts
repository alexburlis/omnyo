import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    experimental: { fsModuleCache: true },
    unstubGlobals: true,
    unstubEnvs: true,
    silent: "passed-only",
    name: "omnyo-plugin-concurrency-limit",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["dist/**", "node_modules/**"],
  },
});
