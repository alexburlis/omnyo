import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    silent: "passed-only",
    testTimeout: 60000,
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "omnyo-environment-provider-host",
      include: ["test/**/*.test.ts"],
      exclude: ["dist/**", "node_modules/**"],
    }),
  },
});
