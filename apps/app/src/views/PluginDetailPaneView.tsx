import { pluginToast } from "@/components/plugin/PluginNotificationDescription";
import { Button } from "@omnyo/shared-ui/button";
import { PluginSettingsPage } from "@/components/plugin/PluginSettings";
import { useSetPluginEnabled } from "@/components/plugin/useSetPluginEnabled";
import {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import "@omnyo/shared-ui/icon-extended";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  beginPluginEnabledTransaction,
  beginPluginRemovalTransaction,
  invalidatePluginCatalogSearch,
  invalidatePluginList,
  rollbackPluginEnabledTransaction,
  rollbackPluginRemovalTransaction,
} from "@/hooks/cache-owners/plugin-cache-owner";
import { buildPluginEditThreadPrompt } from "@omnyo/shared-ui/resource-edit-prompt";
import { appToast } from "@/components/ui/app-toast";
import { OverflowFade } from "@/components/ui/overflow-fade";
import { useScrollOverflowState } from "@/components/thread/timeline/useScrollOverflowState";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { AddPluginDialog } from "@/components/plugin/management/AddPluginDialog";
import { resolvePluginDetailKey } from "@/components/plugin/management/installed-plugin-catalog";
import {
  parsePluginDetailKey,
  pluginDetailKeyFromRoute,
  pluginDetailLocation,
} from "@/components/plugin/plugin-detail-key";
import {
  ResourceListState,
  useResourceRouteLabel,
} from "@omnyo/shared-ui/resource-list";
import {
  CatalogPluginDetail,
  CatalogPluginDetailBanner,
  PluginDetail,
  PluginDetailBanners,
} from "@/components/tools/PluginDetail";
import {
  pluginIsLocalSource,
  pluginRemovalDescription,
  pluginRemovalLabel,
} from "@/components/plugin/management/plugin-removal";
import {
  usePluginCatalogSearch,
  type PluginCatalogSearchEntry,
} from "@/hooks/queries/plugin-catalog-queries";
import {
  removePlugin,
  usePluginList,
  type PluginListItem,
} from "@/hooks/queries/plugin-settings-queries";
import { useLocalOpenTargets } from "@/hooks/useLocalOpenTargets";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import {
  getAutomationsRoutePath,
  getPluginConfigurationRoutePath,
  getPluginDetailRoutePath,
  getRootComposeRoutePath,
} from "@/lib/route-paths";
import { getToolsOwnedCollectionRoutePath } from "@/components/tools/tools-navigation";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  ResourceBodyFallback,
  RESOURCE_PAGE_INLINE_INSET_CLASS,
} from "./ResourceBodyFallback";

function ResourceScrollPage({ children }: { children: ReactNode }) {
  const {
    scrollRef,
    topSentinelRef,
    bottomSentinelRef,
    aboveOverflow,
    belowOverflow,
  } = useScrollOverflowState<HTMLDivElement>({ measureOverflow: true });

  return (
    <div className="@container/tools-pane relative h-full overflow-hidden">
      <div ref={scrollRef} className="h-full overflow-y-auto">
        <div ref={topSentinelRef} aria-hidden className="h-0" />
        <div
          className={cn(
            "mx-auto box-border min-h-full w-full space-y-4 pb-4 pt-3 md:pt-4",
            RESOURCE_PAGE_INLINE_INSET_CLASS,
            "max-w-5xl",
          )}
        >
          {children}
        </div>
        <div ref={bottomSentinelRef} aria-hidden className="h-0" />
      </div>
      {aboveOverflow ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0">
          <OverflowFade placement="below" tone="background" />
        </div>
      ) : null}
      {belowOverflow ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-0">
          <OverflowFade placement="above" tone="background" />
        </div>
      ) : null}
    </div>
  );
}

function BotAccessReturn({ search }: { search: string }) {
  const navigate = useNavigate();
  const params = new URLSearchParams(search);
  const project = params.get("botProject");
  const operation = params.get("botOperation");
  const revision = params.get("botRevision");

  if (
    !project ||
    !operation ||
    !revision ||
    !/^[1-9]\d*$/u.test(revision) ||
    ![project, operation].every((value) =>
      /^[a-zA-Z0-9_:@-]{1,256}$/u.test(value),
    )
  )
    return null;

  return (
    <Button
      className="self-start max-sm:min-h-11 pointer-coarse:min-h-11"
      variant="ghost"
      onClick={() =>
        navigate(
          getAutomationsRoutePath() +
            "/access/" +
            encodeURIComponent(project) +
            "/" +
            encodeURIComponent(operation) +
            "/" +
            revision,
        )
      }
    >
      Return to bot access
    </Button>
  );
}

