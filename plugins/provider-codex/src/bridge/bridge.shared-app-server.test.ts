import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { experimental_createBridgeJsonRpcTestHarness as createBridgeJsonRpcTestHarness } from "@omnyo/plugin-sdk/provider-bridge/testing";
import { z } from "zod";
import { experimental_killAllChildrenForTests, handleLine } from "./bridge.js";
import {
  FULL_ACCESS_SESSION_OPTIONS,
  stubFakeCodexAppServer,
} from "./fake-codex-app-server-harness.js";

let harness: ReturnType<typeof createBridgeJsonRpcTestHarness>;

let workDir: string;

let processLogPath: string;

let requestLogPath: string;

let launchLogPath: string;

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
  const scriptPath = join(workDir, "script.json");
  await writeFile(
    scriptPath,
    JSON.stringify({
      processLogPath,
      requestLogPath,
      launchLogPath,
      turns: [],
    }),
  );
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
