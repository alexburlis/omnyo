import { useEffect, useMemo, useState } from "react";
import {
  MACHINE_HISTORY_MS,
  MACHINE_PING_MS,
  MACHINE_STALE_MS,
  type Host,
  type MachineHealth,
  type MachineSample,
} from "@omnyo/domain";
import { Card } from "@omnyo/shared-ui/card";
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

function MachineHealthRow({
  host,
  health,
  unavailable,
}: {
  host: Host;
  health: MachineHealth | undefined;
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

  const stale = useStaleDeadline(lastSample, lastSample !== undefined);

  const status = health?.status ?? "unknown";

  const { label, tone } =
    unavailable || (stale && (status === "healthy" || status === "busy"))
      ? statuses.unknown
      : statuses[status];

  const frozen = unavailable || stale || status === "unreachable";

  const events = [
    ["Last ping", health?.lastPingAt],
    ["Last worker signal", health?.lastWorkerAt],
    ["Last command", health?.lastCommandAt],
  ] as const;

  return (
    <Collapsible>
      <CollapsibleTrigger
        className={cn(
          "group/health grid w-full min-w-0 cursor-pointer grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 px-3.5 py-2.5 text-left hover:bg-state-hover @min-[40rem]/settings:grid-cols-[minmax(0,1fr)_minmax(0,2.4fr)_auto]",
          INSET_FOCUS_RING_CLASS,
          LIST_HOVER_TRANSITION,
        )}
      >
        <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 @min-[40rem]/settings:flex-col @min-[40rem]/settings:items-start">
          <span className="max-w-full truncate text-sm font-medium">
            {host.name}
          </span>
          <StatusBadge tone={tone}>{label}</StatusBadge>
          {frozen || lastSample === undefined ? (
            <span className="basis-full text-2xs tabular-nums text-muted-foreground">
              {lastSample === undefined ? "No readings" : "Stale"}
              {lastSeen > 0 ? (
                <>
                  {" · Last seen "}
                  <LiveRelativeAge timestamp={lastSeen} />
                </>
              ) : null}
            </span>
          ) : null}
        </span>
        <span className="col-span-full row-start-2 @min-[40rem]/settings:col-span-1 @min-[40rem]/settings:col-start-2 @min-[40rem]/settings:row-start-1">
          <MachineHealthCharts samples={samples} frozen={frozen} />
        </span>
        <Icon
          name="ChevronRight"
          aria-hidden
          className={cn(
            "col-start-2 row-start-1 size-3.5 text-subtle-foreground group-data-[state=open]/health:rotate-90 @min-[40rem]/settings:col-start-3",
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
                Last sample <LiveRelativeAge timestamp={lastSample} />
              </span>
            ) : null}
          </div>
          <MachineHealthCharts samples={samples} frozen={frozen} expanded />
          <p className="text-2xs leading-relaxed text-muted-foreground">
            Lines average the last three readings. Shading and peaks show actual
            readings. Pressure measures committed memory on Windows, the share
            of memory that isn’t free on macOS and time waiting for memory over
            10s on Linux. Disk busy shows the busiest drive.
          </p>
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

export function MachineHealthMonitor({ hosts }: { hosts: readonly Host[] }) {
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

  return (
    <Card
      variant="flat"
      role="region"
      aria-label="Machine health"
      className="divide-y divide-border/60 overflow-hidden rounded-xl"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-3.5 py-2">
        <h3 className="text-sm font-medium">Machine health</h3>
        <span className="text-2xs text-muted-foreground">
          {unavailable
            ? "Updates paused"
            : query.isPending
              ? "Loading…"
              : `1 min · Updates every ${MACHINE_PING_MS / 1000}s`}
        </span>
      </div>
      {unavailable ? (
        <Notice variant="bare" tone="warning" className="px-3.5 py-2">
          {query.data
            ? "Couldn't refresh machine health. Showing the last readings."
            : "Couldn't load machine health."}
        </Notice>
      ) : null}
      {hosts.map((host) => (
        <MachineHealthRow
          key={host.id}
          host={host}
          health={byHost.get(host.id)}
          unavailable={unavailable}
        />
      ))}
    </Card>
  );
}
