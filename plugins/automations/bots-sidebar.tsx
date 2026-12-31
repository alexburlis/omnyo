import { profilePath } from "./bot-profiles.js";
import { useBotProfiles, isBotSignal } from "./use-bot-profiles.js";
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
import { BotUsagePanel } from "./src/bot-usage.js";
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

  const profiles = useBotProfiles(projectId);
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

  useRealtime("automations", (payload) => {
    if (isBotSignal(payload)) load();
  });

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
      <a
        href="/plugins/automations/automations/luna"
        aria-current={activeSubPath === "luna" ? "page" : undefined}
        className="flex min-h-[34px] items-center gap-2 rounded-[10px] px-2.5 text-sm text-foreground hover:bg-state-hover active:bg-state-active focus-visible:outline-2 focus-visible:outline-ring aria-[current=page]:bg-muted pointer-coarse:min-h-11"
        onClick={(event) => {
          const open = openIntentFromClick(event);

          if (!open || !navigate.experimental_navigateToPath) return;
          event.preventDefault();
          navigate.experimental_navigateToPath(
            "/plugins/automations/automations/luna",
            { open },
          );
          onNavigate();
        }}
      >
        <Icon name="MessageSquare" className="size-4" aria-hidden />
        Ask Luna
      </a>
      <section className="space-y-1 px-2">
        <h2 className="text-xs font-medium">My bots</h2>
        <button
          aria-label="New bot from sidebar"
          className="block min-h-7 rounded-md px-2 text-sm hover:bg-state-hover focus-visible:outline-2 max-sm:min-h-11 pointer-coarse:min-h-11"
          onClick={() => {
            navigate.toPluginPanel("automations", { subPath: "new-bot" });
            onNavigate();
          }}
        >
          New bot
        </button>
        {profiles.data?.profiles.map((p) => (
          <button
            key={p.profileId}
            className="block min-h-7 w-full truncate rounded-md px-2 text-left text-sm hover:bg-state-hover focus-visible:outline-2 max-sm:min-h-11 pointer-coarse:min-h-11"
            onClick={() => {
              navigate.toPluginPanel("automations", {
                subPath: profilePath(
                  p.profileId,
                  projectId,
                  projectId ? p.assignments[0]?.assignmentId : undefined,
                ),
              });
              onNavigate();
            }}
          >
            {p.name} · @{p.handle}
          </button>
        ))}
        {profiles.error && <p className="text-xs">{profiles.error}</p>}
      </section>
      <a
        className="flex min-h-7 items-center rounded-md px-2 text-sm hover:bg-state-hover active:bg-state-active focus-visible:outline-2 focus-visible:outline-foreground pointer-coarse:min-h-11 max-sm:min-h-11"
        href="/plugins/automations/automations/suggestions"
        aria-current={
          activeSubPath.split("/")[0] === "suggestions" ? "page" : undefined
        }
        onClick={(event) => {
          const open = openIntentFromClick(event);

          if (!open) return;
          event.preventDefault();
          navigate.toPluginPanel("automations", {
            subPath: "suggestions",
            open,
          });
          onNavigate();
        }}
      >
        Private suggestions
      </a>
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
      {currentData?.protectedRuns?.map((run) => (
        <BotUsagePanel
          key={run.requestId}
          run={run}
          onPause={async () => {
            try {
              await rpc.call("bots_pause", { requestId: run.requestId });
            } finally {
              load();
            }
          }}
        />
      ))}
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
      !currentData.protectedRuns?.length &&
      !profiles.data?.profiles.length &&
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
                          <span
                            className={`block truncate text-xs text-muted-foreground ${bot.status === "needs-you" || (bot.status === "running" && bot.detail !== section.label && bot.detail !== bot.name) ? "" : "[[data-interface-detail=minimalist]_&]:hidden"}`}
                          >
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
