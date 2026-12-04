import { notFound } from "@tanstack/react-router";

import { pageMeta, siteHeadLinks } from "../landing/page-head";
import exploreCss from "./explore.css?url";
import {
  marketplacePaths,
  validateMarketplaceSearch,
  type MarketplaceKind,
  type MarketplaceSearch,
} from "./marketplace";
import marketplaceCss from "./marketplace.css?url";
import { loadMarketplace, loadMarketplacePacks } from "./marketplace-loaders";

const storeMeta = {
  skill: {
    title: "Free agent skills · Omnyo",
    description:
      "Browse free, source-checked skills for your agents and install one in Omnyo with a click.",
  },
  workflow: {
    title: "Free agent workflows · Omnyo",
    description:
      "Browse free, editable Omnyo workflows and see examples of what they produce.",
  },
  connector: {
    title: "Free connectors · Omnyo",
    description:
      "Connectors for Sentry, GitHub and more that come free with Omnyo for Mac.",
  },
} as const satisfies Record<
  MarketplaceKind,
  { title: string; description: string }
>;

/** The path carries the listing type, so a `type` query parameter is ignored. */
export function validateStoreSearch(
  search: Record<string, unknown>,
): MarketplaceSearch {
  const { type: _type, ...rest } = validateMarketplaceSearch(search);

  return rest;
}

export async function loadStore() {
  const [items, packs] = await Promise.all([
    loadMarketplace(),
    loadMarketplacePacks(),
  ]);

  if (!items.length) throw notFound();

  return { items, packs };
}

export function storeHead(kind: MarketplaceKind) {
  return {
    meta: pageMeta(
      storeMeta[kind].title,
      storeMeta[kind].description,
      marketplacePaths[kind],
    ),
    links: siteHeadLinks(exploreCss, marketplaceCss),
  };
}
