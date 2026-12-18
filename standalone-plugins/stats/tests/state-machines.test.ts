import assert from "node:assert/strict";
import { createFakePluginHost, makeThreadResponse } from "@omnyo/plugin-sdk/testing";
import { Collector } from "../lib/collector.ts";
import {
  decodeStateV2,
  encodeStateV2,
  fold,
  initialState,
  parseStateV2,
  stateSchema,
} from "../lib/fold.ts";
import {
  deferHiddenCoalescer,
  initialStatsPanelState,
  isReportLoading,
  queryInput,
  reportError,
  reportSnapshot,
  resolveStyleLoadState,
  scheduleVisibleCoalescer,
  statsPanelReducer,
  type CoalescerState,
  type StyleLoadState,
} from "../lib/panel-state.ts";
import {
  emptyCounters,
  type CommitPart,
  type CounterUsage,
  type FoldLedger,
  type Report,
  type Summary,
  type TurnScope,
} from "../contract.ts";

function deferred() {
  let resolve = () => {};

  const done = new Promise<void>((complete) => {
    resolve = complete;
  });

  return { done, resolve };
}

function makeLedger(): FoldLedger {
  const scopes = new Map<string, TurnScope>();
  const streams = new Map<string, CounterUsage>();

  return {
    scope: (turnId) => scopes.get(turnId) ?? null,
    saveScope: (turnId, value) => {
      scopes.set(turnId, value);
    },
    stream: (key) => streams.get(key) ?? null,
    saveStream: (key, value) => {
      streams.set(key, value);
    },
  };
}

function makeSummary(asOf: number): Summary {
  return {
    asOf,
    running: 0,
    activeChats: 0,
    nestedAgents: 0,
    mainChats: 0,
    subagentChats: 0,
    unknownChats: 0,
    tps5m: 0,
    output5m: 0,
    allTime: emptyCounters(),
    collectionStart: asOf,
    lastIngestAt: asOf,
    observedSeconds5m: 0,
    liveReady: true,
  };
}

function makeReport(asOf: number): Report {
  const summary = makeSummary(asOf);

  return {
    asOf,
    from: asOf - 60_000,
    to: asOf,
    resolutionSeconds: 60,
    counters: emptyCounters(),
    groups: [],
    facets: [],
    groupCount: 0,
    nextOffset: null,
    series: [],
    speeds: [],
    summary,
    health: {
      databasePath: ":memory:",
      databaseBytes: 0,
      walBytes: 0,
      cohorts: 0,
      chats: 0,
      minuteRows: 0,
      dailyRows: 0,
      observationRows: 0,
      speedRows: 0,
      backfillPending: 0,
      queueDepth: 0,
      indexing: false,
      error: null,
      accountState: "disabled",
      accounts: [],
      retention: "retained",
      lastMaintenanceAt: null,
      sourcePages: 0,
      sourceEvents: 0,
      roleReadFailures: 0,
      lastPageMs: 0,
    },
    medianWindowDays: 30,
  };
}

async function testIndexingAfterIdlePause() {
  let listCalls = 0;
  let listGate: ReturnType<typeof deferred> | null = null;
  let eventGate: ReturnType<typeof deferred> | null = null;
  let eventEntered = deferred();
  const idleReached = deferred();

  const host = createFakePluginHost({
    pluginId: "stats",
    sdk: {
      hosts: { list: async () => [] },
      projects: { list: async () => [] },
      plugins: { list: async () => ({ plugins: [] }) },
      threads: {
        list: async (args) => {
          listCalls += 1;

          if (listCalls === 2) queueMicrotask(() => idleReached.resolve());

          if (listGate && !args?.archived) await listGate.done;

          return [];
        },
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, providerId: "codex" }),
        events: {
          list: async () => {
            if (eventGate) {
              eventEntered.resolve();
              await eventGate.done;
            }

            return [];
          },
        },
      },
    },
  });

  const collector = new Collector(host.api);
  const controller = new AbortController();
  const run = collector.start(controller.signal);

  try {
    await idleReached.done;

    while (collector.health().indexing) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.equal(collector.health().indexing, false);

    eventGate = deferred();
    eventEntered = deferred();

    const emitted = host.harness.emitThreadEvent("experimental_thread.events", {
      thread: makeThreadResponse({ id: "thr_after_idle", providerId: "codex", status: "active" }),
      sequence: 1,
      experimental_eventTypes: ["thread/tokenUsage/updated"],
      experimental_coveredSequence: { from: 1, to: 1 },
    });

    await eventEntered.done;
    assert.equal(collector.health().indexing, true);
    eventGate.resolve();
    await emitted;
    eventGate = null;

    while (collector.health().indexing) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.equal(collector.health().indexing, false);

    listGate = deferred();
    collector.refresh();
    assert.equal(collector.health().indexing, true);
    listGate.resolve();

    while (collector.health().indexing) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.equal(collector.health().indexing, false);
  } finally {
    listGate?.resolve();
    eventGate?.resolve();
    controller.abort();
    await run.catch(() => {});
    await host.harness.dispose();
  }
}

