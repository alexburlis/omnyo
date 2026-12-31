import {
  OmnyoAuthorByline,
  PluginAuthorByline,
  PluginCardAuthorAvatar,
} from "@/components/plugin/management/PluginCard";
import { PluginOfficialBadge } from "@/components/plugin/management/PluginOfficialBadge";
import {
  useCallback,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Button } from "@omnyo/shared-ui/button";
import { useQueryClient } from "@tanstack/react-query";
import {
  clearPluginCrashes,
  confirmedPluginCrashScope,
  subscribePluginCrashScope,
  pluginCrashHistory,
} from "@/lib/plugin-crash-log";
import {
  ResourceActionButton,
  ResourceActivitySection,
  ResourceDefinitionSection,
  ResourceDetailPage,
  ResourceDetailReleaseSection,
  ResourceDetailStack,
  ResourceListState,
  type ResourceOverflowMenuItem,
} from "@omnyo/shared-ui/resource-list";
import { Switch } from "@omnyo/shared-ui/switch";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { formatHomePathForDisplay } from "@omnyo/shared-ui/lib/utils";
import { Icon } from "@omnyo/shared-ui/icon";
import { useNavigate } from "react-router-dom";
import { getPluginConfigurationRoutePath } from "@/lib/route-paths";
import {
  PluginDetailReleaseControl,
  PluginDetailReleaseStatus,
  pluginHasUpdateSurfaces,
} from "@/components/plugin/management/PluginUpdatesCard";
import {
  CatalogEntryIconChip,
  formatAbsoluteDate,
  PluginLogo,
} from "@/components/plugin/management/plugin-ui";
import {
  PluginDetailAuthorItem,
  PluginDetailMetadata,
  PluginDetailMetadataItem,
  PluginMarketplaceByline,
  PluginMarketplaceDetailMetadata,
  PluginMarketplaceListingSections,
  PluginMarketplaceOverview,
  PluginMoreFromAuthorSection,
  PluginOverviewLead,
  PluginRepositoryLink,
} from "@/components/plugin/management/PluginMarketplaceListing";
import { pluginRuntimeStatusPresentation } from "@/components/plugin/management/plugin-status";
import { PluginCatalogInstallControl } from "@/components/plugin/management/PluginCatalogInstallControl";
import {
  useCancelPluginInstallJob,
  useCatalogEntryInstallJob,
} from "@/hooks/queries/plugin-install-job-queries";
import {
  catalogEntryDetailKey,
  catalogEntryInstallBlocker,
  pluginIsOfficial,
} from "@/components/plugin/management/installed-plugin-catalog";
import {
  PluginHealthBanner,
  PluginIncludes,
  PluginSchedules,
  PluginServices,
} from "@/components/tools/PluginCapabilities";
import {
  PluginBannerBar,
  PluginBannerOpenButton,
} from "@/components/tools/plugin-detail-banner";
import {
  usePluginSource,
  usePluginUpdateCheck,
  type PluginCatalogSearchEntry,
} from "@/hooks/queries/plugin-catalog-queries";
import type { PluginListItem } from "@/hooks/queries/plugin-settings-queries";
import {
  getPluginFrontendDiagnostics,
  subscribePluginFrontendDiagnostics,
  type PluginFrontendDiagnostic,
} from "@/lib/plugin-frontend";
import { usePluginSlots } from "@/lib/plugin-slots";
import {
  pluginIsLocalSource,
  pluginRemovalLabel,
} from "@/components/plugin/management/plugin-removal";
import { useClipboardCopy } from "@/lib/clipboard";

function PluginCrashHistory({ pluginId }: { pluginId: string }) {
  // INVARIANT: Observe the existing identity without fetching anything for diagnostics.
  const client = useQueryClient();

  const subscribe = useCallback(
    (notify: () => void) => subscribePluginCrashScope(client, notify),
    [client],
  );

  const scope = useSyncExternalStore(
    subscribe,
    () => confirmedPluginCrashScope(client),
    () => null,
  );

  if (!scope) return null;

  return (
    <ScopedPluginCrashes
      key={JSON.stringify([scope, pluginId])}
      scope={scope}
      pluginId={pluginId}
    />
  );
}

