import { assertNever } from "../assert-never.js";
import type { Lifecycle, Phase } from "../contracts/events.js";
import type { Instance } from "../data/records.js";

export type InstanceRunState =
  | { kind: "running"; phase: Phase; pauseAfterStep: boolean }
  | { kind: "paused"; phase: Phase | null }
  | { kind: "stopping"; phase: Phase | null }
  | { kind: "stopped"; outcome: "clean" | "uncertain" }
  | { kind: "completed" }
  | { kind: "failed" };

export type InstanceRunEvent =
  | { kind: "pause" }
  | { kind: "pause-after-step"; hasOwnedWork: boolean }
  | { kind: "resume" }
  | { kind: "stop"; hasOwnedWork: boolean }
  | { kind: "mark-unknown" }
  | { kind: "owned-work-quiescent"; remainingOwned: boolean }
  | { kind: "enter-state"; phase: Phase }
  | { kind: "enter-end"; outcome: "success" | "failure" }
  | { kind: "complete-pause-after-step" }
  | { kind: "set-phase"; phase: Phase }
  | { kind: "pause-on-fault" };

export function decodeInstanceRunState(
  instance: Pick<Instance, "lifecycle" | "phase" | "pauseAfterStep">,
): InstanceRunState {
  switch (instance.lifecycle) {
    case "running":
      return {
        kind: "running",
        phase: instance.phase ?? "waiting",
        pauseAfterStep: instance.pauseAfterStep,
      };
    case "paused":
      return { kind: "paused", phase: instance.phase };
    case "stopping":
      return { kind: "stopping", phase: instance.phase };
    case "stopped":
      return {
        kind: "stopped",
        outcome: instance.phase === "uncertain" ? "uncertain" : "clean",
      };
    case "completed":
      return { kind: "completed" };
    case "failed":
      return { kind: "failed" };
    default:
      return assertNever(instance.lifecycle);
  }
}

export interface EncodedInstanceRunState {
  lifecycle: Lifecycle;
  phase: Phase | null;
  pauseAfterStep: boolean;
}

export function encodeInstanceRunState(state: InstanceRunState): EncodedInstanceRunState {
  switch (state.kind) {
    case "running":
      return {
        lifecycle: "running",
        phase: state.phase,
        pauseAfterStep: state.pauseAfterStep,
      };
    case "paused":
      return { lifecycle: "paused", phase: state.phase, pauseAfterStep: false };
    case "stopping":
      return { lifecycle: "stopping", phase: state.phase, pauseAfterStep: false };
    case "stopped":
      return {
        lifecycle: "stopped",
        phase: state.outcome === "uncertain" ? "uncertain" : null,
        pauseAfterStep: false,
      };
    case "completed":
      return { lifecycle: "completed", phase: null, pauseAfterStep: false };
    case "failed":
      return { lifecycle: "failed", phase: null, pauseAfterStep: false };
    default:
      return assertNever(state);
  }
}

export function applyInstanceRunState(instance: Instance, state: InstanceRunState): void {
  const encoded = encodeInstanceRunState(state);
  instance.lifecycle = encoded.lifecycle;
  instance.phase = encoded.phase;
  instance.pauseAfterStep = encoded.pauseAfterStep;
}

function invalidInstanceTransition(state: InstanceRunState, event: InstanceRunEvent): never {
  throw new Error(`Invalid instance transition: ${state.kind} <- ${event.kind}`);
}

export function transitionInstanceRun(
  state: InstanceRunState,
  event: InstanceRunEvent,
): InstanceRunState {
  switch (state.kind) {
    case "running":
      switch (event.kind) {
        case "pause":
          return { kind: "paused", phase: state.phase };
        case "pause-after-step":
          return event.hasOwnedWork
            ? { kind: "running", phase: state.phase, pauseAfterStep: true }
            : { kind: "paused", phase: state.phase };
        case "stop":
          return event.hasOwnedWork
            ? { kind: "stopping", phase: state.phase }
            : { kind: "stopped", outcome: "clean" };
        case "enter-state":
          return { kind: "running", phase: event.phase, pauseAfterStep: state.pauseAfterStep };
        case "enter-end":
          return event.outcome === "success" ? { kind: "completed" } : { kind: "failed" };
        case "complete-pause-after-step":
          return state.pauseAfterStep ? { kind: "paused", phase: state.phase } : state;
        case "set-phase":
          return { kind: "running", phase: event.phase, pauseAfterStep: state.pauseAfterStep };
        case "pause-on-fault":
          return { kind: "paused", phase: state.phase };
        case "owned-work-quiescent":
          return state;
        case "resume":
        case "mark-unknown":
          return invalidInstanceTransition(state, event);
        default:
          return assertNever(event);
      }

    case "paused":
      switch (event.kind) {
        case "resume":
          return { kind: "running", phase: state.phase ?? "waiting", pauseAfterStep: false };
        case "stop":
          return event.hasOwnedWork
            ? { kind: "stopping", phase: state.phase }
            : { kind: "stopped", outcome: "clean" };
        case "enter-state":
          return { kind: "paused", phase: event.phase };
        case "enter-end":
          return event.outcome === "success" ? { kind: "completed" } : { kind: "failed" };
        case "set-phase":
          return { kind: "paused", phase: event.phase };
        case "complete-pause-after-step":
        case "pause-on-fault":
        case "owned-work-quiescent":
          return state;
        case "pause":
        case "pause-after-step":
        case "mark-unknown":
          return invalidInstanceTransition(state, event);
        default:
          return assertNever(event);
      }

    case "stopping":
      switch (event.kind) {
        case "stop":
          return event.hasOwnedWork ? state : { kind: "stopped", outcome: "clean" };
        case "mark-unknown":
          return { kind: "stopped", outcome: "uncertain" };
        case "owned-work-quiescent":
          return event.remainingOwned ? state : { kind: "stopped", outcome: "clean" };
        case "enter-state":
          return { kind: "stopping", phase: event.phase };
        case "enter-end":
          return event.outcome === "success" ? { kind: "completed" } : { kind: "failed" };
        case "set-phase":
          return { kind: "stopping", phase: event.phase };
        case "complete-pause-after-step":
        case "pause-on-fault":
          return state;
        case "pause":
        case "pause-after-step":
        case "resume":
          return invalidInstanceTransition(state, event);
        default:
          return assertNever(event);
      }

    case "stopped":
      switch (event.kind) {
        case "owned-work-quiescent":
          return event.remainingOwned ? state : { kind: "stopped", outcome: "clean" };
        case "set-phase":
          return event.phase === "uncertain" ? { kind: "stopped", outcome: "uncertain" } : state;
        case "enter-state":
        case "enter-end":
        case "complete-pause-after-step":
        case "pause-on-fault":
          return state;
        case "pause":
        case "pause-after-step":
        case "resume":
        case "stop":
        case "mark-unknown":
          return invalidInstanceTransition(state, event);
        default:
          return assertNever(event);
      }

    case "completed":
    case "failed":
      switch (event.kind) {
        case "owned-work-quiescent":
        case "enter-state":
        case "enter-end":
        case "complete-pause-after-step":
        case "set-phase":
        case "pause-on-fault":
          return state;
        case "pause":
        case "pause-after-step":
        case "resume":
        case "stop":
        case "mark-unknown":
          return invalidInstanceTransition(state, event);
        default:
          return assertNever(event);
      }

    default:
      return assertNever(state);
  }
}