async function testRefreshMidDiscoverDoesNotSkipActiveThreads() {
  const activeThreads = Array.from({ length: 100 }, (_, index) =>
    makeThreadResponse({ id: `act_${index}`, providerId: "codex", status: "idle" }),
  );

  const page2Entered = deferred();
  const page2Release = deferred();
  let phase: "gen1" | "gen2" = "gen1";
  let seenFresh = false;

  const host = createFakePluginHost({
    pluginId: "stats",
    sdk: {
      hosts: { list: async () => [] },
      projects: { list: async () => [] },
      plugins: { list: async () => ({ plugins: [] }) },
      threads: {
        list: async (args) => {
          const archived = args?.archived ?? false;
          const offset = args?.offset ?? 0;

          if (phase === "gen1") {
            if (!archived && offset === 0) return activeThreads;

            if (!archived && offset === 100) {
              page2Entered.resolve();
              await page2Release.done;

              return [];
            }

            return [];
          }

          if (!archived && offset === 0) {
            seenFresh = true;

            return [makeThreadResponse({ id: "act_fresh", providerId: "codex", status: "idle" })];
          }

          return [];
        },
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, providerId: "codex" }),
        events: { list: async () => [] },
      },
    },
  });

  const collector = new Collector(host.api);
  const controller = new AbortController();
  const run = collector.start(controller.signal);

  try {
    await page2Entered.done;
    phase = "gen2";
    collector.refresh();
    page2Release.resolve();

    const deadline = Date.now() + 3000;

    while (!seenFresh && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.equal(seenFresh, true);
  } finally {
    page2Release.resolve();
    controller.abort();
    await run.catch(() => {});
    await host.harness.dispose();
  }
}

async function testQueueFullDoesNotRejectActiveReadingAck() {
  const readingEntered = deferred();
  const readingRelease = deferred();
  const idleReached = deferred();
  let listCalls = 0;

  const activeThread = makeThreadResponse({
    id: "thr_active",
    providerId: "codex",
    status: "active",
  });

  const host = createFakePluginHost({
    pluginId: "stats",
    sdk: {
      hosts: { list: async () => [] },
      projects: { list: async () => [] },
      plugins: { list: async () => ({ plugins: [] }) },
      threads: {
        list: async () => {
          listCalls += 1;

          if (listCalls === 2) queueMicrotask(() => idleReached.resolve());

          return [];
        },
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, providerId: "codex" }),
        events: {
          list: async ({ threadId }) => {
            if (threadId === "thr_active") {
              readingEntered.resolve();
              await readingRelease.done;
            }

            return [];
          },
        },
      },
    },
  });

  const collector = new Collector(host.api);
  const controller = new AbortController();
  const run = collector.start(controller.signal);

  try {
    await idleReached.done;

    const first = host.harness.emitThreadEvent("experimental_thread.events", {
      thread: activeThread,
      sequence: 1,
      experimental_eventTypes: ["thread/tokenUsage/updated"],
      experimental_coveredSequence: { from: 1, to: 1 },
    });

    await readingEntered.done;

    const queued: Promise<{ errors: unknown[] }>[] = [];

    for (let index = 0; index < 1000; index += 1) {
      queued.push(
        host.harness.emitThreadEvent("experimental_thread.events", {
          thread: { ...activeThread, id: `thr_fill_${index}`, status: "idle" },
          sequence: 1,
        }),
      );
    }

    assert.equal(collector.health().queueDepth, 1000);

    const overflowSameThread = await host.harness.emitThreadEvent("experimental_thread.events", {
      thread: activeThread,
      sequence: 2,
      experimental_eventTypes: ["thread/tokenUsage/updated"],
      experimental_coveredSequence: { from: 2, to: 2 },
    });

    assert.equal(overflowSameThread.errors.length, 1);

    readingRelease.resolve();
    const firstResult = await first;
    assert.equal(firstResult.errors.length, 0);
    assert.equal(collector.store.cursor("thr_active").seq, 1);
    controller.abort();
    await run.catch(() => {});
  } finally {
    readingRelease.resolve();
    controller.abort();
    await run.catch(() => {});
    await host.harness.dispose();
  }
}

