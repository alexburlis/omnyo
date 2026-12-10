import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    silent: "passed-only",
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "omnyo-plugin-slack-bot",
      include: ["**/*.test.ts"],
      exclude: ["node_modules/**"],
    }),
  },
});
