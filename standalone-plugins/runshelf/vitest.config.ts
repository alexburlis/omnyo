import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    projects: sharedWorkerProjects({
      pkgDir: import.meta.dirname,
      name: "runshelf",
      include: ["tests/**/*.test.ts"],
    }).map((project) => ({
      ...project,
      test: { ...project.test, testTimeout: 15000 },
    })),
  },
});
