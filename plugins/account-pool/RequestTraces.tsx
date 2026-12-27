import { useState } from "react";
import { usePluginResource, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { CollapsibleSection } from "@/components/ui/section-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { accountPoolRpcContract } from "./src/rpc.js";
import type { RequestTrace } from "./src/traces.js";

type EventKind = RequestTrace["events"][number]["kind"];

const eventLabels: Record<EventKind, string> = {
  attempt: "Request started",
  headers: "Headers received",
  "first-byte": "First byte received",
  "last-byte": "Last byte received",
  "client-abort": "Client request aborted",
  "client-cancel": "Response reader cancelled",
  "pool-discard": "Pool discarded the response",
  "pool-retry": "Pool retried",
  "pool-stop": "Pool stopped",
  "upstream-error": "Upstream error",
  "stream-end": "Stream ended",
  "cancel-unknown": "Cancellation source unknown",
  "review-start": "Review started",
  approved: "Review approved",
  denied: "Review denied",
  "timed-out": "Review timed out",
  aborted: "Review aborted",
};

const interruptions = new Set<EventKind>([
  "client-abort",
  "client-cancel",
  "pool-discard",
  "pool-retry",
  "pool-stop",
  "upstream-error",
  "cancel-unknown",
  "timed-out",
  "denied",
  "aborted",
]);

const filters = [
  { value: "interruptions", label: "Interruptions" },
  { value: "review", label: "Reviews" },
  { value: "all", label: "All" },
] as const;

type Filter = (typeof filters)[number]["value"];

const startedAt = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  fractionalSecondDigits: 3,
});

function Timeline({ trace }: { trace: RequestTrace }) {
  return (
    <li className="space-y-1.5 py-2.5">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-semibold">
          {trace.kind === "review" ? "Review" : "Request"}
        </span>
        <time>{startedAt.format(trace.startedAt)}</time>
        <code className="break-all text-subtle-foreground">{trace.id}</code>
      </div>
      <ol className="space-y-1 text-muted-foreground">
        {trace.events.map((event, index) => (
          <li key={index} className="flex flex-wrap gap-x-2">
            <span className="min-w-16 text-right">+{event.elapsedMs} ms</span>
            {event.attempt > 0 ? <span>Attempt {event.attempt}</span> : null}
            <span className="text-foreground">{eventLabels[event.kind]}</span>
            {event.httpStatus === undefined ? null : (
              <span>HTTP {event.httpStatus}</span>
            )}
          </li>
        ))}
      </ol>
    </li>
  );
}

export function RequestTraces() {
  const rpc = useRpc<typeof accountPoolRpcContract>();
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("interruptions");

  const resource = usePluginResource({
    key: ["account-pool-traces"],
    enabled: open,
    staleTime: 0,
    load: () => rpc.call("traces.list", null),
  });

  const loading = resource.status === "loading" || resource.isRefreshing;

  const traces = resource.data?.traces.filter(
    (trace) =>
      filter === "all" ||
      (filter === "review"
        ? trace.kind === "review"
        : trace.events.some(
            (event) =>
              interruptions.has(event.kind) || (event.httpStatus ?? 0) >= 400,
          )),
  );

  return (
    <CollapsibleSection
      title="Request traces"
      open={open}
      onOpenChange={setOpen}
      actions={
        open ? (
          <Button
            size="sm"
            variant="ghost"
            disabled={loading}
            onClick={resource.invalidate}
          >
            Refresh
          </Button>
        ) : null
      }
    >
      {open ? (
        <div className="space-y-2 px-1.5 pt-2 text-xs">
          <p className="text-muted-foreground">
            Account Pooler tracks approval reviews and Codex requests separately
            and keeps interruptions for up to 24 hours.
          </p>
          <SegmentedControl<Filter>
            size="sm"
            ariaLabel="Filter traces"
            className="max-w-full"
            value={filter}
            onValueChange={setFilter}
            options={filters}
          />
          {loading ? (
            <p role="status">Loading traces…</p>
          ) : resource.status === "error" ? (
            <p role="alert" className="text-destructive-text">
              Couldn’t load traces. Refresh to try again.
            </p>
          ) : resource.data && traces ? (
            <>
              {resource.data.storageErrors > 0 ? (
                <p role="alert" className="text-destructive-text">
                  Some traces may be missing because storage failed.
                </p>
              ) : null}
              {traces.length === 0 ? (
                <p role="status" className="text-muted-foreground">
                  No recent traces match this filter.
                </p>
              ) : (
                <ul
                  key={filter}
                  aria-label="Recent traces"
                  className="max-h-96 divide-y divide-border overflow-y-auto tabular-nums"
                >
                  {traces.map((trace) => (
                    <Timeline key={trace.id} trace={trace} />
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
      ) : null}
    </CollapsibleSection>
  );
}
