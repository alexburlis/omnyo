import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  MACHINE_HISTORY_MS,
  MACHINE_PING_MS,
  MACHINE_STALE_MS,
  type Host,
  type MachineHealth,
  type MachineSample,
} from "@omnyo/domain";

import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@omnyo/shared-ui/collapsible";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  DISCLOSURE_CHEVRON_TRANSITION,
  LIST_HOVER_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { Notice } from "@omnyo/shared-ui/notice";
import { MetaChip } from "@omnyo/shared-ui/meta-chip";
import { MachineStatusDot } from "./MachineStatusDot";
import { machineStatusLabel, machineStatusTone } from "./machine-status";
import { useMachineHealth } from "@/hooks/queries/host-queries";
import { useSecondTick } from "@/hooks/useSecondTick";
import { formatRelativeTime } from "@/lib/relative-time";
import { MachineHealthCharts } from "./MachineHealthCharts";

const NO_SAMPLES: readonly MachineSample[] = [];

const issueLabels = {
  busy: "Busy",
  degraded: "Degraded",
  unreachable: "Unreachable",
  unknown: "Health unknown",
} satisfies Record<Exclude<MachineHealth["status"], "healthy">, string>;

function age(timestamp: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));

  return seconds < 60
    ? `${seconds}s ago`
    : formatRelativeTime({ timestamp, now });
}

function LiveRelativeAge({ timestamp }: { timestamp: number }) {
  const now = useSecondTick();

  return <>{age(timestamp, now)}</>;
}

function useStaleDeadline(
  baseAt: number | undefined,
  active: boolean,
): boolean {
  const [, bump] = useState(0);

  const stale =
    active && baseAt !== undefined && Date.now() - baseAt >= MACHINE_STALE_MS;

  useEffect(() => {
    if (!active || baseAt === undefined || stale) return;
    const delay = Math.max(0, baseAt + MACHINE_STALE_MS - Date.now());
    const timer = window.setTimeout(() => bump((value) => value + 1), delay);

    return () => window.clearTimeout(timer);
  }, [active, baseAt, stale]);

  return stale;
}

const HealthContext = createContext<{
  byHost: Map<string, MachineHealth>;
  unavailable: boolean;
} | null>(null);

function useReadings(host: Host) {
  const snapshot = useContext(HealthContext);

  const health = snapshot?.byHost.get(host.id);
  const samples = health?.samples ?? NO_SAMPLES;
  const lastSample = samples.at(-1)?.at;
  const stale = useStaleDeadline(lastSample, lastSample !== undefined);

  if (!snapshot) return null;

  const { unavailable } = snapshot;

  const status =
    unavailable ||
    (stale && (health?.status === "healthy" || health?.status === "busy"))
      ? "unknown"
      : health?.status;

  const frozen =
    unavailable ||
    stale ||
    status === "unreachable" ||
    host.status !== "connected";

  return { health, samples, lastSample, status, frozen, unavailable };
}

export function MachineStatusMark({
  host,
  now,
  platformLabel,
  children,
}: {
  host: Host;
  now: number;
  platformLabel: string | null;
  children: ReactNode;
}) {
  const readings = useReadings(host);
  const status = readings?.status;
  const offline = host.status !== "connected" || status === "unreachable";
  const issue = status && status !== "healthy" ? issueLabels[status] : null;
  const tone = machineStatusTone(host);
  const attention = issue !== null || tone !== "online";
  const connection = machineStatusLabel({ host, now });

  const description = [
    platformLabel,
    status === "unreachable" && tone === "online" ? null : connection,
    issue,
    status === readings?.health?.status && !readings?.unavailable
      ? readings?.health?.reason
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <MetaChip
      description={description}
      className="size-7 justify-center bg-transparent p-0 text-foreground"
      label={
        <span className="relative flex size-7 items-center justify-center">
          {children}
          <MachineStatusDot
            tone={offline ? "failed" : attention ? "attention" : "online"}
            className={cn(
              "absolute -right-0.5 -bottom-0.5 size-2 ring-2 ring-card",
              !offline && attention && "bg-warning",
            )}
          />
        </span>
      }
    />
  );
}

