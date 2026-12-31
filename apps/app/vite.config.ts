import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type UserConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { bundleStats } from "./vite-bundle-stats.js";
import { splitPrefetch } from "./vite-split-prefetch.js";
import { routeModulePreload } from "./vite-route-modulepreload.js";
import { sharedUiEnvSeam } from "./vite-shared-ui-seam.js";
import { cachedReactCompiler } from "./vite-react-compiler.js";
import { cssDependencyChunkHash } from "./vite-css-dependency-hash.js";
import { startupChunks } from "./vite-startup-chunks.js";
import { webReleaseIdentity } from "./vite-web-release.js";
import { cachedTailwind } from "./vite-tailwind-cache.js";
import { cachedWorkerBundles } from "./vite-worker-cache.js";
import { webSourcemaps } from "./vite-web-sourcemaps.js";

const appDir = dirname(fileURLToPath(import.meta.url));

export const sharedViteConfig = {
  plugins: [
    sharedUiEnvSeam(),
    cachedWorkerBundles(),
    react(),
    cachedReactCompiler(),
    ...cachedTailwind(tailwindcss()),
    cssDependencyChunkHash(),
    startupChunks(),
    bundleStats(),
    webSourcemaps(),
    routeModulePreload(
      "src/views/SplitWorkspaceRoute.tsx",
      [],
      ["src/app-entry.tsx"],
    ),
    splitPrefetch(),
    webReleaseIdentity(appDir),
  ],
  worker: {
    rolldownOptions: {
      output: {
        // INVARIANT: Source-map preparation adds debug IDs after Vite hashes worker code.
        entryFileNames: "assets/[name]-debugid-v1-[hash].js",
      },
    },
  },
  cacheDir: "node_modules/.vite/app",
  build: {
    sourcemap: "hidden",
    reportCompressedSize: false,
    assetsInlineLimit: (filePath) =>
      filePath.includes("/workspace-open-target-icons/") ? false : undefined,
    rolldownOptions: {
      input: {
        app: resolve(appDir, "index.html"),
      },
    },
  },
  optimizeDeps: {
    // INVARIANT: Keep PDFium next to its module-relative WASM file in development.
    exclude: ["@embedpdf/pdfium"],
    include: ["@xterm/addon-fit", "@xterm/addon-web-links", "@xterm/xterm"],
  },
  resolve: {
    conditions: ["source"],
    alias: {
      "@": resolve(appDir, "./src"),
    },
  },
} satisfies UserConfig;

export default defineConfig(sharedViteConfig);
