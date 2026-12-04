import { createFileRoute, redirect } from "@tanstack/react-router";

import {
  pluginDocAreaForSlide,
  pluginDocPath,
  pluginDocsPath,
} from "../docs/docs-areas";

/** The old Plugin Guide now lives at /docs/plugins, one page per app area. */
export const Route = createFileRoute("/plugin-guide")({
  validateSearch: (search: Record<string, unknown>): { slide?: string } =>
    typeof search.slide === "string" ? { slide: search.slide } : {},
  beforeLoad: ({ search }) => {
    const area =
      search.slide === undefined
        ? undefined
        : pluginDocAreaForSlide(search.slide);

    throw redirect({
      href: area ? pluginDocPath(area) : pluginDocsPath,
      statusCode: 301,
    });
  },
});
