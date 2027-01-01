import type { Plugin } from "vite";
import { staticClosure } from "../../vite-split-prefetch.js";

// INVARIANT: Fetch lazy modules in parallel but keep execution after the sample installs its network stubs.
export function preloadSampleChat(): Plugin {
  return {
    name: "omnyo:playground-sample-chat",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html, { path, bundle }) {
        if (path !== "/current.html" || !bundle) return [];
        const files = new Set<string>();

        for (const chunk of Object.values(bundle)) {
          if (chunk.type !== "chunk") continue;

          if (
            chunk.moduleIds.some(
              (id) =>
                id.endsWith("/playground/current-app.tsx") ||
                id.endsWith("/thread-detail/ThreadDetailView.tsx"),
            )
          )
            staticClosure(bundle, chunk.fileName, files);
        }

        return [...files]
          .filter(
            (file) => file.endsWith(".js") && !html.includes(`"./${file}"`),
          )
          .map((file) => ({
            tag: "link",
            attrs: { rel: "modulepreload", crossorigin: "", href: "./" + file },
            injectTo: "head" as const,
          }));
      },
    },
  };
}
