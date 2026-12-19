import { useEffect, useMemo, useReducer, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_useAppNavigate,
  UrlLink,
  useRpc,
  useSdk,
} from "@omnyo/plugin-sdk/app";
import { isContainerContextMenuTarget } from "@omnyo/shared-ui/context-menu";
import { ResourceContextMenu, type ResourceOverflowMenuItem } from "@omnyo/shared-ui/resource-list";
import type { z } from "zod";
import {
  filterMarketplace,
  marketplaceCategories,
  marketplaceOrigin,
  marketplaceRpc,
  workflowImportPath,
  type MarketplaceFilters,
  type MarketplaceItem,
} from "./marketplace-contract";
import { initialPluginLoad, pluginLoadTransition, type MarketplacePluginState } from "./ui-fsm";

type Catalog = z.infer<(typeof marketplaceRpc)["marketplaceGet"]["output"]>;

type Load = { kind: "loading" } | { kind: "ready"; value: Catalog } | { kind: "error" };

function Item({
  item,
  reviewedId,
  plugin,
  review,
}: {
  item: MarketplaceItem;
  reviewedId: string | undefined;
  plugin: MarketplacePluginState | undefined;
  review(slug: string, digest: string): void;
}) {
  const navigate = experimental_useAppNavigate();
  const configure = item.kind === "connector" && plugin?.enabled && plugin.hasSettings;
  const detailUrl = `${marketplaceOrigin}${item.detailPath}`;

  const menuItems: ResourceOverflowMenuItem[] = [
    ...(item.kind === "skill"
      ? [
          {
            label: reviewedId ? "Review package" : "Review Markdown",
            icon: "FileText" as const,
            onSelect: () => review(item.slug, item.sha256),
          },
        ]
      : item.kind === "workflow"
        ? [
            {
              label: item.stateMachineTemplate ? "Configure workflow" : "Review workflow",
              icon: "Workflow" as const,
              onSelect: () => navigate.experimental_navigateToPath?.(workflowImportPath(item)),
            },
          ]
        : configure
          ? [
              {
                label: "Configure",
                icon: "Settings" as const,
                onSelect: () =>
                  navigate.experimental_navigateToPath?.(`/settings/plugins/${item.pluginId}`),
              },
            ]
          : []),
    {
      label: "Copy link",
      icon: "Copy",
      onSelect: () => void experimental_copyToClipboard({ text: detailUrl }),
    },
    ...(item.kind === "skill" && item.setupUrl
      ? [
          {
            label: "Copy setup URL",
            icon: "Copy" as const,
            onSelect: () => void experimental_copyToClipboard({ text: item.setupUrl ?? "" }),
          },
        ]
      : []),
    {
      label: "Copy title",
      icon: "Copy",
      onSelect: () => void experimental_copyToClipboard({ text: item.title }),
    },
  ];

  return (
    <ResourceContextMenu
      label={item.title}
      items={menuItems}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target, "button")}
    >
      <article className="sd-marketplace-card">
        <p className="sd-marketplace-meta">
          {item.kind === "skill" ? "Skill" : item.kind === "workflow" ? "Workflow" : "Connector"} ·{" "}
          {item.category}
        </p>
        <h2>
          <UrlLink href={detailUrl}>{item.title}</UrlLink>
        </h2>
        {item.summary && <p>{item.summary}</p>}
        <p className="sd-marketplace-meta">{item.publisher}</p>
        {item.kind !== "skill" && <p>{item.requirements}</p>}
        {item.kind === "connector" && (
          <p className="sd-marketplace-meta">
            {item.availability}
            {plugin ? ` · ${plugin.enabled ? "Installed" : "Disabled"}` : ""}
          </p>
        )}
        <div className="sd-marketplace-actions">
          {item.kind === "skill" ? (
            <>
              <button
                className="sd-button sd-primary"
                type="button"
                onClick={() => review(item.slug, item.sha256)}
              >
                {reviewedId ? "Install package" : "Install"}
              </button>
              {item.setupUrl ? (
                <UrlLink className="sd-button" href={item.setupUrl}>
                  Full plugin docs
                </UrlLink>
              ) : null}
            </>
          ) : item.kind === "workflow" ? (
            <UrlLink className="sd-button sd-primary" href={workflowImportPath(item)}>
              {item.stateMachineTemplate ? "Configure workflow" : "Review workflow"}
            </UrlLink>
          ) : configure ? (
            <UrlLink className="sd-button sd-primary" href={`/settings/plugins/${item.pluginId}`}>
              Configure
            </UrlLink>
          ) : (
            <UrlLink className="sd-button" href={detailUrl}>
              View connector
            </UrlLink>
          )}
        </div>
      </article>
    </ResourceContextMenu>
  );
}

