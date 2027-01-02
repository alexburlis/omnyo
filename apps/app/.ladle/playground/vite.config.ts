import { preloadSampleChat } from "./preload-sample-chat.js";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { sharedUiEnvSeam } from "../../vite-shared-ui-seam.js";

const app = resolve(import.meta.dirname, "../..");

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  publicDir: false,
  define: { "import.meta.env.OMNYO_SKIP_IDLE_PRELOADS": "true" },
  cacheDir: resolve(app, "node_modules/.vite/playground"),
  plugins: [
    preloadSampleChat(),
    sharedUiEnvSeam(),
    react(),
    tailwindcss(),
    {
      name: "omnyo-playground-connection",
      configureServer(server) {
        server.ws.on("playground:check", (_data, client) =>
          client.send("playground:ready"),
        );
      },
    },
  ],
  resolve: {
    conditions: ["source", "module", "browser", "development|production"],
    dedupe: ["react", "react-dom"],
    alias: {
      "@omnyo/plugin-sdk/app": resolve(
        import.meta.dirname,
        "plugin-sdk-app.ts",
      ),
      "@/components/plugin/PluginDiff": resolve(
        import.meta.dirname,
        "lazy-plugin-diff.tsx",
      ),
      "@": resolve(app, "src"),
    },
  },
  optimizeDeps: {
    exclude: ["@embedpdf/pdfium"],
    include: ["@xterm/addon-fit", "@xterm/addon-web-links", "@xterm/xterm"],
  },
  worker: { format: "es" },
  server: { host: "127.0.0.1", port: 61019, strictPort: true },
  build: {
    // INVARIANT: Managed preview resolves dynamic imports relative to the document.
    assetsDir: "",
    rolldownOptions: {
      output: {
        strictExecutionOrder: true,
        codeSplitting: {
          groups: [
            // INVARIANT: The sample's dynamic import must not pull the whole editor and its stylesheet into the entry.
            {
              name: "vite-preload-helper",
              test: /vite\/(?:preload-helper|modulepreload-polyfill)/,
              priority: 6,
            },
            { name: "editor", test: /playground\/main\.tsx$/, priority: 5 },
            {
              name: "prototype",
              test: /playground\/preview\.tsx$/,
              includeDependenciesRecursively: false,
              priority: 4,
            },
            {
              name: "app-runtime",
              test: /\/src\/lib\/portal-scope\.ts$/,
              priority: 4,
            },
            {
              name: "current",
              test: /playground\/current-app\.tsx$/,
              priority: 3,
            },
            {
              name: "conversation",
              test: /\/(?:ThreadDetailView|SplitWorkspaceRoute)\.tsx$/,
              priority: 2,
            },
            // INVARIANT: Keep the delayed composer independent of sidebar plugin loads.
            {
              name: "composer",
              test: /\/(?:ThreadDetailPromptArea\.tsx|prompt-editor-pool\.ts)$/,
              priority: 1,
            },
            {
              name: "plugin-sdk",
              test: /\/playground\/plugin-sdk-app\.ts$/,
              priority: 0,
            },
          ],
        },
      },
      input: {
        index: resolve(import.meta.dirname, "index.html"),
        current: resolve(import.meta.dirname, "current.html"),
        composer: resolve(import.meta.dirname, "composer.html"),
      },
    },
    target: "esnext",
    outDir: resolve(app, "dist/playground"),
  },
});
