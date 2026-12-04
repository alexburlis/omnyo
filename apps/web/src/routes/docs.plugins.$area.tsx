import { createFileRoute, notFound } from "@tanstack/react-router";

import { pluginDocAreaBySlug, pluginDocPath } from "../docs/docs-areas";
import { PluginDocsArea } from "../docs/docs-pages";
import docsCss from "../docs/docs.css?url";
import { pageMeta, siteHeadLinks } from "../landing/page-head";
import { preloadPluginGuide } from "../plugin-guide/lazy-plugin-guide";
import pluginGuideCss from "../plugin-guide/plugin-guide.css?url";
import surfaceIndexCss from "../plugin-guide/surface-index.css?url";

export const Route = createFileRoute("/docs/plugins/$area")({
  loader: ({ params }) => {
    const area = pluginDocAreaBySlug(params.area);

    if (!area) throw notFound();

    if (typeof window !== "undefined") {
      void preloadPluginGuide();
    }

    return { area };
  },
  head: ({ loaderData }) => {
    const area = loaderData?.area;

    if (!area) return {};

    return {
      meta: pageMeta(
        `${area.label} plugin API · Omnyo docs`,
        `What an Omnyo plugin can add here: ${area.summary}`,
        pluginDocPath(area),
      ),
      links: [
        { rel: "stylesheet", href: pluginGuideCss },
        ...siteHeadLinks(docsCss, surfaceIndexCss),
      ],
    };
  },
  component: PluginDocsAreaRoute,
});

function PluginDocsAreaRoute() {
  const { area } = Route.useLoaderData();

  return <PluginDocsArea key={area.slug} area={area} />;
}
