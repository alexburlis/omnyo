import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PromptInput } from "@omnyo/plugin-sdk/provider-bridge";
import {
  experimental_assembleCapturedThreadEvents as assembleCapturedThreadEvents,
  experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness,
} from "@omnyo/plugin-sdk/provider-bridge/testing";
import type {
  BridgeJsonRpcTestHarness,
  ThreadEvent,
} from "@omnyo/plugin-sdk/provider-bridge/testing";
import { handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

const THREAD_ID = "thr_zero_work_1";

let harness: BridgeJsonRpcTestHarness;

let workspaceDir: string;

let nextReqId = 1;

type RpcParams = Parameters<BridgeJsonRpcTestHarness["sendRequest"]>[2];

const compactCommandInput = (): PromptInput[] => [
  {
    type: "text",
    text: "/compact",
    mentions: [
      {
        start: 0,
        end: "/compact".length,
        resource: {
          kind: "command",
          trigger: "/",
          name: "compact",
          source: "command",
          origin: "builtin",
          label: "compact",
          argumentHint: null,
        },
      },
    ],
  },
];

const threadEvents = (): ThreadEvent[] =>
  assembleCapturedThreadEvents(harness.messages, "codex");

const eventsOf = (events: ThreadEvent[], type: ThreadEvent["type"]) =>
  events.filter((e) => e.type === type);

const firstTurnId = (events: ThreadEvent[]) => {
  const s = eventsOf(events, "turn/started")[0];

  return s?.scope.kind === "turn" ? s.scope.turnId : "";
};

async function waitForEvents(
  predicate: (events: ThreadEvent[]) => boolean,
): Promise<ThreadEvent[]> {
  const deadline = Date.now() + 15_000;

  while (Date.now() < deadline) {
    const events = threadEvents();

    if (predicate(events)) return events;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  throw new Error("Timed out waiting for thread events");
}

const rpc = async (method: string, params: RpcParams) => {
  const id = nextReqId++;

  harness.sendRequest(id, method, params);

  return harness.waitForResponse(id);
};

async function startSession(): Promise<string> {
  const response = await rpc("thread/start", {
    threadId: THREAD_ID,
    cwd: workspaceDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

  const providerThreadId = (
    response.result as { providerThreadId: string } | undefined
  )?.providerThreadId;

  if (typeof providerThreadId !== "string") {
    throw new Error(`thread/start failed: ${JSON.stringify(response)}`);
  }

  return providerThreadId;
}

const startTurn = (
  providerThreadId: string,
  input: string | PromptInput[],
  clientRequestId: string,
) =>
  rpc("turn/start", {
    threadId: THREAD_ID,
    providerThreadId,
    input:
      typeof input === "string"
        ? [{ type: "text", text: input, mentions: [] }]
        : input,
    clientRequestId,
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

const interruptTurn = (providerThreadId: string, activeTurnId = "turn-fx-1") =>
  rpc("thread/stop", {
    threadId: THREAD_ID,
    providerThreadId,
    intent: "interrupt",
    activeTurnId,
  });

const interruptRequests = (requestLogPath: string): { turnId: string }[] =>
  readFileSync(requestLogPath, "utf8")
    .split("\n")
    .filter((line) => line.includes('"method":"turn/interrupt"'))
    .map((line) => JSON.parse(line).params);

function configureScript(config: Record<string, unknown>): string {
  const requestLogPath = join(workspaceDir, "requests.jsonl");
  const scriptPath = join(workspaceDir, "script.json");

  writeFileSync(scriptPath, JSON.stringify({ requestLogPath, ...config }));
  stubFakeCodexAppServer(scriptPath);

  return requestLogPath;
}

beforeEach(() => {
  nextReqId = 1;
  workspaceDir = mkdtempSync(join(tmpdir(), "omnyo-codex-zero-work-ws-"));
  stubFakeCodexAppServer();
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  await rpc("thread/stop", {
    threadId: THREAD_ID,
    providerThreadId: "zero-work-cleanup",
    intent: "release",
    activeTurnId: null,
  }).catch(() => undefined);
  harness.restore();
  vi.unstubAllEnvs();
  rmSync(workspaceDir, { recursive: true, force: true });
});

it.each([
  [
    "/goal Fix the build",
    "thread/goal/set",
    { objective: "Fix the build", status: "active" },
  ],
  ["/goal pause", "thread/goal/set", { status: "paused" }],
  ["/goal resume", "thread/goal/set", { status: "active" }],
  ["/goal clear", "thread/goal/clear", {}],
  ["/goal", "thread/goal/get", {}],
] as const)(
  "dispatches %s as a native command with no duplicate turn",
  async (input, method, params) => {
    const log = configureScript({});
    const threadId = await startSession();
    const response = await startTurn(threadId, input, "creq_native2345");
    expect(response.error).toBeUndefined();

    const events = await waitForEvents((all) =>
      all.some((e) => e.type === "turn/completed"),
    );

    expect(eventsOf(events, "turn/input/accepted")).toHaveLength(1);

    if (method === "thread/goal/set") {
      expect(events).toContainEqual(
        expect.objectContaining({
          type: "thread/extensionState/updated",
          kind: "provider-codex/goal",
          payload: expect.objectContaining(params),
        }),
      );
    }

    const commands = readFileSync(log, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(
        ({ method }) =>
          method.startsWith("thread/goal/") || method === "turn/start",
      );

    expect(commands).toEqual([{ method, params: { threadId, ...params } }]);
  },
  15_000,
);

it("reports native goal rejection without submitting the command as chat text", async () => {
  const log = configureScript({ goalSetError: "Native goals disabled" });
  const threadId = await startSession();

  const response = await startTurn(
    threadId,
    "/goal Fix the build",
    "creq_native2345",
  );

  expect(response.error?.message).toContain("Native goals disabled");
  expect(readFileSync(log, "utf8")).not.toContain('"method":"turn/start"');
}, 15_000);

it("steers a goal command into the provider without steering it as text", async () => {
  const log = configureScript({});
  const providerThreadId = await startSession();
  await startTurn(providerThreadId, "/wait-for-interrupt", "creq_first23456");

  await waitForEvents((all) => all.some((e) => e.type === "turn/started"));

  const response = await rpc("turn/steer", {
    threadId: THREAD_ID,
    providerThreadId,
    expectedTurnId: "turn-fx-1",
    clientRequestId: "creq_steer23456",
    input: [{ type: "text", text: "/goal pause", mentions: [] }],
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

  expect(response.error).toBeUndefined();
  const requests = readFileSync(log, "utf8");
  expect(requests).toContain('"method":"thread/goal/set"');
  expect(requests).not.toContain('"method":"turn/steer"');
  await interruptTurn(providerThreadId);
}, 15_000);

it("settles a prompt the app-server accepts without any turn activity", async () => {
  const providerThreadId = await startSession();

  await startTurn(providerThreadId, "/clear", "creq_zerwrk2345");

  const events = await waitForEvents((all) =>
    all.some((e) => e.type === "turn/completed"),
  );

  const completed = eventsOf(events, "turn/completed");
  const turnId = firstTurnId(events);
  expect(eventsOf(events, "turn/started")).toHaveLength(1);
  expect(completed).toHaveLength(1);
  expect(turnId).not.toBe("");
  expect(completed[0]).toMatchObject({
    status: "completed",
    scope: { kind: "turn", turnId },
  });
  expect(completed[0]).not.toHaveProperty("providerCheckpointId");
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({
      clientRequestId: "creq_zerwrk2345",
      scope: { kind: "turn", turnId },
    }),
  ]);
}, 30_000);

it("preserves the native checkpoint when thread/stop interrupts a turn", async () => {
  const providerThreadId = await startSession();

  await startTurn(providerThreadId, "/wait-for-interrupt", "creq_a2b3c4d5e6");
  await waitForEvents((events) =>
    events.some((e) => e.type === "turn/started"),
  );
  await interruptTurn(providerThreadId);

  const events = await waitForEvents((all) =>
    all.some((e) => e.type === "turn/completed" && e.status === "interrupted"),
  );

  expect(events).toContainEqual(
    expect.objectContaining({
      type: "turn/completed",
      status: "interrupted",
      providerCheckpointId: "turn-fx-1",
    }),
  );
}, 30_000);

it("keeps one lifecycle when turn/started lags the turn/start response past the grace window", async () => {
  const providerThreadId = await startSession();

  await startTurn(providerThreadId, "/late-start", "creq_atestart23");

  const events = await waitForEvents((all) =>
    all.some((e) => e.type === "turn/completed"),
  );

  await new Promise((resolve) => setTimeout(resolve, 500));
  const settledEvents = threadEvents();
  const completed = eventsOf(settledEvents, "turn/completed");
  const turnId = firstTurnId(settledEvents);
  expect(eventsOf(settledEvents, "turn/started")).toHaveLength(1);
  expect(completed).toHaveLength(1);
  expect(turnId).not.toBe("");
  expect(completed[0]).toMatchObject({
    status: "completed",
    providerCheckpointId: "turn-fx-1",
    scope: { kind: "turn", turnId },
  });
  expect(settledEvents.some((e) => e.type === "item/agentMessage/delta")).toBe(
    true,
  );
  expect(eventsOf(settledEvents, "turn/input/accepted")).toEqual([
    expect.objectContaining({
      clientRequestId: "creq_atestart23",
      scope: { kind: "turn", turnId },
    }),
  ]);
  expect(events.length).toBeGreaterThan(0);
}, 30_000);

it("settles a response-proved turn as failed when codex dies before turn/started", async () => {
  const providerThreadId = await startSession();

  await startTurn(providerThreadId, "/respond-then-exit", "creq_dies234567");

  const events = await waitForEvents((all) =>
    all.some((e) => e.type === "turn/completed"),
  );

  const completed = eventsOf(events, "turn/completed");
  const turnId = firstTurnId(events);
  expect(eventsOf(events, "turn/started")).toHaveLength(1);
  expect(completed).toHaveLength(1);
  expect(turnId).not.toBe("");
  expect(completed[0]).toMatchObject({
    status: "failed",
    scope: { kind: "turn", turnId },
  });
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({
      clientRequestId: "creq_dies234567",
      scope: { kind: "turn", turnId },
    }),
  ]);
}, 30_000);

it("settles a turn the turn/start response reports as already completed", async () => {
  const providerThreadId = await startSession();

  await startTurn(providerThreadId, "/respond-completed", "creq_instdn2345");

  const events = await waitForEvents((all) =>
    all.some((e) => e.type === "turn/completed"),
  );

  const completed = eventsOf(events, "turn/completed");
  const turnId = firstTurnId(events);
  expect(eventsOf(events, "turn/started")).toHaveLength(1);
  expect(completed).toHaveLength(1);
  expect(turnId).not.toBe("");
  expect(completed[0]).toMatchObject({
    status: "completed",
    providerCheckpointId: "turn-fx-1",
    scope: { kind: "turn", turnId },
  });
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({
      clientRequestId: "creq_instdn2345",
      scope: { kind: "turn", turnId },
    }),
  ]);
}, 30_000);

it("acknowledges a dispatch codex steers into the already-running turn", async () => {
  const providerThreadId = await startSession();

  await startTurn(providerThreadId, "/wait-for-interrupt", "creq_first23456");
  await waitForEvents((events) =>
    events.some((e) => e.type === "turn/started"),
  );
  await startTurn(providerThreadId, "/steer-into-active", "creq_steer23456");

  const events = await waitForEvents(
    (all) => eventsOf(all, "turn/input/accepted").length === 2,
  );

  const turnId = firstTurnId(events);
  expect(eventsOf(events, "turn/started")).toHaveLength(1);
  expect(turnId).not.toBe("");
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({
      clientRequestId: "creq_first23456",
      scope: { kind: "turn", turnId },
    }),
    expect.objectContaining({
      clientRequestId: "creq_steer23456",
      scope: { kind: "turn", turnId },
    }),
  ]);
  expect(eventsOf(events, "turn/completed")).toEqual([]);

  await interruptTurn(providerThreadId);
  await waitForEvents((all) =>
    all.some((e) => e.type === "turn/completed" && e.status === "interrupted"),
  );
}, 30_000);

it("does not resurrect a response-opened turn settled before its turn/started arrives", async () => {
  const providerThreadId = await startSession();

  await startTurn(
    providerThreadId,
    "/interrupt-before-start",
    "creq_prestart23",
  );
  await waitForEvents((events) =>
    events.some((e) => e.type === "turn/started"),
  );
  await interruptTurn(providerThreadId);
  await new Promise((resolve) => setTimeout(resolve, 200));

  const events = threadEvents();
  const completed = eventsOf(events, "turn/completed");
  const turnId = firstTurnId(events);
  expect(eventsOf(events, "turn/started")).toHaveLength(1);
  expect(turnId).not.toBe("");
  expect(completed).toHaveLength(1);
  expect(completed[0]).toMatchObject({
    status: "interrupted",
    scope: { kind: "turn", turnId },
  });
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({
      clientRequestId: "creq_prestart23",
      scope: { kind: "turn", turnId },
    }),
  ]);
}, 30_000);

