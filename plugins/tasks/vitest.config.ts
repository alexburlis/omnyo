import { defineConfig } from "vitest/config";

const isolatedTsFiles = [
  "editor/omnyo-links.test.ts",
  "views/manage/new-task-draft.test.ts",
  "views/list/list-preference.test.ts",
  "views/list/property-menus.test.ts",
  "shell/view-preference.test.ts",
  "views/work/keys.test.ts",
  "work/github.test.ts",
  "cli/cli.test.ts",
  "views/work/preferences.test.ts",
  "views/detail/description-save.test.ts",
  "shared/legacy-browser-key-v1.test.ts",
];

export default defineConfig({
  resolve: {
    tsconfigPaths: true,
    alias: {
      "tippy.js": "tippy.js/dist/tippy.esm.js",
    },
  },
  test: {
    silent: "passed-only",
    testTimeout: 20_000,
    experimental: { fsModuleCache: true },
    unstubGlobals: true,
    unstubEnvs: true,
    setupFiles: ["./vitest.setup.ts"],
    server: {
      deps: {
        inline: ["@tiptap/extension-bubble-menu"],
      },
    },
    projects: [
      {
        extends: true,
        test: {
          name: "omnyo-plugin-tasks",
          isolate: false,
          pool: "forks",
          include: ["**/*.test.ts"],
          exclude: ["node_modules/**", "dist/**", ...isolatedTsFiles],
        },
      },
      {
        extends: true,
        test: {
          name: "omnyo-plugin-tasks:isolated",
          isolate: true,
          pool: "forks",
          include: ["**/*.test.tsx", ...isolatedTsFiles],
          exclude: ["node_modules/**", "dist/**"],
        },
      },
    ],
  },
});
