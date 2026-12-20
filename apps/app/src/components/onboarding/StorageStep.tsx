import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { Icon } from "@omnyo/shared-ui/icon";
import { Switch } from "@omnyo/shared-ui/switch";
import { useTeamMe } from "@/lib/team";
import { sdk } from "@/lib/sdk";
import { captureOnboardingError } from "@/lib/web-error-reporting";
import {
  enableArchiveStorageCleanupPolicy,
  storageRetentionStateSchema,
} from "../storage/ArchiveStorageCleanupBannerHost";
import { STORAGE_RETENTION_PLUGIN_ID } from "./onboarding-model";
import { OnboardingLayout, type OnboardingStepChrome } from "./OnboardingViews";
import { SuccessCheck } from "./SuccessCheck";

const gitRetentionSchema = z.object({
  revision: z.number(),
  defaults: z.object({
    branches: z.boolean(),
    folders: z.boolean(),
  }),
});

export function StorageStep({
  chrome,
  storagePluginEnabled,
  isMacos,
  onOpenSpotlight,
  onBack,
  onSkip,
  onContinue,
}: {
  chrome: OnboardingStepChrome;
  storagePluginEnabled: boolean;
  isMacos: boolean;
  onOpenSpotlight?: () => void;
  onBack?: () => void;
  onSkip?: () => void;
  onContinue: () => void;
}) {
  const owner = useTeamMe().data;
  const [gitCleanupOn, setGitCleanupOn] = useState(true);
  const [archiveCleanupOn, setArchiveCleanupOn] = useState(true);
  const [spotlightOn, setSpotlightOn] = useState(true);
  const [gitSaved, setGitSaved] = useState(false);
  const [archiveSaved, setArchiveSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canConfigure = owner?.role === "owner" && storagePluginEnabled;

  const gitRetention = useQuery({
    queryKey: ["onboarding", "storage-git-retention", owner?.userId],
    enabled: canConfigure,
    gcTime: 0,
    retry: false,
    queryFn: ({ signal }) =>
      sdk.plugins.callRpc({
        pluginId: STORAGE_RETENTION_PLUGIN_ID,
        method: "getGitRetention",
        input: null,
        outputSchema: gitRetentionSchema,
        signal,
      }),
  });

  const archiveState = useQuery({
    queryKey: ["onboarding", "storage-archive-retention", owner?.userId],
    enabled: canConfigure,
    gcTime: 0,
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

  const loadingDefaults =
    canConfigure && (gitRetention.isPending || archiveState.isPending);

  const handleContinue = async () => {
    setError(null);
    setSaving(true);

    try {
      if (canConfigure) {
        if (gitCleanupOn && !gitSaved) {
          const gitData =
            gitRetention.data ?? (await gitRetention.refetch()).data;

          if (gitData === undefined) {
            throw new Error("Could not load Git cleanup settings.");
          }

          if (!gitData.defaults.branches || !gitData.defaults.folders) {
            await sdk.plugins.callRpc({
              pluginId: STORAGE_RETENTION_PLUGIN_ID,
              method: "setGitRetention",
              input: {
                revision: gitData.revision,
                change: { kind: "onboarding" },
              },
              outputSchema: gitRetentionSchema,
            });
            setGitSaved(true);
            void gitRetention.refetch();
          } else {
            setGitSaved(true);
          }
        }

        if (archiveCleanupOn && !archiveSaved) {
          const archiveData =
            archiveState.data ?? (await archiveState.refetch()).data;

          if (archiveData === undefined) {
            throw new Error("Could not load archive cleanup settings.");
          }

          if (archiveData.policy.deleteStorageOnArchive === false) {
            await enableArchiveStorageCleanupPolicy(
              archiveData.policy as Parameters<
                typeof enableArchiveStorageCleanupPolicy
              >[0],
            );
            setArchiveSaved(true);
            void archiveState.refetch();
          } else {
            setArchiveSaved(true);
          }
        }
      }

      if (isMacos && spotlightOn && onOpenSpotlight) {
        onOpenSpotlight();
      }

      setSaved(true);
      onContinue();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Could not save cleanup defaults.";

      setError(message);
      captureOnboardingError(err, {
        step: "storage",
        action: "save_defaults",
        failureCode: "save_failed",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <OnboardingLayout
      {...chrome}
      step="storage"
      title="Storage & cleanup"
      description="Recommended defaults are turned on so agent worktrees and caches never bloat your disk."
      primaryLabel={
        saving ? "Saving…" : loadingDefaults ? "Loading…" : "Continue"
      }
      primaryDisabled={loadingDefaults}
      primaryBusy={saving}
      secondaryLabel={
        onSkip && (error !== null || loadingDefaults) ? "Skip" : undefined
      }
      onSecondary={
        onSkip && (error !== null || loadingDefaults) ? onSkip : undefined
      }
      onPrimary={() => void handleContinue()}
      onBack={onBack}
      footerNote={
        saved ? <SuccessCheck label="Cleanup defaults saved" /> : null
      }
    >
      <div className="divide-y divide-border-hairline overflow-hidden rounded-xl border border-border bg-card">
        <div className="flex items-start justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-medium text-foreground">
              <Icon
                name="GitBranch"
                aria-hidden
                className="size-4 text-muted-foreground"
              />
              <span>Git worktree &amp; stale branch cleanup</span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Automatically tidy merged worktrees and stale local branches after
              chats finish.
            </p>
          </div>
          <Switch
            aria-label="Git worktree and stale branch cleanup"
            checked={gitCleanupOn}
            disabled={saving || !canConfigure}
            onCheckedChange={setGitCleanupOn}
          />
        </div>
        <div className="flex items-start justify-between gap-4 px-4 py-3.5">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-sm font-medium text-foreground">
              <Icon
                name="Trash2"
                aria-hidden
                className="size-4 text-muted-foreground"
              />
              <span>Archive &amp; scratch storage cleanup</span>
            </div>
            <p className="mt-0.5 text-xs text-muted-foreground">
              Delete temporary chat storage automatically when you archive
              finished threads.
            </p>
          </div>
          <Switch
            aria-label="Archive and scratch storage cleanup"
            checked={archiveCleanupOn}
            disabled={saving || !canConfigure}
            onCheckedChange={setArchiveCleanupOn}
          />
        </div>
        {isMacos && onOpenSpotlight ? (
          <div className="flex items-start justify-between gap-4 px-4 py-3.5">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Icon
                  name="Search"
                  aria-hidden
                  className="size-4 text-muted-foreground"
                />
                <span>Exclude busy folders from Spotlight</span>
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                Keep macOS indexing snappy by excluding ~/.omnyo and agent
                caches.
              </p>
            </div>
            <Switch
              aria-label="Exclude busy folders from Spotlight"
              checked={spotlightOn}
              disabled={saving}
              onCheckedChange={setSpotlightOn}
            />
          </div>
        ) : null}
      </div>
      {!canConfigure ? (
        <p className="text-xs text-muted-foreground">
          Cleanup defaults require workspace owner access with Storage &amp;
          retention enabled.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      ) : null}
    </OnboardingLayout>
  );
}
