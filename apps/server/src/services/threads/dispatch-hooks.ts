import { isPerformanceDiagnosticsEnabled } from "../system/performance-diagnostics.js";
import { getEnvironment } from "@omnyo/db";
import {
  QUEUED_MESSAGE_WAIT_REASON_MAX_LENGTH,
  type Environment,
  type Host,
  type Project,
  type PromptInput,
  type Thread,
  type StartedOnBehalfOf,
  type ThreadCreateOrigin,
  type ThreadQueuedMessage,
  type ThreadTurnInitiator,
} from "@omnyo/domain";
import { sliceUtf16Head } from "@omnyo/domain/text-utils";
import type {
  ExecutionInputFieldSource,
  ThreadResponse,
} from "@omnyo/server-contract";
import type {
  MessageDispatchHookContext,
  PluginDispatchAttemptKind,
  PluginDispatchEnvironmentIntent,
  PluginDispatchExecution,
  PluginDispatchExecutionSources,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { toEnvironmentResponse } from "../environments/environment-response.js";
import { decideWithinBox } from "../lib/decision-timeout.js";
import { getNonDestroyedHostWithStatus } from "../lib/entity-lookup.js";
import { pluginHookProvider } from "../plugins/plugin-extension-bridge.js";
import { runWithoutPluginSdkCaller } from "../plugins/plugin-api.js";

type DispatchHookDeps = Pick<AppDeps, "db" | "hub" | "logger">;

export type DispatchAttemptKind = PluginDispatchAttemptKind;

const messageDispatchHookDecisionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("proceed") }),
  z.object({
    action: z.literal("wait"),
    reason: z.string().min(1).max(QUEUED_MESSAGE_WAIT_REASON_MAX_LENGTH),
    sendAt: z.number().int().nonnegative().nullable().optional(),
  }),
  z.object({ action: z.literal("reject"), message: z.string().min(1) }),
]);

export interface MessageDispatchWaitDecision {
  pluginId: string;
  reason: string;

  sendAt: number | null;
}

export type MessageDispatchHookPassOutcome =
  | { kind: "proceed" }
  | {
      kind: "wait";

      waiter: MessageDispatchWaitDecision;
      additionalWaiters: readonly MessageDispatchWaitDecision[];
    };

export interface MessageDispatchHookPassRequest {
  startPlacement?: MessageDispatchHookContext["experimental_startPlacement"];
  thread: Thread;

  threadResponse: ThreadResponse;
  project: Project;
  environmentId: string | null;

  intendedHostId: string | null;
  environmentIntent: PluginDispatchEnvironmentIntent | null;
  input: PromptInput[];
  requestedExecution: PluginDispatchExecution;
  executionSources: PluginDispatchExecutionSources;
  attempt: DispatchAttemptKind;
  initiator: ThreadTurnInitiator;
  senderThreadId: string | null;
  origin: ThreadCreateOrigin | null;
  originPluginId: string | null;
  startedOnBehalfOf: StartedOnBehalfOf | null;
  parentThreadId: string | null;
  queuedMessages: ThreadQueuedMessage[];
  pluginSubmission: MessageDispatchHookContext["experimental_submission"];
  continueAfterHooks?: () => Promise<void>;
}

const DISPATCH_REQUEUE_MIN_INTERVAL_MS = 1_000;

const lastRequeuedAtByThreadId = new Map<string, number>();

const lastRequeuedAtByThreadPlugin = new Map<string, number>();

function threadPluginKey(threadId: string, pluginId: string): string {
  return `${threadId}\0${pluginId}`;
}

function forgetExpired(entries: Map<string, number>, now: number): void {
  for (const [key, at] of entries) {
    if (now - at >= DISPATCH_REQUEUE_MIN_INTERVAL_MS) {
      entries.delete(key);
    }
  }
}

export function noteDispatchRequeued(threadId: string, pluginId: string): void {
  const now = Date.now();

  forgetExpired(lastRequeuedAtByThreadId, now);
  forgetExpired(lastRequeuedAtByThreadPlugin, now);
  lastRequeuedAtByThreadId.set(threadId, now);
  lastRequeuedAtByThreadPlugin.set(threadPluginKey(threadId, pluginId), now);
}

export function isDispatchRequeuedRecently(threadId: string): boolean {
  const at = lastRequeuedAtByThreadId.get(threadId);

  return at !== undefined && Date.now() - at < DISPATCH_REQUEUE_MIN_INTERVAL_MS;
}

export function isPluginDispatchRequeuedRecently(
  threadId: string,
  pluginId: string,
): boolean {
  const at = lastRequeuedAtByThreadPlugin.get(
    threadPluginKey(threadId, pluginId),
  );

  return at !== undefined && Date.now() - at < DISPATCH_REQUEUE_MIN_INTERVAL_MS;
}

export function hasMessageDispatchHooks(): boolean {
  const provider = pluginHookProvider();

  return (
    provider !== undefined && provider.listHooks("message.dispatch").length > 0
  );
}

const evaluationLocks = new Map<string, Promise<unknown>>();

