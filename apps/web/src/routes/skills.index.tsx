import { createFileRoute } from "@tanstack/react-router";

import { marketplaceHref } from "../explore/marketplace";
import { MarketplaceIndex } from "../explore/MarketplaceIndex";
import {
  loadStore,
  storeHead,
  validateStoreSearch,
} from "../explore/store-route";

export const Route = createFileRoute("/skills/")({
  validateSearch: validateStoreSearch,
  headers: () => ({ "cache-control": "no-store" }),
  loader: loadStore,
  head: () => storeHead("skill"),
  component: SkillsRoute,
});

function SkillsRoute() {
  const { items, packs } = Route.useLoaderData();
  const search = Route.useSearch();

  return (
    <MarketplaceIndex
      key={marketplaceHref({ ...search, type: "skill" })}
      kind="skill"
      items={items}
      packs={packs}
      search={search}
    />
  );
}
