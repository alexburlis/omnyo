import { WorkspaceError } from "../git.js";
import type { BaseImagePhase, CowWorkspacePhase } from "./types.js";

export type BaseImageEvent =
  | { type: "begin-sealing" }
  | { type: "seal-complete" }
  | { type: "begin-retire" }
  | { type: "retire-complete" }
  | { type: "fail" };

const BASE_IMAGE_TRANSITIONS: Record<
  BaseImagePhase,
  Partial<Record<BaseImageEvent["type"], BaseImagePhase>>
> = {
  preparing: {
    "begin-sealing": "sealing",
    fail: "failed",
  },
  sealing: {
    "seal-complete": "sealed",
    fail: "failed",
  },
  sealed: {
    "begin-retire": "retiring",
  },
  retiring: {
    "retire-complete": "retired",
    fail: "failed",
  },
  retired: {},
  failed: {
    "begin-retire": "retiring",
  },
};

/**
 * Computes the next legal phase for a base image lifecycle transition.
 */
export function transitionBaseImageState(
  phase: BaseImagePhase,
  event: BaseImageEvent,
): BaseImagePhase {
  const next = BASE_IMAGE_TRANSITIONS[phase][event.type];

  if (!next) {
    throw new WorkspaceError(
      "cow_invalid_transition",
      `Illegal base image transition from "${phase}" on "${event.type}"`,
    );
  }

  return next;
}

export type CowWorkspaceEvent =
  | { type: "clone-complete" }
  | { type: "mount-complete" }
  | { type: "register-complete" }
  | { type: "unmounted-detected" }
  | { type: "remount-complete" }
  | { type: "begin-retire" }
  | { type: "retire-rollback" }
  | { type: "retire-complete" }
  | { type: "fail" };

const WORKSPACE_TRANSITIONS: Record<
  CowWorkspacePhase,
  Partial<Record<CowWorkspaceEvent["type"], CowWorkspacePhase>>
> = {
  cloning: {
    "clone-complete": "mounting",
    "begin-retire": "retiring",
    fail: "failed",
  },
  mounting: {
    "mount-complete": "registering",
    "begin-retire": "retiring",
    fail: "failed",
  },
  registering: {
    "register-complete": "ready",
    "begin-retire": "retiring",
    fail: "failed",
  },
  ready: {
    "unmounted-detected": "unmounted",
    "begin-retire": "retiring",
    fail: "failed",
  },
  unmounted: {
    "remount-complete": "ready",
    "begin-retire": "retiring",
    fail: "failed",
  },
  retiring: {
    "retire-rollback": "ready",
    "retire-complete": "retired",
    fail: "failed",
  },
  retired: {},
  failed: {
    "begin-retire": "retiring",
  },
};

/**
 * Computes the next legal phase for a copy-on-write workspace instance transition.
 */
export function transitionCowWorkspaceState(
  phase: CowWorkspacePhase,
  event: CowWorkspaceEvent,
): CowWorkspacePhase {
  const next = WORKSPACE_TRANSITIONS[phase][event.type];

  if (!next) {
    throw new WorkspaceError(
      "cow_invalid_transition",
      `Illegal workspace transition from "${phase}" on "${event.type}"`,
    );
  }

  return next;
}
