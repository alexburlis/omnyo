import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    environment: "node",
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "@omnyo/sdk",
      include: ["test/**/*.test.ts"],
    }),
  },
});
