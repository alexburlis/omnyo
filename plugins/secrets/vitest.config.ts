import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    experimental: { fsModuleCache: true },
    unstubGlobals: true,
    unstubEnvs: true,
  },
});
