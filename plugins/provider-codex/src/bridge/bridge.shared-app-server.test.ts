import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { threadDeltaNotificationParamsSchema } from "@omnyo/plugin-sdk/provider-bridge";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@omnyo/plugin-sdk/provider-bridge/testing";
import { z } from "zod";
import {
  experimental_killAllChildrenForTests,
  handleLine,
  parseDarwinFootprintBytes,
  parsePsRssBytes,
  parseWindowsPrivateBytes,
  readCodexMaxThreadsPerSharedAppServer,
} from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;

let workDir: string;

let processLogPath: string;

let requestLogPath: string;

let launchLogPath: string;

let scriptPath: string;

async function writeScript(patch: Record<string, unknown> = {}): Promise<void> {
  await writeFile(
    scriptPath,
    JSON.stringify({
      processLogPath,
      requestLogPath,
      launchLogPath,
      turns: [],
      ...patch,
    }),
  );
}

const POOLED_TOKEN = `run1.${Buffer.from(
  JSON.stringify({
    actorUserId: "local-owner",
    hostId: "host-1",
    provider: "codex",
    purpose: "actor-codex-pool",
    sessionId: null,
  }),
).toString("base64url")}.sig`;

const BOUND_TOKEN_A = `run1.${Buffer.from(
  JSON.stringify({
    actorUserId: "local-owner",
    hostId: "host-1",
    provider: "codex",
    sessionId: "thr-bound-a",
  }),
).toString("base64url")}.sig`;

const BOUND_TOKEN_B = `run1.${Buffer.from(
  JSON.stringify({
    actorUserId: "local-owner",
    hostId: "host-1",
    provider: "codex",
    sessionId: "thr-bound-b",
  }),
).toString("base64url")}.sig`;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "omnyo-codex-shared-"));
  processLogPath = join(workDir, "processes.log");
  requestLogPath = join(workDir, "requests.jsonl");
  launchLogPath = join(workDir, "launches.jsonl");
  scriptPath = join(workDir, "script.json");
  await writeScript();
  stubFakeCodexAppServer(scriptPath);
  harness = createBridgeJsonRpcTestHarness(handleLine);
});

afterEach(async () => {
  await experimental_killAllChildrenForTests();
  harness.restore();
  vi.unstubAllEnvs();
  await rm(workDir, { recursive: true, force: true });
});

async function readLogLines(path: string): Promise<string[]> {
  try {
    return (await readFile(path, "utf8")).trim().split("\n").filter(Boolean);
  } catch {
    return [];
  }
}

async function spawnCount(): Promise<number> {
  return (await readLogLines(processLogPath)).filter((line) =>
    line.startsWith("spawn:"),
  ).length;
}

async function exitCount(): Promise<number> {
  return (await readLogLines(processLogPath)).filter((line) =>
    line.startsWith("exit:"),
  ).length;
}

async function recordedMethods(method: string): Promise<number> {
  return (await readLogLines(requestLogPath)).filter(
    (line) =>
      z.object({ method: z.string() }).parse(JSON.parse(line)).method ===
      method,
  ).length;
}

async function waitFor(predicate: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 5_000;

  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }

    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error("Timed out waiting for shared Codex app-server condition");
}

async function startThread(
  id: number,
  threadId: string,
  envVars: Record<string, string>,
): Promise<string> {
  harness.sendRequest(id, "thread/start", {
    threadId,
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS, envVars },
  });
  const response = await harness.waitForResponse(id);
  expect(response.error).toBeUndefined();

  return z.object({ providerThreadId: z.string() }).parse(response.result)
    .providerThreadId;
}

it("shares in-flight and 30s-cached sandbox inspection for the same workspace", async () => {
  vi.stubEnv("OMNYO_CODEX_MAX_THREADS_PER_SHARED_APP_SERVER", "16");
  const realNow = Date.now.bind(Date);
  let offsetMs = 0;

  const nowSpy = vi
    .spyOn(Date, "now")
    .mockImplementation(() => realNow() + offsetMs);

  try {
    const ids = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        startThread(i + 1, `thr_concurrent_${i}`, {}),
      ),
    );

    expect(new Set(ids).size).toBe(8);
    expect(await spawnCount()).toBe(1);
    expect(await recordedMethods("config/read")).toBe(1);
    expect(await recordedMethods("configRequirements/read")).toBe(1);

    await startThread(9, "thr_cached", {});
    expect(await recordedMethods("config/read")).toBe(1);
    expect(await recordedMethods("configRequirements/read")).toBe(1);

    offsetMs = 30_001;
    await startThread(10, "thr_expired", {});
    expect(await recordedMethods("config/read")).toBe(2);
    expect(await recordedMethods("configRequirements/read")).toBe(2);
  } finally {
    nowSpy.mockRestore();
  }
});

