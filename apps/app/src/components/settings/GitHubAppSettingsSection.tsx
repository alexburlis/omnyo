import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  gitHubAppIdSchema,
  gitHubAppRepositoriesSchema,
  gitHubAppRepositorySchema,
  gitHubAppSlugSchema,
  gitHubCustomAppSchema,
  type GitHubAppStatus,
} from "@omnyo/server-contract/github-app";
import type { TeamMeResponse } from "@omnyo/server-contract";
import { Badge } from "@omnyo/shared-ui/badge";
import { Button } from "@omnyo/shared-ui/button";
import {
  ConfirmDeleteDialog,
  ConfirmDeleteDialogContent,
} from "@omnyo/shared-ui/confirm-delete-dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import { Input } from "@omnyo/shared-ui/input";
import { CollapsibleSection } from "@omnyo/shared-ui/section-header";
import { StatusBadge } from "@omnyo/shared-ui/status-row";
import { Textarea } from "@omnyo/shared-ui/textarea";
import { SettingsSection } from "@/components/ui/settings-section";
import { getAppSurface } from "@/lib/app-surface";
import {
  useGitHubAppStatus,
  useInstallGitHubApp,
  useReconcileGitHubApp,
  useRemoveCustomGitHubApp,
  useSaveCustomGitHubApp,
} from "@/lib/github-app";
import { isLocalOnlyUrl } from "@/lib/loopback-hostname";
import { useTeamMe } from "@/lib/team";
import { usePageBackgroundRefresh } from "@/lib/page-refresh-activity";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";

const SLOW_CHECKING_DELAY_MS = 150;

export function parseRepositoryInput(raw: string): {
  valid: string[];
  invalid: string[];
} {
  const seen = new Set<string>();
  const valid: string[] = [];
  const invalid: string[] = [];

  for (const token of raw.split(/[\s,]+/u)) {
    const trimmed = token.trim();

    if (!trimmed) continue;

    if (seen.has(trimmed.toLowerCase())) continue;
    seen.add(trimmed.toLowerCase());

    if (gitHubAppRepositorySchema.safeParse(trimmed).success) {
      valid.push(trimmed);
    } else {
      invalid.push(trimmed);
    }
  }

  return { valid, invalid };
}

export function isLocalServerOwnerSession(
  teamMe: Pick<TeamMeResponse, "userId" | "role"> | undefined,
): boolean {
  if (teamMe?.role !== "owner" || teamMe.userId !== "local-owner") {
    return false;
  }

  if (getAppSurface() === "desktop") {
    return true;
  }

  if (typeof window === "undefined") {
    return true;
  }

  return isLocalOnlyUrl(window.location.href);
}

function statusPresentation(
  status: GitHubAppStatus | undefined,
  isPending: boolean,
  isError: boolean,
) {
  if (status?.connected) {
    return {
      tone: "success" as const,
      label: "Connected",
      modeLabel: status.mode === "custom" ? "Self-hosted" : "Omnyo Relay",
    };
  }

  if (status !== undefined) {
    return {
      tone: "neutral" as const,
      label: "Not connected",
      modeLabel: null,
    };
  }

  if (isError) {
    return {
      tone: "warning" as const,
      label: "Status unavailable",
      modeLabel: null,
    };
  }

  return {
    tone: "neutral" as const,
    label: isPending ? "Not loaded" : "Not connected",
    modeLabel: null,
  };
}

