import { useRef, type ReactNode } from "react";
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
import {
  usePluginList,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import {
  useCancelPluginInstallJob,
  useCatalogEntryInstallJob,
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
    pageSize: RESOURCE_GRID_PAGE_SIZE,
    resetKey,
  });

  return (
    <>
      <PluginCardGrid>
        {list.items.map((entry) => (
          <PluginCatalogCard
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

function PluginCatalogEnabledSwitch({
  plugin,
  displayName,
}: {
  plugin: PluginListItem;
  displayName: string;
}) {
  const { toggle, enabled } = usePluginEnabledMutation(plugin);

  return (
    <Switch
      checked={enabled}
      onCheckedChange={(next) => toggle.mutate(next)}
      aria-label={`${enabled ? "Disable" : "Enable"} ${displayName}`}
    />
  );
}

function CatalogPluginCardFrame({
  entry,
  cardRef,
  contextMenuItems,
  footerAction,
  onOpenPlugin,
}: {
  entry: PluginCatalogSearchEntry;
  cardRef: { current: HTMLDivElement | null };
  contextMenuItems: readonly ResourceOverflowMenuItem[];
  footerAction: ReactNode;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  return (
    <div ref={cardRef}>
      <PluginCard
        leading={<CatalogEntryIconChip entry={entry} compact />}
        title={entry.displayName}
        description={entry.description || undefined}
        byline={<PluginCardAuthor entry={entry} />}
        contextMenuLabel={entry.displayName}
        contextMenuItems={contextMenuItems}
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
  plugin,
  entry,
  cardRef,
  count,
  onOpenPlugin,
  onUninstall,
  onOpenDetailFromMenu,
}: {
  plugin: PluginListItem;
  entry: PluginCatalogSearchEntry;
  cardRef: { current: HTMLDivElement | null };
  count: ReturnType<typeof pluginInstallCountPresentation>;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
  onOpenDetailFromMenu: () => void;
}) {
  const { toggle, enabled } = usePluginEnabledMutation(plugin);
  const included = entry.source.startsWith("builtin:");

  const items: ResourceOverflowMenuItem[] = [
    {
      label: "Open details",
      icon: "Info",
      onSelect: onOpenDetailFromMenu,
    },
    {
      label: enabled ? "Disable" : "Enable",
      icon: "Power",
      onSelect: () => toggle.mutate(!enabled),
    },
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
    <CatalogPluginCardFrame
      entry={entry}
      cardRef={cardRef}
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
          <PluginCatalogEnabledSwitch
            plugin={plugin}
            displayName={entry.displayName}
          />
        </span>
      }
    />
  );
}

export function PluginCatalogCard({
  entry,
  onInstall,
  onUninstall,
  onOpenPlugin,
}: {
  entry: PluginCatalogSearchEntry;
  onInstall: (initial: AddPluginInitial) => void;
  onUninstall?: (entry: PluginCatalogSearchEntry) => void;
  onOpenPlugin: (pluginId: string, trigger: HTMLButtonElement) => void;
}) {
  const cardRef = useRef<HTMLDivElement>(null);
  const count = pluginInstallCountPresentation(entry);
  const installBlocker = catalogEntryInstallBlocker(entry);
  const installJob = useCatalogEntryInstallJob(entry);
  const { mutate: cancelInstall } = useCancelPluginInstallJob();

  const installedPlugin = usePluginList({
    enabled: entry.installed,
    full: true,
  }).data?.plugins.find((plugin) => plugin.id === entry.pluginId);

  const openDetailFromMenu = () => {
    const button = cardRef.current?.querySelector("button");

    if (button instanceof HTMLButtonElement) {
      onOpenPlugin(catalogEntryDetailKey(entry), button);
    }
  };

  if (entry.installed && installedPlugin !== undefined) {
    return (
      <InstalledCatalogPluginCard
        plugin={installedPlugin}
        entry={entry}
        cardRef={cardRef}
        count={count}
        onOpenPlugin={onOpenPlugin}
        onUninstall={onUninstall}
        onOpenDetailFromMenu={openDetailFromMenu}
      />
    );
  }

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: "Open details",
      icon: "Info",
      onSelect: openDetailFromMenu,
    },
    ...(entry.installed
      ? !entry.source.startsWith("builtin:") && onUninstall !== undefined
        ? [
            {
              label: "Uninstall",
              icon: "Trash2" as const,
              tone: "destructive" as const,
              onSelect: () => onUninstall(entry),
            },
          ]
        : []
      : installJob !== null
        ? [
            {
              label: "Cancel install",
              icon: "X" as const,
              disabled: installJob.state === "cancelling",
              onSelect: () => cancelInstall(installJob.id),
            },
          ]
        : [
            {
              label: "Install",
              icon: "Download" as const,
              disabled: installBlocker !== null,
              disabledReason: installBlocker ?? undefined,
              onSelect: () => onInstall(entry),
            },
          ]),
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
    <CatalogPluginCardFrame
      entry={entry}
      cardRef={cardRef}
      contextMenuItems={contextMenuItems}
      onOpenPlugin={onOpenPlugin}
      footerAction={
        entry.installed ? (
          <PluginCatalogInstallControl
            displayName={entry.displayName}
            installed
            subtle
            included={entry.source.startsWith("builtin:")}
            count={count}
            onUninstall={
              onUninstall === undefined ? undefined : () => onUninstall(entry)
            }
          />
        ) : (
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
        )
      }
    />
  );
}
