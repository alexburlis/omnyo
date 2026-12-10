import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  resolve: { alias: { "@": import.meta.dirname } },
  test: {
    fileParallelism: false,
    testTimeout: 15_000,
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "omnyo-plugin-workspace-github",
      include: ["tests/**/*.test.{ts,tsx}"],
      aliases: { "@": "." },
    }),
  },
});
