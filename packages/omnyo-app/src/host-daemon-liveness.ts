import { availableParallelism, loadavg } from "node:os";
import {
  DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST,
  DEFAULT_HOST_DAEMON_LOCAL_HEALTH_PATH,
  DEFAULT_HOST_DAEMON_LOCAL_HEALTH_VALUE,
} from "@omnyo/host-daemon-contract";

const PROBE_INTERVAL_MS = 10_000;

const PROBE_TIMEOUT_MS = 30_000;

const UNRESPONSIVE_TIMEOUT_MS = 60_000;

const OVERLOADED_LOAD_PER_CPU = 2;

const OVERLOADED_UNRESPONSIVE_LIMIT_MS = 600_000;

interface HostDaemonLivenessMonitorArgs {
  port: number;
  onUnresponsive: (unresponsiveForMs: number) => void;
  onOverloadedDelay: (unresponsiveForMs: number, loadPerCpu: number) => void;
}

function systemLoadPerCpu(): number {
  return (loadavg()[0] ?? 0) / Math.max(1, availableParallelism());
}

export function startHostDaemonLivenessMonitor(
  args: HostDaemonLivenessMonitorArgs,
) {
  type LivenessState =
    | {
        kind: "scheduled";
        timer: ReturnType<typeof setTimeout>;
        overloadReported: boolean;
      }
    | {
        kind: "probing";
        request: AbortController;
        timeout: ReturnType<typeof setTimeout>;
        overloadReported: boolean;
      }
    | { kind: "stopped" };

  const healthUrl = `http://${DEFAULT_HOST_DAEMON_LOCAL_BIND_HOST}:${args.port}${DEFAULT_HOST_DAEMON_LOCAL_HEALTH_PATH}`;
  let lastHealthyAt = performance.now();
  let state: LivenessState = { kind: "stopped" };

  function currentState(): LivenessState {
    return state;
  }

  function stop(): void {
    if (state.kind === "scheduled") {
      clearTimeout(state.timer);
    } else if (state.kind === "probing") {
      clearTimeout(state.timeout);
      state.request.abort();
    }

    state = { kind: "stopped" };
  }

  async function check(expectedAt: number): Promise<void> {
    if (state.kind !== "scheduled") return;
    let overloadReported = state.overloadReported;

    if (Date.now() - expectedAt > PROBE_INTERVAL_MS) {
      lastHealthyAt = performance.now();
    }

    const startedAt = Date.now();
    const request = new AbortController();
    const timeout = setTimeout(() => request.abort(), PROBE_TIMEOUT_MS);
    timeout.unref();
    state = { kind: "probing", request, timeout, overloadReported };
    let healthy = false;

    try {
      const response = await fetch(healthUrl, { signal: request.signal });
      healthy =
        response.ok &&
        (await response.text()) === DEFAULT_HOST_DAEMON_LOCAL_HEALTH_VALUE;
    } catch {
      healthy = false;
    } finally {
      clearTimeout(timeout);
    }

    if (currentState().kind !== "probing") return;

    if (
      healthy ||
      Date.now() - startedAt > PROBE_TIMEOUT_MS + PROBE_INTERVAL_MS
    ) {
      lastHealthyAt = performance.now();
    }

    const unresponsiveForMs = performance.now() - lastHealthyAt;

    if (unresponsiveForMs < UNRESPONSIVE_TIMEOUT_MS) {
      schedule(false);

      return;
    }

    const loadPerCpu = systemLoadPerCpu();

    if (
      loadPerCpu >= OVERLOADED_LOAD_PER_CPU &&
      unresponsiveForMs < OVERLOADED_UNRESPONSIVE_LIMIT_MS
    ) {
      if (!overloadReported) {
        overloadReported = true;
        args.onOverloadedDelay(unresponsiveForMs, loadPerCpu);
      }

      schedule(overloadReported);

      return;
    }

    stop();
    args.onUnresponsive(unresponsiveForMs);
  }

  function schedule(overloadReported: boolean): void {
    const expectedAt = Date.now() + PROBE_INTERVAL_MS;

    const timer = setTimeout(() => {
      void check(expectedAt);
    }, PROBE_INTERVAL_MS);

    timer.unref();
    state = { kind: "scheduled", timer, overloadReported };
  }

  schedule(false);

  return { stop };
}