export function GitHubAppSettingsSection({
  teamMe: teamMeProp,
  isLocalOwner: isLocalOwnerOverride,
}: {
  teamMe?: TeamMeResponse;
  isLocalOwner?: boolean;
}) {
  const teamMeQuery = useTeamMe({ enabled: teamMeProp === undefined });
  const teamMe = teamMeProp ?? teamMeQuery.data;

  const localServerOwner =
    isLocalOwnerOverride ?? isLocalServerOwnerSession(teamMe);

  const statusQuery = useGitHubAppStatus();
  usePageBackgroundRefresh(
    "settings-github-app",
    statusQuery.isFetching || teamMeQuery.isFetching,
  );
  const status = statusQuery.data;

  const [repoDraft, setRepoDraft] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [installNotice, setInstallNotice] = useState<string | null>(null);
  const [checkingStatus, setCheckingStatus] = useState(false);

  const [customOpen, setCustomOpen] = useState(false);
  const [confirmDisconnectOpen, setConfirmDisconnectOpen] = useState(false);
  const [appIdDraft, setAppIdDraft] = useState("");
  const [appSlugDraft, setAppSlugDraft] = useState("");
  const [installationIdDraft, setInstallationIdDraft] = useState("");
  const [customReposDraft, setCustomReposDraft] = useState("");
  const [privateKeyDraft, setPrivateKeyDraft] = useState("");

  const slowTimerRef = useRef<number | null>(null);

  const installMutation = useInstallGitHubApp();
  const reconcileMutation = useReconcileGitHubApp();

  const saveCustomMutation = useSaveCustomGitHubApp({
    onCheckingChange: setCheckingStatus,
  });

  const removeCustomMutation = useRemoveCustomGitHubApp({
    onCheckingChange: setCheckingStatus,
  });

  useEffect(() => {
    return () => {
      if (slowTimerRef.current !== null) {
        window.clearTimeout(slowTimerRef.current);
      }
    };
  }, []);

  const effectiveRepoText =
    repoDraft ?? (status ? status.repositories.join(", ") : "");

  const parsedRepos = useMemo(
    () => parseRepositoryInput(effectiveRepoText),
    [effectiveRepoText],
  );

  const startSlowCheckingTimer = () => {
    if (slowTimerRef.current !== null) {
      window.clearTimeout(slowTimerRef.current);
    }

    slowTimerRef.current = window.setTimeout(() => {
      setCheckingStatus(true);
    }, SLOW_CHECKING_DELAY_MS);
  };

  const stopSlowCheckingTimer = () => {
    if (slowTimerRef.current !== null) {
      window.clearTimeout(slowTimerRef.current);
      slowTimerRef.current = null;
    }
  };

  const handleConnect = async () => {
    setErrorMessage(null);
    setInstallNotice(null);

    if (parsedRepos.invalid.length > 0) {
      setErrorMessage(
        `Invalid repository format: ${parsedRepos.invalid.join(", ")}. Use owner/repo.`,
      );

      return;
    }

    const reposCheck = gitHubAppRepositoriesSchema.safeParse(parsedRepos.valid);

    if (!reposCheck.success) {
      setErrorMessage("Enter at least one repository in owner/repo format.");

      return;
    }

    try {
      const { url } = await installMutation.mutateAsync(reposCheck.data);
      openUrlInExternalBrowser(url);
      setInstallNotice(
        "Finish installing the GitHub App in GitHub, then click Refresh status.",
      );
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Couldn't start GitHub App installation.",
      );
    }
  };

  const handleRefresh = async () => {
    setErrorMessage(null);
    startSlowCheckingTimer();

    try {
      await reconcileMutation.mutateAsync();
      setInstallNotice(null);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Couldn't refresh GitHub App status.",
      );
    } finally {
      stopSlowCheckingTimer();
      setCheckingStatus(false);
    }
  };

  const handleSaveCustom = async (event: FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    const parsedCustomRepos = parseRepositoryInput(customReposDraft);

    if (parsedCustomRepos.invalid.length > 0) {
      setErrorMessage(
        `Invalid repository format: ${parsedCustomRepos.invalid.join(", ")}. Use owner/repo.`,
      );

      return;
    }

    const parsedAppId = gitHubAppIdSchema.safeParse(appIdDraft.trim());

    if (!parsedAppId.success) {
      setErrorMessage("App ID must be a positive numeric GitHub App ID.");

      return;
    }

    const parsedSlug = gitHubAppSlugSchema.safeParse(appSlugDraft.trim());

    if (!parsedSlug.success) {
      setErrorMessage(
        "App slug must use lowercase letters, numbers, and hyphens.",
      );

      return;
    }

    const installationIdNumber = Number(installationIdDraft.trim());

    const reposCheck = gitHubAppRepositoriesSchema.safeParse(
      parsedCustomRepos.valid,
    );

    if (!reposCheck.success) {
      setErrorMessage("Enter at least one repository in owner/repo format.");

      return;
    }

    const validated = gitHubCustomAppSchema.safeParse({
      appId: parsedAppId.data,
      appSlug: parsedSlug.data,
      installationId: installationIdNumber,
      repositories: reposCheck.data,
      privateKey: privateKeyDraft,
    });

    if (!validated.success) {
      setErrorMessage(
        "Enter a positive numeric Installation ID and a private key (PEM).",
      );

      return;
    }

    startSlowCheckingTimer();

    try {
      await saveCustomMutation.mutateAsync(validated.data);
      setPrivateKeyDraft("");
      setInstallNotice(null);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Couldn't save custom GitHub App configuration.",
      );
    } finally {
      stopSlowCheckingTimer();
      setCheckingStatus(false);
    }
  };

  const handleDisconnectCustom = async () => {
    setErrorMessage(null);
    startSlowCheckingTimer();

    try {
      await removeCustomMutation.mutateAsync();
      setPrivateKeyDraft("");
      setInstallNotice(null);
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : "Couldn't disconnect the custom GitHub App.",
      );
    } finally {
      stopSlowCheckingTimer();
      setCheckingStatus(false);
    }
  };

  const summary = statusPresentation(
    status,
    statusQuery.isPending,
    statusQuery.isError,
  );

  const busy =
    installMutation.isPending ||
    reconcileMutation.isPending ||
    saveCustomMutation.isPending ||
    removeCustomMutation.isPending;

  return (
    <SettingsSection
      title="GitHub App"
      description="Connect repositories once so teammates and workspace automations can sync pull requests without personal tokens."
    >
      <div className="space-y-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <StatusBadge tone={summary.tone}>{summary.label}</StatusBadge>
            {summary.modeLabel ? (
              <Badge variant="outline">{summary.modeLabel}</Badge>
            ) : null}
            {status?.appSlug ? (
              <span className="text-xs font-medium text-foreground">
                @{status.appSlug}
              </span>
            ) : null}
            {checkingStatus ? (
              <span
                role="status"
                className="inline-flex items-center gap-1.5 text-xs text-subtle-foreground"
              >
                <Icon name="Spinner" className="size-3.5 animate-spin" />
                Checking status
              </span>
            ) : null}
          </div>

          <Button
            type="button"
            size="sm"
            variant="soft"
            disabled={busy}
            onClick={() => void handleRefresh()}
          >
            Refresh status
          </Button>
        </div>

        {status?.connected && status.repositories.length > 0 ? (
          <div
            className="flex flex-wrap gap-1.5"
            aria-label="Connected repositories"
          >
            {status.repositories.map((repo) => (
              <Badge key={repo} variant="secondary">
                {repo}
              </Badge>
            ))}
          </div>
        ) : status !== undefined && !status.connected ? (
          <p className="text-xs text-muted-foreground">
            No workspace GitHub App is connected yet. Enter one or more
            repositories below to connect.
          </p>
        ) : null}

        {errorMessage ? (
          <p
            role="alert"
            className="rounded-2xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
          >
            {errorMessage}
          </p>
        ) : null}

        {installNotice ? (
          <p
            role="status"
            className="rounded-2xl border border-border bg-surface-recessed px-3 py-2 text-xs text-subtle-foreground"
          >
            {installNotice}
          </p>
        ) : null}

        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-56 flex-1 space-y-1.5">
            <span className="text-xs font-medium text-subtle-foreground">
              Repositories
            </span>
            <Input
              aria-label="Repositories"
              value={effectiveRepoText}
              onChange={(event) => setRepoDraft(event.target.value)}
              placeholder="owner/repo, owner/other-repo"
              disabled={busy}
            />
          </label>
          <Button
            type="button"
            size="sm"
            disabled={busy || effectiveRepoText.trim().length === 0}
            onClick={() => void handleConnect()}
          >
            Connect GitHub App
          </Button>
        </div>

        {localServerOwner ? (
          <CollapsibleSection
            title="Self-hosted GitHub App"
            description="Optional credentials for a private GitHub App configured on this server."
            open={customOpen}
            onOpenChange={setCustomOpen}
            className="-mx-1.5 border-t border-border pt-2"
            contentClassName="space-y-3 px-1.5 pt-3 pb-1"
          >
            <form
              onSubmit={(event) => void handleSaveCustom(event)}
              className="space-y-3"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="space-y-1.5">
                  <span className="text-xs font-medium text-subtle-foreground">
                    App ID
                  </span>
                  <Input
                    aria-label="App ID"
                    autoComplete="off"
                    value={appIdDraft}
                    onChange={(event) => setAppIdDraft(event.target.value)}
                    placeholder="123456"
                    disabled={busy}
                  />
                </label>
                <label className="space-y-1.5">
                  <span className="text-xs font-medium text-subtle-foreground">
                    App slug
                  </span>
                  <Input
                    aria-label="App slug"
                    autoComplete="off"
                    value={appSlugDraft}
                    onChange={(event) => setAppSlugDraft(event.target.value)}
                    placeholder="acme-omnyo-app"
                    disabled={busy}
                  />
                </label>
                <label className="space-y-1.5">
                  <span className="text-xs font-medium text-subtle-foreground">
                    Installation ID
                  </span>
                  <Input
                    aria-label="Installation ID"
                    autoComplete="off"
                    value={installationIdDraft}
                    onChange={(event) =>
                      setInstallationIdDraft(event.target.value)
                    }
                    placeholder="987654"
                    disabled={busy}
                  />
                </label>
              </div>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-subtle-foreground">
                  Custom app repositories
                </span>
                <Textarea
                  aria-label="Custom app repositories"
                  rows={2}
                  value={customReposDraft}
                  onChange={(event) => setCustomReposDraft(event.target.value)}
                  placeholder="owner/repo, owner/other-repo"
                  disabled={busy}
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-xs font-medium text-subtle-foreground">
                  Private key (PEM)
                </span>
                <Textarea
                  aria-label="Private key (PEM)"
                  rows={4}
                  spellCheck={false}
                  autoComplete="off"
                  value={privateKeyDraft}
                  onChange={(event) => setPrivateKeyDraft(event.target.value)}
                  placeholder="Paste new PEM key (never displayed once saved)"
                  disabled={busy}
                  className="font-mono text-xs"
                />
              </label>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="submit"
                  size="sm"
                  variant={status?.connected ? "default" : "outline"}
                  disabled={busy}
                >
                  Save custom App
                </Button>
                {status?.mode === "custom" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={busy}
                    onClick={() => setConfirmDisconnectOpen(true)}
                  >
                    Disconnect custom App
                  </Button>
                ) : null}
              </div>
            </form>
          </CollapsibleSection>
        ) : null}
      </div>
      <ConfirmDeleteDialog
        open={confirmDisconnectOpen}
        onOpenChange={(open) => {
          if (!open && !removeCustomMutation.isPending) {
            setConfirmDisconnectOpen(false);
          }
        }}
      >
        <ConfirmDeleteDialogContent
          title="Disconnect custom GitHub App?"
          description="Repositories using this custom GitHub App will no longer sync pull requests through it."
          confirmLabel="Disconnect custom App"
          pending={removeCustomMutation.isPending}
          onCancel={() => setConfirmDisconnectOpen(false)}
          onConfirm={() => {
            setConfirmDisconnectOpen(false);
            void handleDisconnectCustom();
          }}
        />
      </ConfirmDeleteDialog>
    </SettingsSection>
  );
}
