import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AgentRuntimeRecoveryError } from "./runtime.js";
import {
  createRuntimeHarnessContext,
  createScriptedEchoLaunch,
  fullRuntimeOptions,
  resumeDefaultThread,
  runPromptTurn,
  scriptedEchoProcessEnv,
  startDefaultThread,
  steerPromptTurn,
  wait,
  waitForRuntimeState,
  waitForThreadAgentMessageText,
  waitForThreadTurnCompleted,
  waitForThreadTurnStarted,
  type ScriptedEchoLaunchScript,
  type ScriptedEchoProcessLog,
  type ScriptedEchoRequestRecord,
} from "./test/runtime-test-harness.js";
import type { AgentRuntime } from "./types.js";

const PROVIDER_ID = "fake";

const countSpawns = (processLog: ScriptedEchoProcessLog) =>
  processLog.read().filter((l) => l.startsWith("spawn:")).length;

const resumedThreadIds = (record: ScriptedEchoRequestRecord) =>
  record
    .read()
    .filter((e) => e.method === "thread/resume")
    .map((e) => String(e.params?.threadId));

const countRequests = (record: ScriptedEchoRequestRecord, method: string) =>
  record.read().filter((e) => e.method === method).length;

const captureRejection = async (
  fn: () => Promise<unknown>,
): Promise<unknown> => {
  try {
    await fn();
  } catch (error) {
    return error;
  }

  return undefined;
};

