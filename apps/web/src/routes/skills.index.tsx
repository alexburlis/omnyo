import { createFileRoute } from "@tanstack/react-router";

import { KeyedMarketplaceIndex } from "../explore/MarketplaceIndex";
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
    <KeyedMarketplaceIndex
      kind="skill"
      items={items}
      packs={packs}
      search={search}
    />
  );
}
