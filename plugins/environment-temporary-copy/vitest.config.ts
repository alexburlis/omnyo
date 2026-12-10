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
      name: "omnyo-plugin-environment-temporary-copy",
      include: ["**/*.test.ts"],
      exclude: ["dist/**", "node_modules/**"],
    }),
  },
});
