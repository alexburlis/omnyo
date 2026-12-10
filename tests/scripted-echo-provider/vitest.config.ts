import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    silent: "passed-only",
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "omnyo-plugin-scripted-echo-provider",
      include: ["**/*.test.ts"],
      exclude: ["node_modules/**", "dist/**"],
    }),
  },
});