it.each([350, 6_500])(
  "interrupts a response-opened turn with native activation delayed %i ms",
  async (lateStartDelayMs) => {
    configureScript({ lateStartDelayMs });
    const providerThreadId = await startSession();
    const dispatchedAt = Date.now();

    await startTurn(
      providerThreadId,
      "/late-start-interruptible",
      "creq_ntrptate23",
    );
    await waitForEvents((events) =>
      events.some((e) => e.type === "turn/started"),
    );

    const stopped = await interruptTurn(providerThreadId);

    await new Promise((resolve) =>
      setTimeout(
        resolve,
        Math.max(0, lateStartDelayMs + 200 - (Date.now() - dispatchedAt)),
      ),
    );
    expect(stopped.error).toBeUndefined();

    const events = await waitForEvents((all) =>
      all.some((e) => e.type === "turn/completed"),
    );

    expect(eventsOf(events, "turn/started")).toHaveLength(1);
    expect(eventsOf(events, "turn/completed")).toEqual([
      expect.objectContaining({ status: "interrupted" }),
    ]);
  },
  30_000,
);

async function compactAndWaitForCompletion(
  clientRequestId: string,
): Promise<ThreadEvent[]> {
  const providerThreadId = await startSession();

  const response = await startTurn(
    providerThreadId,
    compactCommandInput(),
    clientRequestId,
  );

  expect(response.error).toBeUndefined();
  await waitForEvents((all) => all.some((e) => e.type === "turn/completed"));
  await new Promise((resolve) => setTimeout(resolve, 400));

  return threadEvents();
}