let globalEvaluationLock: Promise<unknown> | null = null;

export function withEvaluationLock<T>(run: () => Promise<T>): Promise<T>;
export function withEvaluationLock<T>(
  threadId: string,
  run: () => Promise<T>,
): Promise<T>;
export function withEvaluationLock<T>(
  threadIdOrRun: string | (() => Promise<T>),
  maybeRun?: () => Promise<T>,
): Promise<T> {
  if (typeof threadIdOrRun !== "string") {
    const barriers = [...evaluationLocks.values()];

    if (globalEvaluationLock !== null) {
      barriers.push(globalEvaluationLock);
    }

    const previous =
      barriers.length === 0 ? Promise.resolve() : Promise.all(barriers);

    const result = previous.then(threadIdOrRun, threadIdOrRun);

    const tail = result.then(
      () => undefined,
      () => undefined,
    );

    globalEvaluationLock = tail;
    void tail.finally(() => {
      if (globalEvaluationLock === tail) {
        globalEvaluationLock = null;
      }
    });

    return result;
  }

  const threadId = threadIdOrRun;
  const run = maybeRun!;
  const threadPrevious = evaluationLocks.get(threadId);

  const previous =
    globalEvaluationLock !== null && threadPrevious !== undefined
      ? Promise.all([globalEvaluationLock, threadPrevious])
      : (globalEvaluationLock ?? threadPrevious ?? Promise.resolve());

  const result = previous.then(run, run);

  const tail = result.then(
    () => undefined,
    () => undefined,
  );

  evaluationLocks.set(threadId, tail);
  void tail.finally(() => {
    if (evaluationLocks.get(threadId) === tail) {
      evaluationLocks.delete(threadId);
    }
  });

  return result;
}

function messageDispatchHookFailure(
  pluginId: string,
  detail: string,
): ApiError {
  return new ApiError(
    502,
    "dispatch_hook_failed",
    `The "${pluginId}" plugin's message.dispatch hook failed: ${detail}`,
    { details: { pluginId } },
  );
}

function dispatchRejection(pluginId: string, message: string): ApiError {
  return new ApiError(409, "dispatch_rejected", message, {
    details: { pluginId },
  });
}

export function dispatchEnvironmentAndHost(
  deps: Pick<AppDeps, "db" | "hub">,
  environmentId: string | null,
): { environment: Environment | null; host: Host | null } {
  if (environmentId === null) return { environment: null, host: null };
  const environment = getEnvironment(deps.db, environmentId);

  if (environment === null) return { environment: null, host: null };

  return {
    environment: toEnvironmentResponse(deps.db, environment),
    host: getNonDestroyedHostWithStatus(deps, environment.hostId),
  };
}

export function dispatchInputText(input: readonly PromptInput[]): string {
  return input
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("\n");
}

interface DroppedFromContractStillEmitted {
  startedOnBehalfOf: StartedOnBehalfOf | null;
  queuedMessage: ThreadQueuedMessage | null;
}

function summarizeDispatchProvenance(
  request: MessageDispatchHookPassRequest,
): Pick<
  MessageDispatchHookContext,
  "initiator" | "senderThreadId" | "origin" | "originPluginId"
> {
  const [first, ...rest] = request.queuedMessages;

  if (first === undefined) {
    return {
      initiator: request.initiator,
      senderThreadId: request.senderThreadId,
      origin: request.origin,
      originPluginId: request.originPluginId,
    };
  }

  return {
    origin: rest.every((message) => message.origin === first.origin)
      ? first.origin
      : "mixed",
    originPluginId: rest.every(
      (message) => message.originPluginId === first.originPluginId,
    )
      ? first.originPluginId
      : "mixed",
    initiator: rest.every((message) => message.initiator === first.initiator)
      ? first.initiator
      : "mixed",
    senderThreadId: rest.every(
      (message) => message.senderThreadId === first.senderThreadId,
    )
      ? first.senderThreadId
      : "mixed",
  };
}

function buildHookContext(
  deps: DispatchHookDeps,
  request: MessageDispatchHookPassRequest,
): MessageDispatchHookContext {
  const { environment, host } = dispatchEnvironmentAndHost(
    deps,
    request.environmentId,
  );

  const droppedFromContractStillEmitted: DroppedFromContractStillEmitted = {
    startedOnBehalfOf: request.startedOnBehalfOf,
    queuedMessage: request.queuedMessages[0] ?? null,
  };

  return {
    ...droppedFromContractStillEmitted,
    ...(request.startPlacement
      ? { experimental_startPlacement: request.startPlacement }
      : {}),
    ...summarizeDispatchProvenance(request),
    thread: request.threadResponse,
    attempt: request.attempt,
    project: request.project,
    environment,
    host:
      host ??
      (request.intendedHostId === null
        ? null
        : getNonDestroyedHostWithStatus(deps, request.intendedHostId)),
    environmentIntent: request.environmentIntent,
    input: {
      blocks: [...request.input],
      text: dispatchInputText(request.input),
    },
    requestedExecution: { ...request.requestedExecution },
    executionSources: { ...request.executionSources },
    parentThreadId: request.parentThreadId,
    queuedMessages: request.queuedMessages,
    experimental_submission: request.pluginSubmission,
  };
}

