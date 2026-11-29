import { fileURLToPath } from "node:url";
import {
  defineWorkspaceTestConfig,
  sharedWorkerProjects,
} from "../../vitest.shared.js";

export default defineWorkspaceTestConfig({
  define: { __SITE_ORIGIN__: JSON.stringify("https://web.test") },
  resolve: {
    alias: {
      "@/components/ui/hooks/use-media-query": fileURLToPath(
        new URL(
          "../../packages/shared-ui/src/components/ui/hooks/use-media-query.ts",
          import.meta.url,
        ),
      ),
    },
  },
  test: {
    silent: "passed-only",
    projects: sharedWorkerProjects({
      pkgDir: __dirname,
      name: "@omnyo/web",
      include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    }),
  },
});
