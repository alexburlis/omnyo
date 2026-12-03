import { startEventLoopDelaySampler } from "@omnyo/process-utils";
import type { ServerLogger } from "../../types.js";
import { takeEventLoopWorkWindowSnapshot } from "./event-loop-work.js";
import {
  startStallResourceTrace,
  type ProcessQosState,
} from "./stall-resource-trace.js";

export interface EventLoopStallMonitorOptions {
  logger: Pick<ServerLogger, "info"> & Partial<Pick<ServerLogger, "error">>;
  now?: () => number;
  thresholdMs?: number | (() => number);
  resourceSamplerPath?: string;
}

export interface EventLoopStallMonitor {
  getProcessQosState: () => ProcessQosState | null;
  stop: () => void;
}

export function startEventLoopStallMonitor(
  options: EventLoopStallMonitorOptions,
): EventLoopStallMonitor {
  const resourceTrace =
    options.resourceSamplerPath === undefined
      ? undefined
      : startStallResourceTrace(options.resourceSamplerPath, {
          onClampedDetected: (qos) => {
            options.logger.error?.(
              { processQos: qos },
              "Omnyo server is clamped to macOS Utility/Background QoS (launchd spawn type=daemon). Reload the LaunchAgent or re-enroll with ProcessType=Interactive so control-plane requests run at Interactive priority.",
            );
          },
        });

  const now = options.now ?? Date.now;

  const monitor = startEventLoopDelaySampler({
    now,
    thresholdMs: options.thresholdMs,
    onSample: ({ stall }) => {
      const work = takeEventLoopWorkWindowSnapshot();

      const resources = resourceTrace?.sample(
        now(),
        stall?.sampleGapMs ?? 0,
        stall !== null,
      );

      if (stall !== null) {
        const hasCandidate =
          work.longestSynchronousWorkWallMs !== null &&
          work.longestSynchronousWorkWallMs + stall.resolutionMs >=
            stall.maxDelayMs;

        options.logger.info(
          {
            ...stall,
            ...work,
            ...(resources === undefined ? {} : { resources }),
            stallAttribution: hasCandidate ? "candidate" : "unattributed",
            stallCauseCandidate: hasCandidate
              ? work.longestSynchronousWork
              : null,
          },
          "Event loop stalled",
        );
      }
    },
  });

  return {
    getProcessQosState() {
      return resourceTrace?.getProcessQosState() ?? null;
    },
    stop() {
      monitor.stop();
      resourceTrace?.stop();
    },
  };
}
