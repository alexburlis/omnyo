import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActivePluginSdkCaller,
  isolateInProcessPluginFetch,
  runWithPluginSdkCaller,
} from "../plugins/plugin-api.js";
import { setPluginHookProvider } from "../plugins/plugin-extension-bridge.js";
import {
  runMessageDispatchHookPass,
  withEvaluationLock,
} from "./dispatch-hooks.js";

const testCaller = {
  user: { userId: "local-owner", role: "owner" as const },
  surface: "app" as const,
  membershipGeneration: null,
};

afterEach(() => {
  setPluginHookProvider(undefined);
  vi.restoreAllMocks();
});

describe("plugin SDK caller isolation", () => {
  it("clears ambient sdkCallerContext across isolateInProcessPluginFetch", async () => {
    let callerInsideBeforeAwait: boolean | undefined;
    let callerInsideAfterAwait: boolean | undefined;
    let deferredCallbackCaller: boolean | undefined;
    let runDeferred!: () => void;

    const deferredStarted = new Promise<void>((resolve) => {
      runDeferred = resolve;
    });

    let deferredDone!: Promise<void>;

    const isolated = isolateInProcessPluginFetch(async () => {
      callerInsideBeforeAwait = hasActivePluginSdkCaller();
      deferredDone = deferredStarted.then(() => {
        deferredCallbackCaller = hasActivePluginSdkCaller();
      });
      await Promise.resolve();
      callerInsideAfterAwait = hasActivePluginSdkCaller();

      return new Response("ok");
    });

    await runWithPluginSdkCaller(testCaller, async () => {
      expect(hasActivePluginSdkCaller()).toBe(true);
      const response = await isolated("http://127.0.0.1:1/api/v1/health");
      expect(await response.text()).toBe("ok");
      expect(hasActivePluginSdkCaller()).toBe(true);
    });

    expect(hasActivePluginSdkCaller()).toBe(false);
    runDeferred();
    await deferredDone;

    expect(callerInsideBeforeAwait).toBe(false);
    expect(callerInsideAfterAwait).toBe(false);
    expect(deferredCallbackCaller).toBe(false);
  });

  it("clears ambient sdkCallerContext when executing message.dispatch hooks", async () => {
    let callerInsideHook: boolean | undefined;
    let callerInsideHookAfterAwait: boolean | undefined;

    setPluginHookProvider({
      decisionTimeoutMs: 5_000,
      listHooks: () => [
        {
          pluginId: "concurrency-limit",
          handler: async () => {
            callerInsideHook = hasActivePluginSdkCaller();
            await Promise.resolve();
            callerInsideHookAfterAwait = hasActivePluginSdkCaller();

            return { action: "proceed" as const };
          },
        },
      ],
      invokeHook: async (_registration, _label, run) => {
        try {
          return { ok: true as const, value: await run() };
        } catch (error) {
          return {
            ok: false as const,
            error: error instanceof Error ? error.message : String(error),
          };
        }
      },
    });

    const outcome = await runWithPluginSdkCaller(testCaller, async () => {
      expect(hasActivePluginSdkCaller()).toBe(true);

      return runMessageDispatchHookPass(
        {
          db: {} as never,
          hub: {} as never,
          logger: {
            info: vi.fn(),
            warn: vi.fn(),
            error: vi.fn(),
            debug: vi.fn(),
          } as never,
        },
        {
          thread: { id: "thr_1", title: "Test" } as never,
          threadResponse: { id: "thr_1", title: "Test" } as never,
          project: { id: "proj_1" } as never,
          environmentId: null,
          intendedHostId: null,
          environmentIntent: null,
          input: [],
          requestedExecution: {} as never,
          executionSources: {} as never,
          attempt: "start-turn",
          initiator: "user",
          senderThreadId: null,
          origin: null,
          originPluginId: null,
          startedOnBehalfOf: null,
          parentThreadId: null,
          queuedMessages: [],
          pluginSubmission: null,
        },
      );
    });

    expect(outcome).toEqual({ kind: "proceed" });
    expect(callerInsideHook).toBe(false);
    expect(callerInsideHookAfterAwait).toBe(false);
  });

  it("runs evaluation locks concurrently for different threads and serializes per thread", async () => {
    const events: string[] = [];
    let releaseA1!: () => void;
    let releaseB1!: () => void;
    let markA1Started!: () => void;
    let markB1Started!: () => void;

    const a1Started = new Promise<void>((resolve) => {
      markA1Started = resolve;
    });

    const b1Started = new Promise<void>((resolve) => {
      markB1Started = resolve;
    });

    const a1 = withEvaluationLock("thr_a", async () => {
      events.push("a1:start");
      markA1Started();
      await new Promise<void>((resolve) => {
        releaseA1 = resolve;
      });
      events.push("a1:end");

      return "a1";
    });

    const a2 = withEvaluationLock("thr_a", async () => {
      events.push("a2:start");
      events.push("a2:end");

      return "a2";
    });

    const b1 = withEvaluationLock("thr_b", async () => {
      events.push("b1:start");
      markB1Started();
      await new Promise<void>((resolve) => {
        releaseB1 = resolve;
      });
      events.push("b1:end");

      return "b1";
    });

    await Promise.all([a1Started, b1Started]);
    expect(events).toEqual(["a1:start", "b1:start"]);

    releaseB1();
    await expect(b1).resolves.toBe("b1");
    expect(events).not.toContain("a2:start");

    releaseA1();
    await expect(a1).resolves.toBe("a1");
    await expect(a2).resolves.toBe("a2");
    expect(events).toEqual([
      "a1:start",
      "b1:start",
      "b1:end",
      "a1:end",
      "a2:start",
      "a2:end",
    ]);

    await expect(
      withEvaluationLock("thr_a", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    await expect(withEvaluationLock("thr_a", async () => "ok")).resolves.toBe(
      "ok",
    );
  });
});
