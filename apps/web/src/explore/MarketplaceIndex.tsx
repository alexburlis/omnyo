import { useRef, useState } from "react";
import { sendSiteUsage } from "../analytics/usage";

import { SiteFooter, SiteNav } from "../landing/site-chrome";
import {
  marketplaceHref,
  marketplacePaths,
  marketplaceSections,
  type MarketplaceItem,
  type MarketplaceKind,
  type MarketplacePackSummary,
  type MarketplaceSearch,
} from "./marketplace";
import { isOmnyoEdition, marketplaceItemKey } from "./marketplace-view";
import { MarketplaceDirectory } from "./MarketplaceDirectory";
import {
  CatalogWall,
  CategoryCards,
  FeaturedBento,
  MarketplaceBand,
  MarketplaceHero,
  MarketplaceStats,
  SkillPacksSection,
} from "./MarketplaceStorefront";

export function KeyedMarketplaceIndex(
  props: Parameters<typeof MarketplaceIndex>[0],
) {
  return (
    <MarketplaceIndex
      key={marketplaceHref({ ...props.search, type: props.kind })}
      {...props}
    />
  );
}

export function MarketplaceIndex({
  kind,
  items,
  packs = [],
  search,
}: {
  kind: MarketplaceKind;
  items: readonly MarketplaceItem[];
  packs?: readonly MarketplacePackSummary[];
  search: MarketplaceSearch;
}) {
  const [filters, setFilters] = useState<MarketplaceSearch>(() => ({
    ...search,
    type: kind,
  }));

  const [selectedKey, setSelectedKey] = useState(() => {
    const ofKind = items.filter((item) => item.kind === kind);
    const first = ofKind.find(isOmnyoEdition) ?? ofKind[0];

    return first ? marketplaceItemKey(first) : undefined;
  });

  const [sheetOpen, setSheetOpen] = useState(false);
  const directory = useRef<HTMLDivElement>(null);

  const selected = items.find(
    (item) => marketplaceItemKey(item) === selectedKey,
  );

  function showDirectory() {
    const reduced = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;

    directory.current?.scrollIntoView({
      behavior: reduced ? "auto" : "smooth",
      block: "start",
    });
  }

  function applyFilters(next: MarketplaceSearch, scroll = true) {
    setFilters(next);

    if (scroll) showDirectory();
  }

  function pick(item: MarketplaceItem, scroll = true) {
    sendSiteUsage({ name: "listing_open", kind: item.kind });
    setSelectedKey(marketplaceItemKey(item));
    setSheetOpen(true);

    if (scroll) showDirectory();
  }

  return (
    <>
      <SiteNav
        current={marketplaceSections[kind]}
        path={marketplacePaths[kind]}
      />
      <main id="main-content" className="mk">
        <MarketplaceHero
          kind={kind}
          items={items}
          onApply={(q) => applyFilters({ type: kind, q: q || undefined })}
          onPick={(item) => pick(item)}
        />
        <CatalogWall items={items} onPick={(item) => pick(item)} />
        <div className="mk-body">
          <MarketplaceStats items={items} />
          <FeaturedBento
            kind={kind}
            items={items}
            onFilter={(next) => applyFilters({ type: kind, ...next })}
          />
          {kind === "skill" ? <SkillPacksSection packs={packs} /> : null}
          {kind === "skill" ? (
            <CategoryCards
              items={items.filter((item) => item.kind === "skill")}
              current={filters.category}
              onFilter={(next) =>
                applyFilters({ ...filters, ...next, page: undefined })
              }
            />
          ) : null}
          <div ref={directory} className="mk-anchor">
            <MarketplaceDirectory
              items={items}
              packs={packs}
              filters={filters}
              onChange={(next) => applyFilters(next, false)}
              selected={selected}
              onSelect={(item) => pick(item, false)}
              sheetOpen={sheetOpen}
              onCloseSheet={() => setSheetOpen(false)}
            />
          </div>
          <nav className="mk-resources" aria-label="More to browse">
            <span>More to browse</span>
            <a href="/explore?type=prompt">Prompts</a>
            <a href="/explore?type=guide">Guides</a>
            <a href="/explore?type=plugin">Plugins</a>
          </nav>
        </div>
        <MarketplaceBand />
      </main>
      <SiteFooter current={marketplacePaths[kind]} />
    </>
  );
}
