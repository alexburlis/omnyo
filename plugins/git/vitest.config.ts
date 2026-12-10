import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  resolve: {
    tsconfigPaths: true,
  },
  test: {
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "omnyo-plugin-omnyo--git",
      include: ["**/*.test.{ts,tsx}"],
      exclude: ["dist/**", "node_modules/**"],
    }),
  },
});
