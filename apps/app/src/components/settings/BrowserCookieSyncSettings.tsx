import { useEffect, useState } from "react";
import type { OmnyoDesktopBrowserApi } from "@omnyo/desktop-contract";
import {
  DESKTOP_BROWSER_IMPORT_FAILURE_COPY,
  type DesktopBrowserCookieSyncSource,
  type DesktopBrowserCookieSyncStatus,
  type DesktopBrowserImportSource,
} from "@omnyo/host-daemon-contract";
import { Button } from "@omnyo/shared-ui/button";
import { Switch } from "@omnyo/shared-ui/switch";
import { ErrorDetail } from "@/components/ui/error-detail";
import {
  SettingsRow,
  SettingsWithControl,
} from "@/components/ui/settings-section";
import { formatErrorForDisplay } from "@/lib/http-error";
import { formatRelativeTime } from "@/lib/relative-time";
import {
  formatCookieCount,
  recommendedCandidate,
  sourceKey,
  syncCandidates,
} from "./browser-import-wizard";
import { ChoiceDropdownSetting } from "./ChoiceDropdownSetting";

const STATUS_REFRESH_INTERVAL_MS = 30_000;

type CookieSyncError = { headline: string; detail: string };

function CookieSyncErrorBanner({ error }: { error: CookieSyncError }) {
  return (
    <div role="alert" className="space-y-1.5">
      <p className="text-sm text-destructive-text">{error.headline}</p>
      <ErrorDetail text={error.detail} />
    </div>
  );
}

function sourceLabel(
  selected: DesktopBrowserCookieSyncSource,
  sources: readonly DesktopBrowserImportSource[],
): string {
  const source = sources.find((entry) => entry.id === selected.sourceId);

  const profile = source?.profiles.find(
    (entry) => entry.directory === selected.sourceProfileDirectory,
  );

  return `${source?.name ?? selected.sourceId} · ${profile?.name ?? selected.sourceProfileDirectory}`;
}

function lastRunText(status: DesktopBrowserCookieSyncStatus, now: number) {
  const run = status.lastRun;

  if (status.running) return "Syncing…";

  if (run === null) return "Not synced yet";
  const when = formatRelativeTime({ timestamp: run.at, now });

  if (!run.ok)
    return `Failed ${when}: ${DESKTOP_BROWSER_IMPORT_FAILURE_COPY[run.reason]}`;

  return `Synced ${when} · ${formatCookieCount(run.imported)}${
    run.removed > 0 ? `, ${run.removed} removed` : ""
  }`;
}

