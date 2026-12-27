import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hasActivePluginSdkCaller,
  isolateInProcessPluginFetch,
  runWithPluginSdkCaller,
} from "../plugins/plugin-api.js";
import { setPluginHookProvider } from "../plugins/plugin-extension-bridge.js";
import { runMessageDispatchHookPass } from "./dispatch-hooks.js";

const testCaller = {
  user: { userId: "local-owner", role: "owner" as const },
  surface: "http" as const,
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
          attempt: "initial",
          initiator: "user",
          senderThreadId: null,
          origin: null,
          originPluginId: null,
          startedOnBehalfOf: null,
          parentThreadId: null,
          queuedMessages: [],
          pluginSubmission: undefined,
        },
      );
    });

    expect(outcome).toEqual({ kind: "proceed" });
    expect(callerInsideHook).toBe(false);
    expect(callerInsideHookAfterAwait).toBe(false);
  });
});
