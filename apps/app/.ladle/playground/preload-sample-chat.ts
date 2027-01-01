import type { Plugin } from "vite";
import { staticClosure } from "../../vite-split-prefetch.js";

const startupModules = [
  "/playground/current-app.tsx",
  "/views/SplitWorkspaceRoute.tsx",
  "/thread-detail/ThreadDetailView.tsx",
  "/thread-detail/ThreadDetailPromptArea.tsx",
  "/standalone-plugins/chat-topics/app.tsx",
  "/plugins/account-usage/app.tsx",
];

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
            startupModules.some(
              (path) =>
                chunk.facadeModuleId?.endsWith(path) ||
                chunk.moduleIds.some((id) => id.endsWith(path)),
            )
          )
            staticClosure(bundle, chunk.fileName, files);
        }

        return [...files]
          .filter(
            (file) =>
              /\.(?:js|css)$/u.test(file) && !html.includes(`"./${file}"`),
          )
          .map((file) => ({
            tag: "link",
            attrs: {
              ...(file.endsWith(".css")
                ? { rel: "preload", as: "style" }
                : { rel: "modulepreload" }),
              crossorigin: "",
              href: "./" + file,
            },
            injectTo: "head" as const,
          }));
      },
    },
  };
}
