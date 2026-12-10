import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    testTimeout: 120000,
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "@omnyo/plugin-registry",
      include: ["src/**/*.test.ts"],
    }),
  },
});
