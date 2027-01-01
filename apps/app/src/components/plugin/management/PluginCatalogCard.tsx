import { LazyPluginDetailPaneView } from "@/views/ToolsViewSplits";
import { memo, useMemo, useRef, type ReactNode } from "react";
import {
  RESOURCE_GRID_PAGE_SIZE,
  ResourceInfiniteScrollSentinel,
  useResourceInfiniteItems,
} from "@omnyo/shared-ui/resource-pagination";
import type { ResourceOverflowMenuItem } from "@omnyo/shared-ui/resource-list";
import { Switch } from "@omnyo/shared-ui/switch";
import { usePluginEnabledMutation } from "@/components/plugin/usePluginEnabledMutation";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { PluginCatalogInstallControl } from "./PluginCatalogInstallControl";
import type { PluginCatalogSearchEntry } from "@/hooks/queries/plugin-catalog-queries";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import {
  useCancelPluginInstallJob,
  usePluginInstallJobs,
  catalogEntryInstallJob,
  type ActivePluginInstallJob,
} from "@/hooks/queries/plugin-install-job-queries";
import type { AddPluginInitial } from "./AddPluginDialog";
import { PluginCard, PluginCardGrid, PluginCardAuthor } from "./PluginCard";
import {
  catalogEntryDetailKey,
  catalogEntryInstallBlocker,
} from "./installed-plugin-catalog";
import {
  CatalogEntryIconChip,
  pluginInstallCountPresentation,
} from "./plugin-ui";

interface CardData {
  installedEnabled: boolean | undefined;
  installJob: ActivePluginInstallJob | null;
  cancelInstall: (jobId: string) => void;
}

export function useCatalogCardData(hasInstalled: boolean) {
  const { data: list } = usePluginList({ enabled: hasInstalled, full: true });
  const { data: jobs } = usePluginInstallJobs();
  const { mutate: cancelInstall } = useCancelPluginInstallJob();

  return useMemo(() => {
    const enabledById = new Map(
      list?.plugins.map((plugin) => [plugin.id, plugin.enabled]),
    );

    return (entry: PluginCatalogSearchEntry): CardData => ({
      installedEnabled: entry.installed
        ? enabledById.get(entry.pluginId)
        : undefined,
      installJob: catalogEntryInstallJob(jobs, entry),
      cancelInstall,
    });
  }, [list, jobs, cancelInstall]);
}

