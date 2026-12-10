import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    experimental: { fsModuleCache: true },
    unstubGlobals: true,
    unstubEnvs: true,
    silent: "passed-only",
    name: "omnyo-plugin-omnyo--provider-usage",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**"],
  },
});
