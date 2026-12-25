import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { sharedUiEnvSeam } from "../../vite-shared-ui-seam.js";

const app = resolve(import.meta.dirname, "../..");

const WINDOW_TOP_ROW_STUB_ID = "\0omnyo-playground-window-top-row";

const PAGE_UPDATING_STUB_ID = "\0omnyo-playground-page-updating";

const COMPACT_PREVIEW_STUB_ID = "\0omnyo-playground-compact-preview";

const TITLE_MENTIONS_STUB_ID = "\0omnyo-playground-title-mentions";

const SEAM_MODULES: Record<string, string> = {
  [WINDOW_TOP_ROW_STUB_ID]:
    "export function WindowTopRowControls() { return null; }\n",
  [PAGE_UPDATING_STUB_ID]:
    "export function PageUpdatingBadge() { return null; }\nexport function PageUpdatingBar() { return null; }\n",
  [COMPACT_PREVIEW_STUB_ID]:
    'import { createElement } from "react";\nexport function CompactMessagePreview({ text, className }) { return createElement("span", { className }, text); }\n',
  [TITLE_MENTIONS_STUB_ID]:
    "export function useThreadTitleDisplayText(text) { return text; }\n",
};

function playgroundAppSeams(): Plugin {
  return {
    name: "omnyo-playground-app-seams",
    enforce: "pre",
    resolveId(source, importer) {
      const normalized = importer?.replace(/\\/g, "/");
      const normalizedSource = source.replace(/\\/g, "/");

      if (normalized?.endsWith("/components/layout/AppPageHeader.tsx")) {
        if (
          normalizedSource === "./WindowTopRowControls" ||
          normalizedSource.endsWith(
            "/components/layout/WindowTopRowControls",
          ) ||
          normalizedSource.endsWith(
            "/components/layout/WindowTopRowControls.tsx",
          )
        )
          return WINDOW_TOP_ROW_STUB_ID;

        if (
          normalizedSource === "@/components/ui/page-updating-indicator" ||
          normalizedSource.endsWith("/components/ui/page-updating-indicator") ||
          normalizedSource.endsWith(
            "/components/ui/page-updating-indicator.tsx",
          )
        )
          return PAGE_UPDATING_STUB_ID;
      }

      if (
        normalized?.endsWith(
          "/components/thread/timeline/StickyUserMessage.tsx",
        )
      ) {
        if (
          normalizedSource === "./CompactMessagePreview.js" ||
          normalizedSource === "./CompactMessagePreview"
        )
          return COMPACT_PREVIEW_STUB_ID;

        if (
          normalizedSource === "../ThreadTitleMentions.js" ||
          normalizedSource === "../ThreadTitleMentions"
        )
          return TITLE_MENTIONS_STUB_ID;
      }

      return null;
    },
    load(id) {
      return SEAM_MODULES[id] ?? null;
    },
  };
}

export default defineConfig({
  root: import.meta.dirname,
  base: "./",
  publicDir: false,
  cacheDir: resolve(app, "node_modules/.vite/playground"),
  plugins: [sharedUiEnvSeam(), playgroundAppSeams(), react(), tailwindcss()],
  resolve: {
    conditions: ["source", "module", "browser", "development|production"],
    dedupe: ["react", "react-dom"],
    alias: { "@": resolve(app, "src") },
  },
  server: { host: "127.0.0.1", port: 61019, strictPort: true },
  build: { target: "esnext", outDir: resolve(app, "dist/playground") },
});