it("waits for a compaction turn that starts long after the empty compact response", async () => {
  vi.stubEnv("FAKE_CODEX_COMPACTION_TURN_DELAY_MS", "600");
  const events = await compactAndWaitForCompletion("creq_cmpktate23");
  const completed = eventsOf(events, "turn/completed");
  const turnId = firstTurnId(events);
  expect(eventsOf(events, "turn/started")).toHaveLength(1);
  expect(completed).toHaveLength(1);
  expect(turnId).not.toMatch(/zero-work/);
  expect(completed[0]).toMatchObject({
    status: "completed",
    scope: { kind: "turn", turnId },
  });
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({
      clientRequestId: "creq_cmpktate23",
      scope: { kind: "turn", turnId },
    }),
  ]);
}, 30_000);

it("settles a compaction when codex reports the thread idle without starting a turn", async () => {
  vi.stubEnv("FAKE_CODEX_COMPACTION_MODE", "idle-without-turn");
  const events = await compactAndWaitForCompletion("creq_cmpktdey23");
  expect(eventsOf(events, "turn/started")).toHaveLength(1);
  expect(eventsOf(events, "turn/completed")).toEqual([
    expect.objectContaining({ status: "completed" }),
  ]);
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({ clientRequestId: "creq_cmpktdey23" }),
  ]);
}, 30_000);

