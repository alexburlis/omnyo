import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
} from "react";
import {
  experimental_Icon as Icon,
  experimental_useAppNavigate,
  experimental_useScope,
  experimental_useSidebarThreads,
  useRealtime,
  useRpc,
  type ExperimentalAppOpenIntent,
  type ExperimentalPluginNavPanelSidebarProps,
} from "@omnyo/plugin-sdk/app";
import type { automationRpcContract } from "./src/rpc.js";
import type {
  BotListItem,
  BotSourceKind,
  BotSourceStatus,
  BotStatus,
  BotsListResponse,
} from "./src/rpc-types.js";

const POLL_INTERVAL_MS = 30_000;

const BOT_SECTIONS: readonly { status: BotStatus; label: string }[] = [
  { status: "needs-you", label: "Needs you" },
  { status: "running", label: "Running" },
  { status: "watching", label: "Watching" },
  { status: "paused", label: "Paused" },
];

const KIND_META: Readonly<
  Record<BotSourceKind, { label: string; icon: string }>
> = {
  automation: { label: "Scheduled automation", icon: "DateTime" },
  "state-machine": { label: "State machine", icon: "Workflow" },
  sentry: { label: "Sentry route", icon: "Bug" },
};

function openIntentFromClick(
  event: MouseEvent<HTMLAnchorElement>,
): ExperimentalAppOpenIntent | null {
  if (event.defaultPrevented || event.button !== 0 || event.shiftKey) {
    return null;
  }

  if (event.metaKey || event.ctrlKey) return "beside";

  if (event.altKey) return "tab";

  return "here";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function BotsSidebar({
  subPath,
  onNavigate,
}: ExperimentalPluginNavPanelSidebarProps) {
  const rpc = useRpc<typeof automationRpcContract>();
  const { projectId } = experimental_useScope();
  const { projects } = experimental_useSidebarThreads();
  const navigate = experimental_useAppNavigate();

  const [state, setState] = useState<{
    data: BotsListResponse | null;
    error: string | null;
    scopeKey: string;
  }>({
    data: null,
    error: null,
    scopeKey: projectId ?? "__all__",
  });

  const activeScopeRef = useRef(projectId);
  activeScopeRef.current = projectId;
  const scopeKey = projectId ?? "__all__";
  const requestIdRef = useRef(0);

  const load = useCallback(() => {
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    const requestedScope = projectId;
    const requestedKey = requestedScope ?? "__all__";

    void rpc.call("bots_list", { projectId: requestedScope }).then(
      (response) => {
        if (requestIdRef.current !== reqId) return;
        setState({ data: response, error: null, scopeKey: requestedKey });
      },
      (error: unknown) => {
        if (requestIdRef.current !== reqId) return;
        setState((current) => ({
          data: current.scopeKey === requestedKey ? current.data : null,
          error: errorText(error),
          scopeKey: requestedKey,
        }));
      },
    );
  }, [projectId, rpc]);

  useEffect(() => {
    load();
  }, [load]);

  useRealtime("automations-changed", load);
  useRealtime("automation-runs-changed", load);

  useEffect(() => {
    const handleFocus = () => load();
    window.addEventListener("focus", handleFocus);

    const interval = window.setInterval(() => {
      if (
        typeof document === "undefined" ||
        document.visibilityState !== "hidden"
      ) {
        load();
      }
    }, POLL_INTERVAL_MS);

    return () => {
      window.removeEventListener("focus", handleFocus);
      window.clearInterval(interval);
    };
  }, [load]);

  const currentData = state.scopeKey === scopeKey ? state.data : null;
  const currentError = state.scopeKey === scopeKey ? state.error : null;

  const projectName = useMemo(() => {
    if (projectId === null) return "All projects";

    return (
      projects.find((candidate) => candidate.id === projectId)?.name ??
      projectId
    );
  }, [projectId, projects]);

  const errorSources: BotSourceStatus[] = useMemo(
    () =>
      (currentData?.sources ?? []).filter((source) => source.state === "error"),
    [currentData],
  );

  const grouped = useMemo(() => {
    const map = new Map<BotStatus, BotListItem[]>(
      BOT_SECTIONS.map((section) => [section.status, []]),
    );

    for (const bot of currentData?.bots ?? []) {
      map.get(bot.status)?.push(bot);
    }

    return BOT_SECTIONS.map((section) => ({
      ...section,
      items: map.get(section.status) ?? [],
    })).filter((section) => section.items.length > 0);
  }, [currentData]);

  const normalizedPathname =
    typeof window !== "undefined"
      ? window.location.pathname.replace(/\/+$/u, "")
      : null;

  const activeSubPath = subPath.replace(/^\/+|\/+$/gu, "");

  const activeRoutePath = activeSubPath
    ? `/plugins/automations/automations/${activeSubPath}`
    : "/plugins/automations/automations";

  if (currentData === null && currentError === null) {
    return (
      <div className="px-3 py-4 text-xs text-muted-foreground" role="status">
        Loading bots…
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 px-2 py-2" data-testid="bots-sidebar">
      {currentError !== null ? (
        <div className="space-y-1.5 px-2">
          <p role="alert" className="text-xs text-destructive-text">
            {currentError}
          </p>
          <button
            type="button"
            onClick={load}
            className="rounded-md bg-state-hover px-2 py-1 text-xs font-medium text-foreground hover:bg-state-active focus-visible:outline-2 focus-visible:outline-ring"
          >
            Retry
          </button>
        </div>
      ) : null}
      {errorSources.map((source) => (
        <div key={source.source} className="space-y-1.5 px-2">
          <p role="alert" className="text-xs text-destructive-text">
            {source.message ?? `${source.source} unavailable`}
          </p>
          <button
            type="button"
            onClick={load}
            className="rounded-md bg-state-hover px-2 py-1 text-xs font-medium text-foreground hover:bg-state-active focus-visible:outline-2 focus-visible:outline-ring"
          >
            Retry
          </button>
        </div>
      ))}
      {currentData !== null &&
      currentData.bots.length === 0 &&
      errorSources.length === 0 ? (
        <p className="px-2 py-4 text-xs text-muted-foreground">
          {`No bots in ${projectName} yet.`}
        </p>
      ) : (
        grouped.map((section) => (
          <section key={section.status} aria-label={section.label}>
            <h2 className="flex items-center justify-between px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
              <span>{section.label}</span>
              <span className="tabular-nums">{section.items.length}</span>
            </h2>
            <ul className="flex flex-col gap-0.5">
              {section.items.map((bot) => {
                const kind = KIND_META[bot.source];
                const normalizedBotPath = bot.openPath.replace(/\/+$/u, "");

                const isActive =
                  activeRoutePath === normalizedBotPath ||
                  normalizedPathname === normalizedBotPath;

                return (
                  <li key={bot.id}>
                    <a
                      href={bot.openPath}
                      aria-current={isActive ? "page" : undefined}
                      onClick={(event) => {
                        const open = openIntentFromClick(event);

                        if (open === null) return;
                        event.preventDefault();
                        navigate.experimental_navigateToPath?.(bot.openPath, {
                          open,
                        });
                        onNavigate();
                      }}
                      className={`group flex min-h-[34px] items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-sm leading-tight transition-colors hover:bg-state-hover focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${
                        isActive
                          ? "bg-muted font-medium text-foreground"
                          : "text-foreground"
                      }`}
                    >
                      <span
                        role="img"
                        className="inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                        title={kind.label}
                        aria-label={kind.label}
                      >
                        <Icon name={kind.icon} className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate">{bot.name}</span>
                        {bot.detail !== null ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {bot.detail}
                          </span>
                        ) : null}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          </section>
        ))
      )}
    </div>
  );
}