export function BrowserCookieSyncSettings({
  desktopBrowser,
  sourceList,
}: {
  desktopBrowser: OmnyoDesktopBrowserApi;
  sourceList: {
    sources: readonly DesktopBrowserImportSource[];
    recommended: DesktopBrowserCookieSyncSource | null;
  } | null;
}) {
  const [status, setStatus] = useState<DesktopBrowserCookieSyncStatus | null>(
    null,
  );

  const [picking, setPicking] = useState(false);
  const [syncPending, setSyncPending] = useState(false);
  const [error, setError] = useState<CookieSyncError | null>(null);

  useEffect(() => {
    const readStatus = desktopBrowser.cookieSyncStatus;

    if (!readStatus) return;
    let active = true;

    const refresh = () => {
      readStatus()
        .then((next) => {
          if (active) setStatus(next);
        })
        .catch((cause: unknown) => {
          if (active)
            setError({
              headline: "Couldn't read the login sync status.",
              detail: formatErrorForDisplay(
                cause,
                "No error message returned.",
              ),
            });
        });
    };

    refresh();
    const timer = setInterval(refresh, STATUS_REFRESH_INTERVAL_MS);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [desktopBrowser]);

  const configure = (source: DesktopBrowserCookieSyncSource | null) => {
    const configureSync = desktopBrowser.configureCookieSync;

    if (!configureSync || status === null) return;
    const previousStatus = status;
    const previousPicking = picking;
    setError(null);
    setPicking(false);
    setStatus({
      ...previousStatus,
      source,
      running: source !== null ? true : previousStatus.running,
    });
    configureSync(source)
      .then((next) => {
        setStatus(next);
        setPicking(false);
      })
      .catch((cause: unknown) => {
        setStatus(previousStatus);
        setPicking(previousPicking);
        setError({
          headline: "Couldn't update login sync.",
          detail: formatErrorForDisplay(cause, "No error message returned."),
        });
      });
  };

  const runSync = () => {
    const triggerSync = desktopBrowser.runCookieSync;

    if (!triggerSync) return;
    setSyncPending(true);
    setError(null);
    triggerSync()
      .then((next) => {
        setStatus(next);
      })
      .catch((cause: unknown) =>
        setError({
          headline: "Couldn't sync logins.",
          detail: formatErrorForDisplay(cause, "No error message returned."),
        }),
      )
      .finally(() => setSyncPending(false));
  };

  if (sourceList === null) return null;

  if (!desktopBrowser.cookieSyncStatus || status === null)
    return error ? <CookieSyncErrorBanner error={error} /> : null;

  const { sources, recommended } = sourceList;
  const enabled = status.source !== null;
  const candidates = syncCandidates(sources);
  const defaultBrowser = recommendedCandidate(candidates, recommended);

  return (
    <div className="space-y-3" data-testid="browser-cookie-sync">
      <SettingsWithControl
        label="Keep logins synced"
        description="Refreshes Omnyo's logins from one browser profile every 15 minutes. Cookies stay on this device."
      >
        <Switch
          aria-label="Keep logins synced"
          checked={enabled || picking}
          onCheckedChange={(checked) => {
            if (checked) setPicking(true);
            else if (enabled) configure(null);
            else setPicking(false);
          }}
        />
      </SettingsWithControl>
      {!enabled && !picking && defaultBrowser !== null ? (
        <SettingsRow>
          <p className="min-w-0 flex-1 text-xs text-subtle-foreground">
            {defaultBrowser.browserName} · {defaultBrowser.profileName} is your
            default browser. If macOS asks, choose Always Allow.
          </p>
          <Button
            size="sm"
            disabled={!desktopBrowser.configureCookieSync}
            onClick={() => configure(defaultBrowser.source)}
          >
            Connect {defaultBrowser.browserName}
          </Button>
        </SettingsRow>
      ) : null}
      {enabled || picking ? (
        candidates.length === 0 && status.source === null ? (
          <p className="text-sm text-subtle-foreground">
            No browser profile is ready to sync.
          </p>
        ) : (
          <ChoiceDropdownSetting
            label="Sync from"
            description="Omnyo's browser mirrors this profile's logins."
            triggerAriaLabel="Sync from"
            options={candidates.map((candidate) => ({
              key: candidate.key,
              title: candidate.browserName,
              description: candidate.profileName,
            }))}
            selected={
              status.source === null
                ? { key: "", title: "Choose a profile" }
                : {
                    key: sourceKey(status.source),
                    title: sourceLabel(status.source, sources),
                  }
            }
            onSelect={(key) => {
              const candidate = candidates.find((entry) => entry.key === key);

              if (
                candidate &&
                (status.source === null ||
                  sourceKey(status.source) !== candidate.key)
              )
                configure(candidate.source);
            }}
          />
        )
      ) : null}
      {status.source !== null ? (
        <SettingsRow>
          <p
            className={
              status.lastRun?.ok === false
                ? "min-w-0 flex-1 text-xs text-warning-text"
                : "min-w-0 flex-1 truncate text-xs text-subtle-foreground"
            }
          >
            {lastRunText(status, Date.now())}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={
              syncPending || status.running || !desktopBrowser.runCookieSync
            }
            onClick={runSync}
          >
            Sync now
          </Button>
        </SettingsRow>
      ) : null}
      {error ? <CookieSyncErrorBanner error={error} /> : null}
    </div>
  );
}