async function testAccountRosterClearedAndDisposedGuards() {
  let failRpc = false;

  const host = createFakePluginHost({
    pluginId: "stats",
    sdk: {
      hosts: { list: async () => [] },
      projects: { list: async () => [] },
      plugins: {
        list: async () => ({
          plugins: [
            {
              id: "account-pool",
              name: "Account Pool",
              version: "1.0.0",
              enabled: true,
              configured: true,
              capabilities: [],
            },
          ],
        }),
        callRpc: async () => {
          if (failRpc) throw new Error("RPC failed");

          return { accounts: [{ id: "acc-1", label: "Account 1", provider: "codex" }] };
        },
      },
      threads: {
        list: async () => [],
        get: async ({ threadId }) => makeThreadResponse({ id: threadId, providerId: "codex" }),
        events: { list: async () => [] },
      },
    },
  });

  const collector = new Collector(host.api);
  const firstController = new AbortController();
  const firstRun = collector.start(firstController.signal);

  try {
    const deadline = Date.now() + 2000;

    while (collector.health().accounts.length === 0 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.equal(collector.health().accounts.length, 1);
    firstController.abort();
    await firstRun.catch(() => {});

    failRpc = true;
    const secondController = new AbortController();
    const secondRun = collector.start(secondController.signal);

    const deadline2 = Date.now() + 2000;

    while (!collector.health().accountState.includes("unavailable") && Date.now() < deadline2) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    assert.deepEqual(collector.health().accounts, []);
    secondController.abort();
    await secondRun.catch(() => {});

    collector.store.touchChat({
      id: "probe-chat",
      title: "Probe Chat",
      machineName: "m",
      projectName: "p",
      deleted: false,
      archived: false,
      chatRole: "unknown",
      roleProbeStatus: "failed",
    });
    assert.equal(collector.store.chatRole("probe-chat").roleProbeStatus, "failed");
    collector.store.retryRoleFailures();
    assert.equal(collector.store.chatRole("probe-chat").roleProbeStatus, "unchecked");
  } finally {
    await host.harness.dispose();
  }

  await collector.start(new AbortController().signal);
  collector.refresh();

  const afterDispose = await host.harness.emitThreadEvent("thread.active", {
    thread: makeThreadResponse({ id: "thr_late", providerId: "codex", status: "active" }),
  });

  assert.equal(afterDispose.errors.length, 1);
}

function testFoldTaintedTurnBehavior() {
  const cohort = {
    machine: "m1",
    project: "p1",
    chat: "c1",
    provider: "codex",
    model: "",
    effort: "",
    mode: "",
    account: "",
    chatRole: "main" as const,
    agentRole: "unknown" as const,
  };

  const state = initialState(cohort);
  const parts = new Map<string, CommitPart>();
  const ledger = makeLedger();

  fold(
    state,
    {
      id: "e1",
      threadId: "c1",
      seq: 1,
      createdAt: 1000,
      scope: { kind: "thread" },
      type: "client/turn/requested",
      data: {
        direction: "outbound",
        requestId: "req1",
        source: "tell",
        initiator: "user",
        senderThreadId: null,
        input: [],
        request: { method: "turn/start", params: {} },
        target: { kind: "new-turn" },
        execution: {
          model: "gpt-5",
          reasoningLevel: "low",
          serviceTier: "default",
          permissionMode: "full",
          source: "client/turn/requested",
        },
      },
    },
    parts,
    ledger,
  );

  fold(
    state,
    {
      id: "e2",
      threadId: "c1",
      seq: 2,
      createdAt: 1000,
      scope: { kind: "turn", turnId: "t1" },
      type: "turn/started",
      data: { providerThreadId: "s1" },
    },
    parts,
    ledger,
  );

  fold(
    state,
    {
      id: "e3",
      threadId: "c1",
      seq: 3,
      createdAt: 1001,
      scope: { kind: "turn", turnId: "t1" },
      type: "turn/input/accepted",
      data: { providerThreadId: "s1", clientRequestId: "req1" },
    },
    parts,
    ledger,
  );

  assert.equal(state.turn?.kind, "measuring");

  fold(
    state,
    {
      id: "e4",
      threadId: "c1",
      seq: 4,
      createdAt: 1100,
      scope: { kind: "turn", turnId: "t1" },
      type: "item/started",
      data: {
        providerThreadId: "s1",
        item: {
          type: "toolCall",
          id: "tool-1",
          server: "s",
          tool: "t",
          arguments: {},
          status: "pending",
        },
      },
    },
    parts,
    ledger,
  );

  fold(
    state,
    {
      id: "e5",
      threadId: "c1",
      seq: 5,
      createdAt: 1200,
      scope: { kind: "turn", turnId: "t1" },
      type: "item/completed",
      data: {
        providerThreadId: "s1",
        item: {
          type: "toolCall",
          id: "tool-1",
          server: "s",
          tool: "t",
          arguments: {},
          status: "completed",
        },
      },
    },
    parts,
    ledger,
  );

  fold(
    state,
    {
      id: "e5b",
      threadId: "c1",
      seq: 6,
      createdAt: 1250,
      scope: { kind: "turn", turnId: "t1" },
      type: "item/started",
      data: {
        providerThreadId: "s1",
        item: {
          type: "toolCall",
          id: "tool-open",
          server: "s",
          tool: "t",
          arguments: {},
          status: "pending",
        },
      },
    },
    parts,
    ledger,
  );

  assert.equal(state.turn?.kind, "measuring");

  if (state.turn?.kind === "measuring") {
    assert.equal(state.turn.intervals.length, 1);
    assert.equal(Object.keys(state.turn.open).length, 1);

    const concurrent = decodeStateV2(encodeStateV2(state));
    const concurrentParts = new Map<string, CommitPart>();

    const counters = {
      inputTokens: 10,
      outputTokens: 4,
      cachedInputTokens: 0,
      reasoningOutputTokens: 0,
      totalTokens: 14,
    };

    fold(
      concurrent,
      {
        id: "parallel",
        threadId: "c1",
        seq: 7,
        createdAt: 1275,
        scope: { kind: "turn", turnId: "t1" },
        type: "thread/tokenUsage/updated",
        data: {
          providerThreadId: "s1",
          tokenUsage: { total: counters, last: counters, modelContextWindow: null },
        },
      },
      concurrentParts,
      ledger,
    );
    assert.equal(concurrent.turn?.kind, "tainted");
    assert.equal(concurrent.turn?.output, 4);
    assert.equal([...concurrentParts.values()][0].observations[0].counters.output, 4);
  }

  fold(
    state,
    {
      id: "e6",
      threadId: "c1",
      seq: 7,
      createdAt: 1300,
      scope: { kind: "turn", turnId: "t1" },
      type: "provider/modelFallback",
      data: {
        providerThreadId: "s1",
        originalModel: "gpt-5",
        fallbackModel: "gpt-4",
        reason: "provider",
        message: "fallback",
      },
    },
    parts,
    ledger,
  );

  assert.equal(state.turn?.kind, "tainted");

  if (state.turn) {
    assert.equal("open" in state.turn, false);
    assert.equal("intervals" in state.turn, false);
  }

  const encodedTainted = encodeStateV2(state);
  assert.deepEqual(encodedTainted.turn?.open, {});
  assert.deepEqual(encodedTainted.turn?.intervals, []);
  const roundTripped = parseStateV2(JSON.stringify(encodedTainted));
  assert.equal(roundTripped.turn?.kind, "tainted");

  fold(
    state,
    {
      id: "e7",
      threadId: "c1",
      seq: 8,
      createdAt: 1500,
      scope: { kind: "turn", turnId: "t1" },
      type: "turn/completed",
      data: { providerThreadId: "s1", status: "completed" },
    },
    parts,
    ledger,
  );

  const partValues = [...parts.values()];
  assert.equal(
    partValues.reduce((sum, item) => sum + item.samples.length, 0),
    0,
  );
  assert.equal(
    partValues.reduce(
      (sum, item) =>
        sum + item.observations.reduce((oSum, o) => oSum + o.counters.measuredTurns, 0),
      0,
    ),
    0,
  );
  assert.equal(
    partValues.reduce(
      (sum, item) => sum + item.observations.reduce((oSum, o) => oSum + o.counters.toolCalls, 0),
      0,
    ),
    1,
  );

  const legacyUnattributed = stateSchema.parse({
    version: 2,
    cohort,
    turn: {
      id: "t-legacy",
      session: "s1",
      at: 1000,
      output: 50,
      usage: true,
      uncertain: false,
      attributed: false,
      cohort,
      open: { "tool:x": 1000 },
      intervals: [[1000, 1100]],
    },
    requests: {
      reqPending: { model: "m", effort: "low", mode: "default", steer: false, turnId: null },
      reqBound: { model: "m", effort: "low", mode: "default", steer: false, turnId: "t-legacy" },
    },
    native: {},
    context: null,
  });

  const decodedLegacy = decodeStateV2(legacyUnattributed);
  assert.equal(decodedLegacy.turn?.kind, "tainted");
  assert.equal(decodedLegacy.requests.reqPending?.kind, "pending");
  assert.equal(decodedLegacy.requests.reqBound?.kind, "bound");
}

function testStatsPanelStateMachines() {
  let state = statsPanelReducer(initialStatsPanelState, {
    type: "SET_SEARCH_DRAFT",
    searchDraft: "claude",
  });

  state = statsPanelReducer(state, { type: "COMMIT_SEARCH" });
  assert.equal(queryInput(state.query).search, "claude");

  const afterFilter = statsPanelReducer(state, {
    type: "ADD_FILTER",
    dimension: "model",
    key: "claude-sonnet",
    label: "Claude Sonnet",
  });

  assert.equal(afterFilter.query.search, "");
  assert.equal(afterFilter.query.searchDraft, "");
  assert.equal(afterFilter.query.offset, 0);
  assert.deepEqual(queryInput(afterFilter.query).filters, { model: "claude-sonnet" });

  let withFacetSearch = statsPanelReducer(state, { type: "SET_OFFSET", offset: 50 });
  withFacetSearch = statsPanelReducer(withFacetSearch, {
    type: "INSPECT_FACET",
    dimension: "provider",
    key: "anthropic",
    label: "Anthropic",
  });
  assert.equal(withFacetSearch.query.search, "");
  assert.equal(withFacetSearch.query.searchDraft, "");
  assert.equal(withFacetSearch.query.groupBy, "provider");
  assert.equal(withFacetSearch.query.offset, 0);

  let withLiveError = statsPanelReducer(state, {
    type: "REPORT_LOAD_FAILED",
    error: "Report failed",
  });

  withLiveError = statsPanelReducer(withLiveError, {
    type: "SUMMARY_FAILED",
    error: "Live failed",
  });
  assert.equal(reportError(withLiveError.load), "Report failed");
  assert.equal(withLiveError.liveError, "Live failed");
  assert.equal(isReportLoading(withLiveError.load), false);

  const reloading = statsPanelReducer(withLiveError, { type: "REPORT_LOAD_STARTED" });
  assert.equal(isReportLoading(reloading.load), true);

  const report = makeReport(1_000_000);

  const loaded = statsPanelReducer(reloading, {
    type: "REPORT_LOADED",
    snapshot: { key: "k1", report, groupBy: "model", offset: 0 },
  });

  assert.equal(reportError(loaded.load), null);
  assert.equal(loaded.liveError, null);
  assert.equal(isReportLoading(loaded.load), false);
  assert.equal(reportSnapshot(loaded.load)?.report, report);

  let coalescer: CoalescerState<number> = { kind: "idle" };
  coalescer = deferHiddenCoalescer(coalescer, "summary", () => {});
  assert.deepEqual(coalescer, { kind: "deferred_hidden", mode: "summary" });
  coalescer = deferHiddenCoalescer(coalescer, "report", () => {});
  assert.deepEqual(coalescer, { kind: "deferred_hidden", mode: "report" });
  coalescer = scheduleVisibleCoalescer(coalescer, "summary", () => 42);
  assert.deepEqual(coalescer, { kind: "scheduled", mode: "report", timer: 42 });

  const readyStyle: StyleLoadState = { kind: "ready", pluginId: "stats" };
  assert.equal(resolveStyleLoadState(readyStyle, "stats"), readyStyle);
  assert.deepEqual(resolveStyleLoadState(readyStyle, "other"), {
    kind: "loading",
    pluginId: "other",
  });
}

await testIndexingAfterIdlePause();

await testRefreshMidDiscoverDoesNotSkipActiveThreads();

await testQueueFullDoesNotRejectActiveReadingAck();

await testAccountRosterClearedAndDisposedGuards();

testFoldTaintedTurnBehavior();

testStatsPanelStateMachines();

console.log("PASS: state-machines regression suite");
