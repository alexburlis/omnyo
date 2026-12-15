import { useState, useRef } from "react";
import type { BotRunStatus } from "./rpc-types.js";

function status({ state }: BotRunStatus) {
  switch (state.phase) {
    case "queued":
      return "Queued";
    case "starting":
      return "Waiting for start confirmation";
    case "running":
      return state.answeredAt === undefined
        ? "Running"
        : "Answer received · Worker still running";
    case "waiting":
      return state.reason;
    case "stopping":
      return "Stop requested · Waiting for stop confirmation";
    case "terminal":
      return {
        unstarted: "Cancelled before start",
        stopped: "Stop confirmed",
        failed: "Worker failed",
        completed: "Worker finished",
      }[state.outcome];
  }
}

export function BotUsagePanel({
  run,
  onPause,
}: {
  run: BotRunStatus;
  onPause: () => Promise<void>;
}) {
  const [action, setAction] = useState<"idle" | "pending" | "sent" | "error">(
    "idle",
  );

  const pauseInFlight = useRef(false);
  const { usage, route } = run;

  const format = new Intl.DateTimeFormat(undefined, {
    timeZone: usage.zone,
    dateStyle: "medium",
    timeStyle: "short",
  });

  const canPause =
    !usage.paused &&
    run.state.phase !== "stopping" &&
    run.state.phase !== "terminal";

  return (
    <section
      aria-label={"Background usage for " + run.assignmentId}
      className="min-w-0 space-y-2 rounded-md border p-2 text-xs [overflow-wrap:anywhere]"
    >
      <h2 className="font-medium">Background usage · {run.assignmentId}</h2>
      <p>
        {run.projectId} · {run.mode} · {route.hostId} · {route.providerId} ·{" "}
        {route.model}
      </p>
      <p role="status">
        {usage.paused ? "Paused · " : ""}
        {status(run)}
        {run.holdReason ? " · " + run.holdReason : ""}
        {canPause && action === "sent"
          ? " · Pause requested. Waiting for status."
          : ""}
        {action === "error"
          ? " · Could not confirm the request. Check the latest status."
          : ""}
      </p>
      {(["assignment", "workspace"] as const).map((key) => {
        const { used, limit } = usage[key];
        const label = key === "assignment" ? "Assignment" : "Workspace";

        return (
          <div key={key}>
            <span>
              {label} · {used} of {limit} starts · {Math.max(0, limit - used)}{" "}
              left
            </span>
            {limit > 0 ? (
              <meter
                className="block w-full"
                aria-label={label + " background starts"}
                min={0}
                value={used}
                max={limit}
              />
            ) : null}
            {used >= limit ? (
              <strong>{label} daily limit reached</strong>
            ) : null}
          </div>
        );
      })}
      <p>
        Resets {format.format(usage.resetAt)} ({usage.zone}). Access still
        required.
      </p>
      <p>
        {usage.turns} turns · {usage.children} children · {usage.upkeep} upkeep
        calls · {usage.reads} reads · {Math.floor(usage.elapsedMs / 1000)} s
      </p>
      <p>
        Last host contact ·{" "}
        {run.lastContact === null ? "None" : format.format(run.lastContact)}
      </p>
      <details>
        <summary className="min-h-7 cursor-pointer focus-visible:outline-2 focus-visible:outline-ring max-sm:min-h-11 pointer-coarse:min-h-11">
          Execution settings
        </summary>
        <p>
          {route.environment} · {route.reasoningLevel} reasoning ·{" "}
          {route.permissionMode}
        </p>
        <p>Required tools · {route.tools.join(", ") || "None"}</p>
      </details>
      {canPause ? (
        <button
          type="button"
          className="min-h-7 rounded-md border px-2 focus-visible:outline-2 focus-visible:outline-ring max-sm:min-h-11 pointer-coarse:min-h-11"
          disabled={action === "pending" || action === "sent"}
          aria-label={"Pause and request stop for " + run.assignmentId}
          onClick={() => {
            if (pauseInFlight.current) return;
            pauseInFlight.current = true;
            setAction("pending");
            void onPause().then(
              () => setAction("sent"),
              () => {
                pauseInFlight.current = false;
                setAction("error");
              },
            );
          }}
        >
          Pause and request stop
        </button>
      ) : null}
    </section>
  );
}