export function PluginCatalogGrid({
  entries,
  resetKey,
  onInstall,
  onUninstall,
  onOpenPlugin,
}: {
  entries: readonly PluginCatalogSearchEntry[];
  resetKey: string;
  onInstall: (initial: AddPluginInitial) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  const list = useResourceInfiniteItems(entries, {
    historyId: "catalog",
    pageSize: RESOURCE_GRID_PAGE_SIZE,
    resetKey,
  });

  const cardData = useCatalogCardData(
    list.items.some((entry) => entry.installed),
  );

  return (
    <>
      <PluginCardGrid>
        {list.items.map((entry) => (
          <PluginCatalogCard
            {...cardData(entry)}
            key={`${entry.marketplace}/${entry.entryId}`}
            entry={entry}
            onInstall={onInstall}
            onUninstall={onUninstall}
            onOpenPlugin={onOpenPlugin}
          />
        ))}
      </PluginCardGrid>
      <ResourceInfiniteScrollSentinel
        itemCount={list.items.length}
        hasMore={list.hasMore}
        onLoadMore={list.loadMore}
      />
    </>
  );
}

function CatalogPluginCardFrame({
  entry,
  contextMenuItems,
  footerAction,
  onOpenPlugin,
}: {
  entry: PluginCatalogSearchEntry;
  contextMenuItems: readonly ResourceOverflowMenuItem[];
  footerAction: ReactNode;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);

  const openDetailFromMenu = () => {
    const button = cardRef.current?.querySelector("button");

    if (button instanceof HTMLButtonElement) {
      onOpenPlugin(catalogEntryDetailKey(entry), button);
    }
  };

  const items: ResourceOverflowMenuItem[] = [
    { label: "Open details", icon: "Info", onSelect: openDetailFromMenu },
    ...contextMenuItems,
    { kind: "separator" },
    {
      label: "Copy plugin ID",
      icon: "Copy",
      onSelect: () =>
        void copyToClipboardWithToast(entry.pluginId, {
          successMessage: "Copied plugin ID",
        }),
    },
    {
      label: "Copy source",
      icon: "Link2",
      onSelect: () =>
        void copyToClipboardWithToast(entry.source, {
          successMessage: "Copied source",
        }),
    },
  ];

  return (
    <div
      ref={cardRef}
      data-reading-row={catalogEntryDetailKey(entry)}
      onFocus={LazyPluginDetailPaneView.intentProps.onFocus}
      onPointerDown={LazyPluginDetailPaneView.intentProps.onPointerDown}
    >
      <PluginCard
        leading={<CatalogEntryIconChip entry={entry} compact />}
        title={entry.displayName}
        description={entry.description || undefined}
        byline={<PluginCardAuthor entry={entry} />}
        contextMenuLabel={entry.displayName}
        contextMenuItems={items}
        footerAction={footerAction}
        openLabel={`Open ${entry.displayName} details`}
        onOpen={(trigger) =>
          onOpenPlugin(catalogEntryDetailKey(entry), trigger)
        }
      />
    </div>
  );
}

function InstalledCatalogPluginCard({
  installedEnabled,
  entry,
  count,
  onOpenPlugin,
  onUninstall,
}: {
  installedEnabled: boolean | undefined;
  entry: PluginCatalogSearchEntry;
  count: ReturnType<typeof pluginInstallCountPresentation>;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
}) {
  const { toggle, enabled } = usePluginEnabledMutation({
    id: entry.pluginId,
    enabled: installedEnabled,
  });

  const included = entry.source.startsWith("builtin:");

  const items: ResourceOverflowMenuItem[] = [
    ...(enabled === undefined
      ? []
      : [
          {
            label: enabled ? "Disable" : "Enable",
            icon: "Power" as const,
            onSelect: () => toggle.mutate(!enabled),
          },
        ]),
    ...(!included && onUninstall !== undefined
      ? [
          {
            label: "Uninstall",
            icon: "Trash2" as const,
            tone: "destructive" as const,
            onSelect: () => onUninstall(entry),
          },
        ]
      : []),
  ];

  return (
    <CatalogPluginCardFrame
      entry={entry}
      contextMenuItems={items}
      onOpenPlugin={onOpenPlugin}
      footerAction={
        <span className="flex items-center gap-2">
          <PluginCatalogInstallControl
            displayName={entry.displayName}
            installed
            subtle
            included={included}
            count={count}
            onUninstall={
              onUninstall === undefined ? undefined : () => onUninstall(entry)
            }
          />
          {enabled === undefined ? null : (
            <Switch
              checked={enabled}
              onCheckedChange={(next) => toggle.mutate(next)}
              aria-label={`${enabled ? "Disable" : "Enable"} ${entry.displayName}`}
            />
          )}
        </span>
      }
    />
  );
}

export const PluginCatalogCard = memo(function PluginCatalogCard({
  installedEnabled,
  installJob,
  cancelInstall,
  entry,
  onInstall,
  onUninstall,
  onOpenPlugin,
}: CardData & {
  entry: PluginCatalogSearchEntry;
  onInstall: (initial: AddPluginInitial) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  const count = pluginInstallCountPresentation(entry);

  if (entry.installed) {
    return (
      <InstalledCatalogPluginCard
        installedEnabled={installedEnabled}
        entry={entry}
        count={count}
        onOpenPlugin={onOpenPlugin}
        onUninstall={onUninstall}
      />
    );
  }

  const installBlocker = catalogEntryInstallBlocker(entry);

  const installAction: ResourceOverflowMenuItem =
    installJob !== null
      ? {
          label: "Cancel install",
          icon: "X",
          disabled: installJob.state === "cancelling",
          onSelect: () => cancelInstall(installJob.id),
        }
      : {
          label: "Install",
          icon: "Download",
          disabled: installBlocker !== null,
          disabledReason: installBlocker ?? undefined,
          onSelect: () => onInstall(entry),
        };

  return (
    <CatalogPluginCardFrame
      entry={entry}
      contextMenuItems={[installAction]}
      onOpenPlugin={onOpenPlugin}
      footerAction={
        <PluginCatalogInstallControl
          displayName={entry.displayName}
          installed={false}
          subtle
          disabled={installBlocker !== null}
          unavailableReason={installBlocker}
          count={count}
          onInstall={() => onInstall(entry)}
          installJob={installJob}
          onCancelInstall={cancelInstall}
        />
      }
    />
  );
});
