import { isPluginRuntimeLive } from "@/lib/plugin-runtime-status";
import { useCallback, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { STORAGE_RETENTION_PLUGIN_ID } from "@/components/onboarding/onboarding-model";
import { appToast } from "@/components/ui/app-toast";
import { APP_OVERLAY_LAYER } from "@/components/ui/app-overlay-layers";
import { usePluginList } from "@/hooks/queries/plugin-settings-queries";
import { sdk } from "@/lib/sdk";

export const ARCHIVE_STORAGE_BANNER_THRESHOLD_BYTES = 30 * 1000 * 1000 * 1000;

export const ARCHIVE_STORAGE_BANNER_DISMISS_MS = 7 * 24 * 60 * 60 * 1000;

export const ARCHIVE_STORAGE_BANNER_DISMISSED_AT_KEY =
  "omnyo.archiveStorageCleanupBannerDismissedAt";

export const STORAGE_RETENTION_STATE_QUERY_KEY = [
  "storage-retention",
  "policy-state",
] as const;

export const storageRetentionPolicySchema = z.object({
  archiveAfterDays: z.number().int().min(1).max(3650).nullable(),
  deleteAfterDays: z.number().int().min(1).max(3650).nullable(),
  deleteStorageOnArchive: z.boolean(),
  deleteDevDataOnCheckoutRemoval: z.boolean(),
});

export type StorageRetentionPolicy = z.infer<
  typeof storageRetentionPolicySchema
>;

export const storageRetentionStateSchema = z.object({
  policy: storageRetentionPolicySchema,
  lastRun: z.unknown().nullable(),
});

const hostsStorageSummarySchema = z.object({
  hosts: z.array(
    z.object({
      hostId: z.string(),
      report: z
        .object({
          activeThreadBytes: z.number().nonnegative(),
          archivedThreadBytes: z.number().nonnegative(),
          orphanBytes: z.number().nonnegative(),
          developerStorage: z
            .object({ sizeBytes: z.number().nonnegative() })
            .nullable()
            .optional(),
        })
        .nullable(),
    }),
  ),
});

const managedSummarySchema = z.object({
  allocations: z.array(
    z.object({
      phase: z.string(),
      snapshot: z
        .object({ logicalBytes: z.number().nonnegative() })
        .nullable()
        .optional(),
    }),
  ),
});

type HostReportEntry = z.infer<
  typeof hostsStorageSummarySchema
>["hosts"][number];

type ManagedAllocationEntry = z.infer<
  typeof managedSummarySchema
>["allocations"][number];

export function computeTotalOmnyoStorageBytes(
  hosts: readonly HostReportEntry[],
  managedAllocations: readonly ManagedAllocationEntry[] = [],
): number {
  let total = 0;

  for (const host of hosts) {
    if (!host.report) continue;
    total +=
      host.report.activeThreadBytes +
      host.report.archivedThreadBytes +
      host.report.orphanBytes +
      (host.report.developerStorage?.sizeBytes ?? 0);
  }

  for (const allocation of managedAllocations) {
    if (allocation.phase === "removed") continue;
    total += allocation.snapshot?.logicalBytes ?? 0;
  }

  return total;
}

export async function enableArchiveStorageCleanupPolicy(
  policy: StorageRetentionPolicy,
) {
  return sdk.plugins.callRpc({
    pluginId: STORAGE_RETENTION_PLUGIN_ID,
    method: "configure",
    input: { ...policy, deleteStorageOnArchive: true },
    outputSchema: storageRetentionStateSchema,
  });
}

function readSnoozed(nowMs = Date.now()): boolean {
  try {
    const raw = window.localStorage.getItem(
      ARCHIVE_STORAGE_BANNER_DISMISSED_AT_KEY,
    );

    if (!raw) return false;
    const timestamp = Number(raw);

    return (
      Number.isFinite(timestamp) &&
      nowMs - timestamp < ARCHIVE_STORAGE_BANNER_DISMISS_MS
    );
  } catch {
    return false;
  }
}

function formatGigabytes(bytes: number): string {
  return `${(bytes / 1_000_000_000).toFixed(1)} GB`;
}

export function ArchiveStorageCleanupBannerHost() {
  const queryClient = useQueryClient();
  const [dismissed, setDismissed] = useState<boolean>(() => readSnoozed());
  const pluginListQuery = usePluginList({ enabled: !dismissed });

  const retentionEnabled =
    pluginListQuery.data?.plugins.some(
      (plugin) =>
        plugin.id === STORAGE_RETENTION_PLUGIN_ID &&
        plugin.enabled &&
        isPluginRuntimeLive(plugin.status),
    ) === true;

  const [saving, setSaving] = useState(false);

  const stateQuery = useQuery({
    queryKey: STORAGE_RETENTION_STATE_QUERY_KEY,
    enabled: retentionEnabled && !dismissed,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: STORAGE_RETENTION_PLUGIN_ID,
        method: "state",
        input: null,
        outputSchema: storageRetentionStateSchema,
        signal,
      }),
  });

  const policy = stateQuery.data?.policy;

  const shouldMeasure =
    retentionEnabled && !dismissed && policy?.deleteStorageOnArchive === false;

  const hostsQuery = useQuery({
    queryKey: ["storage-retention", "hosts-summary"],
    enabled: shouldMeasure,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: STORAGE_RETENTION_PLUGIN_ID,
        method: "hosts",
        input: null,
        outputSchema: hostsStorageSummarySchema,
        signal,
      }),
  });

  const managedQuery = useQuery({
    queryKey: ["storage-retention", "managed-summary"],
    enabled: shouldMeasure,
    staleTime: 5 * 60_000,
    refetchInterval: 15 * 60_000,
    retry: false,
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: STORAGE_RETENTION_PLUGIN_ID,
        method: "managedState",
        input: null,
        outputSchema: managedSummarySchema,
        signal,
      }),
  });

  const totalBytes = useMemo(() => {
    if (!hostsQuery.data) return 0;

    return computeTotalOmnyoStorageBytes(
      hostsQuery.data.hosts,
      managedQuery.data?.allocations ?? [],
    );
  }, [hostsQuery.data, managedQuery.data]);

  const snooze = useCallback(() => {
    try {
      window.localStorage.setItem(
        ARCHIVE_STORAGE_BANNER_DISMISSED_AT_KEY,
        String(Date.now()),
      );
    } catch {}

    setDismissed(true);
  }, []);

  const handleEnable = useCallback(async () => {
    if (!policy || saving) return;
    setSaving(true);

    try {
      const saved = await enableArchiveStorageCleanupPolicy(policy);

      if (!saved.policy.deleteStorageOnArchive)
        throw new Error("Archive storage cleanup is still off.");
      queryClient.setQueryData(STORAGE_RETENTION_STATE_QUERY_KEY, saved);
      void queryClient.invalidateQueries({
        queryKey: ["storage-retention"],
      });
      appToast.success(
        "Archived thread storage will be cleaned up automatically.",
      );
    } catch {
      appToast.error(
        "Couldn't update archive storage cleanup. Check Storage & retention.",
      );
    } finally {
      setSaving(false);
    }
  }, [policy, queryClient, saving]);

  if (
    !shouldMeasure ||
    !hostsQuery.data ||
    totalBytes <= ARCHIVE_STORAGE_BANNER_THRESHOLD_BYTES
  ) {
    return null;
  }

  return (
    <section
      role="region"
      aria-label="Automatic archive storage cleanup"
      style={{ zIndex: APP_OVERLAY_LAYER.sidebarTrigger }}
      className="fixed right-4 bottom-4 left-4 flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-lg sm:left-auto sm:w-[340px]"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium text-foreground">
            Omnyo is using {formatGigabytes(totalBytes)}
          </h2>
          <p className="text-pretty text-xs text-muted-foreground">
            Turn on automatic archive cleanup to delete thread files when you
            archive chats. Pinned and shelved chats stay untouched.
          </p>
        </div>
        <Button
          size="icon"
          variant="ghost"
          className="-mt-1 -mr-1 size-7 shrink-0 text-muted-foreground"
          aria-label="Dismiss storage cleanup banner"
          disabled={saving}
          onClick={snooze}
        >
          <Icon name="X" className="size-3.5" aria-hidden />
        </Button>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={saving} onClick={() => void handleEnable()}>
          {saving ? "Turning on…" : "Turn on"}
        </Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={snooze}>
          Not now
        </Button>
      </div>
    </section>
  );
}
