import { threadIdentityResultSchema } from "@omnyo/provider-bridge-protocol";
import {
  ignoredJsonRpcResultSchema,
  type ProviderCommandPlan,
  type ProviderRequestCommandPlan,
  type SendJsonRpcRequestArgs,
} from "@omnyo/provider-bridge-protocol/bridge-kit";
import type { z } from "zod";
import { toProviderExecutionContext } from "./execution-options.js";
import type { AdapterCommand } from "./provider-adapter.js";
import type { RuntimeProviderProcess } from "./runtime-provider-process.js";
import type { AgentRuntime } from "./types.js";

const PREPARED_THREAD_REWIND_TTL_MS = 5 * 60_000;

const PREPARED_THREAD_REWIND_RETRY_MS = 30_000;

interface PreparedThreadRewind {
  state: "prepared";
  cleanupPromise: Promise<void> | null;
  cleanupTimer: ReturnType<typeof setTimeout> | null;
  retainHistoryForForks: boolean;
  processKey: string;
  providerId: string;
  providerState: RuntimeProviderProcess["identity"];
  providerThreadId: string;
  stagingThreadId: string;
  threadId: string;
}

interface PreparingThreadRewind {
  state: "preparing";
  promise: Promise<{ providerThreadId: string }>;
}

type StagedThreadRewind = PreparingThreadRewind | PreparedThreadRewind;

type PrepareThreadRewindArgs = Parameters<
  AgentRuntime["prepareThreadRewind"]
>[0];

export interface ThreadRewindManagerDeps {
  workspacePath: string;
  threadCreationRequestTimeoutMs: number;
  suppressedThreadEventIds: Set<string>;
  onStderr?: (line: string, threadId?: string) => void;
  runThreadOperation: <TResult>(args: {
    threadId: string;
    work: () => Promise<TResult>;
  }) => Promise<TResult>;
  ensureReadyProviderProcess: (args: {
    bridgeLaunch: PrepareThreadRewindArgs["bridgeLaunch"];
    providerId: string;
    skillRoots?: PrepareThreadRewindArgs["skillRoots"];
    options?: PrepareThreadRewindArgs["options"];
  }) => Promise<{ processKey: string; proc: RuntimeProviderProcess }>;
  requireProviderProcess: (args: {
    processKey: string;
    providerId: string;
  }) => RuntimeProviderProcess;
  resolveRuntimeThreadEnvironment: (args: {
    contributedEnv: NonNullable<PrepareThreadRewindArgs["contributedEnv"]>;
    environmentId: string;
    projectId?: string;
    threadId: string;
  }) => { envVars: Record<string, string> };
  registerThreadProvider: (args: {
    providerId: string;
    providerState: RuntimeProviderProcess["identity"];
    threadId: string;
  }) => void;
  recordProviderThreadIdentity: (
    proc: RuntimeProviderProcess,
    threadId: string,
    providerThreadId: string,
  ) => void;
  forgetThreadIdentity: (args: {
    providerState: RuntimeProviderProcess["identity"];
    threadId: string;
  }) => void;
  forgetThreadRuntimeStateForProviderState: (
    providerState: RuntimeProviderProcess["identity"],
    threadId: string,
    reason: "staged-rewind-released",
  ) => void;
  releaseThreadOnBridgeBestEffort: (args: {
    proc: RuntimeProviderProcess;
    threadId: string;
  }) => Promise<void>;
  releaseIdleProviderProcess: (proc: RuntimeProviderProcess) => Promise<void>;
  requireProviderRequestPlan: (args: {
    commandType: AdapterCommand["type"];
    plan: ProviderCommandPlan;
    providerId: string;
  }) => ProviderRequestCommandPlan;
  sendCommand: <TResult>(args: {
    proc: RuntimeProviderProcess;
    message: SendJsonRpcRequestArgs<TResult>["message"];
    resultSchema: z.ZodType<TResult>;
    timeoutMs?: number;
    recovery?: {
      bridgeLaunch?: PrepareThreadRewindArgs["bridgeLaunch"];
      providerId: string;
      providerThreadId: string;
      threadId: string;
    };
  }) => Promise<TResult>;
}

