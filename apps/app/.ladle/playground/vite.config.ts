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
  cacheDir: resolve(app, "node_modules/.vite/playground"),
  plugins: [sharedUiEnvSeam(), react(), tailwindcss()],
  resolve: {
    conditions: ["source", "module", "browser", "development|production"],
    dedupe: ["react", "react-dom"],
    alias: { "@": resolve(app, "src") },
  },
  server: { host: "127.0.0.1", port: 61019, strictPort: true },
  build: { target: "esnext", outDir: resolve(app, "dist/playground") },
});