export function MachineHealthRow({ host }: { host: Host }) {
  const readings = useReadings(host);

  if (!readings) return null;
  const { health, samples, lastSample, frozen, unavailable } = readings;

  const lastSeen = Math.max(
    health?.lastPingAt ?? 0,
    health?.lastWorkerAt ?? 0,
    lastSample ?? 0,
    host.lastSeenAt ?? 0,
  );

  const events = [
    ["Last ping", health?.lastPingAt],
    ["Last worker signal", health?.lastWorkerAt],
    ["Last command", health?.lastCommandAt],
  ] as const;

  return (
    <Collapsible data-row-action className="min-w-0">
      <CollapsibleTrigger
        aria-label={`Resource usage on ${host.name}`}
        className={cn(
          "group/health grid w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 rounded-lg px-1.5 py-1 text-left hover:bg-state-hover",
          INSET_FOCUS_RING_CLASS,
          LIST_HOVER_TRANSITION,
        )}
      >
        <span className="min-w-0 space-y-1">
          {frozen || lastSample === undefined ? (
            <span className="block text-2xs tabular-nums text-muted-foreground">
              {lastSample === undefined ? "No readings" : "Stale"}
              {lastSeen > 0 ? (
                <>
                  {" · Last seen "}
                  <LiveRelativeAge timestamp={lastSeen} />
                </>
              ) : null}
            </span>
          ) : null}
          {lastSample !== undefined ? (
            <MachineHealthCharts samples={samples} frozen={frozen} />
          ) : null}
        </span>
        <Icon
          name="ChevronRight"
          aria-hidden
          className={cn(
            "size-3.5 text-subtle-foreground group-data-[state=open]/health:rotate-90",
            DISCLOSURE_CHEVRON_TRANSITION,
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mt-1 space-y-3 rounded-lg bg-muted/25 px-3 py-3 text-xs">
          {health?.reason && !unavailable ? (
            <p className="text-foreground [overflow-wrap:anywhere]">
              {health.reason}
            </p>
          ) : null}
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <h4 className="font-medium">
              {MACHINE_HISTORY_MS / 60_000}-minute history
            </h4>
            {lastSample !== undefined ? (
              <span className="tabular-nums text-muted-foreground">
                Last sample <LiveRelativeAge timestamp={lastSample} />
              </span>
            ) : null}
          </div>
          <MachineHealthCharts samples={samples} frozen={frozen} expanded />
          <details className="text-2xs leading-relaxed text-muted-foreground">
            <summary className="cursor-pointer">How to read the charts</summary>
            Lines average three readings. Peaks and shading use actual readings.
            Disk busy shows the busiest drive. Disk used measures space on the
            volume containing your home folder. Memory pressure measures
            committed memory on Windows, non-free memory on macOS and time
            waiting for memory over 10s on Linux.
          </details>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border/60 pt-2 text-muted-foreground">
            {events.map(([event, at]) => (
              <div key={event} className="flex gap-1.5">
                <dt>{event}</dt>
                <dd className="tabular-nums text-foreground">
                  {at == null ? "—" : <LiveRelativeAge timestamp={at} />}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}

export function MachineHealthMonitor({
  children,
  enabled = true,
}: {
  children: ReactNode;
  enabled?: boolean;
}) {
  return enabled ? <ActiveMonitor>{children}</ActiveMonitor> : <>{children}</>;
}

function ActiveMonitor({ children }: { children: ReactNode }) {
  const query = useMachineHealth();

  const byHost = useMemo(
    () => new Map(query.data?.hosts.map((health) => [health.hostId, health])),
    [query.data],
  );

  const queryStale = useStaleDeadline(
    query.dataUpdatedAt,
    query.data !== undefined,
  );

  const unavailable = query.isError || query.isPaused || queryStale;

  const value = useMemo(() => ({ byHost, unavailable }), [byHost, unavailable]);

  return (
    <HealthContext.Provider value={value}>
      <div role="region" aria-label="Machine health" className="space-y-3">
        {unavailable ? (
          <Notice variant="bare" tone="warning">
            {query.data
              ? "Couldn't refresh machine health. Showing the last readings."
              : "Couldn't load machine health."}
          </Notice>
        ) : (
          <span className="sr-only">
            {query.isPending
              ? "Loading…"
              : `Resource usage over one minute, refreshed every ${MACHINE_PING_MS / 1000}s`}
          </span>
        )}
        {children}
      </div>
    </HealthContext.Provider>
  );
}
