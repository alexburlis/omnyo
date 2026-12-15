import { afterEach, beforeEach, expect, it, vi } from "vitest";

class TestObserver {
  static supportedEntryTypes = ["navigation", "resource", "event", "longtask"];
  static instances: TestObserver[] = [];

  options?: PerformanceObserverInit;
  pending: PerformanceEntry[] = [];

  constructor(
    private readonly callback: (
      list: Pick<PerformanceObserverEntryList, "getEntries">,
    ) => void,
  ) {
    TestObserver.instances.push(this);
  }

  observe(options: PerformanceObserverInit): void {
    this.options = options;
  }

  takeRecords(): PerformanceEntry[] {
    return this.pending.splice(0);
  }

  deliver(entries: PerformanceEntry[]): void {
    this.callback({ getEntries: () => entries });
  }
}

function entry(
  entryType: string,
  duration: number,
  fields: Record<string, unknown> = {},
): PerformanceEntry {
  return {
    entryType,
    duration,
    startTime: 50,
    name: "private-name",
    toJSON: () => ({}),
    ...fields,
  };
}

function observer(type: string): TestObserver {
  return TestObserver.instances.find(
    (instance) => instance.options?.type === type,
  )!;
}

beforeEach(() => {
  TestObserver.instances = [];
  TestObserver.supportedEntryTypes = [
    "navigation",
    "resource",
    "event",
    "longtask",
  ];
  vi.stubGlobal("PerformanceObserver", TestObserver);
  vi.stubGlobal("window", { location: { origin: "https://omnyo.example" } });
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reports only timings over 300 ms and exposes safe first-party resource labels", async () => {
  const { installSlowOperationDiagnostics } =
    await import("./slow-operation-diagnostics");

  installSlowOperationDiagnostics();
  installSlowOperationDiagnostics();

  expect(TestObserver.instances).toHaveLength(4);
  expect(observer("event").options).toEqual({
    type: "event",
    buffered: true,
    durationThreshold: 296,
  });

  observer("resource").deliver([
    entry("resource", 300),
    entry("resource", 30000, {
      name: "https://omnyo.example/api/v1/threads/private-thread-id/events/wait?after=1",
      initiatorType: "fetch",
    }),
    entry("resource", 340, {
      name: "https://omnyo.example/api/v1/threads/private-thread-id/timeline?secret=private-query",
      initiatorType: "fetch",
      responseStart: 350,
      responseEnd: 390,
    }),
    entry("resource", 301, {
      name: "https://third-party.example/private-file",
      initiatorType: "private-type",
      responseStart: 0,
      responseEnd: 351,
    }),
  ]);
  observer("longtask").pending.push(entry("longtask", 301));

  expect(window.__omnyoSlowOperations?.()).toEqual({
    thresholdMs: 300,
    observedEntryTypes: ["navigation", "resource", "event", "longtask"],
    evictedSamples: 0,
    samples: [
      {
        kind: "resource",
        operation: "thread timeline",
        startMs: 50,
        durationMs: 340,
        timeToFirstByteMs: 300,
        downloadMs: 40,
      },
      { kind: "resource", operation: "resource", startMs: 50, durationMs: 301 },
      {
        kind: "main-thread",
        operation: "long task",
        startMs: 50,
        durationMs: 301,
      },
    ],
  });
  expect(window.__omnyoSlowOperations?.().samples).toHaveLength(3);
});

it("keeps the slowest event per interaction and bounds retained samples", async () => {
  const { installSlowOperationDiagnostics } =
    await import("./slow-operation-diagnostics");

  installSlowOperationDiagnostics();

  const interaction = {
    name: "keydown",
    interactionId: 7,
    target: { textContent: "private content" },
    processingStart: 100,
    processingEnd: 130,
  };

  observer("event").deliver([
    entry("event", 312, interaction),
    entry("event", 320, interaction),
    entry("event", 360, { ...interaction, interactionId: 0 }),
  ]);
  expect(window.__omnyoSlowOperations?.().samples).toEqual([
    {
      kind: "interaction",
      operation: "keyboard input",
      startMs: 50,
      durationMs: 320,
      inputDelayMs: 50,
      handlerMs: 30,
      presentationDelayMs: 240,
    },
  ]);

  observer("longtask").deliver(
    Array.from({ length: 101 }, (_, index) =>
      entry("longtask", 301, { startTime: index }),
    ),
  );
  const snapshot = window.__omnyoSlowOperations?.();
  expect(snapshot?.samples).toHaveLength(100);
  expect(snapshot?.samples[0]?.startMs).toBe(1);
  expect(snapshot?.evictedSamples).toBe(2);
});

it("uses the initial route signal even on browsers without performance observers", async () => {
  vi.stubGlobal("PerformanceObserver", undefined);

  const { installSlowOperationDiagnostics } =
    await import("./slow-operation-diagnostics");

  const { markRouteContentPainted } = await import("./route-content-paint");
  vi.spyOn(performance, "now").mockReturnValue(450);

  installSlowOperationDiagnostics();
  markRouteContentPainted();
  markRouteContentPainted();

  expect(window.__omnyoSlowOperations?.()).toEqual({
    thresholdMs: 300,
    observedEntryTypes: [],
    evictedSamples: 0,
    samples: [
      {
        kind: "startup",
        operation: "initial route ready",
        startMs: 0,
        durationMs: 450,
      },
    ],
  });
});
