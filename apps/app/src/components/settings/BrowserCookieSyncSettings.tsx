import { useEffect, useRef, useState } from "react";
import {
  COOKIE_SYNC_FAILURE_COPY,
  type OmnyoDesktopBrowserCookieSyncStatus as DesktopBrowserCookieSyncStatus,
  type OmnyoDesktopBrowserApi,
} from "@omnyo/desktop-contract";
import {
  type DesktopBrowserCookieSyncSource,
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

  if (!run.ok) return `Failed ${when}: ${COOKIE_SYNC_FAILURE_COPY[run.reason]}`;

  const counts = [formatCookieCount(run.imported)];

  if (run.removed > 0) counts.push(`${run.removed} removed`);

  if (run.skipped > 0) counts.push(`${run.skipped} skipped`);

  return `${run.skipped > 0 ? "Partial sync" : "Synced"} ${when} · ${counts.join(", ")}`;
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
  const operation = useRef<symbol | "action" | null>(null);
  const [readError, setReadError] = useState<CookieSyncError | null>(null);
  const [error, setError] = useState<CookieSyncError | null>(null);

  useEffect(() => {
    const readStatus = desktopBrowser.cookieSyncStatus;

    if (!readStatus) return;
    let active = true;

    const refresh = () => {
      if (operation.current !== null) return;
      const request = Symbol();
      operation.current = request;
      readStatus()
        .then((next) => {
          if (!active || operation.current !== request) return;
          setReadError(null);
          setStatus(next);
        })
        .catch((cause: unknown) => {
          if (active && operation.current === request)
            setReadError({
              headline: "Couldn't read the login sync status.",
              detail: formatErrorForDisplay(
                cause,
                "No error message returned.",
              ),
            });
        })
        .finally(() => {
          if (operation.current === request) operation.current = null;
        });
    };

    refresh();
    const timer = setInterval(refresh, STATUS_REFRESH_INTERVAL_MS);

    return () => {
      active = false;

      if (operation.current !== "action") operation.current = null;
      clearInterval(timer);
    };
  }, [desktopBrowser]);

  const beginAction = () => {
    operation.current = "action";
    setSyncPending(true);
    setReadError(null);
    setError(null);
  };

  const endAction = () => {
    operation.current = null;
    setSyncPending(false);
  };

  const configure = (source: DesktopBrowserCookieSyncSource | null) => {
    const configureSync = desktopBrowser.configureCookieSync;

    if (!configureSync || status === null) return;
    const previousStatus = status;
    const previousPicking = picking;
    beginAction();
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
      })
      .finally(endAction);
  };

  const runSync = () => {
    const triggerSync = desktopBrowser.runCookieSync;

    if (!triggerSync) return;
    beginAction();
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
      .finally(endAction);
  };

  if (sourceList === null) return null;

  if (!desktopBrowser.cookieSyncStatus || status === null)
    return readError ? <CookieSyncErrorBanner error={readError} /> : null;

  const { sources, recommended } = sourceList;
  const enabled = status.source !== null;

  const warning =
    status.lastRun !== null &&
    (!status.lastRun.ok || status.lastRun.skipped > 0);

  const candidates = syncCandidates(sources);
  const defaultBrowser = recommendedCandidate(candidates, recommended);

  return (
    <div className="space-y-3" data-testid="browser-cookie-sync">
      <SettingsWithControl
        label="Keep logins synced"
        description={
          enabled
            ? "Checks every 15 minutes. Turning sync off keeps previously imported cookies."
            : "Sync is off in this installation. Agents can use sites you connect."
        }
      >
        <Switch
          aria-label="Keep logins synced"
          disabled={syncPending}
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
            default browser.
          </p>
          <Button
            size="sm"
            disabled={syncPending || !desktopBrowser.configureCookieSync}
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
            disabled={syncPending}
            description="Agents can use signed-in sites. Some sites may still ask you to sign in."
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
              warning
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
      {readError ? <CookieSyncErrorBanner error={readError} /> : null}
      {error ? <CookieSyncErrorBanner error={error} /> : null}
    </div>
  );
}
