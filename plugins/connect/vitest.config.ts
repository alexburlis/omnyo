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
      name: "omnyo-plugin-connect",
      include: ["**/*.test.{ts,tsx}"],
      exclude: ["node_modules/**"],
      aliases: { "@": "." },
    }),
  },
});
