import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    maxWorkers: 2,
    projects: [
      ...sharedWorkerProjects({
        pkgDir: import.meta.dirname,
        name: "runtime",
        include: ["tests/**/*.test.ts"],
      }).map((project) => ({
        ...project,
        test: { ...project.test, testTimeout: 20000 },
      })),
      {
        extends: true,
        test: {
          name: "ui",
          include: ["tests/**/*.test.tsx"],
          environment: "jsdom",
          pool: "forks",
          testTimeout: 20000,
        },
      },
    ],
  },
});