it("fails a compaction when the app-server exits before its turn starts", async () => {
  vi.stubEnv("FAKE_CODEX_COMPACTION_MODE", "exit-before-turn");
  const events = await compactAndWaitForCompletion("creq_cmpktext23");
  expect(eventsOf(events, "turn/completed")).toEqual([
    expect.objectContaining({ status: "failed" }),
  ]);
  expect(eventsOf(events, "turn/input/accepted")).toEqual([
    expect.objectContaining({ clientRequestId: "creq_cmpktext23" }),
  ]);
}, 30_000);

it("keeps a child start that precedes delegation out of the active root slot", async () => {
  configureScript({ interruptQueueMode: "early-child" });
  const providerThreadId = await startSession();
  await startTurn(providerThreadId, "/queued-interruptible", "creq_pausethr23");
  await waitForEvents(
    (events) => eventsOf(events, "turn/started").length === 2,
  );

  const starts = threadEvents().filter(
    (event) => event.type === "turn/started",
  );

  expect(starts[0]?.parentToolCallId).toBeUndefined();
  expect(starts[1]?.parentToolCallId).toBeTruthy();
});

it("stops the owned root when the runtime reports its child as active", async () => {
  const log = configureScript({ interruptQueueMode: "child-request" });
  const providerThreadId = await startSession();
  await startTurn(providerThreadId, "/queued-interruptible", "creq_pausethr23");
  await waitForEvents(
    (events) => eventsOf(events, "turn/started").length === 2,
  );

  const stopped = await interruptTurn(providerThreadId, "turn-child-fx");

  expect(stopped.error).toBeUndefined();
  expect(interruptRequests(log)).toEqual([
    { threadId: providerThreadId, turnId: "turn-fx-1" },
  ]);
});

