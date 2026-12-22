import { createContext, useContext, useMemo, type ReactNode } from "react";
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
import { StatusBadge, type StatusTone } from "@omnyo/shared-ui/status-row";
import { useMachineHealth } from "@/hooks/queries/host-queries";
import { useSecondTick } from "@/hooks/useSecondTick";
import { formatRelativeTime } from "@/lib/relative-time";
import { MachineHealthCharts } from "./MachineHealthCharts";

const NO_SAMPLES: readonly MachineSample[] = [];

const statuses: Record<
  MachineHealth["status"],
  { label: string; tone: StatusTone }
> = {
  healthy: { label: "Healthy", tone: "success" },
  busy: { label: "Busy", tone: "active" },
  degraded: { label: "Degraded", tone: "warning" },
  unreachable: { label: "Unreachable", tone: "error" },
  unknown: { label: "Unknown", tone: "neutral" },
};

function age(timestamp: number, now: number) {
  const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));

  return seconds < 60
    ? `${seconds}s ago`
    : formatRelativeTime({ timestamp, now });
}

const HealthContext = createContext<{
  byHost: Map<string, MachineHealth>;
  unavailable: boolean;
  now: number;
} | null>(null);

export function MachineHealthRow({ host }: { host: Host }) {
  const snapshot = useContext(HealthContext);

  if (!snapshot) return null;

  return (
    <HealthReadings
      host={host}
      health={snapshot.byHost.get(host.id)}
      now={snapshot.now}
      unavailable={snapshot.unavailable}
    />
  );
}

function HealthReadings({
  host,
  health,
  now,
  unavailable,
}: {
  host: Host;
  health: MachineHealth | undefined;
  now: number;
  unavailable: boolean;
}) {
  const samples = health?.samples ?? NO_SAMPLES;
  const lastSample = samples.at(-1)?.at;

  const lastSeen = Math.max(
    health?.lastPingAt ?? 0,
    health?.lastWorkerAt ?? 0,
    lastSample ?? 0,
    host.lastSeenAt ?? 0,
  );

  const stale =
    lastSample !== undefined && now - lastSample >= MACHINE_STALE_MS;

  const status = health?.status ?? "unknown";

  const { label, tone } =
    unavailable || (stale && (status === "healthy" || status === "busy"))
      ? statuses.unknown
      : statuses[status];

  const frozen =
    unavailable ||
    stale ||
    status === "unreachable" ||
    host.status !== "connected";

  const events = [
    ["Last ping", health?.lastPingAt],
    ["Last worker signal", health?.lastWorkerAt],
    ["Last command", health?.lastCommandAt],
  ] as const;

  return (
    <Collapsible data-row-action className="min-w-0">
      <CollapsibleTrigger
        aria-label={`Resource usage on ${host.name}, ${label}`}
        className={cn(
          "group/health grid w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 rounded-lg px-2 py-1.5 text-left hover:bg-state-hover @min-[36rem]/settings:grid-cols-[minmax(5rem,1fr)_minmax(0,4fr)_auto]",
          INSET_FOCUS_RING_CLASS,
          LIST_HOVER_TRANSITION,
        )}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 @min-[36rem]/settings:flex-col @min-[36rem]/settings:items-start">
          <StatusBadge tone={tone}>{label}</StatusBadge>
          {frozen || lastSample === undefined ? (
            <span className="basis-full text-2xs tabular-nums text-muted-foreground">
              {lastSample === undefined ? "No readings" : "Stale"}
              {lastSeen > 0 ? ` · Last seen ${age(lastSeen, now)}` : null}
            </span>
          ) : null}
        </span>
        {lastSample !== undefined ? (
          <span className="col-span-full row-start-2 @min-[36rem]/settings:col-span-1 @min-[36rem]/settings:col-start-2 @min-[36rem]/settings:row-start-1">
            <MachineHealthCharts samples={samples} frozen={frozen} />
          </span>
        ) : (
          <span className="hidden @min-[36rem]/settings:block" />
        )}
        <Icon
          name="ChevronRight"
          aria-hidden
          className={cn(
            "col-start-2 row-start-1 size-3.5 text-subtle-foreground group-data-[state=open]/health:rotate-90 @min-[36rem]/settings:col-start-3",
            DISCLOSURE_CHEVRON_TRANSITION,
          )}
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-3 border-t border-border/60 bg-muted/25 px-3.5 py-3 text-xs">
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
                Last sample {age(lastSample, now)}
              </span>
            ) : null}
          </div>
          <MachineHealthCharts samples={samples} frozen={frozen} expanded />
          <details className="text-2xs leading-relaxed text-muted-foreground">
            <summary className="cursor-pointer">How to read the charts</summary>
            Lines average three readings. Peaks and shading use actual readings.
            Disk busy shows the busiest drive. Memory pressure measures
            committed memory on Windows, non-free memory on macOS and time
            waiting for memory over 10s on Linux.
          </details>
          <dl className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border/60 pt-2 text-muted-foreground">
            {events.map(([event, at]) => (
              <div key={event} className="flex gap-1.5">
                <dt>{event}</dt>
                <dd className="tabular-nums text-foreground">
                  {at == null ? "—" : age(at, now)}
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
  const now = useSecondTick();

  const byHost = useMemo(
    () => new Map(query.data?.hosts.map((health) => [health.hostId, health])),
    [query.data],
  );

  const unavailable =
    query.isError ||
    query.isPaused ||
    (query.data !== undefined && now - query.dataUpdatedAt >= MACHINE_STALE_MS);

  const value = useMemo(
    () => ({ byHost, now, unavailable }),
    [byHost, now, unavailable],
  );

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
