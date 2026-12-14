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

const STATUS_RETRY_MS = [5_000, 15_000, 60_000];

type CookieSyncError = {
  headline: string;
  detail: string;
  checkStatus?: () => void;
};

function CookieSyncErrorBanner({ error }: { error: CookieSyncError }) {
  return (
    <div role="alert" className="space-y-1.5">
      <p className="text-sm text-destructive-text">{error.headline}</p>
      <ErrorDetail text={error.detail} />
      {error.checkStatus ? (
        <Button size="sm" variant="outline" onClick={error.checkStatus}>
          Check status
        </Button>
      ) : null}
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

  if (status.paused) return "Sync is paused. Choose Sync now to resume.";

  if (run === null) return "Not synced yet";
  const when = formatRelativeTime({ timestamp: run.at, now });

  if (!run.ok) return `Failed ${when}: ${COOKIE_SYNC_FAILURE_COPY[run.reason]}`;

  if (run.imported === 0 && run.removed === 0 && run.skipped === 0)
    return `Checked ${when} · No changes`;

  const counts = [
    run.imported === 0 ? "0 imported" : formatCookieCount(run.imported),
  ];

  if (run.removed > 0) counts.push(`${run.removed} removed`);

  if (run.skipped > 0) {
    const conflicts = status.conflicts ?? 0;

    const detail =
      conflicts > 0
        ? `, including ${conflicts} local conflict${conflicts === 1 ? "" : "s"}`
        : "";

    counts.push(`${run.skipped} skipped${detail}`);
  }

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
  const polling = useRef<{ pause(): void; resume(): void } | null>(null);
  const [readError, setReadError] = useState<CookieSyncError | null>(null);
  const [error, setError] = useState<CookieSyncError | null>(null);

  useEffect(() => {
    const readStatus = desktopBrowser.cookieSyncStatus;

    if (!readStatus) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let pending: symbol | null = null;

    const pause = () => {
      clearTimeout(timer);
      pending = null;
    };

    const resume = () => {
      timer = setTimeout(() => void refresh(), STATUS_REFRESH_INTERVAL_MS);
    };

    const refresh = async (attempt = 0) => {
      if (pending !== null) return;
      const request = Symbol();
      pending = request;

      try {
        const next = await readStatus();

        if (pending !== request) return;
        setReadError(null);
        setStatus(next);
        resume();
      } catch (cause) {
        if (pending !== request) return;
        const delay = STATUS_RETRY_MS[attempt];

        const detail = formatErrorForDisplay(
          cause,
          "No error message returned.",
        );

        if (delay === undefined) {
          setReadError({
            headline: "Couldn't read the login sync status.",
            detail,
            checkStatus: () => void refresh(),
          });

          return;
        }

        setReadError({
          headline: `Couldn't read the login sync status. Checking again in ${delay / 1000} seconds.`,
          detail,
        });
        timer = setTimeout(() => void refresh(attempt + 1), delay);
      } finally {
        if (pending === request) pending = null;
      }
    };

    polling.current = { pause, resume };
    void refresh();

    return () => {
      pause();
      polling.current = null;
    };
  }, [desktopBrowser]);

  const beginAction = () => {
    polling.current?.pause();
    setSyncPending(true);
    setReadError(null);
    setError(null);
  };

  const endAction = () => {
    polling.current?.resume();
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
    status.paused ||
    (status.lastRun !== null &&
      (!status.lastRun.ok || status.lastRun.skipped > 0));

  const candidates = syncCandidates(sources);
  const defaultBrowser = recommendedCandidate(candidates, recommended);

  return (
    <div className="space-y-3" data-testid="browser-cookie-sync">
      <SettingsWithControl
        label="Keep logins synced"
        description={
          enabled
            ? status.paused
              ? "Turning sync off keeps previously imported cookies."
              : "Checks every 15 minutes. Turning sync off keeps previously imported cookies."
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
          <div className="min-w-0 space-y-1" role="status">
            <p
              className={
                warning
                  ? "text-xs text-warning-text"
                  : "text-xs text-subtle-foreground"
              }
            >
              {lastRunText(status, Date.now())}
            </p>
            {warning && status.lastCompleteAt !== undefined ? (
              <p className="text-xs text-subtle-foreground">
                Last complete sync{" "}
                {formatRelativeTime({
                  timestamp: status.lastCompleteAt,
                  now: Date.now(),
                })}
              </p>
            ) : null}
          </div>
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