function ScopedPluginCrashes({
  scope,
  pluginId,
}: {
  scope: string;
  pluginId: string;
}) {
  const [history] = useState(() => pluginCrashHistory(scope, pluginId));

  const crashes = useSyncExternalStore(
    history.subscribe,
    history.getSnapshot,
    history.getSnapshot,
  );

  const { copied, copy } = useClipboardCopy({
    text: JSON.stringify(crashes, null, 2),
    errorMessage: "Failed to copy crash details.",
  });

  if (!crashes.length) return null;

  return (
    <ResourceActivitySection label="Recent UI crashes">
      <p className="text-xs text-muted-foreground">
        Last 7 days on this device. Messages and stack traces are excluded.
      </p>
      <ul className="space-y-2 text-xs">
        {crashes.map((entry, index) => (
          <li key={entry.at + "-" + index} className="space-y-0.5">
            <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
              <span>
                {entry.area} · {entry.kind}
              </span>
              <time
                className="text-muted-foreground"
                dateTime={new Date(entry.at).toISOString()}
              >
                {new Date(entry.at).toLocaleString()}
              </time>
            </div>
            {entry.errorId ? (
              <p className="break-all font-mono text-2xs text-muted-foreground">
                Error ID {entry.errorId}
              </p>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-coarse:min-h-11"
          onClick={() => void copy()}
        >
          {copied ? "Copied" : "Copy crash details"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="pointer-coarse:min-h-11"
          onClick={() => clearPluginCrashes(scope, pluginId)}
        >
          Clear crash history
        </Button>
      </div>
    </ResourceActivitySection>
  );
}

function PluginLocalSource({
  path,
  openDisabled,
  onOpen,
}: {
  path: string;
  openDisabled: boolean;
  onOpen: () => void;
}) {
  const { copied, copy } = useClipboardCopy({
    text: path,
    errorMessage: "Failed to copy path.",
  });

  return (
    <div className="flex min-w-0 items-center gap-3">
      <Icon
        name="Folder"
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <Tooltip>
          <TooltipTrigger asChild>
            <span
              tabIndex={0}
              className="block truncate rounded-sm font-mono text-xs text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              {formatHomePathForDisplay(path)}
            </span>
          </TooltipTrigger>
          <TooltipContent className="max-w-sm break-all">{path}</TooltipContent>
        </Tooltip>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <ResourceActionButton
          label="Open source"
          icon="ExternalLink"
          disabled={openDisabled}
          disabledReason={openDisabled ? "No editor configured" : undefined}
          onClick={onOpen}
        />
        <ResourceActionButton
          label={`Copy plugin path: ${path}`}
          tooltipLabel={copied ? "Copied" : "Copy path"}
          icon={copied ? "Check" : "Copy"}
          onClick={() => void copy()}
        />
      </div>
    </div>
  );
}

function PluginSourceSection({
  repositoryUrl,
  local,
}: {
  repositoryUrl: string | null;
  local: ReactNode;
}) {
  if (repositoryUrl === null && local === null) return null;

  return (
    <ResourceDefinitionSection label="Source">
      <div className="min-w-0 space-y-2">
        {repositoryUrl === null ? null : (
          <PluginRepositoryLink url={repositoryUrl} />
        )}
        {local}
      </div>
    </ResourceDefinitionSection>
  );
}

export function CatalogPluginDetail({
  entry,
  onInstall,
  catalogEntries,
  onOpenPlugin,
}: {
  entry: PluginCatalogSearchEntry;
  onInstall: (entry: PluginCatalogSearchEntry) => void;
  catalogEntries: readonly PluginCatalogSearchEntry[];
  onOpenPlugin: (pluginId: string) => void;
}) {
  const installBlocker = catalogEntryInstallBlocker(entry);
  const installJob = useCatalogEntryInstallJob(entry);
  const { mutate: cancelInstall } = useCancelPluginInstallJob();

  return (
    <ResourceDetailPage
      maxWidthClassName="max-w-5xl"
      leading={<CatalogEntryIconChip entry={entry} compact />}
      leadingClassName="size-6"
      title={entry.displayName}
      metadataLeading={<PluginCardAuthorAvatar entry={entry} />}
      metadata={<PluginMarketplaceByline entry={entry} />}
      actions={
        <PluginCatalogInstallControl
          displayName={entry.displayName}
          installed={false}
          showLabel
          disabled={installBlocker !== null}
          unavailableReason={installBlocker}
          onInstall={() => onInstall(entry)}
          installJob={installJob}
          onCancelInstall={cancelInstall}
        />
      }
    >
      <ResourceDetailStack>
        <PluginMarketplaceListingSections entry={entry} />
        <PluginMoreFromAuthorSection
          entry={entry}
          catalogEntries={catalogEntries}
          onOpenPlugin={onOpenPlugin}
        />
      </ResourceDetailStack>
    </ResourceDetailPage>
  );
}

export function CatalogPluginDetailBanner({
  entry,
  onOpenPlugin,
}: {
  entry: PluginCatalogSearchEntry;
  onOpenPlugin: (pluginId: string) => void;
}) {
  if (entry.incompatibleReason !== null) {
    return (
      <PluginBannerBar
        tone="warning"
        icon="AlertTriangle"
        title="Update Omnyo to install this plugin"
        detail={entry.incompatibleReason}
      />
    );
  }

  if (entry.conflictingInstallSource === null) return null;

  return (
    <PluginBannerBar
      tone="warning"
      icon="AlertTriangle"
      title="Another plugin uses this ID"
      detail={`remove the installed “${entry.pluginId}” to install this one.`}
      action={
        <PluginBannerOpenButton
          label="View installed plugin"
          onClick={() => onOpenPlugin(entry.pluginId)}
        />
      }
    />
  );
}

function pluginHealthBannerState(
  plugin: PluginListItem,
  frontendDiagnostic: PluginFrontendDiagnostic | undefined,
): { plugin: PluginListItem } | null {
  if (!plugin.enabled) return null;

  if (pluginRuntimeStatusPresentation(plugin) !== null) return { plugin };

  if (pluginFrontendDiagnosticRequiresFailureBanner(frontendDiagnostic)) {
    return {
      plugin: {
        ...plugin,
        status: "error",
        statusDetail: null,
      },
    };
  }

  return null;
}

export function pluginFrontendDiagnosticRequiresFailureBanner(
  diagnostic: PluginFrontendDiagnostic | undefined,
): boolean {
  return diagnostic?.status === "failed";
}

export function PluginDetailBanners({
  plugin,
  configurationPath,
  catalogEntries,
  onOpenPlugin,
}: {
  plugin: PluginListItem;
  configurationPath?: string;
  catalogEntries: readonly PluginCatalogSearchEntry[];
  onOpenPlugin: (pluginId: string) => void;
}) {
  const frontendDiagnostics = useSyncExternalStore(
    subscribePluginFrontendDiagnostics,
    getPluginFrontendDiagnostics,
    getPluginFrontendDiagnostics,
  );

  const frontendDiagnostic = frontendDiagnostics.get(plugin.id);
  const banner = pluginHealthBannerState(plugin, frontendDiagnostic);

  const publishedListing = catalogEntries.find(
    (entry) =>
      entry.pluginId === plugin.id && entry.conflictingInstallSource !== null,
  );

  return (
    <>
      {banner === null ? null : (
        <PluginHealthBanner
          plugin={banner.plugin}
          configurationPath={configurationPath}
          runtimeStatus={pluginRuntimeStatusPresentation(banner.plugin)}
        />
      )}
      {publishedListing === undefined ? null : (
        <PluginBannerBar
          tone="muted"
          icon="Info"
          title={`Also published in ${publishedListing.marketplaceDisplayName}`}
          action={
            <PluginBannerOpenButton
              label="View listing"
              onClick={() =>
                onOpenPlugin(catalogEntryDetailKey(publishedListing))
              }
            />
          }
        />
      )}
    </>
  );
}

export function PluginDetail({
  isLoading,
  plugin,
  pending,
  openSourceDisabled,
  onToggle,
  onEdit,
  onOpenSource,
  onDelete,
  catalogEntry,
  catalogEntries,
  onOpenPlugin,
  onConfigure,
  configurationPath,
}: {
  isLoading: boolean;
  plugin: PluginListItem | null;
  pending: boolean;
  openSourceDisabled: boolean;
  onToggle: (plugin: PluginListItem) => void;
  onEdit: (plugin: PluginListItem) => void;
  onOpenSource: (plugin: PluginListItem) => void;
  onDelete: (plugin: PluginListItem) => void;
  catalogEntry?: PluginCatalogSearchEntry;
  catalogEntries: readonly PluginCatalogSearchEntry[];
  onOpenPlugin: (pluginId: string) => void;
  onConfigure?: () => void;
  configurationPath?: string;
}) {
  const navigate = useNavigate();
  const { settingsSections } = usePluginSlots();

  const sourceQuery = usePluginSource(plugin?.id ?? "", {
    enabled: plugin !== null && !plugin.source.startsWith("builtin:"),
  });

  usePluginUpdateCheck(plugin?.id ?? null, {
    enabled: plugin !== null && pluginHasUpdateSurfaces(plugin),
  });

  if (isLoading) {
    return (
      <ResourceListState
        state="loading"
        message="Loading plugins"
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  }

  if (plugin === null) {
    return (
      <ResourceListState
        state="empty"
        message="Plugin not found."
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  }

  const hasUpdateManagement = pluginHasUpdateSurfaces(plugin);
  const canEditSource = pluginIsLocalSource(plugin);
  const updatesWithOmnyo = plugin.source.startsWith("builtin:");
  const installedAt = sourceQuery.data?.installedAt ?? null;

  const installedValue = updatesWithOmnyo
    ? "Updates with Omnyo"
    : installedAt !== null
      ? formatAbsoluteDate(installedAt)
      : sourceQuery.isPending
        ? "Loading…"
        : "Install date unavailable";

  const hasReleaseControl =
    hasUpdateManagement && plugin.updateState.availableVersion !== null;

  const hasReleaseUpdate =
    hasUpdateManagement &&
    (plugin.updateState.availableVersion !== null ||
      plugin.updateState.blockedVersion !== null ||
      plugin.updateState.lastFailure !== null);

  const hasConfiguration =
    plugin.hasSettings ||
    settingsSections.some((section) => section.pluginId === plugin.id);

  const pluginName = plugin.name ?? plugin.id;

  const overflowItems: ResourceOverflowMenuItem[] = [
    ...(canEditSource
      ? [
          {
            label: "Edit",
            icon: "Edit" as const,
            disabled: pending,
            onSelect: () => onEdit(plugin),
          },
        ]
      : []),
    {
      label: pluginRemovalLabel(plugin),
      icon: "Trash2" as const,
      tone: "destructive" as const,
      disabled: pending || !plugin.removable,
      disabledReason: plugin.removable
        ? undefined
        : "Included with Omnyo; disable this plugin instead.",
      onSelect: () => onDelete(plugin),
    },
  ];

  const official = pluginIsOfficial(plugin, catalogEntry);
  const author = plugin.author ?? catalogEntry?.author ?? null;

  const bylineEntry =
    catalogEntry === undefined
      ? undefined
      : { ...catalogEntry, author, official };

  const repositoryUrl =
    catalogEntry?.repositoryUrl ?? plugin.repositoryUrl ?? null;

  return (
    <ResourceDetailPage
      maxWidthClassName="max-w-5xl"
      leading={<PluginLogo plugin={plugin} className="size-4" />}
      title={pluginName}
      metadataLeading={
        bylineEntry === undefined ? undefined : (
          <PluginCardAuthorAvatar entry={bylineEntry} />
        )
      }
      metadata={
        bylineEntry !== undefined ? (
          <PluginMarketplaceByline entry={bylineEntry} />
        ) : author !== null ? (
          <PluginAuthorByline
            name={author.name}
            github={author.github}
            official={official}
          >
            {author.name}
          </PluginAuthorByline>
        ) : plugin.provenance === "builtin" ? (
          <OmnyoAuthorByline official={official} />
        ) : official ? (
          <PluginOfficialBadge />
        ) : undefined
      }
      actions={
        hasConfiguration ? (
          <ResourceActionButton
            label={`${pluginName} settings`}
            tooltipLabel="Settings"
            icon="Settings"
            onClick={() =>
              onConfigure
                ? onConfigure()
                : navigate(
                    getPluginConfigurationRoutePath({ pluginId: plugin.id }),
                  )
            }
          />
        ) : undefined
      }
      lifecycleControl={
        <label className="flex cursor-pointer items-center gap-2 rounded-md py-0.5 pl-2 text-xs text-muted-foreground">
          <span aria-hidden="true" className="min-w-5 text-right">
            {plugin.enabled ? "On" : "Off"}
          </span>
          <Switch
            checked={plugin.enabled}
            disabled={pending}
            aria-label={`${plugin.enabled ? "Disable" : "Enable"} ${pluginName}`}
            onCheckedChange={() => onToggle(plugin)}
          />
        </label>
      }
      actionMenu={{ label: `${pluginName} actions`, items: overflowItems }}
    >
      <ResourceDetailStack>
        {catalogEntry === undefined ? (
          <section
            className="max-w-prose"
            data-resource-detail-section="overview"
          >
            <PluginOverviewLead
              description={
                plugin.description ?? "This plugin does not describe itself."
              }
            />
          </section>
        ) : (
          <PluginMarketplaceOverview entry={catalogEntry} />
        )}
        <PluginSourceSection
          repositoryUrl={repositoryUrl}
          local={
            canEditSource ? (
              <PluginLocalSource
                path={plugin.rootDir}
                openDisabled={pending || openSourceDisabled}
                onOpen={() => onOpenSource(plugin)}
              />
            ) : null
          }
        />
        <ResourceDetailReleaseSection
          label="Details"
          actions={
            hasReleaseControl ? (
              <PluginDetailReleaseControl plugin={plugin} />
            ) : undefined
          }
        >
          <PluginDetailMetadata>
            {bylineEntry === undefined ? (
              <PluginDetailAuthorItem author={author} />
            ) : (
              <PluginMarketplaceDetailMetadata entry={bylineEntry} />
            )}
            <PluginDetailMetadataItem
              label={updatesWithOmnyo ? "Delivery" : "Installed"}
            >
              {installedValue}
            </PluginDetailMetadataItem>
            <PluginDetailMetadataItem label="Version">
              <span className="font-mono">{plugin.version}</span>
            </PluginDetailMetadataItem>
          </PluginDetailMetadata>
          {hasReleaseUpdate ? (
            <div className="space-y-1">
              <p className="text-2xs font-medium text-subtle-foreground">
                Update
              </p>
              <PluginDetailReleaseStatus plugin={plugin} />
            </div>
          ) : null}
        </ResourceDetailReleaseSection>
        <PluginIncludes plugin={plugin} configurationPath={configurationPath} />
        {plugin.services.length > 0 ? (
          <ResourceActivitySection label="Background services">
            <PluginServices plugin={plugin} />
          </ResourceActivitySection>
        ) : null}
        {plugin.schedules.length > 0 ? (
          <ResourceActivitySection label="Scheduled jobs">
            <PluginSchedules plugin={plugin} />
          </ResourceActivitySection>
        ) : null}
        <PluginCrashHistory pluginId={plugin.id} />
        {catalogEntry === undefined ? null : (
          <PluginMoreFromAuthorSection
            entry={catalogEntry}
            catalogEntries={catalogEntries}
            onOpenPlugin={onOpenPlugin}
          />
        )}
      </ResourceDetailStack>
    </ResourceDetailPage>
  );
}
