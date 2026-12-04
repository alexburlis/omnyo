import { createFileRoute } from "@tanstack/react-router";

import { PluginDocsOverview } from "../docs/docs-pages";
import docsCss from "../docs/docs.css?url";
import { pageMeta, siteHeadLinks } from "../landing/page-head";
import { preloadPluginGuide } from "../plugin-guide/lazy-plugin-guide";
import pluginGuideCss from "../plugin-guide/plugin-guide.css?url";
import surfaceIndexCss from "../plugin-guide/surface-index.css?url";

const TITLE = "Build an Omnyo plugin · Omnyo docs";

const DESCRIPTION =
  "Scaffold, run and build an Omnyo plugin, then see every place it can extend the app: the window, composer, command palette, home page, settings and backend.";

export const Route = createFileRoute("/docs/plugins/")({
  loader: () => {
    if (typeof window !== "undefined") {
      void preloadPluginGuide();
    }

    return null;
  },
  head: () => ({
    meta: pageMeta(TITLE, DESCRIPTION, "/docs/plugins"),
    links: [
      { rel: "stylesheet", href: pluginGuideCss },
      ...siteHeadLinks(docsCss, surfaceIndexCss),
    ],
  }),
  component: PluginDocsOverview,
});