export async function runMessageDispatchHookPass(
  deps: DispatchHookDeps,
  request: MessageDispatchHookPassRequest,
): Promise<MessageDispatchHookPassOutcome> {
  const provider = pluginHookProvider();

  if (provider === undefined) {
    return { kind: "proceed" };
  }

  const hooks = provider.listHooks("message.dispatch");

  if (hooks.length === 0) {
    return { kind: "proceed" };
  }

  const diagnosticsEnabled = isPerformanceDiagnosticsEnabled(deps.db);
  const enqueuedAt = diagnosticsEnabled ? performance.now() : 0;

  const evaluate = async (): Promise<MessageDispatchHookPassOutcome> => {
    const startedAt = diagnosticsEnabled ? performance.now() : 0;
    const queueWaitMs = startedAt - enqueuedAt;
    let outcome: "failed" | "wait" | "proceed" = "failed";
    const hookTimings: { pluginId: string; durationMs: number }[] = [];

    try {
      const context = buildHookContext(deps, request);
      const waits: MessageDispatchWaitDecision[] = [];

      for (const hook of hooks) {
        const hookStartedAt = diagnosticsEnabled ? performance.now() : 0;

        const invocation = await provider.invokeHook(
          hook,
          "message.dispatch hook",
          () =>
            runWithoutPluginSdkCaller(() =>
              decideWithinBox(
                async () => hook.handler(context),
                provider.decisionTimeoutMs,
              ),
            ),
        );

        if (diagnosticsEnabled)
          hookTimings.push({
            pluginId: hook.pluginId,
            durationMs: Math.round(performance.now() - hookStartedAt),
          });

        if (!invocation.ok) {
          throw messageDispatchHookFailure(hook.pluginId, invocation.error);
        }

        if (!invocation.value.ok) {
          throw messageDispatchHookFailure(
            hook.pluginId,
            invocation.value.error,
          );
        }

        const parsed = messageDispatchHookDecisionSchema.safeParse(
          invocation.value.value,
        );

        if (!parsed.success) {
          throw messageDispatchHookFailure(
            hook.pluginId,
            `returned an invalid decision: ${parsed.error.issues
              .map((issue) => `${issue.path.join(".")} ${issue.message}`)
              .join("; ")}`,
          );
        }

        const decision = parsed.data;

        if (decision.action === "reject") {
          throw dispatchRejection(hook.pluginId, decision.message);
        }

        if (decision.action === "wait") {
          waits.push({
            pluginId: hook.pluginId,
            reason: decision.reason,
            sendAt: decision.sendAt ?? null,
          });
          continue;
        }
      }

      const waiter = waits[0];

      if (waiter === undefined) {
        await request.continueAfterHooks?.();

        outcome = "proceed";

        return { kind: "proceed" };
      }

      outcome = "wait";

      return { kind: "wait", waiter, additionalWaiters: waits.slice(1) };
    } finally {
      const executionMs = performance.now() - startedAt;

      if (
        diagnosticsEnabled &&
        isPerformanceDiagnosticsEnabled(deps.db) &&
        (outcome === "failed" || queueWaitMs >= 1_000 || executionMs >= 1_000)
      ) {
        deps.logger.info(
          {
            queueWaitMs: Math.round(queueWaitMs),
            executionMs: Math.round(executionMs),
            hookTimings,
            outcome,
          },
          "Dispatch hook timing",
        );
      }
    }
  };

  return request.thread.status === "pending"
    ? withEvaluationLock(evaluate)
    : withEvaluationLock(request.thread.id, evaluate);
}

export function dispatchWaitReasonForPass(
  outcome: Extract<MessageDispatchHookPassOutcome, { kind: "wait" }>,
): string {
  const extra = outcome.additionalWaiters
    .map((entry) => `${entry.pluginId}: ${entry.reason}`)
    .join("; ");

  const reason =
    extra.length === 0
      ? outcome.waiter.reason
      : `${outcome.waiter.reason} (also waiting on ${extra})`;

  return reason.length > QUEUED_MESSAGE_WAIT_REASON_MAX_LENGTH
    ? `${sliceUtf16Head(reason, QUEUED_MESSAGE_WAIT_REASON_MAX_LENGTH - 1)}…`
    : reason;
}

export function dispatchExecutionSources(args: {
  model?: ExecutionInputFieldSource;
  permissionMode?: ExecutionInputFieldSource;
  providerId?: ExecutionInputFieldSource;
  reasoningLevel?: ExecutionInputFieldSource;
  serviceTier?: ExecutionInputFieldSource;
}): PluginDispatchExecutionSources {
  return {
    providerId: args.providerId ?? null,
    model: args.model ?? null,
    reasoningLevel: args.reasoningLevel ?? null,
    serviceTier: args.serviceTier ?? null,
    permissionMode: args.permissionMode ?? null,
  };
}
