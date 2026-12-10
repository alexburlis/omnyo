import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    silent: "passed-only",
    maxConcurrency: 16,
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "@omnyo/provider-parity",
      include: ["src/**/*.test.ts"],
      exclude: ["dist/**", "node_modules/**"],
    }),
  },
});
