import { useEffect, useState } from "react";
import { useServerConnectionStatus } from "@/hooks/useServerConnectionState";
import type { WebSocketConnectionStatus } from "@/lib/ws";

const CONNECTION_PROBLEM_GRACE_MS = 1_000;

const OUTAGE_CLOCK_TICK_MS = 1_000;

interface ConnectionProblem {
  label: string;
  title: string;
  details: readonly string[];
}

function formatOutageDuration(durationMs: number): string {
  const seconds = Math.max(1, Math.floor(durationMs / 1_000));

  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;

  return remainingMinutes === 0
    ? `${hours}h`
    : `${hours}h ${remainingMinutes}m`;
}

function describeConnectionProblem(
  status: WebSocketConnectionStatus,
  since: number,
  now: number,
): ConnectionProblem {
  const server = status.host ?? "the server";
  const isFirstConnection = status.state === "connecting";
  const { failedAttempts } = status;

  const elapsed = `${isFirstConnection ? "Trying" : "Disconnected"} for ${formatOutageDuration(now - since)}`;

  if (failedAttempts > 0) {
    return {
      label: "Can't connect to the server",
      title: `Can't connect to ${server}`,
      details: [
        elapsed,
        `${failedAttempts} failed ${failedAttempts === 1 ? "attempt" : "attempts"} · retrying automatically`,
      ],
    };
  }

  return isFirstConnection
    ? {
        label: "Connecting…",
        title: `Connecting to ${server}`,
        details: [elapsed, "Waiting for the server to respond"],
      }
    : {
        label: "Reconnecting…",
        title: `Reconnecting to ${server}`,
        details: [elapsed, "Retrying automatically"],
      };
}

function useOutageClock(since: number | null): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (since === null) return;

    let timer = 0;

    const tick = () => {
      const current = Date.now();
      setNow(current);
      const untilGraceEnds = since + CONNECTION_PROBLEM_GRACE_MS - current;

      timer = window.setTimeout(
        tick,
        untilGraceEnds > 0 ? untilGraceEnds : OUTAGE_CLOCK_TICK_MS,
      );
    };

    tick();

    return () => window.clearTimeout(timer);
  }, [since]);

  return now;
}

export function useConnectionProblem() {
  const status = useServerConnectionStatus();
  const since = status.state === "connected" ? null : status.since;
  const now = useOutageClock(since);

  const problem =
    since !== null &&
    (status.failedAttempts > 0 || now - since >= CONNECTION_PROBLEM_GRACE_MS)
      ? describeConnectionProblem(status, since, now)
      : null;

  return {
    status,
    problem,
    gracePassed: since === null || now - since >= CONNECTION_PROBLEM_GRACE_MS,
  };
}
