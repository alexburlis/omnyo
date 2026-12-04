import { createFileRoute } from "@tanstack/react-router";

import { marketplaceHref } from "../explore/marketplace";
import { MarketplaceIndex } from "../explore/MarketplaceIndex";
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
    <MarketplaceIndex
      key={marketplaceHref({ ...search, type: "connector" })}
      kind="connector"
      items={items}
      packs={packs}
      search={search}
    />
  );
}
