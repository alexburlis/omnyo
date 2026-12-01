import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    name: "omnyo-plugin-inline-ui",
    environment: "jsdom",
    include: ["*.test.{ts,tsx}", "tests/*.test.tsx"],
    exclude: ["node_modules/**"],
    passWithNoTests: true,
  },
});