it("multiplexes same-owner threads onto one untagged app-server and unsubscribes before killing on last release", async () => {
  const providerA = await startThread(1, "thr_shared_a", {
    OMNYO_THREAD_ID: "thr_shared_a",
    OMNYO_THREAD_STORAGE: join(workDir, "storage-a"),
    CODEX_OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
    CODEX_POOL_AUTH_TOKEN: POOLED_TOKEN,
  });

  const providerB = await startThread(2, "thr_shared_b", {
    OMNYO_THREAD_ID: "thr_shared_b",
    OMNYO_THREAD_STORAGE: join(workDir, "storage-b"),
    CODEX_OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
    CODEX_POOL_AUTH_TOKEN: POOLED_TOKEN,
  });

  expect(providerA).not.toBe(providerB);
  expect(await spawnCount()).toBe(1);
  expect(
    (await readLogLines(processLogPath)).filter((line) =>
      line.startsWith("ownership:"),
    ),
  ).toEqual(["ownership:[null,null]"]);

  harness.sendRequest(3, "skills/configure", {
    roots: [{ id: "skills-1", path: join(workDir, "skills"), skills: [] }],
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();
  expect(await recordedMethods("skills/extraRoots/set")).toBe(1);

  harness.sendRequest(4, "thread/stop", {
    threadId: "thr_shared_a",
    providerThreadId: providerA,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(4)).error).toBeUndefined();
  expect(await recordedMethods("thread/unsubscribe")).toBe(1);
  expect(await exitCount()).toBe(0);

  harness.sendRequest(5, "thread/stop", {
    threadId: "thr_shared_b",
    providerThreadId: providerB,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(5)).error).toBeUndefined();
  await waitFor(async () => (await exitCount()) === 1);
}, 30_000);

it("keeps per-thread tokens, distinct non-context env vars, and kill-switch runs on separate app-servers", async () => {
  await startThread(1, "thr_bound_a", {
    CODEX_OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
    CODEX_POOL_AUTH_TOKEN: BOUND_TOKEN_A,
  });
  await startThread(2, "thr_bound_b", {
    CODEX_OPENAI_BASE_URL: "http://127.0.0.1:1/v1",
    CODEX_POOL_AUTH_TOKEN: BOUND_TOKEN_B,
  });
  await startThread(3, "thr_env_1", { NON_CONTEXT_KEY: "one" });
  await startThread(4, "thr_env_2", { NON_CONTEXT_KEY: "two" });
  await startThread(5, "thr_kill_1", { OMNYO_CODEX_SHARED_APP_SERVER: "0" });
  await startThread(6, "thr_kill_2", { OMNYO_CODEX_SHARED_APP_SERVER: "0" });

  expect(await spawnCount()).toBe(6);
}, 30_000);

it("recycles an idle shared app-server over the footprint limit and transparently resumes on the next turn", async () => {
  vi.stubEnv("OMNYO_CODEX_IDLE_RECYCLE_BYTES", "1");

  const providerA = await startThread(1, "thr_recycle_a", {
    OMNYO_THREAD_ID: "thr_recycle_a",
  });

  const providerB = await startThread(2, "thr_recycle_b", {
    OMNYO_THREAD_ID: "thr_recycle_b",
  });

  expect(await spawnCount()).toBe(1);

  harness.sendRequest(3, "thread/stop", {
    threadId: "thr_recycle_a",
    providerThreadId: providerA,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();
  await waitFor(async () => (await exitCount()) === 1);

  harness.sendRequest(4, "turn/start", {
    threadId: "thr_recycle_b",
    providerThreadId: providerB,
    clientRequestId: "creq_rcyc234567",
    input: [{ type: "text", text: "resume after recycle", mentions: [] }],
    options: {
      ...FULL_ACCESS_SESSION_OPTIONS,
      envVars: {
        OMNYO_THREAD_ID: "thr_recycle_b",
      },
    },
  });
  expect((await harness.waitForResponse(4)).error).toBeUndefined();
  expect(await spawnCount()).toBe(2);
  expect(await recordedMethods("thread/resume")).toBe(1);
}, 30_000);

async function recordedEntries(): Promise<
  Array<{ method: string; params: Record<string, unknown> }>
> {
  return (await readLogLines(requestLogPath)).map((line) =>
    z
      .object({
        method: z.string(),
        params: z.record(z.string(), z.unknown()),
      })
      .parse(JSON.parse(line)),
  );
}

async function resumeThread(
  id: number,
  threadId: string,
  providerThreadId: string,
  options: Record<string, unknown> = {},
) {
  harness.sendRequest(id, "thread/resume", {
    threadId,
    providerThreadId,
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS, ...options },
  });

  return harness.waitForResponse(id);
}

async function sendSharedTurn(
  id: number,
  threadId: string,
  providerThreadId: string,
  clientRequestId: string,
  options: Record<string, unknown> = {},
  text = "hello",
) {
  harness.sendRequest(id, "turn/start", {
    threadId,
    providerThreadId,
    clientRequestId,
    input: [{ type: "text", text, mentions: [] }],
    options: { ...FULL_ACCESS_SESSION_OPTIONS, ...options },
  });

  return harness.waitForResponse(id);
}

async function startThreadWithOptions(
  id: number,
  threadId: string,
  options: Record<string, unknown> = {},
): Promise<string> {
  harness.sendRequest(id, "thread/start", {
    threadId,
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS, ...options },
  });
  const response = await harness.waitForResponse(id);
  expect(response.error).toBeUndefined();

  return z.object({ providerThreadId: z.string() }).parse(response.result)
    .providerThreadId;
}

it("reports only the current startup wait when reusing an initialized child", async () => {
  await startThreadWithOptions(1, "thr_startup_a");
  harness.sendRequest(2, "thread/start", {
    threadId: "thr_startup_b",
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  const result = await harness.waitForResponse(2);
  expect(result.error).toBeUndefined();

  const { providerStartupMs } = z
    .object({
      providerStartupMs: z.object({
        initialize: z.number(),
        skillRoots: z.number().optional(),
      }),
    })
    .parse(result.result);

  expect(providerStartupMs.initialize).toBeGreaterThanOrEqual(0);
  expect(providerStartupMs.skillRoots).toBeUndefined();
  expect(await spawnCount()).toBe(1);
  expect(await recordedMethods("model/list")).toBe(0);
}, 30_000);

it("publishes quota changes once per session and sends the current value again on resume", async () => {
  const quota = (usedPercent: number, resetsAt = 2_000_000_000) => ({
    method: "account/rateLimits/updated",
    params: {
      rateLimits: {
        primary: { usedPercent, resetsAt, windowDurationMins: 300 },
      },
    },
  });

  const turn = (id: string, updates: ReturnType<typeof quota>[]) => [
    {
      method: "turn/started",
      params: { threadId: "x", turn: { id, status: "inProgress" } },
    },
    ...updates,
    {
      method: "turn/completed",
      params: { threadId: "x", turn: { id, status: "completed" } },
    },
  ];

  await writeScript({
    turns: [
      turn("turn-first", [
        quota(10),
        quota(12),
        quota(90),
        quota(90, 2_000_000_001),
        quota(10),
      ]),
      turn("turn-again", [quota(10), quota(10)]),
    ],
  });
  const a = "thr_quota_a";
  const b = "thr_quota_b";
  const providerA = await startThreadWithOptions(1, a);
  const providerB = await startThreadWithOptions(2, b);

  const snapshots = (threadId: string) =>
    harness.messages.flatMap((message) => {
      if (message.method !== "thread/delta") return [];
      const params = threadDeltaNotificationParamsSchema.parse(message.params);

      if (params.threadId !== threadId) return [];

      return params.deltas.flatMap((delta) =>
        delta.kind === "provider.rateLimits" ? delta.rateLimits.windows : [],
      );
    });

  expect(
    (await sendSharedTurn(3, b, providerB, "creq_usage22222")).error,
  ).toBeUndefined();

  const changes = [
    { status: "allowed", resetsAtMs: 2_000_000_000_000 },
    { status: "warning", resetsAtMs: 2_000_000_000_000 },
    { status: "warning", resetsAtMs: 2_000_000_001_000 },
    { status: "allowed", resetsAtMs: 2_000_000_000_000 },
  ];

  await vi.waitFor(() => {
    expect(snapshots(a)).toMatchObject(changes);
    expect(snapshots(b)).toMatchObject(changes);
  });

  harness.sendRequest(4, "thread/stop", {
    threadId: a,
    providerThreadId: providerA,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(4)).error).toBeUndefined();
  expect((await resumeThread(5, a, providerA)).error).toBeUndefined();
  expect(
    (await sendSharedTurn(6, b, providerB, "creq_usage22223")).error,
  ).toBeUndefined();
  await vi.waitFor(() => {
    expect(snapshots(a)).toMatchObject([...changes, changes[0]]);
    expect(snapshots(b)).toMatchObject(changes);
  });
  expect(await spawnCount()).toBe(1);
}, 30_000);

it("changes reasoning effort on shared app-server without unsubscribe, resume, or replacement", async () => {
  const providerThreadId = await startThreadWithOptions(
    1,
    "thr_effort_shared",
    {
      reasoningLevel: "high",
    },
  );

  expect(
    (
      await sendSharedTurn(
        2,
        "thr_effort_shared",
        providerThreadId,
        "creq_effsh22222",
        {
          reasoningLevel: "ultra",
        },
      )
    ).error,
  ).toBeUndefined();
  expect(
    (
      await sendSharedTurn(
        3,
        "thr_effort_shared",
        providerThreadId,
        "creq_effsh22223",
        {
          reasoningLevel: "low",
        },
      )
    ).error,
  ).toBeUndefined();

  expect(await recordedMethods("thread/unsubscribe")).toBe(0);
  expect(await recordedMethods("thread/resume")).toBe(0);
  expect(
    harness.messages.filter((m) => m.method === "session/replaced"),
  ).toHaveLength(0);

  const turns = (await recordedEntries()).filter(
    (entry) => entry.method === "turn/start",
  );

  expect(turns.map((t) => t.params.effort)).toEqual(["ultra", "low"]);
}, 30_000);

it("waits for thread/closed before resuming during a settings rebuild on shared app-server", async () => {
  await writeScript({ unloadDelayMs: 250 });

  const providerA = await startThreadWithOptions(1, "thr_rebuild_a", {
    providerOptions: { memoryEnabled: true },
  });

  expect(
    (
      await sendSharedTurn(2, "thr_rebuild_a", providerA, "creq_rb2d222222", {
        providerOptions: { memoryEnabled: false },
      })
    ).error,
  ).toBeUndefined();

  const entries = await recordedEntries();

  const unsubIdx = entries.findIndex(
    (e) => e.method === "thread/unsubscribe" && e.params.threadId === providerA,
  );

  const closedIdx = entries.findIndex(
    (e) =>
      e.method === "emitted:thread/closed" && e.params.threadId === providerA,
  );

  const resumeIdx = entries.findIndex(
    (e) => e.method === "thread/resume" && e.params.threadId === providerA,
  );

  expect(unsubIdx).toBeGreaterThan(-1);
  expect(closedIdx).toBeGreaterThan(unsubIdx);
  expect(resumeIdx).toBeGreaterThan(closedIdx);
  expect(
    entries.filter(
      (e) => e.method === "thread/resume" && e.params.threadId === providerA,
    ),
  ).toHaveLength(1);
}, 30_000);

it("waits for thread/closed after release with a sibling alive before resuming", async () => {
  await writeScript({ unloadDelayMs: 250 });
  const providerA = await startThreadWithOptions(1, "thr_rel_a");
  await startThreadWithOptions(2, "thr_rel_b");

  harness.sendRequest(3, "thread/stop", {
    threadId: "thr_rel_a",
    providerThreadId: providerA,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();

  expect((await resumeThread(4, "thr_rel_a", providerA)).error).toBeUndefined();
  expect(await spawnCount()).toBe(1);

  const entries = await recordedEntries();

  const closedIdx = entries.findIndex(
    (e) =>
      e.method === "emitted:thread/closed" && e.params.threadId === providerA,
  );

  const resumeIdx = entries.findIndex(
    (e) => e.method === "thread/resume" && e.params.threadId === providerA,
  );

  expect(closedIdx).toBeGreaterThan(-1);
  expect(resumeIdx).toBeGreaterThan(closedIdx);
}, 30_000);

it("does not misbind closing thread notifications into a concurrently starting sibling thread", async () => {
  await writeScript({ unloadDelayMs: 200, threadStartDelayMs: 250 });
  const providerA = await startThreadWithOptions(1, "thr_leak_a");
  await startThreadWithOptions(2, "thr_leak_keep");

  harness.sendRequest(3, "thread/stop", {
    threadId: "thr_leak_a",
    providerThreadId: providerA,
    intent: "release",
    activeTurnId: null,
  });
  harness.sendRequest(4, "thread/start", {
    threadId: "thr_leak_b",
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

  const [stopRes, startRes] = await Promise.all([
    harness.waitForResponse(3),
    harness.waitForResponse(4),
  ]);

  expect(stopRes.error).toBeUndefined();
  expect(startRes.error).toBeUndefined();

  const providerB = z
    .object({ providerThreadId: z.string() })
    .parse(startRes.result).providerThreadId;

  expect(providerB).not.toBe(providerA);

  const leakedIdentities = harness.messages.filter(
    (m) =>
      m.method === "thread/identity" &&
      (m.params as { threadId?: string; providerThreadId?: string })
        ?.threadId === "thr_leak_b" &&
      (m.params as { providerThreadId?: string })?.providerThreadId ===
        providerA,
  );

  expect(leakedIdentities).toEqual([]);
}, 30_000);

it("does not hang when thread/closed arrives before the thread/unsubscribe response", async () => {
  await writeScript({ emitClosedBeforeUnsubscribeResponse: true });
  const providerA = await startThreadWithOptions(1, "thr_ooo_a");
  await startThreadWithOptions(2, "thr_ooo_b");

  harness.sendRequest(3, "thread/stop", {
    threadId: "thr_ooo_a",
    providerThreadId: providerA,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();
  expect((await resumeThread(4, "thr_ooo_a", providerA)).error).toBeUndefined();
  expect(await spawnCount()).toBe(1);
}, 30_000);

it("closes a cancelled in-flight resume without leaking or clobbering on shared app-server", async () => {
  await writeScript({ resumeDelayMs: 250 });
  await startThreadWithOptions(1, "thr_cancel_keep");

  harness.sendRequest(2, "thread/resume", {
    threadId: "thr_cancel_a",
    providerThreadId: "codex-cancel-a",
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

  await waitFor(async () => (await recordedMethods("thread/resume")) === 1);

  harness.sendRequest(3, "thread/stop", {
    threadId: "thr_cancel_a",
    providerThreadId: "codex-cancel-a",
    intent: "release",
    activeTurnId: null,
  });

  const [resumeRes, stopRes] = await Promise.all([
    harness.waitForResponse(2),
    harness.waitForResponse(3),
  ]);

  expect(stopRes.error).toBeUndefined();
  expect(resumeRes.error).toBeDefined();

  await waitFor(
    async () => (await recordedMethods("emitted:thread/closed")) === 1,
  );

  expect(
    (await resumeThread(4, "thr_cancel_a", "codex-cancel-a")).error,
  ).toBeUndefined();
  expect(await spawnCount()).toBe(1);
}, 30_000);

it("retries transient thread-closing errors inside the bridge", async () => {
  await writeScript({ closingResumeFailures: 2 });
  const res = await resumeThread(1, "thr_closing_retry", "codex-closing-1");
  expect(res.error).toBeUndefined();
  expect(await recordedMethods("thread/resume")).toBe(3);
}, 30_000);

it("reports codex_thread_closing errorInfo when closing retries are exhausted", async () => {
  await writeScript({ closingResumeFailures: 10 });
  const res = await resumeThread(1, "thr_closing_fail", "codex-closing-2");
  expect(res.error?.message).toContain("is closing");
  expect(res.error?.data).toEqual({
    errorInfo: {
      category: "unknown",
      providerCode: "codex_thread_closing",
      httpStatusCode: null,
    },
  });
}, 30_000);

it("recovers on the next turn after an unsolicited thread/closed notification", async () => {
  const providerA = await startThreadWithOptions(1, "thr_unsol_a");

  expect(
    (
      await sendSharedTurn(
        2,
        "thr_unsol_a",
        providerA,
        "creq_uns2222222",
        {},
        "/emit-unsolicited-close",
      )
    ).error,
  ).toBeUndefined();

  await waitFor(async () =>
    harness.messages.some(
      (m) =>
        m.method === "thread/delta" &&
        JSON.stringify(m.params).includes("turn.boundary"),
    ),
  );

  await new Promise((resolve) => setTimeout(resolve, 50));

  expect(
    (await sendSharedTurn(3, "thr_unsol_a", providerA, "creq_uns2222223"))
      .error,
  ).toBeUndefined();
  expect(await recordedMethods("thread/resume")).toBe(1);
  expect(
    harness.messages.filter((m) => m.method === "session/replaced"),
  ).toHaveLength(1);
}, 30_000);

it("waits for a recycled shared app-server to exit before resuming on an incoming turn", async () => {
  const writerLockPath = join(workDir, "recycle-writer.lock");
  await writeScript({ stdinCloseDelayMs: 300, writerLockPath });
  vi.stubEnv("OMNYO_CODEX_IDLE_RECYCLE_BYTES", "1");

  expect(
    (await resumeThread(1, "thr_rec_wl_a", "codex-rec-wl-a")).error,
  ).toBeUndefined();
  const providerB = await startThreadWithOptions(2, "thr_rec_wl_b");
  expect(await spawnCount()).toBe(1);

  harness.sendRequest(3, "thread/stop", {
    threadId: "thr_rec_wl_b",
    providerThreadId: providerB,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(3)).error).toBeUndefined();

  await waitFor(async () =>
    (await readLogLines(processLogPath)).some((line) =>
      line.startsWith("stdin-close:"),
    ),
  );

  expect(
    (
      await sendSharedTurn(
        4,
        "thr_rec_wl_a",
        "codex-rec-wl-a",
        "creq_recw222222",
      )
    ).error,
  ).toBeUndefined();

  const processLines = await readLogLines(processLogPath);
  expect(
    processLines.filter((line) => line.startsWith("writer-conflict:")),
  ).toEqual([]);
  expect(await spawnCount()).toBe(2);
}, 30_000);

it("aborts active-writer retries on release while keeping sibling threads alive", async () => {
  const writerLockPath = join(workDir, "shared-writer.lock");
  await writeScript({ writerLockPath });
  await writeFile(writerLockPath, String(process.pid));

  const siblingProvider = await startThreadWithOptions(1, "thr_wl_sibling");

  harness.sendRequest(2, "thread/resume", {
    threadId: "thr_wl_target",
    providerThreadId: "codex-wl-target",
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });

  await waitFor(async () =>
    (await readLogLines(processLogPath)).some((line) =>
      line.startsWith("writer-conflict:"),
    ),
  );

  harness.sendRequest(3, "thread/stop", {
    threadId: "thr_wl_target",
    providerThreadId: "codex-wl-target",
    intent: "release",
    activeTurnId: null,
  });

  const [stopRes, resumeRes] = await Promise.all([
    harness.waitForResponse(3),
    harness.waitForResponse(2),
  ]);

  expect(stopRes.error).toBeUndefined();
  expect(resumeRes.error).toBeDefined();

  await new Promise((resolve) => setTimeout(resolve, 250));
  expect(
    (await readLogLines(processLogPath)).filter((line) =>
      line.startsWith("writer-conflict:"),
    ),
  ).toHaveLength(1);

  expect(
    (
      await sendSharedTurn(
        4,
        "thr_wl_sibling",
        siblingProvider,
        "creq_w2sib22222",
      )
    ).error,
  ).toBeUndefined();
  expect(await spawnCount()).toBe(1);
}, 30_000);

it("drains a bloated busy shared app-server without interrupting in-flight turns and recycles immediately once idle", async () => {
  const slowTurn = [
    {
      method: "turn/started",
      params: {
        threadId: "x",
        turn: { id: "turn-drain-a", status: "inProgress" },
      },
    },
    {
      delayMs: 2_500,
      method: "turn/completed",
      params: {
        threadId: "x",
        turn: { id: "turn-drain-a", status: "completed" },
      },
    },
  ];

  await writeScript({ stdinCloseDelayMs: 50, turns: [slowTurn] });
  vi.stubEnv("OMNYO_CODEX_IDLE_RECYCLE_BYTES", "0");
  vi.stubEnv("OMNYO_CODEX_BUSY_DRAIN_BYTES", "1");

  const providerA = await startThreadWithOptions(1, "thr_drain_a");
  const providerB = await startThreadWithOptions(2, "thr_drain_b");
  expect(await spawnCount()).toBe(1);

  const turnAPromise = sendSharedTurn(
    3,
    "thr_drain_a",
    providerA,
    "creq_dran222222",
  );

  await waitFor(async () =>
    harness.messages.some(
      (message) =>
        message.method === "thread/delta" &&
        JSON.stringify(message.params).includes("turn-drain-a"),
    ),
  );

  harness.sendRequest(4, "thread/stop", {
    threadId: "thr_drain_b",
    providerThreadId: providerB,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(4)).error).toBeUndefined();

  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(await exitCount()).toBe(0);

  const providerC = await startThreadWithOptions(5, "thr_drain_c");
  expect(providerC).toBeTruthy();
  expect(await spawnCount()).toBe(2);

  expect((await turnAPromise).error).toBeUndefined();
  await waitFor(async () => (await exitCount()) === 1);
}, 30_000);

it("kills a draining shared app-server instead of orphaning it when its last session rebuilds", async () => {
  const slowTurn = [
    {
      method: "turn/started",
      params: {
        threadId: "x",
        turn: { id: "turn-dlast-a", status: "inProgress" },
      },
    },
    {
      delayMs: 3_000,
      method: "turn/completed",
      params: {
        threadId: "x",
        turn: { id: "turn-dlast-a", status: "completed" },
      },
    },
  ];

  await writeScript({ stdinCloseDelayMs: 50, turns: [slowTurn] });
  vi.stubEnv("OMNYO_CODEX_IDLE_RECYCLE_BYTES", "0");
  vi.stubEnv("OMNYO_CODEX_BUSY_DRAIN_BYTES", "1");

  const providerA = await startThreadWithOptions(1, "thr_drain_last_a");
  const providerB = await startThreadWithOptions(2, "thr_drain_last_b");
  expect(await spawnCount()).toBe(1);

  const turnAPromise = sendSharedTurn(
    3,
    "thr_drain_last_a",
    providerA,
    "creq_drst222222",
  );

  await waitFor(async () =>
    harness.messages.some(
      (message) =>
        message.method === "thread/delta" &&
        JSON.stringify(message.params).includes("turn-dlast-a"),
    ),
  );

  harness.sendRequest(4, "thread/stop", {
    threadId: "thr_drain_last_b",
    providerThreadId: providerB,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(4)).error).toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 1_200));
  expect(await exitCount()).toBe(0);

  harness.sendRequest(5, "thread/resume", {
    threadId: "thr_drain_last_a",
    providerThreadId: providerA,
    cwd: workDir,
    instructionMode: "append",
    options: { ...FULL_ACCESS_SESSION_OPTIONS },
  });
  expect((await harness.waitForResponse(5)).error).toBeUndefined();
  await turnAPromise.catch(() => undefined);
  await waitFor(async () => (await exitCount()) === 1);
  expect(await spawnCount()).toBe(2);
}, 30_000);

it("parses macOS phys_footprint, Windows private bytes, and ps RSS outputs accurately", () => {
  expect(
    parseDarwinFootprintBytes(
      [
        "======================================================================",
        "codex [3431]: 64-bit    Footprint: 451430512 B (16384 bytes per page)",
        "======================================================================",
        "",
        "Auxiliary data:",
        "    phys_footprint: 451430512 B",
        "    phys_footprint_peak: 2192264336 B",
      ].join("\n"),
    ),
  ).toBe(451_430_512);

  expect(
    parseDarwinFootprintBytes("Auxiliary data:\n    phys_footprint: 512 MB\n"),
  ).toBe(512 * 1024 * 1024);

  expect(parseDarwinFootprintBytes("    phys_footprint: 1.5 GiB\n")).toBe(
    Math.round(1.5 * 1024 ** 3),
  );

  expect(
    parseDarwinFootprintBytes("zsh [12]: 64-bit    Footprint: 1920 KB\n"),
  ).toBe(1920 * 1024);

  expect(
    parseDarwinFootprintBytes("    phys_footprint_peak: 2192264336 B\n"),
  ).toBeNull();

  expect(parseDarwinFootprintBytes("no memory stats here")).toBeNull();
  expect(parseDarwinFootprintBytes("phys_footprint: -5 B")).toBeNull();

  expect(parseWindowsPrivateBytes("536870912\r\n")).toBe(536_870_912);
  expect(parseWindowsPrivateBytes("0")).toBe(0);
  expect(parseWindowsPrivateBytes("536870912.5")).toBeNull();
  expect(parseWindowsPrivateBytes("-1")).toBeNull();
  expect(parseWindowsPrivateBytes("Get-Process : Cannot find")).toBeNull();
  expect(parseWindowsPrivateBytes("")).toBeNull();

  expect(parsePsRssBytes("  49984 \n")).toBe(49_984 * 1024);
  expect(parsePsRssBytes("0")).toBe(0);
  expect(parsePsRssBytes("")).toBeNull();
  expect(parsePsRssBytes("-12")).toBeNull();
  expect(parsePsRssBytes("not-a-number")).toBeNull();
});

it("validates OMNYO_CODEX_MAX_THREADS_PER_SHARED_APP_SERVER with a default of 2", () => {
  vi.stubEnv("OMNYO_CODEX_MAX_THREADS_PER_SHARED_APP_SERVER", "");
  expect(readCodexMaxThreadsPerSharedAppServer()).toBe(2);

  vi.stubEnv("OMNYO_CODEX_MAX_THREADS_PER_SHARED_APP_SERVER", "4");
  expect(readCodexMaxThreadsPerSharedAppServer()).toBe(4);

  for (const invalid of ["0", "-3", "2.5", "abc"]) {
    vi.stubEnv("OMNYO_CODEX_MAX_THREADS_PER_SHARED_APP_SERVER", invalid);
    expect(readCodexMaxThreadsPerSharedAppServer()).toBe(2);
  }
});

it("splits new sessions onto a second shared app-server once the per-server thread cap is reached", async () => {
  await Promise.all(
    Array.from({ length: 2 }, (_, i) =>
      startThread(i + 1, `thr_cap_default_${i}`, {}),
    ),
  );
  expect(await spawnCount()).toBe(1);

  await startThread(3, "thr_cap_default_2", {});
  expect(await spawnCount()).toBe(2);
}, 30_000);

it("kills an emptied secondary shared app-server instead of leaking it with zero threads", async () => {
  const firstBatch = await Promise.all(
    Array.from({ length: 2 }, (_, i) =>
      startThread(i + 1, `thr_sec_a_${i}`, {}),
    ),
  );

  expect(await spawnCount()).toBe(1);

  await startThread(3, "thr_sec_b_0", {});
  expect(await spawnCount()).toBe(2);

  harness.sendRequest(10, "thread/stop", {
    threadId: "thr_sec_a_0",
    providerThreadId: firstBatch[0],
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(10)).error).toBeUndefined();

  expect(await exitCount()).toBe(0);

  expect(
    (await resumeThread(20, "thr_sec_a_1", firstBatch[1]!)).error,
  ).toBeUndefined();

  await waitFor(async () => (await exitCount()) === 1);
  expect(await spawnCount()).toBe(2);
}, 30_000);

it("migrates an idle session off a draining shared app-server on its next turn without interrupting a busy sibling", async () => {
  const slowTurn = [
    {
      method: "turn/started",
      params: {
        threadId: "x",
        turn: { id: "turn-mig-busy", status: "inProgress" },
      },
    },
    {
      delayMs: 2_500,
      method: "turn/completed",
      params: {
        threadId: "x",
        turn: { id: "turn-mig-busy", status: "completed" },
      },
    },
  ];

  const fastTurn = [
    {
      method: "turn/started",
      params: {
        threadId: "x",
        turn: { id: "turn-mig-idle", status: "inProgress" },
      },
    },
    {
      method: "turn/completed",
      params: {
        threadId: "x",
        turn: { id: "turn-mig-idle", status: "completed" },
      },
    },
  ];

  await writeScript({
    stdinCloseDelayMs: 50,
    turnCursorPath: join(workDir, "turn-cursor.txt"),
    turns: [slowTurn, fastTurn],
  });
  vi.stubEnv("OMNYO_CODEX_IDLE_RECYCLE_BYTES", "0");
  vi.stubEnv("OMNYO_CODEX_BUSY_DRAIN_BYTES", "1");
  vi.stubEnv("OMNYO_CODEX_MAX_THREADS_PER_SHARED_APP_SERVER", "3");

  const providerBusy = await startThreadWithOptions(1, "thr_mig_busy");
  const providerIdle = await startThreadWithOptions(2, "thr_mig_idle");
  const providerTrigger = await startThreadWithOptions(3, "thr_mig_trigger");
  expect(await spawnCount()).toBe(1);

  const busyTurnPromise = sendSharedTurn(
    4,
    "thr_mig_busy",
    providerBusy,
    "creq_migb222222",
  );

  await waitFor(async () =>
    harness.messages.some(
      (message) =>
        message.method === "thread/delta" &&
        JSON.stringify(message.params).includes("turn-mig-busy"),
    ),
  );

  harness.sendRequest(5, "thread/stop", {
    threadId: "thr_mig_trigger",
    providerThreadId: providerTrigger,
    intent: "release",
    activeTurnId: null,
  });
  expect((await harness.waitForResponse(5)).error).toBeUndefined();

  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(await exitCount()).toBe(0);

  const idleTurnRes = await sendSharedTurn(
    6,
    "thr_mig_idle",
    providerIdle,
    "creq_migi222222",
  );

  expect(idleTurnRes.error).toBeUndefined();
  expect(await spawnCount()).toBe(2);
  expect(await recordedMethods("thread/resume")).toBe(1);
  expect(await exitCount()).toBe(0);

  expect((await busyTurnPromise).error).toBeUndefined();
  await waitFor(async () => (await exitCount()) === 1);
}, 30_000);

it("drains a bloated busy shared app-server via the 60s unref periodic footprint timer and clears it on shutdown", async () => {
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;

  const registered: Array<{
    delay: number;
    callback: () => void;
    timer: NodeJS.Timeout;
    unrefSpy: ReturnType<typeof vi.spyOn>;
  }> = [];

  const clearedTimers: unknown[] = [];

  const setIntervalSpy = vi
    .spyOn(globalThis, "setInterval")
    .mockImplementation(((
      callback: () => void,
      delay?: number,
      ...args: unknown[]
    ) => {
      const timer = realSetInterval(
        callback,
        delay,
        ...args,
      ) as unknown as NodeJS.Timeout;

      if (delay === 60_000) {
        const unrefSpy = vi.spyOn(timer, "unref");
        registered.push({ delay, callback, timer, unrefSpy });
      }

      return timer;
    }) as typeof setInterval);

  const clearIntervalSpy = vi
    .spyOn(globalThis, "clearInterval")
    .mockImplementation(((timer: NodeJS.Timeout | undefined) => {
      clearedTimers.push(timer);
      realClearInterval(timer);
    }) as typeof clearInterval);

  const slowTurn = [
    {
      method: "turn/started",
      params: {
        threadId: "x",
        turn: { id: "turn-periodic-a", status: "inProgress" },
      },
    },
    {
      delayMs: 2_000,
      method: "turn/completed",
      params: {
        threadId: "x",
        turn: { id: "turn-periodic-a", status: "completed" },
      },
    },
  ];

  try {
    await writeScript({ stdinCloseDelayMs: 50, turns: [slowTurn] });
    vi.stubEnv("OMNYO_CODEX_IDLE_RECYCLE_BYTES", "0");
    vi.stubEnv("OMNYO_CODEX_BUSY_DRAIN_BYTES", "1");

    const providerA = await startThreadWithOptions(1, "thr_periodic_a");
    expect(registered).toHaveLength(1);
    expect(registered[0]!.delay).toBe(60_000);
    expect(registered[0]!.unrefSpy).toHaveBeenCalled();

    const turnAPromise = sendSharedTurn(
      2,
      "thr_periodic_a",
      providerA,
      "creq_perd222222",
    );

    await waitFor(async () =>
      harness.messages.some(
        (message) =>
          message.method === "thread/delta" &&
          JSON.stringify(message.params).includes("turn-periodic-a"),
      ),
    );

    registered[0]!.callback();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await exitCount()).toBe(0);

    const providerB = await startThreadWithOptions(3, "thr_periodic_b");
    expect(providerB).toBeTruthy();
    expect(await spawnCount()).toBe(2);

    expect((await turnAPromise).error).toBeUndefined();
    await waitFor(async () => (await exitCount()) === 1);

    await experimental_killAllChildrenForTests();
    expect(clearedTimers).toContain(registered[0]!.timer);
  } finally {
    setIntervalSpy.mockRestore();
    clearIntervalSpy.mockRestore();
  }
}, 30_000);
