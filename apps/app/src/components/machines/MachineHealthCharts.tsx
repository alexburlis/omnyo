import { memo, useLayoutEffect, useRef } from "react";
import {
  MACHINE_PING_MS,
  MACHINE_HISTORY_MS,
  type MachineSample,
} from "@omnyo/domain";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { prefersReducedMotion } from "@omnyo/shared-ui/motion";
import { formatByteSize } from "@/lib/format-byte-size";

import { MachineControlHint } from "./MachineRowControls";

const MINUTE = 60_000;

const MAX_GAP = 1.5 * MACHINE_PING_MS;

type Metric = {
  label: string;
  read: (sample: MachineSample) => number | null;
  unit: "percent" | "bytes" | "latency";
  used?: (sample: MachineSample) => number | null;
  total?: (sample: MachineSample) => number | null;
  low?: boolean;
  free?: (sample: MachineSample) => number | null;
};

function percentUsed(used: number | null, total: number | null) {
  return used !== null &&
    total !== null &&
    total > 0 &&
    used >= 0 &&
    used <= total
    ? (used / total) * 100
    : null;
}

function diskUsed({
  diskTotalBytes: total,
  diskFreeBytes: free,
}: MachineSample) {
  return total !== null && total > 0 && free !== null && free <= total
    ? total - free
    : null;
}

const overview: Metric[] = [
  { label: "CPU", read: (s) => s.cpuPercent, unit: "percent" },
  { label: "GPU", read: (s) => s.gpuPercent, unit: "percent" },
  {
    label: "RAM",
    read: (s) => percentUsed(s.memoryUsedBytes, s.memoryTotalBytes),
    unit: "percent",
    used: (s) => s.memoryUsedBytes,
    total: (s) => s.memoryTotalBytes,
  },
  { label: "Disk busy", read: (s) => s.diskBusyPercent, unit: "percent" },
  {
    label: "Disk used",
    read: (s) => percentUsed(diskUsed(s), s.diskTotalBytes),
    unit: "percent",
    used: diskUsed,
    total: (s) => s.diskTotalBytes,
    free: (s) => s.diskFreeBytes,
  },
];

const details: Metric[] = [
  ...overview,
  {
    label: "VRAM",
    read: (s) => s.vramUsedBytes,
    unit: "bytes",
    total: (s) => s.vramTotalBytes,
  },
  {
    label: "Memory pressure",
    read: (s) => s.memoryPressurePercent,
    unit: "percent",
  },
  {
    label: "Swap",
    read: (s) => s.swapUsedBytes,
    unit: "bytes",
    total: (s) => s.swapTotalBytes,
  },
  { label: "Disk latency", read: (s) => s.diskLatencyMs, unit: "latency" },
  {
    label: "Home disk free",
    read: (s) => s.diskFreeBytes,
    unit: "bytes",
    total: (s) => s.diskTotalBytes,
    low: true,
  },
];

function format(value: number | null, unit: Metric["unit"]) {
  if (value === null) return "—";

  if (unit === "bytes") return formatByteSize(value);

  const precision = unit === "latency" ? 100 : 10;
  const rounded = Math.round(value * precision) / precision;
  const display = rounded === 0 && value > 0 ? `<${1 / precision}` : rounded;

  return `${display}${unit === "latency" ? " ms" : "%"}`;
}

function trend(
  samples: readonly MachineSample[],
  metric: Metric,
  span: number,
) {
  const end = samples.at(-1)?.at ?? 0;
  const points = samples.filter((s) => end - s.at <= span);
  const values = points.map(metric.read);
  const known = values.filter((value) => value !== null);

  if (!known.length) return null;

  const peak = Math.max(...known);

  const ceiling =
    metric.unit === "percent"
      ? 100
      : Math.max(peak, 1, ...points.map((s) => metric.total?.(s) ?? 0));

  let line = "";
  let area = "";
  const windowValues: number[] = [];
  let raw = "";
  let start = 0;
  let previous: { x: number; y: number; at: number } | null = null;

  function close() {
    if (!previous) return;
    area += `${raw}L${previous.x} 100H${start}Z`;
    windowValues.length = 0;
    previous = null;
  }

  for (const [i, point] of points.entries()) {
    const value = values[i];

    if (value == null || (previous && point.at - previous.at > MAX_GAP))
      close();

    if (value == null) continue;

    const x = Math.round((99 - ((end - point.at) / span) * 98) * 100) / 100;
    windowValues.push(value);

    if (windowValues.length > 3) windowValues.shift();

    const average =
      windowValues.reduce((sum, n) => sum + n, 0) / windowValues.length;

    const y = Math.round((94 - (average / ceiling) * 88) * 100) / 100;
    const rawY = Math.round((94 - (value / ceiling) * 88) * 100) / 100;

    if (previous) {
      const mid = Math.round((previous.x + x) * 50) / 100;
      raw += `L${x} ${rawY}`;
      line += `C${mid} ${previous.y} ${mid} ${y} ${x} ${y}`;
    } else {
      start = x;
      raw = `M${x} ${rawY}h0`;
      line += `M${x} ${y}h0`;
    }

    previous = { x, y, at: point.at };
  }

  close();

  return { line, area, extreme: metric.low ? Math.min(...known) : peak };
}