function PluginDetailToolView({ detailKey }: { detailKey: string }) {
  const navigate = useNavigate();
  const location = useLocation();
  const { pluginId: detailPluginId } = parsePluginDetailKey(detailKey);

  const routeOwnsDetail =
    pluginDetailKeyFromRoute(detailPluginId, location.search) === detailKey &&
    (location.pathname ===
      getPluginDetailRoutePath({ pluginId: detailPluginId }) ||
      location.pathname ===
        getPluginConfigurationRoutePath({ pluginId: detailPluginId }));

  const [locallyConfiguredDetailKey, setLocallyConfiguredDetailKey] = useState<
    string | null
  >(null);

  const configurationOpen = routeOwnsDetail
    ? new URLSearchParams(location.search).get("configure") === detailKey
    : locallyConfiguredDetailKey === detailKey;

  const setConfigurationOpen = (open: boolean) => {
    if (!routeOwnsDetail) {
      setLocallyConfiguredDetailKey(open ? detailKey : null);

      return;
    }

    const params = new URLSearchParams(location.search);

    if (open) params.set("configure", detailKey);
    else params.delete("configure");
    navigate({ pathname: location.pathname, search: params.toString() });
  };

  const configurationParams = new URLSearchParams(location.search);
  configurationParams.set("configure", detailKey);

  const configurationPath = routeOwnsDetail
    ? `${location.pathname}?${configurationParams.toString()}`
    : undefined;

  useEffect(() => {
    if (!routeOwnsDetail || location.hash !== "#configuration") return;
    const params = new URLSearchParams(location.search);
    params.set("configure", detailKey);
    navigate(
      { pathname: location.pathname, search: params.toString() },
      { replace: true },
    );
  }, [
    location.hash,
    location.pathname,
    location.search,
    navigate,
    detailKey,
    routeOwnsDetail,
  ]);
  const [deleteTarget, setDeleteTarget] = useState<PluginListItem | null>(null);

  const [installTarget, setInstallTarget] =
    useState<PluginCatalogSearchEntry | null>(null);

  const listQuery = usePluginList({ enabled: true, full: true });
  const catalogQuery = usePluginCatalogSearch("", { enabled: true });

  const plugins = useMemo(
    () => listQuery.data?.plugins ?? [],
    [listQuery.data],
  );

  const {
    canOpenPreferredDirectoryTarget,
    openPathInPreferredDirectoryTarget,
  } = useLocalOpenTargets({
    enabled: plugins.some(
      (plugin) => pluginIsLocalSource(plugin) && plugin.rootDir !== null,
    ),
  });

  const queryClient = useQueryClient();
  const setEnabled = useSetPluginEnabled();

  const pluginToggle = useMutation({
    meta: { showErrorToast: false },
    mutationFn: async (plugin: PluginListItem) => {
      const action = plugin.enabled ? "disable" : "enable";

      try {
        await setEnabled(plugin.id, !plugin.enabled);
      } catch {
        throw new Error(`Failed to ${action} plugin`);
      }
    },
    onMutate: (plugin) =>
      beginPluginEnabledTransaction({
        queryClient,
        pluginId: plugin.id,
        enabled: !plugin.enabled,
      }),
    onError: (error, _plugin, transaction) => {
      rollbackPluginEnabledTransaction({ queryClient, transaction });
      appToast.error(error instanceof Error ? error.message : String(error));
    },
    onSettled: () => invalidatePluginList({ queryClient }),
  });

  const pluginDelete = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (plugin: PluginListItem) => removePlugin(fetch, plugin.id),
    onMutate: (plugin) => {
      setDeleteTarget(null);
      navigate(getToolsOwnedCollectionRoutePath("plugins"));

      return beginPluginRemovalTransaction({
        queryClient,
        pluginId: plugin.id,
      });
    },
    onSuccess: (_data, deletedPlugin) => {
      const isLocal = pluginIsLocalSource(deletedPlugin);
      pluginToast.success(
        isLocal ? "Plugin removed from Omnyo" : "Plugin uninstalled",
        deletedPlugin,
        "catalog",
      );
      invalidatePluginCatalogSearch({ queryClient });

      return invalidatePluginList({ queryClient });
    },
    onError: (error, plugin, transaction) => {
      rollbackPluginRemovalTransaction({ queryClient, transaction });
      const isLocal = pluginIsLocalSource(plugin);
      pluginToast.error(
        isLocal ? "Plugin removal failed" : "Plugin uninstall failed",
        plugin,
        "installed",
        pluginAdminErrorMessage(error),
      );
    },
  });

  const isLoading = listQuery.isFetching && listQuery.data === undefined;

  const { plugin: selectedPlugin, entry: selectedCatalogEntry } =
    resolvePluginDetailKey(
      detailKey,
      plugins,
      catalogQuery.data?.entries ?? [],
      { allowSourceFallback: false },
    );

  useResourceRouteLabel(
    selectedPlugin?.name ??
      selectedPlugin?.id ??
      selectedCatalogEntry?.displayName ??
      null,
  );

  const handleEditPlugin = useCallback(
    (plugin: PluginListItem) => {
      navigate(getRootComposeRoutePath(), {
        state: {
          focusPrompt: true,
          initialPrompt: buildPluginEditThreadPrompt({
            name: plugin.name ?? plugin.id,
            path: plugin.rootDir,
          }),
          replaceInitialPrompt: true,
        },
      });
    },
    [navigate],
  );

  const handleOpenPluginSource = useCallback(
    (plugin: PluginListItem) => {
      if (!canOpenPreferredDirectoryTarget) return;
      void openPathInPreferredDirectoryTarget({
        path: plugin.rootDir,
        lineNumber: null,
      });
    },
    [canOpenPreferredDirectoryTarget, openPathInPreferredDirectoryTarget],
  );

  const handleOpenCatalogPlugin = useCallback(
    (nextDetailKey: string) => {
      navigate(pluginDetailLocation(nextDetailKey, location.search));
    },
    [location.search, navigate],
  );

  let detailContent: ReactNode;

  if (listQuery.isError) {
    detailContent = (
      <ResourceListState
        state="error"
        message="Couldn't load plugin."
        layout="detail"
        maxWidthClassName="max-w-5xl"
        onRetry={() => void listQuery.refetch()}
      />
    );
  } else if (isLoading) {
    detailContent = (
      <ResourceListState
        state="loading"
        message="Loading plugin"
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  } else if (selectedPlugin !== null && configurationOpen) {
    detailContent = (
      <PluginSettingsPage
        pluginId={selectedPlugin.id}
        onBackToDetails={() => setConfigurationOpen(false)}
      />
    );
  } else if (selectedPlugin !== null) {
    detailContent = (
      <PluginDetail
        isLoading={false}
        plugin={selectedPlugin}
        pending={false}
        openSourceDisabled={!canOpenPreferredDirectoryTarget}
        onToggle={(target) => pluginToggle.mutate(target)}
        onEdit={handleEditPlugin}
        onOpenSource={handleOpenPluginSource}
        onDelete={setDeleteTarget}
        onConfigure={() => setConfigurationOpen(true)}
        configurationPath={configurationPath}
        catalogEntry={selectedCatalogEntry ?? undefined}
        catalogEntries={catalogQuery.data?.entries ?? []}
        onOpenPlugin={handleOpenCatalogPlugin}
      />
    );
  } else if (selectedCatalogEntry !== null && !selectedCatalogEntry.installed) {
    detailContent = (
      <CatalogPluginDetail
        entry={selectedCatalogEntry}
        onInstall={setInstallTarget}
        catalogEntries={catalogQuery.data?.entries ?? []}
        onOpenPlugin={handleOpenCatalogPlugin}
      />
    );
  } else if (catalogQuery.isError) {
    detailContent = (
      <ResourceListState
        state="error"
        message="Couldn't load plugin."
        layout="detail"
        maxWidthClassName="max-w-5xl"
        onRetry={() => void catalogQuery.refetch()}
      />
    );
  } else if (catalogQuery.isFetching && catalogQuery.data === undefined) {
    detailContent = (
      <ResourceListState
        state="loading"
        message="Loading plugin"
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  } else if (selectedCatalogEntry?.installed) {
    detailContent = (
      <ResourceListState
        state="error"
        message="Couldn't load the installed plugin."
        layout="detail"
        maxWidthClassName="max-w-5xl"
        onRetry={() => void listQuery.refetch()}
      />
    );
  } else {
    detailContent = (
      <ResourceListState
        state="empty"
        message="Plugin not found."
        layout="detail"
        maxWidthClassName="max-w-5xl"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      {routeOwnsDetail && <BotAccessReturn search={location.search} />}
      {selectedPlugin !== null ? (
        <PluginDetailBanners
          plugin={selectedPlugin}
          configurationPath={configurationPath}
          catalogEntries={catalogQuery.data?.entries ?? []}
          onOpenPlugin={handleOpenCatalogPlugin}
        />
      ) : selectedCatalogEntry !== null && !selectedCatalogEntry.installed ? (
        <CatalogPluginDetailBanner
          entry={selectedCatalogEntry}
          onOpenPlugin={handleOpenCatalogPlugin}
        />
      ) : null}
      <div className="min-h-0 flex-1">
        <ResourceScrollPage>
          {detailContent}
          <ConfirmDeleteDialog
            open={deleteTarget !== null}
            onOpenChange={(open) => {
              if (!open) setDeleteTarget(null);
            }}
          >
            {deleteTarget ? (
              <ConfirmDeleteDialogContent
                title={
                  pluginIsLocalSource(deleteTarget)
                    ? "Remove plugin from Omnyo?"
                    : "Uninstall plugin?"
                }
                description={pluginRemovalDescription(deleteTarget)}
                confirmLabel={pluginRemovalLabel(deleteTarget)}
                pending={false}
                onConfirm={() => pluginDelete.mutate(deleteTarget)}
                onCancel={() => setDeleteTarget(null)}
              />
            ) : null}
          </ConfirmDeleteDialog>
          <AddPluginDialog
            open={installTarget !== null}
            initial={installTarget}
            onOpenChange={(open) => {
              if (!open) setInstallTarget(null);
            }}
          />
        </ResourceScrollPage>
      </div>
    </div>
  );
}

export function PluginDetailPaneView({ pluginId }: { pluginId: string }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="min-h-0 flex-1 overflow-hidden">
        <Suspense fallback={<ResourceBodyFallback />}>
          <PluginDetailToolView detailKey={pluginId} />
        </Suspense>
      </div>
    </div>
  );
}