it.each([
  {
    mode: "ordered",
    requested: "turn-fx-3",
    targets: ["turn-fx-3", "turn-fx-1", "turn-fx-3", "turn-fx-2", "turn-fx-3"],
    succeeds: true,
  },
  {
    mode: "ordered",
    requested: "turn-untracked-fx",
    targets: ["turn-untracked-fx"],
    succeeds: false,
  },
  {
    mode: "unknown",
    requested: "turn-fx-3",
    targets: ["turn-fx-3"],
    succeeds: false,
  },
  {
    mode: "child",
    requested: "turn-fx-3",
    targets: ["turn-fx-3"],
    succeeds: false,
  },
  {
    mode: "settled",
    requested: "turn-fx-3",
    targets: ["turn-fx-3"],
    succeeds: false,
  },
  {
    mode: "cycle",
    requested: "turn-fx-3",
    targets: ["turn-fx-3", "turn-fx-1", "turn-fx-3"],
    succeeds: false,
  },
])(
  "stops only owned root turns in a $mode interrupt queue for $requested",
  async ({ mode, requested, targets, succeeds }) => {
    const requestLogPath = configureScript({ interruptQueueMode: mode });
    const providerThreadId = await startSession();

    for (const creq of [
      "creq_pausethr23",
      "creq_pausethr45",
      "creq_pausethr67",
    ]) {
      expect(
        (await startTurn(providerThreadId, "/queued-interruptible", creq))
          .error,
      ).toBeUndefined();
    }

    await waitForEvents(
      (events) =>
        events.filter((e) => e.type === "turn/started" && !e.parentToolCallId)
          .length === 3,
    );
    const completedBefore = eventsOf(threadEvents(), "turn/completed").length;
    const stopped = await interruptTurn(providerThreadId, requested);

    if (succeeds) {
      expect(stopped.error).toBeUndefined();
      expect(eventsOf(threadEvents(), "turn/completed")).toHaveLength(3);
    } else {
      expect(stopped.error?.message).toContain("expected active turn id");
      expect(eventsOf(threadEvents(), "turn/completed")).toHaveLength(
        completedBefore + (mode === "settled" ? 1 : 0),
      );
    }

    const interrupted = interruptRequests(requestLogPath) as {
      turnId: string;
      threadId?: string;
    }[];

    expect(interrupted.map((p) => p.turnId)).toEqual(targets);
    expect(interrupted.every((p) => p.threadId === providerThreadId)).toBe(
      true,
    );
  },
);

