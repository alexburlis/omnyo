import { createFileRoute } from "@tanstack/react-router";

import { KeyedMarketplaceIndex } from "../explore/MarketplaceIndex";
import {
  loadStore,
  storeHead,
  validateStoreSearch,
} from "../explore/store-route";

export const Route = createFileRoute("/connectors/")({
  validateSearch: validateStoreSearch,
  headers: () => ({ "cache-control": "no-store" }),
  loader: loadStore,
  head: () => storeHead("connector"),
  component: ConnectorsRoute,
});

function ConnectorsRoute() {
  const { items, packs } = Route.useLoaderData();
  const search = Route.useSearch();

  return (
    <KeyedMarketplaceIndex
      kind="connector"
      items={items}
      packs={packs}
      search={search}
    />
  );
}
