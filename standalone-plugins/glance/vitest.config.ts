import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  resolve: { dedupe: ["react", "react-dom"] },
  test: {
    projects: [
      ...sharedWorkerProjects({
        pkgDir: import.meta.dirname,
        name: "server",
        include: ["tests/**/*.test.ts"],
      }).map((project) => ({
        ...project,
        test: { ...project.test, testTimeout: 15000 },
      })),
      {
        extends: true,
        test: {
          name: "ui",
          include: ["tests/**/*.test.tsx"],
          environment: "jsdom",
          pool: "forks",
          testTimeout: 15000,
        },
      },
    ],
  },
});
