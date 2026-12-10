import { assertNever } from "../assert-never.js";
import type { JsonObject } from "../contracts/definition.js";
import type { Invocation } from "../data/records.js";
import type { ActionState, InvocationResult } from "./adapter.js";
import { legacyOwnerPrincipal, type ExecutionPrincipal } from "./principal.js";

export interface InvocationAuthority {
  reference: string;
  scope: string;
}

export type CancelReason = "stop" | "cancel" | "timeout" | "grace";

export type TerminalInvocationStatus = "succeeded" | "failed" | "timed-out" | "cancelled";

export type InvocationPhase =
  | { kind: "queued"; admissionReason: string | null; dueAt: number }
  | { kind: "retry-wait"; nextRetryAt: number; dueAt: number }
  | {
      kind: "dispatching";
      dispatchedAt: number;
      deadlineAt: number;
      dueAt: number;
      authority: InvocationAuthority | null;
      threadId: string | null;
      confirmedLive: boolean;
      retrySafe: boolean;
    }
  | {
      kind: "running";
      dispatchedAt: number;
      deadlineAt: number;
      dueAt: number;
      authority: InvocationAuthority | null;
      threadId: string | null;
      confirmedLive: boolean;
      retrySafe: boolean;
    }
  | {
      kind: "result-ready";
      dispatchedAt: number;
      deadlineAt: number;
      dueAt: number;
      authority: InvocationAuthority | null;
      threadId: string | null;
      confirmedLive: boolean;
      retrySafe: boolean;
      candidate: InvocationResult;
      receivedAt: number;
    }
  | {
      kind: "cancelling";
      dispatchedAt: number;
      deadlineAt: number;
      dueAt: number;
      authority: InvocationAuthority | null;
      threadId: string | null;
      confirmedLive: boolean;
      retrySafe: boolean;
      cancelReason: CancelReason;
      candidate: InvocationResult | null;
      receivedAt: number | null;
    }
  | {
      kind: "uncertain";
      dispatchedAt: number;
      deadlineAt: number;
      dueAt: number;
      authority: InvocationAuthority | null;
      threadId: string | null;
      confirmedLive: boolean;
      retrySafe: boolean;
      cancelReason: CancelReason | null;
      candidate: InvocationResult | null;
      receivedAt: number | null;
      unknownAcknowledged: boolean;
    }
  | {
      kind: "terminal";
      status: TerminalInvocationStatus;
      dispatchedAt: number;
      deadlineAt: number;
      quiescentAt: number | null;
      dueAt: number;
      authority: InvocationAuthority | null;
      threadId: string | null;
      cancelReason: CancelReason | null;
      candidate: InvocationResult | null;
      receivedAt: number | null;
      retrySafe: boolean;
      unknownAcknowledged: boolean;
      retired: boolean;
    };

export interface InvocationModel {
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
  attempt: number;
  maxAttempts: number;
  retainedBytes: number;
  homeThreadId: string | null;
  failureReason?: string | null;
  dismissedAt?: number | null;
  phase: InvocationPhase;
}

export type InvocationEvent =
  | { kind: "defer-admission"; reason: string }
  | {
      kind: "admit";
      dispatchedAt: number;
      deadlineAt: number;
      generation: number;
      dueAt: number;
      authority: InvocationAuthority | null;
    }
  | { kind: "exhaust-budget" }
  | { kind: "fail-before-dispatch"; at: number }
  | {
      kind: "submit-result";
      candidate: InvocationResult;
      receivedAt: number;
      dueAt: number;
    }
  | {
      kind: "request-cancel";
      reason: CancelReason;
      at: number;
      setQuiescent: boolean;
      preserveExistingReason?: boolean;
    }
  | { kind: "mark-unknown"; acknowledge: boolean; dueAt?: number }
  | {
      kind: "observe-uncertain";
      threadId: string | null;
      confirmedLive: boolean;
      retrySafe: boolean;
      retainedBytes: number;
      dueAt: number;
    }
  | {
      kind: "observe-running";
      threadId: string | null;
      confirmedLive: boolean;
      retrySafe: boolean;
      retainedBytes: number;
      deadlineAt?: number;
      dueAt: number;
      candidate: InvocationResult | null;
      receivedAt: number | null;
    }
  | {
      kind: "observe-quiescent";
      at: number;
      threadId: string | null;
      retrySafe: boolean;
      retainedBytes: number;
      status: TerminalInvocationStatus;
      candidate: InvocationResult | null;
      receivedAt: number | null;
      dueAt: number;
      failureReason?: string | null;
      clearUnknownAcknowledged?: boolean;
    }
  | {
      kind: "schedule-retry";
      attemptId: string;
      attempt: number;
      nextRetryAt: number;
    }
  | { kind: "dismiss"; at: number }
  | { kind: "retire" };