it.each([
  { code: -32603, message: "interrupt storage failure" },
  { code: -32603, message: "no active turn to interrupt" },
])(
  "does not retry an unrelated interrupt rejection $code $message",
  async (error) => {
    const requestLogPath = configureScript({ interruptError: error });
    const providerThreadId = await startSession();
    expect(
      (
        await startTurn(
          providerThreadId,
          "/late-start-interruptible",
          "creq_nretry2345",
        )
      ).error,
    ).toBeUndefined();
    await waitForEvents((events) =>
      events.some((e) => e.type === "turn/started"),
    );
    const stopped = await interruptTurn(providerThreadId);
    expect(stopped.error).toMatchObject({ message: error.message });
    expect(interruptRequests(requestLogPath)).toHaveLength(1);
    expect(eventsOf(threadEvents(), "turn/completed")).toHaveLength(0);
  },
);

it("settles stop as interrupted when Codex already ended a started turn", async () => {
  const requestLogPath = configureScript({ rejectIdleInterrupt: true });
  const providerThreadId = await startSession();
  expect(
    (await startTurn(providerThreadId, "/lost-completion", "creq_ndedtwice2"))
      .error,
  ).toBeUndefined();
  await waitForEvents((events) =>
    events.some((e) => e.type === "turn/started"),
  );
  const stopped = await interruptTurn(providerThreadId);
  expect(stopped.error).toBeUndefined();
  expect(stopped.result).toEqual({ ok: true });
  const events = threadEvents();
  const turnStarted = eventsOf(events, "turn/started")[0];
  expect(turnStarted?.scope.kind).toBe("turn");
  expect(eventsOf(events, "turn/completed")).toEqual([
    expect.objectContaining({
      status: "interrupted",
      scope: turnStarted?.scope,
    }),
  ]);
  expect(interruptRequests(requestLogPath)).toEqual([
    { threadId: providerThreadId, turnId: "turn-fx-1" },
  ]);
}, 20_000);

it("settles stop for a turn this bridge process never opened", async () => {
  const requestLogPath = configureScript({ rejectIdleInterrupt: true });
  const providerThreadId = await startSession();

  const stopped = await interruptTurn(
    providerThreadId,
    "turn-from-earlier-process",
  );

  expect(stopped.error).toBeUndefined();
  expect(stopped.result).toEqual({ ok: true });
  expect(eventsOf(threadEvents(), "turn/completed")).toEqual([]);
  expect(interruptRequests(requestLogPath)).toEqual([
    { threadId: providerThreadId, turnId: "turn-from-earlier-process" },
  ]);
}, 20_000);

it("settles stop for a thread with no session in this bridge process", async () => {
  const stopped = await interruptTurn(
    "codex-thread-from-earlier-process",
    "turn-from-earlier-process",
  );

  expect(stopped.error).toBeUndefined();
  expect(stopped.result).toEqual({ ok: true });
});

it.each([
  "idle-before-response",
  "error-before-response",
  "error-without-turn",
])(
  "settles compaction on %s",
  async (mode) => {
    vi.stubEnv("FAKE_CODEX_COMPACTION_MODE", mode);
    const events = await compactAndWaitForCompletion("creq_cmpkrace23");
    expect(eventsOf(events, "turn/started")).toHaveLength(1);
    expect(eventsOf(events, "turn/completed")).toEqual([
      expect.objectContaining({
        status: mode.startsWith("idle") ? "completed" : "failed",
      }),
    ]);
    expect(eventsOf(events, "turn/input/accepted")).toEqual([
      expect.objectContaining({ clientRequestId: "creq_cmpkrace23" }),
    ]);
  },
  30_000,
);

