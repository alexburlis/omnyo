import { useState } from "react";
import {
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import type { PluginMarketplace } from "@omnyo/server-contract";
import { Badge } from "@omnyo/shared-ui/badge";
import { Button } from "@omnyo/shared-ui/button";
import { Input } from "@omnyo/shared-ui/input";
import {
  ResourceContextMenu,
  type ResourceOverflowMenuItem,
} from "@omnyo/shared-ui/resource-list";
import { SettingsSection } from "@/components/ui/settings-section";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import { appToast } from "@/components/ui/app-toast";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { pluginAdminErrorMessage } from "@/lib/plugin-admin-error";
import {
  applyAddedPluginMarketplace,
  applyRefreshedPluginMarketplaces,
  beginAddPluginMarketplaceTransaction,
  beginRefreshPluginMarketplacesTransaction,
  beginRemovePluginMarketplaceTransaction,
  invalidatePluginCatalogSearch,
  invalidatePluginMarketplaces,
  rollbackPluginMarketplacesTransaction,
} from "@/hooks/cache-owners/plugin-cache-owner";
import {
  addPluginMarketplace,
  refreshPluginMarketplaces,
  removePluginMarketplace,
  usePluginMarketplaces,
} from "@/hooks/queries/plugin-catalog-queries";

const SOURCE_PLACEHOLDER = "https://example.com/marketplace.json";

const SUBDIRECTORY_PLACEHOLDER = "Subdirectory (optional)";

const refreshKey = ["refresh-plugin-marketplace"] as const;

function formatRefreshedAt(marketplace: PluginMarketplace): string {
  if (marketplace.lastError !== null) {
    return `Last refresh failed: ${marketplace.lastError}`;
  }

  if (marketplace.lastRefreshAt === null) return "Never refreshed";

  return `Refreshed ${new Date(marketplace.lastRefreshAt).toLocaleString()}`;
}

export function MarketplacesSettingsSection() {
  const queryClient = useQueryClient();
  const [source, setSource] = useState("");
  const [subdirectory, setSubdirectory] = useState("");
  const isGitSource = source.trimStart().startsWith("git:");
  const [removing, setRemoving] = useState<PluginMarketplace | null>(null);
  const marketplacesQuery = usePluginMarketplaces({ enabled: true });
  usePageBackgroundRefresh(
    "settings-marketplaces",
    marketplacesQuery.isFetching,
  );
  const marketplaces = marketplacesQuery.data ?? [];

  const invalidate = () => invalidatePluginMarketplaces({ queryClient });

  const add = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (value: { source: string; subdirectory: string | null }) =>
      addPluginMarketplace(fetch, value),
    onMutate: (value) => {
      setSource("");
      setSubdirectory("");

      return {
        cacheTransaction: beginAddPluginMarketplaceTransaction({
          queryClient,
          source: value.source,
          subdirectory: value.subdirectory,
        }),
        source: value.source,
        subdirectory: value.subdirectory ?? "",
      };
    },
    onSuccess: (marketplace, _variables, context) => {
      applyAddedPluginMarketplace({
        queryClient,
        marketplace,
        optimisticName: context?.cacheTransaction.optimisticName,
      });
      invalidatePluginCatalogSearch({ queryClient });
      appToast.success(`Added ${marketplace.displayName}`, {
        description: `${marketplace.entryCount} plugins listed. Adding a marketplace installs nothing.`,
      });
    },
    onError: (error, _variables, context) => {
      rollbackPluginMarketplacesTransaction({
        queryClient,
        transaction: context?.cacheTransaction,
      });
      setSource((current) =>
        current === "" && context ? context.source : current,
      );
      setSubdirectory((current) =>
        current === "" && context ? context.subdirectory : current,
      );
      appToast.error("Adding the marketplace failed", {
        description: pluginAdminErrorMessage(error),
      });
    },
  });

  const refreshing = useMutationState({
    filters: { mutationKey: refreshKey, status: "pending" },
    select: (mutation) => mutation.state.variables,
  });

  const refresh = useMutation({
    mutationKey: refreshKey,
    meta: { showErrorToast: false },
    mutationFn: (name: string) => refreshPluginMarketplaces(fetch, name),
    onMutate: (name) =>
      beginRefreshPluginMarketplacesTransaction({ queryClient, name }),
    onSuccess: (results) => {
      applyRefreshedPluginMarketplaces({ queryClient, results });
      invalidatePluginCatalogSearch({ queryClient });
      const failed = results.filter((result) => !result.ok);

      if (failed.length === 0) {
        appToast.success("Marketplace refreshed");

        return;
      }

      appToast.error("Refreshing the marketplace failed", {
        description: `${failed[0]?.error ?? "Marketplace sync failed [marketplace_sync_failed]"}. The last catalog Omnyo validated is still in use.`,
      });
    },
    onError: (error, _name, transaction) => {
      rollbackPluginMarketplacesTransaction({ queryClient, transaction });
      appToast.error("Refreshing the marketplace failed", {
        description: pluginAdminErrorMessage(error),
      });
    },
  });

  const refreshOne = (name: string) => {
    if (
      queryClient.isMutating({
        mutationKey: refreshKey,
        predicate: (mutation) => mutation.state.variables === name,
      })
    )
      return;
    refresh.mutate(name);
  };

  const remove = useMutation({
    meta: { showErrorToast: false },
    mutationFn: (name: string) => removePluginMarketplace(fetch, name),
    onMutate: (name) => {
      setRemoving(null);

      return beginRemovePluginMarketplaceTransaction({ queryClient, name });
    },
    onSuccess: (result) => {
      invalidate();
      appToast.success("Marketplace removed", {
        description:
          result.convertedPluginIds.length === 0
            ? undefined
            : `Kept as direct installs: ${result.convertedPluginIds.join(", ")}`,
      });
    },
    onError: (error, _name, transaction) => {
      rollbackPluginMarketplacesTransaction({ queryClient, transaction });
      appToast.error("Removing the marketplace failed", {
        description: pluginAdminErrorMessage(error),
      });
    },
  });

  return (
    <SettingsSection
      title="Plugin marketplaces"
      description="Omnyo reads plugin catalogs from these marketplaces. Adding one validates and caches its catalog; it never installs, updates, or runs plugin code."
      bodyClassName="border-0 bg-transparent p-0"
    >
      <form
        className="space-y-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          const trimmedSource = source.trim();

          if (trimmedSource.length === 0 || add.isPending) return;
          add.mutate({
            source: trimmedSource,
            subdirectory:
              isGitSource && subdirectory.trim().length > 0
                ? subdirectory.trim()
                : null,
          });
        }}
      >
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1 space-y-1.5">
            <Input
              value={source}
              aria-label="Marketplace source"
              placeholder={SOURCE_PLACEHOLDER}
              className="h-8 font-mono text-xs"
              onChange={(event) => setSource(event.target.value)}
            />
            {isGitSource ? (
              <Input
                value={subdirectory}
                aria-label="Marketplace subdirectory"
                placeholder={SUBDIRECTORY_PLACEHOLDER}
                className="h-8 font-mono text-xs"
                onChange={(event) => setSubdirectory(event.target.value)}
              />
            ) : null}
          </div>
          <Button
            type="submit"
            size="sm"
            disabled={source.trim().length === 0 || add.isPending}
          >
            Add
          </Button>
        </div>
        <p className="text-2xs text-subtle-foreground">
          An https manifest URL, <code>git:&lt;url&gt;[@&lt;ref&gt;]</code>, or{" "}
          <code>path:&lt;directory&gt;</code> on the Omnyo server&rsquo;s
          machine.
          {isGitSource
            ? " Set a subdirectory when the repository keeps marketplace.json outside its root."
            : null}
        </p>
      </form>

      <ul className="space-y-2 pt-3">
        {marketplaces.map((marketplace) => {
          const adding = marketplace.name.startsWith("optimistic:");
          const isRefreshing = refreshing.includes(marketplace.name);
          const busy = adding || isRefreshing;

          const items: ResourceOverflowMenuItem[] = [
            {
              label: "Refresh",
              icon: "RefreshCw",
              disabled: busy,
              onSelect: () => refreshOne(marketplace.name),
            },
            {
              label: "Copy source",
              icon: "Copy",
              onSelect: () =>
                void copyToClipboardWithToast(marketplace.source, {
                  successMessage: "Copied source",
                }),
            },
            {
              label: "Copy name",
              icon: "Copy",
              disabled: adding,
              onSelect: () =>
                void copyToClipboardWithToast(marketplace.name, {
                  successMessage: "Copied name",
                }),
            },
            ...(marketplace.official
              ? []
              : [
                  { kind: "separator" as const },
                  {
                    label: "Remove",
                    icon: "Trash2" as const,
                    tone: "destructive" as const,
                    disabled: busy,
                    onSelect: () => setRemoving(marketplace),
                  },
                ]),
          ];

          return (
            <ResourceContextMenu
              key={marketplace.name}
              label={marketplace.displayName}
              items={items}
            >
              <li className="flex items-start gap-3 rounded-md border border-border p-3">
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 text-sm text-foreground">
                    {marketplace.displayName}
                    {!adding ? (
                      <span className="font-mono text-2xs text-subtle-foreground">
                        {marketplace.name}
                      </span>
                    ) : null}
                    {marketplace.official ? (
                      <Badge variant="outline" className="text-2xs font-normal">
                        Official
                      </Badge>
                    ) : null}
                  </div>
                  <p className="truncate font-mono text-2xs text-subtle-foreground">
                    {marketplace.source}
                    {marketplace.subdirectory === null
                      ? null
                      : ` · subdirectory ${marketplace.subdirectory}`}
                  </p>
                  <p
                    className="text-2xs text-subtle-foreground"
                    role={adding ? "status" : undefined}
                  >
                    {adding
                      ? "Checking catalog…"
                      : `${marketplace.entryCount} plugins · ${formatRefreshedAt(marketplace)}`}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    aria-label={`Refresh ${marketplace.displayName}`}
                    aria-busy={isRefreshing}
                    disabled={busy}
                    onClick={() => refreshOne(marketplace.name)}
                  >
                    {isRefreshing ? "Refreshing…" : "Refresh"}
                  </Button>
                  {marketplace.official ? null : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Remove ${marketplace.displayName}`}
                      disabled={busy}
                      onClick={() => setRemoving(marketplace)}
                    >
                      Remove
                    </Button>
                  )}
                </div>
              </li>
            </ResourceContextMenu>
          );
        })}
      </ul>

      <ConfirmDeleteDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      >
        <ConfirmDeleteDialogContent
          title={`Remove ${removing?.displayName ?? "marketplace"}?`}
          description="Its catalog and cached icons are deleted. Plugins installed from it keep running as direct installs and keep checking for updates from their recorded source."
          confirmLabel="Remove"
          pending={false}
          onConfirm={() => {
            if (removing !== null) remove.mutate(removing.name);
          }}
          onCancel={() => setRemoving(null)}
        />
      </ConfirmDeleteDialog>
    </SettingsSection>
  );
}