export function isInvocationOwned(phase: InvocationPhase): boolean {
  switch (phase.kind) {
    case "queued":
    case "retry-wait":
    case "terminal":
      return false;
    case "dispatching":
    case "running":
    case "result-ready":
    case "cancelling":
    case "uncertain":
      return true;
    default:
      return assertNever(phase);
  }
}

export function isInvocationTerminal(phase: InvocationPhase): boolean {
  return phase.kind === "terminal";
}

export function decodeInvocation(record: Invocation): InvocationModel {
  const base = {
    instanceId: record.instanceId,
    principal: record.principal,
    entryId: record.entryId,
    invocationId: record.invocationId,
    attemptId: record.attemptId,
    generation: record.generation,
    specHash: record.specHash,
    projectId: record.projectId,
    environmentId: record.environmentId,
    state: record.state,
    context: record.context,
    attempt: record.attempt,
    maxAttempts: record.maxAttempts,
    retainedBytes: record.retainedBytes,
    homeThreadId: record.homeThreadId,
    failureReason: record.failureReason ?? null,
    dismissedAt: record.dismissedAt ?? null,
  };

  let phase: InvocationPhase;

  switch (record.status) {
    case "pending":
      phase =
        record.nextRetryAt !== null
          ? { kind: "retry-wait", nextRetryAt: record.nextRetryAt, dueAt: record.dueAt }
          : { kind: "queued", admissionReason: record.admissionReason, dueAt: record.dueAt };
      break;
    case "dispatching":
      phase = {
        kind: "dispatching",
        dispatchedAt: record.dispatchedAt,
        deadlineAt: record.deadlineAt,
        dueAt: record.dueAt,
        authority: record.authority,
        threadId: record.threadId,
        confirmedLive: record.confirmedLive,
        retrySafe: record.retrySafe,
      };
      break;
    case "running":
      phase = {
        kind: "running",
        dispatchedAt: record.dispatchedAt,
        deadlineAt: record.deadlineAt,
        dueAt: record.dueAt,
        authority: record.authority,
        threadId: record.threadId,
        confirmedLive: record.confirmedLive,
        retrySafe: record.retrySafe,
      };
      break;
    case "result-ready":
      phase =
        record.candidate !== null
          ? {
              kind: "result-ready",
              dispatchedAt: record.dispatchedAt,
              deadlineAt: record.deadlineAt,
              dueAt: record.dueAt,
              authority: record.authority,
              threadId: record.threadId,
              confirmedLive: record.confirmedLive,
              retrySafe: record.retrySafe,
              candidate: record.candidate,
              receivedAt: record.receivedAt ?? record.dispatchedAt,
            }
          : {
              kind: "running",
              dispatchedAt: record.dispatchedAt,
              deadlineAt: record.deadlineAt,
              dueAt: record.dueAt,
              authority: record.authority,
              threadId: record.threadId,
              confirmedLive: record.confirmedLive,
              retrySafe: record.retrySafe,
            };
      break;
    case "cancel-requested":
      phase = {
        kind: "cancelling",
        dispatchedAt: record.dispatchedAt,
        deadlineAt: record.deadlineAt,
        dueAt: record.dueAt,
        authority: record.authority,
        threadId: record.threadId,
        confirmedLive: record.confirmedLive,
        retrySafe: record.retrySafe,
        cancelReason: record.cancelReason ?? "cancel",
        candidate: record.candidate,
        receivedAt: record.receivedAt,
      };
      break;
    case "uncertain":
      phase = {
        kind: "uncertain",
        dispatchedAt: record.dispatchedAt,
        deadlineAt: record.deadlineAt,
        dueAt: record.dueAt,
        authority: record.authority,
        threadId: record.threadId,
        confirmedLive: record.confirmedLive,
        retrySafe: record.retrySafe,
        cancelReason: record.cancelReason,
        candidate: record.candidate,
        receivedAt: record.receivedAt,
        unknownAcknowledged: record.unknownAcknowledged,
      };
      break;
    case "succeeded":
    case "failed":
    case "timed-out":
    case "cancelled":
      phase = {
        kind: "terminal",
        status: record.status,
        dispatchedAt: record.dispatchedAt,
        deadlineAt: record.deadlineAt,
        quiescentAt: record.quiescentAt,
        dueAt: record.dueAt,
        authority: record.authority,
        threadId: record.threadId,
        cancelReason: record.cancelReason,
        candidate: record.candidate,
        receivedAt: record.receivedAt,
        retrySafe: record.retrySafe,
        unknownAcknowledged: record.unknownAcknowledged,
        retired: record.retired,
      };
      break;
    default:
      return assertNever(record.status);
  }

  return { ...base, phase };
}

