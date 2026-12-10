import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    silent: "passed-only",
    testTimeout: 20000,
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "omnyo-plugin-team-chat",
      include: ["**/*.test.ts", "**/*.test.tsx"],
      exclude: ["dist/**", ".bundled-runtime/**", "node_modules/**"],
    }),
  },
});
