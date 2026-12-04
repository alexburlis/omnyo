import { createFileRoute } from "@tanstack/react-router";

import { DocsHub } from "../docs/docs-pages";
import docsCss from "../docs/docs.css?url";
import { pageMeta, siteHeadLinks } from "../landing/page-head";

const TITLE = "Omnyo docs";

const DESCRIPTION =
  "Omnyo documentation: build plugins that extend the app, and guides for running coding agents in Omnyo.";

export const Route = createFileRoute("/docs/")({
  head: () => ({
    meta: pageMeta(TITLE, DESCRIPTION, "/docs"),
    links: siteHeadLinks(docsCss),
  }),
  component: DocsHub,
});
