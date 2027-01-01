import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import Markdown from "react-markdown";
import { sampleMessages } from "./sample-messages.js";
import { createConnection } from "node:net";
import type { Plugin, Rollup } from "vite";
import { staticClosure } from "../../vite-split-prefetch.js";

const startupModules = [
  "/playground/current-app.tsx",
  "/views/SplitWorkspaceRoute.tsx",
  "/thread-detail/ThreadDetailView.tsx",
];

const deferredModules = [
  "/thread-detail/ThreadDetailPromptArea.tsx",
  "/standalone-plugins/chat-topics/app.tsx",
  "/plugins/account-usage/app.tsx",
];

// INVARIANT: Fetch lazy modules in parallel but keep execution after the sample installs its network stubs.
export function preloadSampleChat(): Plugin {
  return {
    name: "omnyo:playground-sample-chat",
    apply: "build",
    async writeBundle(_options, bundle) {
      const pipe = process.env.OMNYO_PLAYGROUND_ANALYSIS_PIPE;

      if (pipe) await prepareStartupScripts(bundle, pipe).catch(() => {});
    },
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

        const links = [...files]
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

        const transcript = sampleMessages.map((text, index) =>
          createElement(
            "article",
            {
              key: index,
              "aria-label": index % 2 ? "Assistant" : "You",
            },
            createElement(Markdown, {
              children: text,
              allowedElements: ["p", "strong", "ul", "li"],
              skipHtml: true,
            }),
          ),
        );

        return [
          ...links,
          {
            tag: "section",
            attrs: {
              id: "sample-transcript",
              "aria-label": "Sample conversation",
            },
            injectTo: "body-prepend" as const,
            children: renderToStaticMarkup(
              createElement(
                "div",
                null,
                ...transcript,
                createElement(
                  "footer",
                  { role: "status" },
                  "Loading controls…",
                ),
              ),
            ),
          },
        ];
      },
    },
  };
}

// SAFETY: The managed host accepts only the build's final script text. It never gives the project a preview grant or accepts edits from the build.
async function prepareStartupScripts(
  bundle: Rollup.OutputBundle,
  pipe: string,
) {
  const sources = new Set<string>();

  for (const name of ["index.html", "current.html"]) {
    const html = bundle[name];

    if (html?.type !== "asset") continue;

    for (const match of String(html.source).matchAll(
      /(?:src|href)="\.\/([^"]+\.js)"/gu,
    )) {
      const file = match[1];
      const chunk = file && bundle[file];

      if (chunk && chunk.type === "chunk") sources.add(chunk.code);
    }
  }

  // INVARIANT: Prepare the second wave too, without making the browser fetch it early.
  const deferred = new Set<string>();

  for (const chunk of Object.values(bundle)) {
    if (
      chunk.type === "chunk" &&
      deferredModules.some((path) => chunk.facadeModuleId?.endsWith(path))
    )
      staticClosure(bundle, chunk.fileName, deferred);
  }

  for (const name of deferred) {
    const chunk = bundle[name];

    if (chunk?.type === "chunk" && sources.size < 128) sources.add(chunk.code);
  }

  if (!sources.size || sources.size > 128) return;
  const body = JSON.stringify([...sources]);

  if (Buffer.byteLength(body) > 16 * 1024 * 1024) return;

  await new Promise<void>((resolve) => {
    const client = createConnection(pipe, () => client.end(body));
    const deadline = setTimeout(() => client.destroy(), 12_000);
    client.on("error", () => client.destroy());
    client.once("close", () => {
      clearTimeout(deadline);
      resolve();
    });
    client.resume();
  });
}
