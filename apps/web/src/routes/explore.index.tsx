import { createFileRoute, notFound, redirect } from "@tanstack/react-router";

import { explorePath } from "../explore/catalog";
import exploreCss from "../explore/explore.css?url";
import { ExploreIndex } from "../explore/ExploreIndex";
import { listExploreItems } from "../explore/loaders";
import {
  isAuxiliaryExploreKind,
  marketplacePaths,
  validateMarketplaceSearch,
} from "../explore/marketplace";
import { pageMeta, siteHeadLinks } from "../landing/page-head";

/**
 * Skills, workflows and connectors moved to their own storefront paths;
 * /explore keeps only prompts, guides and plugins.
 */
export const Route = createFileRoute("/explore/")({
  validateSearch: validateMarketplaceSearch,
  beforeLoad: ({ search }) => {
    if (isAuxiliaryExploreKind(search.type)) return;

    const { type = "skill", ...rest } = search;

    throw redirect({
      to: marketplacePaths[type],
      search: rest,
      statusCode: 301,
    });
  },
  headers: () => ({ "cache-control": "no-store" }),
  loader: async () => {
    const items = await listExploreItems();

    if (!items.length) throw notFound();

    return items;
  },
  head: () => ({
    meta: pageMeta(
      "Prompts, guides and plugins · Omnyo",
      "Find prompts, guides and plugins for Omnyo.",
      explorePath,
    ),
    links: siteHeadLinks(exploreCss),
  }),
  component: ExploreRoute,
});

function ExploreRoute() {
  const items = Route.useLoaderData();
  const search = Route.useSearch();

  return (
    <ExploreIndex
      items={items}
      search={{
        q: search.q,
        type: isAuxiliaryExploreKind(search.type) ? search.type : undefined,
      }}
    />
  );
}
