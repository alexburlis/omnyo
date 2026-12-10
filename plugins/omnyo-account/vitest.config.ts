import path from "node:path";
import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, ".") },
  },
  test: {
    environment: "node",
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "omnyo-plugin-omnyo-account",
      include: ["**/*.test.{ts,tsx}"],
      exclude: ["dist/**", "node_modules/**"],
      aliases: { "@": "." },
    }),
  },
});