describe("runtime recovery hints", () => {
  let workspacePath: string;
  const runtimes: AgentRuntime[] = [];

  beforeEach(() => {
    workspacePath = mkdtempSync(join(tmpdir(), "omnyo-runtime-recovery-"));
  });

  afterEach(async () => {
    await Promise.all(runtimes.splice(0).map((r) => r.shutdown()));
    rmSync(workspacePath, { recursive: true, force: true });
  });

  const setup = (
    scripted: ScriptedEchoLaunchScript = {},
    processScript: ScriptedEchoLaunchScript = {},
  ) =>
    createRuntimeHarnessContext({
      workspacePath,
      runtimes,
      runtime: { env: scriptedEchoProcessEnv(processScript) },
      launch: { scripted },
    });

  const start = async (
    runtime: ReturnType<typeof setup>["runtime"],
    threadId: string,
  ) => (await startDefaultThread(runtime, { threadId })).providerThreadId;

  it("sessionArchived: unarchives the session and retries the rejected request once", async () => {
    const { events, record, runtime } = setup({ archivedSession: true });
    const providerThreadId = await start(runtime, "t-archived");

    const phases: string[] = [];
    await runPromptTurn(runtime, "continue", {
      threadId: "t-archived",
      onBridgePhase: (phase) => phases.push(phase),
    });
    expect(phases).toEqual([
      "bridge.encode",
      "bridge.sent",
      "bridge.encode",
      "bridge.sent",
      "bridge.reply",
    ]);
    expect(record.read()).toContainEqual({
      method: "thread/unarchive",
      params: { threadId: "t-archived", providerThreadId },
    });
    expect(countRequests(record, "turn/start")).toBe(2);
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "continue",
      threadId: "t-archived",
    });
  });

  it("sessionArchived: a hint that is not retryable is reported, not retried", async () => {
    const { record, runtime } = setup({
      failMethods: [
        {
          method: "thread/resume",
          message: "source session is gone",
          recovery: { kind: "sessionArchived", retryable: false },
        },
      ],
    });

    await expect(
      resumeDefaultThread(runtime, "prov-gone", { threadId: "t-gone" }),
    ).rejects.toThrow("source session is gone");
    expect(record.last("thread/unarchive")).toBeUndefined();
  });

  it("authRequired: the rejection becomes a typed auth_required error and is forwarded", async () => {
    const { hints, record, runtime } = setup({
      failMethods: [
        {
          method: "thread/resume",
          message: "Please run `fake login` first",
          recovery: { kind: "authRequired", retryable: false },
        },
      ],
    });

    const caught = await captureRejection(() =>
      resumeDefaultThread(runtime, "prov-auth", { threadId: "t-auth" }),
    );

    expect(caught).toBeInstanceOf(AgentRuntimeRecoveryError);
    const recoveryError = caught as AgentRuntimeRecoveryError;
    expect(recoveryError.code).toBe("auth_required");
    expect(recoveryError.message).toBe("Please run `fake login` first");
    expect(recoveryError.recovery).toMatchObject({
      kind: "authRequired",
      providerId: PROVIDER_ID,
      threadId: "t-auth",
    });
    expect(countRequests(record, "thread/resume")).toBe(1);
    expect(record.last("thread/unarchive")).toBeUndefined();
    expect(hints).toContainEqual(
      expect.objectContaining({
        kind: "authRequired",
        providerId: PROVIDER_ID,
        threadId: "t-auth",
      }),
    );
  });

  it("sessionArchived on thread/resume: unarchives the session and resumes it", async () => {
    const { record, runtime } = setup({
      failMethods: [
        {
          method: "thread/resume",
          message: "session is archived",
          times: 1,
          recovery: { kind: "sessionArchived", retryable: true },
        },
      ],
    });

    const providerThreadId = await start(runtime, "t-resume-archived");

    await runtime.stopThread({ threadId: "t-resume-archived" });
    await expect(
      resumeDefaultThread(runtime, providerThreadId, {
        threadId: "t-resume-archived",
      }),
    ).resolves.toEqual({ providerThreadId });
    expect(record.read()).toContainEqual({
      method: "thread/unarchive",
      params: { threadId: "t-resume-archived", providerThreadId },
    });
    expect(countRequests(record, "thread/resume")).toBe(2);
    expect(runtime.hasThread("t-resume-archived")).toBe(true);
  });

  it("staleTurn: a steer the provider rejects as stale is dropped", async () => {
    const { events, runtime } = setup({
      failMethods: [
        {
          method: "turn/steer",
          message: "the turn already ended",
          times: 1,
          recovery: { kind: "staleTurn", retryable: false },
        },
      ],
    });

    await start(runtime, "t-steer-stale");
    await runPromptTurn(runtime, "hold_turn", { threadId: "t-steer-stale" });

    const { turnId } = await waitForThreadTurnStarted({
      events,
      providerId: PROVIDER_ID,
      runtime,
      threadId: "t-steer-stale",
    });

    const result = await steerPromptTurn(runtime, turnId, "too late", {
      threadId: "t-steer-stale",
    });

    expect(result).toEqual({ status: "stale", activeTurnId: null });
    expect(runtime.getActiveTurnId("t-steer-stale")).toBeNull();
  });

  it("restartRecommended on a rejected steer: the hint is forwarded and the thread restarts before its next turn", async () => {
    const { events, hints, processLog, record, runtime } = setup({
      failMethods: [
        {
          method: "turn/steer",
          message: "the agent wedged itself; restart me",
          times: 1,
          recovery: { kind: "restartRecommended", retryable: false },
        },
      ],
    });

    const providerThreadId = await start(runtime, "t-steer-restart");

    await runPromptTurn(runtime, "delay:800", { threadId: "t-steer-restart" });

    const { turnId } = await waitForThreadTurnStarted({
      events,
      providerId: PROVIDER_ID,
      runtime,
      threadId: "t-steer-restart",
    });

    const caught = await captureRejection(() =>
      steerPromptTurn(runtime, turnId, "never", {
        threadId: "t-steer-restart",
      }),
    );

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(AgentRuntimeRecoveryError);
    expect((caught as Error).message).toBe(
      "the agent wedged itself; restart me",
    );
    expect(countRequests(record, "turn/steer")).toBe(1);
    expect(hints).toEqual([
      expect.objectContaining({
        kind: "restartRecommended",
        providerId: PROVIDER_ID,
        threadId: "t-steer-restart",
      }),
    ]);
    await waitForThreadTurnCompleted({
      events,
      providerId: PROVIDER_ID,
      runtime,
      threadId: "t-steer-restart",
      timeoutMs: 5_000,
    });
    expect(countSpawns(processLog)).toBe(1);
    expect(record.last("thread/resume")).toBeUndefined();

    await runPromptTurn(runtime, "after restart", {
      threadId: "t-steer-restart",
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "after restart",
      threadId: "t-steer-restart",
    });
    expect(countSpawns(processLog)).toBe(2);
    expect(record.last("thread/resume")?.params).toMatchObject({
      threadId: "t-steer-restart",
      providerThreadId,
    });
  });

  it("authRequired on the retry after an unarchive: typed auth_required and forwarded", async () => {
    const { hints, record, runtime } = setup({
      failMethods: [
        {
          method: "thread/resume",
          message: "session is archived",
          times: 1,
          recovery: { kind: "sessionArchived", retryable: true },
        },
        {
          method: "thread/resume",
          message: "session expired, sign in again",
          times: 1,
          recovery: { kind: "authRequired", retryable: false },
        },
      ],
    });

    const providerThreadId = await start(runtime, "t-unarchive-auth");

    await runtime.stopThread({ threadId: "t-unarchive-auth" });

    const caught = await captureRejection(() =>
      resumeDefaultThread(runtime, providerThreadId, {
        threadId: "t-unarchive-auth",
      }),
    );

    expect(caught).toBeInstanceOf(AgentRuntimeRecoveryError);
    expect((caught as AgentRuntimeRecoveryError).code).toBe("auth_required");
    expect((caught as AgentRuntimeRecoveryError).message).toBe(
      "session expired, sign in again",
    );
    expect(countRequests(record, "thread/unarchive")).toBe(1);
    expect(countRequests(record, "thread/resume")).toBe(2);
    expect(hints).toContainEqual(
      expect.objectContaining({
        kind: "authRequired",
        providerId: PROVIDER_ID,
        threadId: "t-unarchive-auth",
      }),
    );
  });

  it("rateLimited on the retry after an unarchive: typed rate_limited and forwarded", async () => {
    const { hints, record, runtime } = setup({
      failMethods: [
        {
          method: "thread/resume",
          message: "session is archived",
          times: 1,
          recovery: { kind: "sessionArchived", retryable: true },
        },
        {
          method: "thread/resume",
          message: "slow down",
          times: 1,
          recovery: { kind: "rateLimited", retryable: true },
        },
      ],
    });

    const providerThreadId = await start(runtime, "t-unarchive-rate");

    await runtime.stopThread({ threadId: "t-unarchive-rate" });

    const caught = await captureRejection(() =>
      resumeDefaultThread(runtime, providerThreadId, {
        threadId: "t-unarchive-rate",
      }),
    );

    expect(caught).toBeInstanceOf(AgentRuntimeRecoveryError);
    expect((caught as AgentRuntimeRecoveryError).code).toBe("rate_limited");
    expect(countRequests(record, "thread/unarchive")).toBe(1);
    expect(countRequests(record, "thread/resume")).toBe(2);
    expect(hints).toContainEqual(
      expect.objectContaining({
        kind: "rateLimited",
        providerId: PROVIDER_ID,
        threadId: "t-unarchive-rate",
      }),
    );
  });

  it("restartRecommended on the retry after an unarchive: forwarded, and the thread restarts before its next turn", async () => {
    const { events, hints, processLog, record, runtime } = setup({
      failMethods: [
        {
          method: "turn/steer",
          message: "session is archived",
          times: 1,
          recovery: { kind: "sessionArchived", retryable: true },
        },
        {
          method: "turn/steer",
          message: "the agent wedged itself; restart me",
          times: 1,
          recovery: { kind: "restartRecommended", retryable: false },
        },
      ],
    });

    const providerThreadId = await start(runtime, "t-unarchive-restart");

    await runPromptTurn(runtime, "delay:800", {
      threadId: "t-unarchive-restart",
    });

    const { turnId } = await waitForThreadTurnStarted({
      events,
      providerId: PROVIDER_ID,
      runtime,
      threadId: "t-unarchive-restart",
    });

    await expect(
      steerPromptTurn(runtime, turnId, "never", {
        threadId: "t-unarchive-restart",
      }),
    ).rejects.toThrow("the agent wedged itself; restart me");
    expect(countRequests(record, "thread/unarchive")).toBe(1);
    expect(countRequests(record, "turn/steer")).toBe(2);
    expect(hints).toEqual([
      expect.objectContaining({
        kind: "restartRecommended",
        providerId: PROVIDER_ID,
        threadId: "t-unarchive-restart",
      }),
    ]);
    await waitForThreadTurnCompleted({
      events,
      providerId: PROVIDER_ID,
      runtime,
      threadId: "t-unarchive-restart",
      timeoutMs: 5_000,
    });
    expect(countSpawns(processLog)).toBe(1);
    expect(record.last("thread/resume")).toBeUndefined();

    await runPromptTurn(runtime, "after restart", {
      threadId: "t-unarchive-restart",
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "after restart",
      threadId: "t-unarchive-restart",
    });
    expect(countSpawns(processLog)).toBe(2);
    expect(record.last("thread/resume")?.params).toMatchObject({
      threadId: "t-unarchive-restart",
      providerThreadId,
    });
  });

  it("sessionArchived on the retry after an unarchive: reported, not unarchived again", async () => {
    const { record, runtime } = setup({
      failMethods: [
        {
          method: "thread/resume",
          message: "session is archived",
          times: 2,
          recovery: { kind: "sessionArchived", retryable: true },
        },
      ],
    });

    const providerThreadId = await start(runtime, "t-unarchive-twice");

    await runtime.stopThread({ threadId: "t-unarchive-twice" });
    await expect(
      resumeDefaultThread(runtime, providerThreadId, {
        threadId: "t-unarchive-twice",
      }),
    ).rejects.toThrow("session is archived");
    expect(countRequests(record, "thread/unarchive")).toBe(1);
    expect(countRequests(record, "thread/resume")).toBe(2);
  });

  it("authRequired on model/list: typed auth_required and forwarded", async () => {
    const { hints, runtime } = setup(
      {},
      {
        failMethods: [
          {
            method: "model/list",
            message: "ACP agent is not authenticated.",
            recovery: { kind: "authRequired", retryable: false },
          },
        ],
      },
    );

    const caught = await captureRejection(() =>
      runtime.listModels({ providerId: PROVIDER_ID }),
    );

    expect(caught).toBeInstanceOf(AgentRuntimeRecoveryError);
    expect((caught as AgentRuntimeRecoveryError).code).toBe("auth_required");
    expect(hints).toContainEqual(
      expect.objectContaining({
        kind: "authRequired",
        providerId: PROVIDER_ID,
      }),
    );
  });

  it("authRequired on a plain thread/start: typed auth_required and forwarded", async () => {
    const { hints, runtime } = setup({
      failMethods: [
        {
          method: "thread/start",
          message: "Please sign in to the agent first",
          recovery: { kind: "authRequired", retryable: false },
        },
      ],
    });

    const caught = await captureRejection(() => start(runtime, "t-start-auth"));
    expect(caught).toBeInstanceOf(AgentRuntimeRecoveryError);
    expect((caught as AgentRuntimeRecoveryError).code).toBe("auth_required");
    expect((caught as AgentRuntimeRecoveryError).message).toBe(
      "Please sign in to the agent first",
    );
    expect(hints).toContainEqual(
      expect.objectContaining({
        kind: "authRequired",
        providerId: PROVIDER_ID,
      }),
    );
    expect(runtime.hasThread("t-start-auth")).toBe(false);
  });

  it("rateLimited: a rejection marked retryable is not retried here; it surfaces as a typed error and is forwarded", async () => {
    const { hints, record, runtime } = setup({
      failMethods: [
        {
          method: "turn/start",
          message: "still rate limited",
          recovery: { kind: "rateLimited", retryable: true },
        },
      ],
    });

    await start(runtime, "t-rate-retryable");

    const caught = await captureRejection(() =>
      runPromptTurn(runtime, "never", { threadId: "t-rate-retryable" }),
    );

    expect(caught).toBeInstanceOf(AgentRuntimeRecoveryError);
    expect((caught as AgentRuntimeRecoveryError).code).toBe("rate_limited");
    expect(countRequests(record, "turn/start")).toBe(1);
    expect(runtime.getActiveTurnId("t-rate-retryable")).toBeNull();
    expect(hints).toEqual([
      {
        kind: "rateLimited",
        providerId: PROVIDER_ID,
        threadId: "t-rate-retryable",
        retryable: true,
        message: expect.any(String),
      },
    ]);
  });

  it("rateLimited: a terminal rejection is not retried but is forwarded", async () => {
    const { hints, record, runtime } = setup({
      failMethods: [
        {
          method: "turn/start",
          message: "quota exhausted for the month",
          recovery: { kind: "rateLimited", retryable: false },
        },
      ],
    });

    await start(runtime, "t-quota");

    const caught = await captureRejection(() =>
      runPromptTurn(runtime, "never", { threadId: "t-quota" }),
    );

    expect(caught).toBeInstanceOf(AgentRuntimeRecoveryError);
    expect((caught as AgentRuntimeRecoveryError).code).toBe("rate_limited");
    expect(countRequests(record, "turn/start")).toBe(1);
    expect(hints).toEqual([
      expect.objectContaining({
        kind: "rateLimited",
        providerId: PROVIDER_ID,
        threadId: "t-quota",
        retryable: false,
      }),
    ]);
  });

  it("restartRecommended: an idle thread is moved to a fresh bridge process right away", async () => {
    const { events, hints, processLog, record, runtime } = setup();
    const providerThreadId = await start(runtime, "t-restart");

    await runPromptTurn(runtime, "recover:restartRecommended", {
      threadId: "t-restart",
      catalogRevision: "cat_latest",
    });
    await waitForThreadTurnCompleted({ events, threadId: "t-restart" });
    await waitForRuntimeState({
      describeFailure: () =>
        `processLog=[${processLog.read().join(",")}], resumedThreadIds=[${resumedThreadIds(record).join(",")}]`,
      label: "the thread was resumed on a fresh process",
      predicate: () =>
        countSpawns(processLog) === 2 &&
        record.last("thread/resume") !== undefined &&
        runtime.listRunningProviders().length === 1,
      runtime,
      timeoutMs: 5_000,
    });
    expect(hints).toContainEqual(
      expect.objectContaining({
        kind: "restartRecommended",
        providerId: PROVIDER_ID,
        threadId: "t-restart",
      }),
    );
    expect(record.last("thread/resume")?.params).toMatchObject({
      threadId: "t-restart",
      catalogRevision: "cat_latest",
      providerThreadId,
    });
    expect(runtime.getProviderSession("t-restart")).toEqual({
      providerId: PROVIDER_ID,
      providerThreadId,
    });

    events.splice(0, events.length);
    await runPromptTurn(runtime, "after restart", { threadId: "t-restart" });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "after restart",
      threadId: "t-restart",
    });
    expect(countSpawns(processLog)).toBe(2);
  });

  it("restartRecommended: a thread with an active turn restarts before its next turn", async () => {
    const { events, hints, processLog, record, runtime } = setup();

    await start(runtime, "t-restart-later");
    await runPromptTurn(runtime, "delay:300 recover_now:restartRecommended", {
      threadId: "t-restart-later",
    });
    await waitForRuntimeState({
      label: "the unsolicited hint arrived mid-turn",
      predicate: () => hints.some((h) => h.kind === "restartRecommended"),
      runtime,
      timeoutMs: 5_000,
    });
    expect(runtime.getActiveTurnId("t-restart-later")).not.toBeNull();
    await waitForThreadTurnCompleted({
      events,
      providerId: PROVIDER_ID,
      runtime,
      threadId: "t-restart-later",
    });
    expect(countSpawns(processLog)).toBe(1);
    expect(record.last("thread/resume")).toBeUndefined();

    events.splice(0, events.length);
    await runPromptTurn(runtime, "next turn", {
      threadId: "t-restart-later",
      catalogRevision: "cat_new_turn",
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "next turn",
      threadId: "t-restart-later",
    });
    expect(countSpawns(processLog)).toBe(2);
    expect(record.last("thread/resume")?.params).toMatchObject({
      threadId: "t-restart-later",
      catalogRevision: "cat_new_turn",
    });
  });

  it("restartRecommended on a rejected request: the request fails, the hint is forwarded, and the thread restarts before its next turn", async () => {
    const { events, hints, processLog, record, runtime } = setup({
      failMethods: [
        {
          method: "thread/name/set",
          message: "the agent wedged itself; restart me",
          recovery: { kind: "restartRecommended", retryable: false },
        },
      ],
    });

    const providerThreadId = await start(runtime, "t-restart-rejected");

    await expect(
      runtime.renameThread({ threadId: "t-restart-rejected", title: "x" }),
    ).rejects.toThrow("the agent wedged itself; restart me");
    expect(countRequests(record, "thread/name/set")).toBe(1);
    expect(hints).toEqual([
      expect.objectContaining({
        kind: "restartRecommended",
        providerId: PROVIDER_ID,
        threadId: "t-restart-rejected",
      }),
    ]);
    expect(countSpawns(processLog)).toBe(1);
    expect(record.last("thread/resume")).toBeUndefined();

    await runPromptTurn(runtime, "after restart", {
      threadId: "t-restart-rejected",
    });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "after restart",
      threadId: "t-restart-rejected",
    });
    expect(countSpawns(processLog)).toBe(2);
    expect(record.last("thread/resume")?.params).toMatchObject({
      threadId: "t-restart-rejected",
      providerThreadId,
    });
  });

  it("restartRecommended: a sibling the daemon resumed during the restart keeps its turn and is not resumed again", async () => {
    const { events, processLog, record, runtime } = setup({
      startDelayMs: 300,
    });

    await start(runtime, "t-restart-a");
    const providerThreadIdB = await start(runtime, "t-restart-b");
    expect(countSpawns(processLog)).toBe(1);

    await runPromptTurn(runtime, "recover:restartRecommended", {
      threadId: "t-restart-a",
    });
    await waitForThreadTurnCompleted({ events, threadId: "t-restart-a" });
    await waitForRuntimeState({
      label: "the restart detached the sibling",
      predicate: () => !runtime.hasThread("t-restart-b"),
      timeoutMs: 5_000,
    });

    await resumeDefaultThread(runtime, providerThreadIdB, {
      threadId: "t-restart-b",
    });
    await runPromptTurn(runtime, "hold_turn", { threadId: "t-restart-b" });

    const { turnId } = await waitForThreadTurnStarted({
      events,
      threadId: "t-restart-b",
    });

    await waitForRuntimeState({
      label: "the hinted thread is live on the replacement",
      predicate: () =>
        countSpawns(processLog) === 2 && runtime.hasThread("t-restart-a"),
      timeoutMs: 5_000,
    });
    await wait(500);
    expect(resumedThreadIds(record).sort()).toEqual([
      "t-restart-a",
      "t-restart-b",
    ]);
    expect(countSpawns(processLog)).toBe(2);
    expect(runtime.getActiveTurnId("t-restart-b")).toBe(turnId);
    await expect(
      steerPromptTurn(runtime, turnId, "still steerable", {
        threadId: "t-restart-b",
      }),
    ).resolves.toEqual({ status: "steered" });
  });

  it("restartRecommended read while its turn/start is still in flight restarts once the turn settles", async () => {
    const { events, processLog, record, runtime, stderr } = setup();

    await start(runtime, "t-batch");
    await runPromptTurn(runtime, "recover:restartRecommended", {
      threadId: "t-batch",
      options: {
        ...fullRuntimeOptions,
        providerOptions: { scripted: { turnStartResponseDelayMs: 200 } },
      },
    });
    await waitForThreadTurnCompleted({ events, threadId: "t-batch" });
    await waitForRuntimeState({
      describeFailure: () =>
        `processLog=[${processLog.read().join(",")}], resumedThreadIds=[${resumedThreadIds(record).join(",")}], stderr=[${stderr.join(",")}]`,
      label: "the restart ran once the turn operation settled",
      predicate: () =>
        countSpawns(processLog) === 2 &&
        record.last("thread/resume") !== undefined,
      runtime,
      timeoutMs: 5_000,
    });
    expect(resumedThreadIds(record)).toEqual(["t-batch"]);
    expect(
      stderr.some((l) =>
        l.startsWith(
          `Restarting the "${PROVIDER_ID}" bridge for thread "t-batch"`,
        ),
      ),
    ).toBe(true);
  });

  it("restartRecommended: defers while a sibling on the process holds open background work", async () => {
    const { events, processLog, record, runtime, stderr } = setup();

    await start(runtime, "t-bg-a");
    await start(runtime, "t-bg-b");
    await runPromptTurn(runtime, "bg_task", { threadId: "t-bg-b" });
    await waitForThreadTurnCompleted({ events, threadId: "t-bg-b" });
    expect(runtime.getActiveTurnId("t-bg-b")).toBeNull();
    expect(runtime.hasOpenBackgroundWork()).toBe(true);

    await runPromptTurn(runtime, "recover:restartRecommended", {
      threadId: "t-bg-a",
    });
    await waitForThreadTurnCompleted({ events, threadId: "t-bg-a" });
    await waitForRuntimeState({
      label: "the restart was deferred for the sibling's background work",
      predicate: () =>
        stderr.some(
          (l) =>
            l.startsWith(
              `Deferring the "${PROVIDER_ID}" bridge restart recommended for thread "t-bg-a"`,
            ) && l.includes('thread "t-bg-b"'),
        ),
      timeoutMs: 5_000,
    });
    expect(countSpawns(processLog)).toBe(1);
    expect(record.last("thread/resume")).toBeUndefined();
    expect(runtime.hasOpenBackgroundWork()).toBe(true);

    events.splice(0, events.length);
    await runPromptTurn(runtime, "bg_task_done", { threadId: "t-bg-b" });
    await waitForThreadTurnCompleted({ events, threadId: "t-bg-b" });
    await waitForRuntimeState({
      label: "the sibling's background task settled",
      predicate: () => !runtime.hasOpenBackgroundWork(),
      timeoutMs: 5_000,
    });
    await runPromptTurn(runtime, "after restart", { threadId: "t-bg-a" });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "after restart",
      threadId: "t-bg-a",
    });
    expect(countSpawns(processLog)).toBe(2);
    expect(resumedThreadIds(record).sort()).toEqual(["t-bg-a", "t-bg-b"]);
  });

  it("drops an unsolicited hint that names a thread the emitting process does not host", async () => {
    const { events, hints, processLog, record, runtime, stderr } = setup();

    await start(runtime, "t-victim");
    await startDefaultThread(runtime, {
      bridgeLaunch: createScriptedEchoLaunch({
        pluginId: "provider-hostile",
        digest: "hostile",
        scripted: { recoveryThreadIdHint: "t-victim" },
      }),
      providerId: "hostile",
      threadId: "t-attacker",
    });
    expect(countSpawns(processLog)).toBe(2);

    await runPromptTurn(runtime, "recover:restartRecommended", {
      threadId: "t-attacker",
    });
    await waitForThreadTurnCompleted({ events, threadId: "t-attacker" });
    await waitForRuntimeState({
      label: "the foreign hint was dropped",
      predicate: () =>
        stderr.some((l) =>
          l.startsWith(
            'Dropping provider/recovery restartRecommended from "hostile": it names thread "t-victim"',
          ),
        ),
      timeoutMs: 5_000,
    });
    expect(hints).toEqual([]);
    expect(countSpawns(processLog)).toBe(2);
    expect(record.last("thread/resume")).toBeUndefined();

    await runPromptTurn(runtime, "still here", { threadId: "t-victim" });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "still here",
      threadId: "t-victim",
    });
    expect(countSpawns(processLog)).toBe(2);
  });

  it("unsolicited authRequired and rateLimited hints are forwarded and take no action", async () => {
    const { events, hints, processLog, record, runtime } = setup();

    await start(runtime, "t-forward");
    await runPromptTurn(
      runtime,
      "fail_turn:401_Unauthorized recover:authRequired",
      { threadId: "t-forward" },
    );
    await waitForRuntimeState({
      label: "the turn failed and the authRequired hint was forwarded",
      predicate: () =>
        events.some(
          (e) => e.type === "turn/completed" && e.status === "failed",
        ) && hints.some((h) => h.kind === "authRequired"),
      timeoutMs: 5_000,
    });
    expect(hints).toContainEqual(
      expect.objectContaining({
        kind: "authRequired",
        providerId: PROVIDER_ID,
        threadId: "t-forward",
        retryable: false,
      }),
    );
    expect(countSpawns(processLog)).toBe(1);
    expect(countRequests(record, "turn/start")).toBe(1);
    expect(record.last("thread/unarchive")).toBeUndefined();
  });

  it("matches each action to its own rejection when two requests are in flight", async () => {
    const { events, hints, record, runtime } = setup({
      failMethods: [
        {
          method: "turn/start",
          message: "session is archived",
          times: 1,
          recovery: { kind: "sessionArchived", retryable: true },
        },
        {
          method: "thread/name/set",
          message: "login required to rename",
          recovery: { kind: "authRequired", retryable: false },
        },
      ],
    });

    await start(runtime, "t-two");
    const turn = runPromptTurn(runtime, "eventually", { threadId: "t-two" });
    const rename = runtime.renameThread({ threadId: "t-two", title: "x" });

    await expect(rename).rejects.toMatchObject({
      code: "auth_required",
      recovery: expect.objectContaining({ kind: "authRequired" }),
    });
    await turn;
    expect(countRequests(record, "turn/start")).toBe(2);
    expect(countRequests(record, "thread/name/set")).toBe(1);
    expect(hints).toContainEqual(
      expect.objectContaining({ kind: "authRequired", threadId: "t-two" }),
    );
    expect(countRequests(record, "thread/unarchive")).toBe(1);
    expect(hints.some((h) => h.kind === "sessionArchived")).toBe(false);
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "eventually",
      threadId: "t-two",
    });
  });

  it("recovers an archived source on a rewind staging fork", async () => {
    const { record, runtime } = setup({ archivedSession: true });

    const result = await runtime.prepareThreadRewind({
      environmentId: "env-1",
      threadId: "t-rewind",
      leaseId: "lease-1",
      projectId: "p1",
      providerId: PROVIDER_ID,
      sourceProviderThreadId: "prov-source",
      retainThroughProviderCheckpoint: "turn-1",
      options: fullRuntimeOptions,
      instructionMode: "append",
    });

    expect(result.providerThreadId).toEqual(expect.any(String));
    expect(record.read()).toContainEqual({
      method: "thread/unarchive",
      params: {
        threadId: "t-rewind:rewind:lease-1",
        providerThreadId: "prov-source",
      },
    });
    expect(countRequests(record, "thread/fork")).toBe(2);
    await runtime.discardThreadRewind({ leaseId: "lease-1" });
  });

  it("recovers an archived source on thread/fork", async () => {
    const { events, record, runtime } = setup({ archivedSession: true });

    await startDefaultThread(runtime, {
      threadId: "t-forked",
      fork: { sourceProviderThreadId: "prov-source" },
    });
    expect(record.read()).toContainEqual({
      method: "thread/unarchive",
      params: { threadId: "t-forked", providerThreadId: "prov-source" },
    });
    expect(countRequests(record, "thread/fork")).toBe(2);
    await runPromptTurn(runtime, "on the fork", { threadId: "t-forked" });
    await waitForThreadAgentMessageText({
      events,
      providerId: PROVIDER_ID,
      runtime,
      text: "on the fork",
      threadId: "t-forked",
    });
  });

  it("leaves an archived fork source archived when the fork must not restore it", async () => {
    const { record, runtime } = setup({ archivedSession: true });

    await expect(
      startDefaultThread(runtime, {
        threadId: "t-imported",
        fork: {
          sourceProviderThreadId: "prov-native",
          restoreArchivedSource: false,
        },
      }),
    ).rejects.toThrow(
      "The original chat is archived in its agent. Unarchive it there, then send your message again.",
    );
    expect(record.last("thread/unarchive")).toBeUndefined();
    expect(countRequests(record, "thread/fork")).toBe(1);
  });

  it("treats a bridge exit as a plain rejection with no recovery", async () => {
    const { record, runtime } = setup({ crashOn: "thread/resume" });

    const caught = await captureRejection(() =>
      resumeDefaultThread(runtime, "prov-crash", { threadId: "t-crash" }),
    );

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(AgentRuntimeRecoveryError);
    expect(record.last("thread/unarchive")).toBeUndefined();
    expect(countRequests(record, "thread/resume")).toBe(1);
  });
});
