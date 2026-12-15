const SLOW_OPERATION_MS = 300;

const SAMPLE_LIMIT = 100;

const entryTypes = ["navigation", "resource", "event", "longtask"] as const;

type EntryType = (typeof entryTypes)[number];

interface SlowOperationSample {
  operation: string;
  startMs: number;
  durationMs: number;
  kind: "navigation" | "resource" | "interaction" | "main-thread" | "startup";
  timeToFirstByteMs?: number;
  downloadMs?: number;
  inputDelayMs?: number;
  handlerMs?: number;
  presentationDelayMs?: number;
}

interface SlowOperationSnapshot {
  thresholdMs: number;
  observedEntryTypes: readonly EntryType[];
  evictedSamples: number;
  samples: readonly SlowOperationSample[];
}

declare global {
  interface Window {
    __omnyoSlowOperations?: () => SlowOperationSnapshot;
  }
}

const apiOperations: ReadonlyArray<readonly [RegExp, string]> = [
  [/^threads\/[^/]+\/timeline(?:\/|$)/, "thread timeline"],
  [/^threads\/[^/]+\/send$/, "send message"],
  [/^threads\/[^/]+\/shelve$/, "shelf move"],
  [/^threads(?:\/|$)/, "threads API"],
  [/^submissions(?:\/|$)/, "submissions API"],
  [/^projects(?:\/|$)/, "projects API"],
  [/^environments(?:\/|$)/, "environments API"],
  [/^plugins\/[^/]+\/rpc(?:\/|$)/, "plugin RPC"],
  [/^plugins(?:\/|$)/, "plugins API"],
  [/^system(?:\/|$)/, "system API"],
];

const resourceTypes = [
  "fetch",
  "xmlhttprequest",
  "script",
  "link",
  "css",
  "img",
  "image",
  "iframe",
  "video",
  "audio",
];

function classifyResource(
  entry: PerformanceResourceTiming,
): string | undefined {
  const origin = window.location.origin;
  const apiPrefix = `${origin}/api/v1/`;

  if (entry.name.startsWith(apiPrefix)) {
    const path = entry.name.slice(apiPrefix.length).split(/[?#]/, 1)[0]!;

    if (/^threads\/[^/]+\/events\/wait$/u.test(path)) return undefined;

    return (
      apiOperations.find(([pattern]) => pattern.test(path))?.[1] ?? "Omnyo API"
    );
  }

  if (entry.name.startsWith(`${origin}/assets/`)) return "app asset";

  return (
    resourceTypes.find((type) => type === entry.initiatorType) ?? "resource"
  );
}

function networkPhases(entry: PerformanceResourceTiming) {
  // INVARIANT: Browsers may hide cross-origin response timestamps.
  if (
    entry.responseStart <= 0 ||
    entry.responseStart < entry.startTime ||
    entry.responseEnd < entry.responseStart
  ) {
    return {};
  }

  return {
    timeToFirstByteMs: entry.responseStart - entry.startTime,
    downloadMs: entry.responseEnd - entry.responseStart,
  };
}

function isSlow(durationMs: number): boolean {
  return Number.isFinite(durationMs) && durationMs > SLOW_OPERATION_MS;
}

let recordSample: ((sample: SlowOperationSample) => void) | undefined;

export function recordInitialRouteReady(): void {
  if (recordSample === undefined) return;

  const durationMs = performance.now();

  if (isSlow(durationMs)) {
    recordSample({
      kind: "startup",
      operation: "initial route ready",
      startMs: 0,
      durationMs,
    });
  }
}

export function installSlowOperationDiagnostics(): void {
  if (typeof window === "undefined" || window.__omnyoSlowOperations) return;

  const samples: Array<{
    sample: SlowOperationSample;
    interactionId?: number;
  }> = [];

  const observers: PerformanceObserver[] = [];
  const observedEntryTypes: EntryType[] = [];
  let evictedSamples = 0;

  const record = (sample: SlowOperationSample, interactionId?: number) => {
    if (interactionId !== undefined) {
      const existing = samples.find(
        (item) => item.interactionId === interactionId,
      );

      if (existing !== undefined) {
        if (sample.durationMs > existing.sample.durationMs)
          existing.sample = sample;

        return;
      }
    }

    if (samples.length === SAMPLE_LIMIT) {
      samples.shift();
      evictedSamples += 1;
    }

    samples.push({ sample, interactionId });
  };

  const consume = (entries: readonly PerformanceEntry[]) => {
    for (const entry of entries) {
      if (!isSlow(entry.duration)) continue;

      const timing = { startMs: entry.startTime, durationMs: entry.duration };

      switch (entry.entryType) {
        case "navigation":
          record({
            ...timing,
            kind: "navigation",
            operation: "document load",
            ...networkPhases(entry as PerformanceNavigationTiming),
          });
          break;
        case "resource": {
          const resource = entry as PerformanceResourceTiming;
          const operation = classifyResource(resource);

          if (!operation) break;
          record({
            ...timing,
            kind: "resource",
            operation,
            ...networkPhases(resource),
          });
          break;
        }

        case "event": {
          const event = entry as PerformanceEventTiming;

          if (!event.interactionId) break;

          const inputDelayMs = event.processingStart - entry.startTime;
          const handlerMs = event.processingEnd - event.processingStart;
          record(
            {
              ...timing,
              kind: "interaction",
              operation: entry.name.startsWith("key")
                ? "keyboard input"
                : "pointer input",
              inputDelayMs,
              handlerMs,
              presentationDelayMs: Math.max(
                0,
                entry.duration - inputDelayMs - handlerMs,
              ),
            },
            event.interactionId,
          );
          break;
        }

        case "longtask":
          record({ ...timing, kind: "main-thread", operation: "long task" });
          break;
      }
    }
  };

  for (const type of entryTypes) {
    if (
      typeof PerformanceObserver === "undefined" ||
      !PerformanceObserver.supportedEntryTypes?.includes(type)
    ) {
      continue;
    }

    const observer = new PerformanceObserver((list) =>
      consume(list.getEntries()),
    );

    try {
      observer.observe({
        type,
        buffered: true,
        // INVARIANT: Event Timing reports duration in 8 ms increments.
        ...(type === "event" ? { durationThreshold: 296 } : {}),
      });
    } catch {
      observer.disconnect();
      continue;
    }

    observers.push(observer);
    observedEntryTypes.push(type);
  }

  recordSample = record;
  window.__omnyoSlowOperations = () => {
    for (const observer of observers) consume(observer.takeRecords());

    return {
      thresholdMs: SLOW_OPERATION_MS,
      observedEntryTypes: [...observedEntryTypes],
      evictedSamples,
      samples: samples.map(({ sample }) => ({ ...sample })),
    };
  };
}
