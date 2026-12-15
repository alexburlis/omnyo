import type { Plugin, Rollup } from "vite";
import {
  isWorkspaceRoutePath,
  PLUGINS_ROUTE_PATH,
  PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
  ROUTE_PATTERNS,
  THREAD_DETAIL_ROUTE_PATH,
} from "@omnyo/client-core/route-paths";

function staticClosure(
  bundle: Rollup.OutputBundle,
  fileName: string,
): Set<string> {
  const files = new Set<string>();

  const visit = (name: string) => {
    if (files.has(name)) return;
    files.add(name);
    const chunk = bundle[name];

    if (chunk?.type === "chunk") chunk.imports.forEach(visit);
  };

  visit(fileName);

  return files;
}

export function routeModulePreload(
  modulePath: string,
  additionalModules: readonly string[] = [],
  staticPreloadModules: readonly string[] = [],
): Plugin {
  let base = "/";

  return {
    name: "omnyo:route-modulepreload",
    apply: "build",
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(_html, { bundle }) {
        if (bundle === undefined) return [];

        const chunks = Object.values(bundle).filter(
          (output): output is Rollup.OutputChunk => output.type === "chunk",
        );

        const routeChunk = (path: string) => {
          const chunk = chunks.find((candidate) =>
            Object.keys(candidate.modules).some((module) =>
              module.endsWith(`/${path}`),
            ),
          );

          if (chunk === undefined)
            throw new Error(`Missing route chunk for ${path}`);

          return chunk;
        };

        const routes = [modulePath, ...additionalModules].map(routeChunk);
        const staticRoutes = staticPreloadModules.map(routeChunk);

        const entry = chunks.find((chunk) => chunk.isEntry);

        const boot =
          entry === undefined
            ? new Set<string>()
            : staticClosure(bundle, entry.fileName);

        const staticPreloadFiles = new Set(
          staticRoutes.flatMap((route) =>
            [...staticClosure(bundle, route.fileName)].filter(
              (file) => !boot.has(file),
            ),
          ),
        );

        const routeFiles = (entries: readonly Rollup.OutputChunk[]) =>
          new Set(
            entries.flatMap((route) => [
              ...staticClosure(bundle, route.fileName),
            ]),
          );

        const preloadUrls = (files: Set<string>, alreadyLoaded?: Set<string>) =>
          [...files]
            .filter(
              (file) =>
                !boot.has(file) &&
                !staticPreloadFiles.has(file) &&
                !alreadyLoaded?.has(file),
            )
            .map((file) => `${base}${file}`);

        const workspace = routeFiles(routes);

        const threadUrls = preloadUrls(
          routeFiles([
            routeChunk("src/views/thread-detail/ThreadDetailView.tsx"),
          ]),
          workspace,
        );

        const catalogUrls = preloadUrls(
          routeFiles([
            routeChunk("src/views/ToolsView.tsx"),
            routeChunk("src/components/plugin/PluginsOverview.tsx"),
          ]),
        );

        const threadPaths = [
          PROJECTLESS_THREAD_DETAIL_ROUTE_PATH,
          THREAD_DETAIL_ROUTE_PATH,
        ];

        const threadPattern = `^(?:${threadPaths
          .map((path) => path.replace(/:[^/]+/g, "[^/]+"))
          .join("|")})/?$`;

        const source = [
          "(() => {",
          `  const isWorkspaceRoutePath = (${isWorkspaceRoutePath.toString()});`,
          "  const path = window.location.pathname;",
          `  const catalog = new RegExp(${JSON.stringify(`^${PLUGINS_ROUTE_PATH}/?$`)}, "i").test(path);`,
          `  if (!catalog && !isWorkspaceRoutePath(path, ${JSON.stringify(ROUTE_PATTERNS)})) return;`,
          `  const urls = catalog ? ${JSON.stringify(catalogUrls)} : ${JSON.stringify(preloadUrls(workspace))};`,
          `  if (new RegExp(${JSON.stringify(threadPattern)}, "i").test(path)) urls.push(...${JSON.stringify(threadUrls)});`,
          "  for (const href of urls) {",
          '    const link = document.createElement("link");',
          '    link.rel = "modulepreload";',
          '    link.crossOrigin = "";',
          "    link.href = href;",
          "    document.head.appendChild(link);",
          "  }",
          "})();",
        ].join("\n");

        const staticTags = [...staticPreloadFiles].map((file) => ({
          tag: "link",
          attrs: {
            rel: "modulepreload",
            crossorigin: true,
            href: `${base}${file}`,
          },
          injectTo: "head" as const,
        }));

        return [
          ...staticTags,
          {
            tag: "script",
            children: source,
            injectTo: "head" as const,
          },
        ];
      },
    },
  };
}
