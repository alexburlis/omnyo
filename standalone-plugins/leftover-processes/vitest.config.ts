import { fileURLToPath } from "node:url";
import { defineWorkspaceTestConfig, sharedWorkerProjects } from "../../vitest.shared.js";

const alias = { "@": fileURLToPath(new URL(".", import.meta.url)) };

export default defineWorkspaceTestConfig({
  resolve: { alias, dedupe: ["react", "react-dom"] },
  test: {
    projects: [
      ...sharedWorkerProjects({
        pkgDir: import.meta.dirname,
        name: "server",
        include: ["tests/**/*.test.ts"],
        aliases: { "@": "." },
      }).map((project) => ({
        ...project,
        resolve: { alias },
        test: { ...project.test, testTimeout: 30000, hookTimeout: 60000 },
      })),
      {
        extends: true,
        resolve: { alias, dedupe: ["react", "react-dom"] },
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
