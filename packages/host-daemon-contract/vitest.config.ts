import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    silent: "passed-only",
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "@omnyo/host-daemon-contract",
      include: ["test/**/*.test.ts"],
      exclude: ["dist/**", "node_modules/**"],
    }),
  },
});
