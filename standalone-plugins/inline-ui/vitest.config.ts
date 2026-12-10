import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  test: {
    passWithNoTests: true,
    projects: [
      ...sharedWorkerProjects({
        pkgDir: import.meta.dirname,
        name: "omnyo-plugin-inline-ui",
        include: ["*.test.ts"],
        exclude: ["node_modules/**", "dist/**"],
      }),
      {
        extends: true,
        test: {
          name: "omnyo-plugin-inline-ui:ui",
          environment: "jsdom",
          pool: "forks",
          include: ["*.test.tsx", "tests/*.test.tsx"],
          exclude: ["node_modules/**", "dist/**"],
        },
      },
    ],
  },
});