function MetricChart({
  metric,
  samples,
  expanded,
  frozen,
}: {
  metric: Metric;
  samples: readonly MachineSample[];
  expanded: boolean;
  frozen: boolean;
}) {
  const span = expanded ? MACHINE_HISTORY_MS : MINUTE;
  const latest = samples.at(-1);
  const value = latest ? metric.read(latest) : null;
  const graph = trend(samples, metric, span);
  const path = useRef<SVGGElement>(null);
  const lastAt = useRef(latest?.at);

  useLayoutEffect(() => {
    const previous = lastAt.current;
    lastAt.current = latest?.at;
    const group = path.current;

    if (
      !group?.animate ||
      frozen ||
      previous === undefined ||
      !latest ||
      prefersReducedMotion()
    )
      return;
    const delta = latest.at - previous;

    if (delta <= 0 || delta > MAX_GAP) return;

    const animation = group.animate(
      [
        { transform: `translateX(${(98 * delta) / span}%)` },
        { transform: "translateX(0)" },
      ],
      { duration: Math.min(delta, MACHINE_PING_MS), easing: "linear" },
    );

    return () => animation.cancel();
  }, [frozen, latest, span]);

  const reading = format(value, metric.unit);

  const extreme = graph
    ? `${metric.low ? "Low" : "Peak"} ${format(graph.extreme, metric.unit)}`
    : null;

  const capacity =
    latest && metric.total
      ? `${format((metric.used ?? metric.read)(latest), "bytes")} / ${format(metric.total(latest), "bytes")}`
      : null;

  const diskFree =
    latest && metric.free && value !== null
      ? `${format(metric.free(latest), "bytes")} free`
      : null;

  const hint = [
    frozen && "Stale",
    `${metric.free ? "Home disk used" : metric.label} ${value === null ? "unavailable" : reading}`,
    value !== null && capacity,
    diskFree,
    extreme && `${extreme} in ${span / MINUTE} min`,
  ]
    .filter(Boolean)
    .join(" · ");

  const warning =
    !frozen && metric.free && value !== null && value > 90
      ? value > 95
        ? "text-destructive-text"
        : "text-warning-text"
      : null;

  return (
    <MachineControlHint help={hint}>
      <span className="block min-w-0">
        <span className="flex flex-wrap items-baseline justify-between gap-x-1">
          <span className="text-muted-foreground">{metric.label}</span>
          <span
            className={cn(
              "font-medium tabular-nums",
              warning ?? "text-foreground",
            )}
          >
            {reading}
          </span>
        </span>
        <svg
          aria-hidden="true"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          className={cn(
            "mt-1 block w-full overflow-hidden",
            expanded ? "h-12" : "h-6",
            frozen
              ? "text-subtle-foreground"
              : (warning ?? "text-timeline-accent"),
          )}
        >
          {graph ? (
            <>
              {expanded ? (
                <path
                  d="M0 50H100"
                  stroke="currentColor"
                  opacity=".18"
                  strokeDasharray="2 3"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
              <g ref={path}>
                <path d={graph.area} fill="currentColor" opacity=".1" />
                <path
                  d={graph.line}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  vectorEffect="non-scaling-stroke"
                />
              </g>
            </>
          ) : null}
        </svg>
        {expanded ? (
          <span className="mt-1 flex flex-wrap justify-between gap-x-2 text-2xs tabular-nums text-muted-foreground">
            <span>{extreme ?? "Unavailable"}</span>
            {capacity ? <span>{capacity}</span> : null}
          </span>
        ) : null}
      </span>
    </MachineControlHint>
  );
}

export const MachineHealthCharts = memo(function MachineHealthCharts({
  expanded = false,
  frozen,
  samples,
}: {
  expanded?: boolean;
  frozen: boolean;
  samples: readonly MachineSample[];
}) {
  return (
    <span
      className={cn(
        "grid min-w-0 gap-x-4 gap-y-3 text-xs",
        expanded
          ? "grid-cols-[repeat(auto-fit,minmax(min(100%,11rem),1fr))]"
          : "grid-cols-2 [&>:last-child]:col-span-2 @min-[42rem]/settings:grid-cols-5 @min-[42rem]/settings:[&>:last-child]:col-span-1",
      )}
    >
      {(expanded ? details : overview).map((metric) => (
        <MetricChart
          key={metric.label}
          metric={metric}
          samples={samples}
          expanded={expanded}
          frozen={frozen}
        />
      ))}
    </span>
  );
});
