import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    silent: "passed-only",
    name: "omnyo-plugin-team-chat",
    include: ["**/*.test.ts", "**/*.test.tsx"],
    exclude: ["dist/**", ".bundled-runtime/**", "node_modules/**"],
    testTimeout: 20_000,
  },
});
