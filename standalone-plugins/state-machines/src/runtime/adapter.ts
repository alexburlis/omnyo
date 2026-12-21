import type { JsonObject, JsonValue, StateDefinition } from "../contracts/definition.js";
import type { ExecutionPrincipal } from "./principal.js";

export function agentPreflightFailure(reason: string): InvocationObservation {
  return {
    status: "quiescent",
    confirmedLive: false,
    retrySafe: false,
    reason,
    result: { type: "failed", payload: { reason, stage: "agent-preflight" } },
  };
}

export type StartHome =
  | { kind: "new"; title: string | null }
  | { kind: "thread"; threadId: string }
  | { kind: "none" };

export type ActionState = Extract<StateDefinition, { kind: "agent" | "command" }>;

export interface ActionInvocation {
  principal?: ExecutionPrincipal;
  instanceId: string;
  entryId: string;
  invocationId: string;
  attemptId: string;
  generation: number;
  specHash: string;
  projectId: string;
  environmentId: string;
  state: ActionState;
  context: JsonObject;
  dispatchedAt: number;
  deadlineAt: number;
  threadId: string | null;
  attempt: number;
  homeThreadId: string | null;
}

export interface HomeThreadExecution {
  providerId: string;
  model: string;
  reasoningLevel: string;
  serviceTier?: string;
}

export interface HomeThreadRequest {
  principal?: ExecutionPrincipal;
  instanceId: string;
  projectId: string;
  environmentId: string;
  machineName: string;
  requestId: string;
  execution?: HomeThreadExecution;
}

export interface InvocationResult {
  type: "succeeded" | "failed" | "timed-out" | "cancelled" | "no-result" | "result";
  outcome?: string;
  payload: JsonValue;
}

export interface DeferredExecution {
  kind: "concurrency-queue" | "provider-retry" | "retry-decision";
  resumeAt?: number | null;
}

export interface InvocationObservation {
  status: "running" | "quiescent" | "not-found" | "uncertain";
  confirmedLive: boolean;
  threadId?: string;
  result?: InvocationResult;
  retrySafe?: boolean;
  retainedBytes?: number;
  waitingForPerson?: { threadId: string; interactionId: string };
  deferred?: DeferredExecution;
  reason?: string;
}

export interface StateMachineAdapter {
  validateEnvironment(input: {
    principal?: ExecutionPrincipal;
    projectId: string;
    environmentId: string;
  }): Promise<{ persistent: boolean }>;
  claimGithubStart?(input: {
    machineId: string;
    versionId: string;
    environmentId: string;
    projectId: string;
    instanceId: string;
    requestId: string;
    home: StartHome;
    context: JsonObject;
  }): Promise<{ runId: string }>;
  createHomeThread(input: HomeThreadRequest): Promise<{ threadId: string }>;
  homeThreadProblem(input: {
    projectId: string;
    threadId: string;
    principal?: ExecutionPrincipal;
  }): Promise<string | null>;
  start(invocation: ActionInvocation): Promise<InvocationObservation>;
  retire?(invocation: ActionInvocation & { candidate?: InvocationResult | null }): Promise<void>;
  inspect(invocation: ActionInvocation): Promise<InvocationObservation>;
  cancel(invocation: ActionInvocation): Promise<InvocationObservation>;
  readLog(input: {
    invocation: ActionInvocation;
    cursor: number;
    limit: number;
  }): Promise<{ text: string; nextCursor: number; truncated: boolean }>;
  authorize?(
    input: ActionInvocation,
  ): Promise<{ allowed: boolean; reference?: string; scope?: string }>;
  observe?(input: {
    principal: ExecutionPrincipal;
    instanceId: string;
    entryId: string;
    subscriptionId: string;
    state: StateDefinition;
    context: JsonObject;
    environmentId: string;
  }): Promise<{
    value: JsonValue;
    sourceVersion?: number;
    event?: { type: string; payload: JsonValue; subject: string };
  }>;
}

export type Lifecycle = "running" | "paused" | "stopping" | "stopped" | "completed" | "failed";

export type Phase =
  | "waiting"
  | "queued"
  | "executing"
  | "retry-wait"
  | "needs-person"
  | "uncertain";

export type AttemptStatus =
  | "pending"
  | "dispatching"
  | "running"
  | "result-ready"
  | "succeeded"
  | "failed"
  | "timed-out"
  | "cancel-requested"
  | "cancelled"
  | "uncertain";

export interface Actor {
  kind: "client" | "worker";
  threadId?: string;
  principal?: ExecutionPrincipal;
}