export function MarketplacePage({
  initialQuery = "",
  review,
  openCurated,
}: {
  initialQuery?: string;
  review(slug: string, digest: string): void;
  openCurated(): void;
}) {
  const rpc = useRpc<typeof marketplaceRpc>();
  const sdk = useSdk();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [catalogReload, setCatalogReload] = useState(0);

  const [pluginLoad, dispatchPlugin] = useReducer(
    pluginLoadTransition,
    undefined,
    initialPluginLoad,
  );

  const [pluginReload, setPluginReload] = useState(0);
  const [visible, setVisible] = useState(36);

  const [filters, setFilters] = useState<MarketplaceFilters>({
    query: initialQuery,
    kind: "skill",
    category: "",
    publisher: "",
  });

  useEffect(() => {
    let active = true;
    setLoad({ kind: "loading" });

    const timeout = setTimeout(() => {
      if (active) {
        active = false;
        setLoad({ kind: "error" });
      }
    }, 15000);

    void rpc
      .call("marketplaceGet", {})
      .then(
        (value) => {
          if (active) setLoad({ kind: "ready", value });
        },
        () => {
          if (active) setLoad({ kind: "error" });
        },
      )
      .finally(() => clearTimeout(timeout));

    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [rpc, catalogReload]);

  useEffect(() => {
    if (filters.kind && filters.kind !== "connector") {
      dispatchPlugin({ type: "skip" });

      return;
    }

    const request = new AbortController();
    dispatchPlugin({ type: "start" });

    void sdk.plugins.list({ signal: request.signal }).then(
      (value) => {
        if (!request.signal.aborted) {
          dispatchPlugin({ type: "succeeded", plugins: value.plugins });
        }
      },
      () => {
        if (!request.signal.aborted) dispatchPlugin({ type: "failed" });
      },
    );

    return () => request.abort();
  }, [sdk, pluginReload, filters.kind]);

  const plugins = pluginLoad.kind === "ready" ? pluginLoad.plugins : [];
  const items = load.kind === "ready" ? load.value.catalog.items : [];
  const matches = useMemo(() => filterMarketplace(items, filters), [items, filters]);
  const publishers = [...new Set(items.map((item) => item.publisher))].sort();

  function filter(key: keyof MarketplaceFilters, value: string) {
    setFilters((current) => ({ ...current, [key]: value }));
    setVisible(36);
  }

  return (
    <section className="sd-full sd-marketplace" aria-label="Marketplace">
      <header className="sd-marketplace-heading">
        <h2 data-sd-heading tabIndex={-1}>
          Marketplace
        </h2>
        <div className="sd-actions">
          <UrlLink className="sd-button" href={`${marketplaceOrigin}/explore?type=skill`}>
            Open web marketplace
          </UrlLink>
          <button className="sd-button" type="button" onClick={openCurated}>
            Curated skills
          </button>
        </div>
      </header>
      <div className="sd-marketplace-filters">
        <label className="sd-marketplace-search">
          Search
          <input
            type="search"
            maxLength={80}
            value={filters.query}
            onChange={(event) => filter("query", event.target.value)}
            placeholder={filters.kind === "skill" ? "Find a skill" : "Search marketplace"}
          />
        </label>
        <label>
          Type
          <select value={filters.kind} onChange={(event) => filter("kind", event.target.value)}>
            <option value="">All types</option>
            <option value="skill">Skills</option>
            <option value="workflow">Workflows</option>
            <option value="connector">Connectors</option>
          </select>
        </label>
        <label>
          Category
          <select
            value={filters.category}
            onChange={(event) => filter("category", event.target.value)}
          >
            <option value="">All categories</option>
            {marketplaceCategories.map((category) => (
              <option key={category}>{category}</option>
            ))}
          </select>
        </label>
        <label>
          Publisher
          <select
            value={filters.publisher}
            onChange={(event) => filter("publisher", event.target.value)}
          >
            <option value="">All publishers</option>
            {publishers.map((publisher) => (
              <option key={publisher}>{publisher}</option>
            ))}
          </select>
        </label>
      </div>
      {load.kind === "loading" ? (
        <p role="status">Loading marketplace…</p>
      ) : load.kind === "error" ? (
        <div role="alert">
          <p>The marketplace could not load.</p>
          <button
            className="sd-button"
            type="button"
            onClick={() => setCatalogReload((value) => value + 1)}
          >
            Retry
          </button>
        </div>
      ) : (
        <>
          <p className="sd-marketplace-meta" role="status">
            {matches.length} {matches.length === 1 ? "result" : "results"}
          </p>
          {pluginLoad.kind === "error" && (!filters.kind || filters.kind === "connector") && (
            <p className="sd-marketplace-meta">
              Installed connector status is unavailable.{" "}
              <button
                className="sd-button"
                type="button"
                onClick={() => setPluginReload((value) => value + 1)}
              >
                Retry
              </button>
            </p>
          )}
          {matches.length === 0 ? (
            <p>No matching items.</p>
          ) : (
            <div className="sd-marketplace-grid">
              {matches.slice(0, visible).map((item) => (
                <Item
                  key={item.detailPath}
                  item={item}
                  reviewedId={load.value.reviewedSkills[item.slug]}
                  plugin={
                    item.kind === "connector"
                      ? plugins.find((plugin) => plugin.id === item.pluginId)
                      : undefined
                  }
                  review={review}
                />
              ))}
            </div>
          )}
          {visible < matches.length && (
            <button
              type="button"
              className="sd-button"
              onClick={() => setVisible((current) => current + 36)}
            >
              Show more
            </button>
          )}
        </>
      )}
    </section>
  );
}
