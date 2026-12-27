import { createFileRoute } from "@tanstack/react-router";

import { KeyedMarketplaceIndex } from "../explore/MarketplaceIndex";
import {
  loadStore,
  storeHead,
  validateStoreSearch,
} from "../explore/store-route";

export const Route = createFileRoute("/workflows/")({
  validateSearch: validateStoreSearch,
  headers: () => ({ "cache-control": "no-store" }),
  loader: loadStore,
  head: () => storeHead("workflow"),
  component: WorkflowsRoute,
});

function WorkflowsRoute() {
  const { items, packs } = Route.useLoaderData();
  const search = Route.useSearch();

  return (
    <KeyedMarketplaceIndex
      kind="workflow"
      items={items}
      packs={packs}
      search={search}
    />
  );
}
