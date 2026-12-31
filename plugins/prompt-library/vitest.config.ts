import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    fsModuleCache: true,
    unstubGlobals: true,
    unstubEnvs: true,
    silent: "passed-only",
    name: "omnyo-plugin-omnyo--prompt-library",
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**"],
  },
});