export function createThreadRewindManager(deps: ThreadRewindManagerDeps) {
  const stagedThreadRewinds = new Map<string, StagedThreadRewind>();

  function scheduleCleanup(
    leaseId: string,
    prepared: PreparedThreadRewind,
    delayMs: number,
  ): void {
    if (prepared.cleanupTimer !== null) {
      clearTimeout(prepared.cleanupTimer);
    }

    prepared.cleanupTimer = setTimeout(() => {
      void discard(leaseId);
    }, delayMs);
    prepared.cleanupTimer.unref?.();
  }

  function finishCleanup(
    leaseId: string,
    prepared: PreparedThreadRewind,
  ): void {
    if (prepared.cleanupTimer !== null) {
      clearTimeout(prepared.cleanupTimer);
      prepared.cleanupTimer = null;
    }

    if (stagedThreadRewinds.get(leaseId) === prepared) {
      stagedThreadRewinds.delete(leaseId);
    }

    deps.suppressedThreadEventIds.delete(prepared.stagingThreadId);
  }

  async function sendStagedThreadDiscard(
    proc: RuntimeProviderProcess,
    stagingThreadId: string,
    providerThreadId: string,
  ): Promise<void> {
    const command = proc.adapter.buildCommandPlan({
      type: "thread/discard",
      threadId: stagingThreadId,
      providerThreadId,
    });

    if (command.kind === "request") {
      await deps.sendCommand({
        proc,
        message: command,
        resultSchema: ignoredJsonRpcResultSchema,
      });
    }
  }

  async function discard(leaseId: string): Promise<void> {
    const staged = stagedThreadRewinds.get(leaseId);

    if (staged?.state === "preparing") {
      try {
        await staged.promise;
      } catch {
        return;
      }
    }

    const prepared = stagedThreadRewinds.get(leaseId);

    if (prepared === undefined || prepared.state !== "prepared") {
      return;
    }

    if (prepared.cleanupPromise !== null) {
      await prepared.cleanupPromise;

      return;
    }

    const cleanup = (async () => {
      let proc: RuntimeProviderProcess;

      try {
        proc = deps.requireProviderProcess({
          processKey: prepared.processKey,
          providerId: prepared.providerId,
        });
      } catch {
        deps.forgetThreadRuntimeStateForProviderState(
          prepared.providerState,
          prepared.stagingThreadId,
          "staged-rewind-released",
        );
        finishCleanup(leaseId, prepared);

        return;
      }

      if (prepared.retainHistoryForForks) {
        await deps.releaseThreadOnBridgeBestEffort({
          proc,
          threadId: prepared.stagingThreadId,
        });
        deps.forgetThreadRuntimeStateForProviderState(
          proc.identity,
          prepared.stagingThreadId,
          "staged-rewind-released",
        );
        finishCleanup(leaseId, prepared);

        return;
      }

      try {
        await sendStagedThreadDiscard(
          proc,
          prepared.stagingThreadId,
          prepared.providerThreadId,
        );
      } catch (error) {
        scheduleCleanup(leaseId, prepared, PREPARED_THREAD_REWIND_RETRY_MS);
        deps.onStderr?.(
          `Failed to discard staged rewind ${leaseId}; retrying: ${error instanceof Error ? error.message : String(error)}`,
        );

        return;
      }

      deps.forgetThreadRuntimeStateForProviderState(
        proc.identity,
        prepared.stagingThreadId,
        "staged-rewind-released",
      );
      finishCleanup(leaseId, prepared);

      try {
        await deps.releaseIdleProviderProcess(proc);
      } catch (error) {
        deps.onStderr?.(
          `Failed to stop the idle provider after discarding staged rewind ${leaseId}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    })();

    prepared.cleanupPromise = cleanup;

    try {
      await cleanup;
    } finally {
      if (
        stagedThreadRewinds.get(leaseId) === prepared &&
        prepared.cleanupPromise === cleanup
      ) {
        prepared.cleanupPromise = null;
      }
    }
  }

  async function prepare({
    environmentId,
    threadId,
    leaseId,
    projectId,
    providerId,
    contributedEnv = [],
    sourceProviderThreadId,
    retainThroughProviderCheckpoint,
    bridgeLaunch,
    skillRoots,
    options: execOpts,
    instructions,
    dynamicTools,
    instructionMode = "append",
  }: PrepareThreadRewindArgs): Promise<{ providerThreadId: string }> {
    const existing = stagedThreadRewinds.get(leaseId);

    if (existing !== undefined) {
      return existing.state === "preparing"
        ? existing.promise
        : { providerThreadId: existing.providerThreadId };
    }

    const preparation = deps.runThreadOperation({
      threadId,
      work: async () => {
        const { processKey, proc } = await deps.ensureReadyProviderProcess({
          bridgeLaunch,
          providerId,
          skillRoots,
          options: execOpts,
        });

        if (!proc.adapter.capabilities.supportsFork) {
          throw new Error(
            `Preparing a thread rewind is not supported by ${providerId}`,
          );
        }

        const stagingThreadId = `${threadId}:rewind:${leaseId}`;
        deps.suppressedThreadEventIds.add(stagingThreadId);
        deps.registerThreadProvider({
          providerId,
          providerState: proc.identity,
          threadId: stagingThreadId,
        });
        let retainedForDiscard = false;
        let providerThreadIdForCleanup: string | undefined;

        try {
          const resolvedEnvironment = deps.resolveRuntimeThreadEnvironment({
            contributedEnv,
            environmentId,
            projectId,
            threadId,
          });

          const adapterCommand: AdapterCommand = {
            type: "thread/fork",
            threadId: stagingThreadId,
            cwd: deps.workspacePath,
            sourceProviderThreadId,
            sourceProviderCheckpointId: retainThroughProviderCheckpoint,
            options: toProviderExecutionContext({
              envVars: resolvedEnvironment.envVars,
              execOpts,
              instructions,
            }),
            dynamicTools,
            instructionMode,
          };

          const command = deps.requireProviderRequestPlan({
            commandType: adapterCommand.type,
            plan: proc.adapter.buildCommandPlan(adapterCommand),
            providerId,
          });

          const result = await deps.sendCommand({
            proc,
            message: command,
            resultSchema: threadIdentityResultSchema,
            timeoutMs: deps.threadCreationRequestTimeoutMs,
            recovery: {
              bridgeLaunch,
              providerId,
              providerThreadId: sourceProviderThreadId,
              threadId: stagingThreadId,
            },
          });

          const providerThreadId = result.providerThreadId;
          providerThreadIdForCleanup = providerThreadId;
          deps.recordProviderThreadIdentity(
            proc,
            stagingThreadId,
            providerThreadId,
          );

          const prepared: PreparedThreadRewind = {
            state: "prepared",
            cleanupPromise: null,
            cleanupTimer: null,
            retainHistoryForForks: false,
            processKey,
            providerId,
            providerState: proc.identity,
            providerThreadId,
            stagingThreadId,
            threadId,
          };

          stagedThreadRewinds.set(leaseId, prepared);
          scheduleCleanup(leaseId, prepared, PREPARED_THREAD_REWIND_TTL_MS);
          retainedForDiscard = true;

          return { providerThreadId };
        } finally {
          if (!retainedForDiscard) {
            if (providerThreadIdForCleanup !== undefined) {
              try {
                await sendStagedThreadDiscard(
                  proc,
                  stagingThreadId,
                  providerThreadIdForCleanup,
                );
              } catch (error) {
                deps.onStderr?.(
                  `Failed to discard unretained staged rewind ${leaseId}: ${error instanceof Error ? error.message : String(error)}`,
                );
              }
            } else {
              await deps.releaseThreadOnBridgeBestEffort({
                proc,
                threadId: stagingThreadId,
              });
            }

            deps.suppressedThreadEventIds.delete(stagingThreadId);
            deps.forgetThreadIdentity({
              providerState: proc.identity,
              threadId: stagingThreadId,
            });
          }
        }
      },
    });

    stagedThreadRewinds.set(leaseId, {
      state: "preparing",
      promise: preparation,
    });

    try {
      return await preparation;
    } catch (error) {
      const current = stagedThreadRewinds.get(leaseId);

      if (current?.state === "preparing" && current.promise === preparation) {
        stagedThreadRewinds.delete(leaseId);
      }

      throw error;
    }
  }

  function markRetainedForForks(sourceProviderThreadId: string): void {
    for (const staged of stagedThreadRewinds.values()) {
      if (
        staged.state === "prepared" &&
        staged.providerThreadId === sourceProviderThreadId
      ) {
        staged.retainHistoryForForks = true;
      }
    }
  }

  async function discardAll(): Promise<void> {
    await Promise.all(
      [...stagedThreadRewinds.keys()].map((leaseId) => discard(leaseId)),
    );
  }

  function rekeyProcessKeys(nextProcessKeys: ReadonlyMap<string, string>): void {
    for (const staged of stagedThreadRewinds.values()) {
      if (staged.state !== "prepared") {
        continue;
      }

      const nextProcessKey = nextProcessKeys.get(staged.processKey);

      if (nextProcessKey !== undefined) {
        staged.processKey = nextProcessKey;
      }
    }
  }

  return {
    prepare,
    discard,
    markRetainedForForks,
    rekeyProcessKeys,
    discardAll,
  };
}