it.each([
  {
    name: "native activation before stop",
    delay: 450,
    script: {},
    attempts: 1,
    succeeds: true,
  },
  {
    name: "native activation before rejection",
    delay: 0,
    script: { startBeforeInterruptError: true },
    attempts: 2,
    succeeds: true,
  },
  {
    name: "second rejection",
    delay: 0,
    script: { interruptErrorCount: 2 },
    attempts: 2,
    succeeds: true,
  },
  {
    name: "completion before rejection",
    delay: 0,
    script: { settleBeforeInterruptError: true },
    attempts: 1,
    succeeds: true,
  },
  {
    name: "activation timeout",
    delay: 0,
    script: { neverStart: true },
    attempts: 1,
    succeeds: true,
  },
])(
  "bounds interrupt retry for $name",
  async ({ delay, script, attempts, succeeds }) => {
    const requestLogPath = configureScript({
      interruptError: { code: -32600, message: "no active turn to interrupt" },
      ...script,
    });

    const providerThreadId = await startSession();
    expect(
      (
        await startTurn(
          providerThreadId,
          "/late-start-interruptible",
          "creq_bnded23456",
        )
      ).error,
    ).toBeUndefined();
    await waitForEvents((events) =>
      events.some((e) => e.type === "turn/started"),
    );

    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    const stopped = await interruptTurn(providerThreadId);

    if (succeeds) {
      expect(stopped.error).toBeUndefined();
      expect(eventsOf(threadEvents(), "turn/completed")).toHaveLength(1);
    } else {
      expect(stopped.error).toMatchObject({
        message: "no active turn to interrupt",
      });
      expect(eventsOf(threadEvents(), "turn/completed")).toHaveLength(0);
    }

    expect(interruptRequests(requestLogPath)).toHaveLength(attempts);
  },
  20_000,
);

it("binds delayed tool work to the accepted request on consecutive turns", async () => {
  configureScript({ lateStartTool: true });
  const providerThreadId = await startSession();
  const requests = ["creq_first23456", "creq_after23456"];

  for (const [index, clientRequestId] of requests.entries()) {
    expect(
      (await startTurn(providerThreadId, "/late-start", clientRequestId)).error,
    ).toBeUndefined();
    await waitForEvents(
      (events) => eventsOf(events, "turn/completed").length === index + 1,
    );
  }

  const events = threadEvents();
  expect(eventsOf(events, "turn/started")).toHaveLength(2);

  const work = events.filter(
    (e) => e.type === "item/started" && e.item.type === "commandExecution",
  );

  expect(work).toHaveLength(2);

  for (const [index, item] of work.entries()) {
    const accepted = events.find(
      (e) =>
        e.type === "turn/input/accepted" &&
        e.clientRequestId === requests[index],
    );

    expect(accepted).toBeDefined();

    if (accepted === undefined) throw new Error("Missing accepted input");
    expect(accepted.scope).toEqual(item.scope);
    expect(events.indexOf(accepted)).toBeLessThan(events.indexOf(item));
  }
});

it("does not acknowledge a rejected compaction after an early idle status", async () => {
  vi.stubEnv("FAKE_CODEX_COMPACTION_MODE", "idle-before-rejection");
  const providerThreadId = await startSession();
  expect(
    (
      await startTurn(
        providerThreadId,
        compactCommandInput(),
        "creq_reject2345",
      )
    ).error,
  ).toMatchObject({ message: "compaction rejected" });
  expect(
    threadEvents().filter(
      (e) =>
        e.type === "turn/started" ||
        e.type === "turn/input/accepted" ||
        e.type === "turn/completed",
    ),
  ).toEqual([]);
});