export function encodeInvocation(model: InvocationModel): Invocation {
  const base = {
    instanceId: model.instanceId,
    principal: model.principal ?? legacyOwnerPrincipal,
    entryId: model.entryId,
    invocationId: model.invocationId,
    attemptId: model.attemptId,
    generation: model.generation,
    specHash: model.specHash,
    projectId: model.projectId,
    environmentId: model.environmentId,
    state: model.state,
    context: model.context,
    attempt: model.attempt,
    maxAttempts: model.maxAttempts,
    retainedBytes: model.retainedBytes,
    homeThreadId: model.homeThreadId,
    failureReason: model.failureReason ?? null,
    dismissedAt: model.dismissedAt ?? null,
    owned: isInvocationOwned(model.phase),
  };

  const { phase } = model;

  switch (phase.kind) {
    case "queued":
      return {
        ...base,
        status: "pending",
        dispatchedAt: 0,
        deadlineAt: 0,
        threadId: null,
        retired: false,
        confirmedLive: false,
        nextRetryAt: null,
        admissionReason: phase.admissionReason,
        candidate: null,
        receivedAt: null,
        quiescentAt: null,
        cancelReason: null,
        unknownAcknowledged: false,
        authority: null,
        retrySafe: false,
        dueAt: phase.dueAt,
      };
    case "retry-wait":
      return {
        ...base,
        status: "pending",
        dispatchedAt: 0,
        deadlineAt: 0,
        threadId: null,
        retired: false,
        confirmedLive: false,
        nextRetryAt: phase.nextRetryAt,
        admissionReason: null,
        candidate: null,
        receivedAt: null,
        quiescentAt: null,
        cancelReason: null,
        unknownAcknowledged: false,
        authority: null,
        retrySafe: false,
        dueAt: phase.dueAt,
      };
    case "dispatching":
      return {
        ...base,
        status: "dispatching",
        dispatchedAt: phase.dispatchedAt,
        deadlineAt: phase.deadlineAt,
        threadId: phase.threadId,
        retired: false,
        confirmedLive: phase.confirmedLive,
        nextRetryAt: null,
        admissionReason: null,
        candidate: null,
        receivedAt: null,
        quiescentAt: null,
        cancelReason: null,
        unknownAcknowledged: false,
        authority: phase.authority,
        retrySafe: phase.retrySafe,
        dueAt: phase.dueAt,
      };
    case "running":
      return {
        ...base,
        status: "running",
        dispatchedAt: phase.dispatchedAt,
        deadlineAt: phase.deadlineAt,
        threadId: phase.threadId,
        retired: false,
        confirmedLive: phase.confirmedLive,
        nextRetryAt: null,
        admissionReason: null,
        candidate: null,
        receivedAt: null,
        quiescentAt: null,
        cancelReason: null,
        unknownAcknowledged: false,
        authority: phase.authority,
        retrySafe: phase.retrySafe,
        dueAt: phase.dueAt,
      };
    case "result-ready":
      return {
        ...base,
        status: "result-ready",
        dispatchedAt: phase.dispatchedAt,
        deadlineAt: phase.deadlineAt,
        threadId: phase.threadId,
        retired: false,
        confirmedLive: phase.confirmedLive,
        nextRetryAt: null,
        admissionReason: null,
        candidate: phase.candidate,
        receivedAt: phase.receivedAt,
        quiescentAt: null,
        cancelReason: null,
        unknownAcknowledged: false,
        authority: phase.authority,
        retrySafe: phase.retrySafe,
        dueAt: phase.dueAt,
      };
    case "cancelling":
      return {
        ...base,
        status: "cancel-requested",
        dispatchedAt: phase.dispatchedAt,
        deadlineAt: phase.deadlineAt,
        threadId: phase.threadId,
        retired: false,
        confirmedLive: phase.confirmedLive,
        nextRetryAt: null,
        admissionReason: null,
        candidate: phase.candidate,
        receivedAt: phase.receivedAt,
        quiescentAt: null,
        cancelReason: phase.cancelReason,
        unknownAcknowledged: false,
        authority: phase.authority,
        retrySafe: phase.retrySafe,
        dueAt: phase.dueAt,
      };
    case "uncertain":
      return {
        ...base,
        status: "uncertain",
        dispatchedAt: phase.dispatchedAt,
        deadlineAt: phase.deadlineAt,
        threadId: phase.threadId,
        retired: false,
        confirmedLive: phase.confirmedLive,
        nextRetryAt: null,
        admissionReason: null,
        candidate: phase.candidate,
        receivedAt: phase.receivedAt,
        quiescentAt: null,
        cancelReason: phase.cancelReason,
        unknownAcknowledged: phase.unknownAcknowledged,
        authority: phase.authority,
        retrySafe: phase.retrySafe,
        dueAt: phase.dueAt,
      };
    case "terminal":
      return {
        ...base,
        status: phase.status,
        dispatchedAt: phase.dispatchedAt,
        deadlineAt: phase.deadlineAt,
        threadId: phase.threadId,
        retired: phase.retired,
        confirmedLive: false,
        nextRetryAt: null,
        admissionReason: null,
        candidate: phase.candidate,
        receivedAt: phase.receivedAt,
        quiescentAt: phase.quiescentAt,
        cancelReason: phase.cancelReason,
        unknownAcknowledged: phase.unknownAcknowledged,
        authority: phase.authority,
        retrySafe: phase.retrySafe,
        dueAt: phase.dueAt,
      };
    default:
      return assertNever(phase);
  }
}

