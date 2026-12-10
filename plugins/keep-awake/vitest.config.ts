import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    experimental: { fsModuleCache: true },
    unstubGlobals: true,
    unstubEnvs: true,
    name: "omnyo-plugin-keep-awake",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["dist/**", "node_modules/**"],
  },
});