function invalidTransition(phase: InvocationPhase, event: InvocationEvent): never {
  throw new Error(`Invalid invocation transition: ${phase.kind} <- ${event.kind}`);
}

export function transitionInvocation(
  model: InvocationModel,
  event: InvocationEvent,
): InvocationModel {
  const { phase } = model;

  switch (phase.kind) {
    case "queued":
    case "retry-wait":
      switch (event.kind) {
        case "defer-admission":
          return {
            ...model,
            phase: { kind: "queued", admissionReason: event.reason, dueAt: phase.dueAt },
          };
        case "admit":
          return {
            ...model,
            generation: event.generation,
            phase: {
              kind: "dispatching",
              dispatchedAt: event.dispatchedAt,
              deadlineAt: event.deadlineAt,
              dueAt: event.dueAt,
              authority: event.authority,
              threadId: null,
              confirmedLive: false,
              retrySafe: false,
            },
          };
        case "exhaust-budget":
          return {
            ...model,
            phase: {
              kind: "terminal",
              status: "cancelled",
              dispatchedAt: 0,
              deadlineAt: 0,
              quiescentAt: null,
              dueAt: phase.dueAt,
              authority: null,
              threadId: null,
              cancelReason: null,
              candidate: null,
              receivedAt: null,
              retrySafe: false,
              unknownAcknowledged: false,
              retired: true,
            },
          };
        case "fail-before-dispatch":
          return {
            ...model,
            phase: {
              kind: "terminal",
              status: "failed",
              dispatchedAt: 0,
              deadlineAt: 0,
              quiescentAt: event.at,
              dueAt: phase.dueAt,
              authority: null,
              threadId: null,
              cancelReason: null,
              candidate: null,
              receivedAt: null,
              retrySafe: false,
              unknownAcknowledged: false,
              retired: true,
            },
          };
        case "request-cancel":
          return {
            ...model,
            phase: {
              kind: "terminal",
              status: "cancelled",
              dispatchedAt: 0,
              deadlineAt: 0,
              quiescentAt: event.setQuiescent ? event.at : null,
              dueAt: event.setQuiescent ? phase.dueAt : event.at,
              authority: null,
              threadId: null,
              cancelReason: event.reason,
              candidate: null,
              receivedAt: null,
              retrySafe: false,
              unknownAcknowledged: false,
              retired: true,
            },
          };
        case "submit-result":
        case "mark-unknown":
        case "observe-uncertain":
        case "observe-running":
        case "observe-quiescent":
        case "schedule-retry":
        case "dismiss":
        case "retire":
          return invalidTransition(phase, event);
        default:
          return assertNever(event);
      }

    case "dispatching":
    case "running":
    case "result-ready":
    case "cancelling":
    case "uncertain":
      switch (event.kind) {
        case "submit-result":
          if (phase.kind === "cancelling")
            return {
              ...model,
              phase: {
                ...phase,
                candidate: event.candidate,
                receivedAt: event.receivedAt,
                dueAt: event.dueAt,
              },
            };

          if (phase.kind === "uncertain")
            return {
              ...model,
              phase: {
                ...phase,
                candidate: event.candidate,
                receivedAt: event.receivedAt,
                dueAt: event.dueAt,
              },
            };

          return {
            ...model,
            phase: {
              kind: "result-ready",
              dispatchedAt: phase.dispatchedAt,
              deadlineAt: phase.deadlineAt,
              dueAt: event.dueAt,
              authority: phase.authority,
              threadId: phase.threadId,
              confirmedLive: phase.confirmedLive,
              retrySafe: phase.retrySafe,
              candidate: event.candidate,
              receivedAt: event.receivedAt,
            },
          };

        case "request-cancel": {
          const candidate =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.candidate
              : null;

          const receivedAt =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.receivedAt
              : null;

          const nextReason =
            event.preserveExistingReason && phase.kind === "cancelling"
              ? phase.cancelReason
              : event.preserveExistingReason && phase.kind === "uncertain" && phase.cancelReason
                ? phase.cancelReason
                : event.reason;

          return {
            ...model,
            phase: {
              kind: "cancelling",
              dispatchedAt: phase.dispatchedAt,
              deadlineAt: phase.deadlineAt,
              dueAt: event.at,
              authority: phase.authority,
              threadId: phase.threadId,
              confirmedLive: phase.confirmedLive,
              retrySafe: phase.retrySafe,
              cancelReason: nextReason,
              candidate,
              receivedAt,
            },
          };
        }

        case "mark-unknown": {
          const candidate =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.candidate
              : null;

          const receivedAt =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.receivedAt
              : null;

          const cancelReason =
            phase.kind === "cancelling" || phase.kind === "uncertain" ? phase.cancelReason : null;

          const priorAck = phase.kind === "uncertain" ? phase.unknownAcknowledged : false;

          return {
            ...model,
            phase: {
              kind: "uncertain",
              dispatchedAt: phase.dispatchedAt,
              deadlineAt: phase.deadlineAt,
              dueAt: event.dueAt ?? phase.dueAt,
              authority: phase.authority,
              threadId: phase.threadId,
              confirmedLive: phase.confirmedLive,
              retrySafe: phase.retrySafe,
              cancelReason,
              candidate,
              receivedAt,
              unknownAcknowledged: event.acknowledge ? true : priorAck,
            },
          };
        }

        case "observe-uncertain": {
          const candidate =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.candidate
              : null;

          const receivedAt =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.receivedAt
              : null;

          const cancelReason =
            phase.kind === "cancelling" || phase.kind === "uncertain" ? phase.cancelReason : null;

          const unknownAcknowledged =
            phase.kind === "uncertain" ? phase.unknownAcknowledged : false;

          return {
            ...model,
            retainedBytes: event.retainedBytes,
            phase: {
              kind: "uncertain",
              dispatchedAt: phase.dispatchedAt,
              deadlineAt: phase.deadlineAt,
              dueAt: event.dueAt,
              authority: phase.authority,
              threadId: event.threadId,
              confirmedLive: event.confirmedLive,
              retrySafe: event.retrySafe,
              cancelReason,
              candidate,
              receivedAt,
              unknownAcknowledged,
            },
          };
        }

        case "observe-running": {
          const existingCandidate =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.candidate
              : null;

          const existingReceivedAt =
            phase.kind === "result-ready" ||
            phase.kind === "cancelling" ||
            phase.kind === "uncertain"
              ? phase.receivedAt
              : null;

          const candidate = existingCandidate ?? event.candidate;
          const receivedAt = existingReceivedAt ?? event.receivedAt;

          if (phase.kind === "cancelling")
            return {
              ...model,
              retainedBytes: event.retainedBytes,
              phase: {
                ...phase,
                threadId: event.threadId,
                confirmedLive: event.confirmedLive,
                retrySafe: event.retrySafe,
                dueAt: event.dueAt,
                candidate,
                receivedAt,
              },
            };

          if (candidate !== null && receivedAt !== null)
            return {
              ...model,
              retainedBytes: event.retainedBytes,
              phase: {
                kind: "result-ready",
                dispatchedAt: phase.dispatchedAt,
                deadlineAt: event.deadlineAt ?? phase.deadlineAt,
                dueAt: event.dueAt,
                authority: phase.authority,
                threadId: event.threadId,
                confirmedLive: event.confirmedLive,
                retrySafe: event.retrySafe,
                candidate,
                receivedAt,
              },
            };

          return {
            ...model,
            retainedBytes: event.retainedBytes,
            phase: {
              kind: "running",
              dispatchedAt: phase.dispatchedAt,
              deadlineAt: event.deadlineAt ?? phase.deadlineAt,
              dueAt: event.dueAt,
              authority: phase.authority,
              threadId: event.threadId,
              confirmedLive: event.confirmedLive,
              retrySafe: event.retrySafe,
            },
          };
        }

        case "observe-quiescent": {
          const cancelReason =
            phase.kind === "cancelling" || phase.kind === "uncertain" ? phase.cancelReason : null;

          const unknownAcknowledged = event.clearUnknownAcknowledged
            ? false
            : phase.kind === "uncertain"
              ? phase.unknownAcknowledged
              : false;

          return {
            ...model,
            retainedBytes: event.retainedBytes,
            failureReason: event.failureReason ?? null,
            dismissedAt: null,
            phase: {
              kind: "terminal",
              status: event.status,
              dispatchedAt: phase.dispatchedAt,
              deadlineAt: phase.deadlineAt,
              quiescentAt: event.at,
              dueAt: event.dueAt,
              authority: phase.authority,
              threadId: event.threadId,
              cancelReason,
              candidate: event.candidate,
              receivedAt: event.receivedAt,
              retrySafe: event.retrySafe,
              unknownAcknowledged,
              retired: false,
            },
          };
        }

        case "defer-admission":
        case "admit":
        case "exhaust-budget":
        case "fail-before-dispatch":
        case "schedule-retry":
        case "dismiss":
        case "retire":
          return invalidTransition(phase, event);
        default:
          return assertNever(event);
      }

    case "terminal":
      switch (event.kind) {
        case "schedule-retry":
          return {
            ...model,
            attemptId: event.attemptId,
            attempt: event.attempt,
            failureReason: null,
            dismissedAt: null,
            phase: {
              kind: "retry-wait",
              nextRetryAt: event.nextRetryAt,
              dueAt: event.nextRetryAt,
            },
          };
        case "dismiss":
          return { ...model, dismissedAt: event.at };
        case "retire":
          return { ...model, phase: { ...phase, retired: true } };
        case "defer-admission":
        case "admit":
        case "exhaust-budget":
        case "fail-before-dispatch":
        case "submit-result":
        case "request-cancel":
        case "mark-unknown":
        case "observe-uncertain":
        case "observe-running":
        case "observe-quiescent":
          return invalidTransition(phase, event);
        default:
          return assertNever(event);
      }

    default:
      return assertNever(phase);
  }
}
