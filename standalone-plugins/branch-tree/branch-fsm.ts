import type { BranchNode } from "./tree";

export function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type ForkPhase =
  | { kind: "idle" }
  | { kind: "forking" }
  | { kind: "switching_view"; childThreadId: string };

const IDLE_PHASE: ForkPhase = { kind: "idle" };

export interface BranchStoreState {
  readonly phases: ReadonlyMap<string, ForkPhase>;
  readonly pendingFocusThreadId: string | null;
}

export type BranchStoreEvent =
  | { type: "FORK_STARTED"; sourceThreadId: string }
  | { type: "FORK_SUCCEEDED"; sourceThreadId: string; childThreadId: string }
  | { type: "FORK_FAILED"; sourceThreadId: string }
  | { type: "VIEW_SWITCH_FINISHED"; sourceThreadId: string }
  | { type: "PENDING_FOCUS_CONSUMED"; threadId: string }
  | { type: "PENDING_FOCUS_CLEARED_IF_DIFFERENT"; threadId: string };

export function getForkPhase(state: BranchStoreState, sourceThreadId: string): ForkPhase {
  return state.phases.get(sourceThreadId) ?? IDLE_PHASE;
}

export function isBranchBusy(state: BranchStoreState, sourceThreadId: string): boolean {
  return getForkPhase(state, sourceThreadId).kind !== "idle";
}

export function reduceBranchStore(
  state: BranchStoreState,
  event: BranchStoreEvent,
): BranchStoreState {
  switch (event.type) {
    case "FORK_STARTED": {
      const phase = getForkPhase(state, event.sourceThreadId);

      switch (phase.kind) {
        case "idle": {
          const phases = new Map(state.phases);
          phases.set(event.sourceThreadId, { kind: "forking" });

          return { phases, pendingFocusThreadId: state.pendingFocusThreadId };
        }

        case "forking":
        case "switching_view":
          return state;
        default:
          return assertNever(phase);
      }
    }

    case "FORK_SUCCEEDED": {
      const phase = getForkPhase(state, event.sourceThreadId);

      switch (phase.kind) {
        case "forking": {
          const phases = new Map(state.phases);
          phases.set(event.sourceThreadId, {
            kind: "switching_view",
            childThreadId: event.childThreadId,
          });

          return { phases, pendingFocusThreadId: event.childThreadId };
        }

        case "idle":
        case "switching_view":
          return state;
        default:
          return assertNever(phase);
      }
    }

    case "FORK_FAILED": {
      const phase = getForkPhase(state, event.sourceThreadId);

      switch (phase.kind) {
        case "forking": {
          const phases = new Map(state.phases);
          phases.delete(event.sourceThreadId);

          return { phases, pendingFocusThreadId: state.pendingFocusThreadId };
        }

        case "idle":
        case "switching_view":
          return state;
        default:
          return assertNever(phase);
      }
    }

    case "VIEW_SWITCH_FINISHED": {
      const phase = getForkPhase(state, event.sourceThreadId);

      switch (phase.kind) {
        case "switching_view": {
          const phases = new Map(state.phases);
          phases.delete(event.sourceThreadId);

          return { phases, pendingFocusThreadId: state.pendingFocusThreadId };
        }

        case "idle":
        case "forking":
          return state;
        default:
          return assertNever(phase);
      }
    }

    case "PENDING_FOCUS_CONSUMED": {
      if (state.pendingFocusThreadId !== event.threadId) return state;

      return { phases: state.phases, pendingFocusThreadId: null };
    }

    case "PENDING_FOCUS_CLEARED_IF_DIFFERENT": {
      if (state.pendingFocusThreadId === null || state.pendingFocusThreadId === event.threadId) {
        return state;
      }

      return { phases: state.phases, pendingFocusThreadId: null };
    }

    default:
      return assertNever(event);
  }
}

export interface BranchStore {
  getSnapshot: () => BranchStoreState;
  subscribe: (listener: () => void) => () => void;
  startFork: (sourceThreadId: string) => boolean;
  completeFork: (sourceThreadId: string, childThreadId: string) => void;
  failFork: (sourceThreadId: string) => void;
  finishViewSwitch: (sourceThreadId: string) => void;
  consumePendingFocus: (threadId: string) => boolean;
  clearPendingFocusIfDifferent: (threadId: string) => void;
}

export function createBranchStore(): BranchStore {
  let state: BranchStoreState = {
    phases: new Map(),
    pendingFocusThreadId: null,
  };

  const listeners = new Set<() => void>();

  const dispatch = (event: BranchStoreEvent): boolean => {
    const next = reduceBranchStore(state, event);

    if (next === state) return false;
    state = next;

    for (const listener of listeners) listener();

    return true;
  };

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    startFork: (sourceThreadId) => dispatch({ type: "FORK_STARTED", sourceThreadId }),
    completeFork: (sourceThreadId, childThreadId) => {
      dispatch({ type: "FORK_SUCCEEDED", sourceThreadId, childThreadId });
    },
    failFork: (sourceThreadId) => {
      dispatch({ type: "FORK_FAILED", sourceThreadId });
    },
    finishViewSwitch: (sourceThreadId) => {
      dispatch({ type: "VIEW_SWITCH_FINISHED", sourceThreadId });
    },
    consumePendingFocus: (threadId) => dispatch({ type: "PENDING_FOCUS_CONSUMED", threadId }),
    clearPendingFocusIfDifferent: (threadId) => {
      dispatch({ type: "PENDING_FOCUS_CLEARED_IF_DIFFERENT", threadId });
    },
  };
}

export interface ForkRequest {
  sourceThreadId: string;
  visibility: "visible";
  origin: "plugin";
  originPluginId: string;
}

export interface ForkResult {
  id: string;
}

export interface UiPreferenceEntry {
  value: string;
  revision: number;
}

export interface UiPreferencesListResult {
  preferences: {
    "sidebar.threadListProvider": UiPreferenceEntry;
  };
}

export interface SetUiPreferenceRequest {
  key: "sidebar.threadListProvider";
  value: string;
  expectedRevision: number;
}

export interface ExecuteBranchOptions {
  sourceThreadId: string;
  pluginId: string;
  fork: (request: ForkRequest) => Promise<ForkResult>;
  navigateToThread: (threadId: string) => void;
  onNavigate?: () => void;
  listUiPreferences: () => Promise<UiPreferencesListResult>;
  setUiPreference: (request: SetUiPreferenceRequest) => Promise<UiPreferenceEntry>;
  onViewSwitchError: () => void;
  onForkError: (message: string) => void;
}

export function branchErrorMessage(message: string): string {
  if (message.includes("no active session") || message.includes("no provider session")) {
    return "Send a message in this chat before branching.";
  }

  if (message.includes("archived")) {
    return "Unarchive this chat before branching.";
  }

  if (message.includes("ready environment")) {
    return "The chat’s workspace must be ready before branching.";
  }

  if (message.includes("does not support thread forks")) {
    return "This provider does not support branching.";
  }

  return "Could not create the branch. Try again.";
}

export async function executeBranch(
  store: BranchStore,
  options: ExecuteBranchOptions,
): Promise<void> {
  if (!store.startFork(options.sourceThreadId)) return;

  let child: ForkResult;

  try {
    child = await options.fork({
      sourceThreadId: options.sourceThreadId,
      visibility: "visible",
      origin: "plugin",
      originPluginId: options.pluginId,
    });
  } catch (error) {
    store.failFork(options.sourceThreadId);
    const message = error instanceof Error ? error.message : "";
    options.onForkError(branchErrorMessage(message));

    return;
  }

  store.completeFork(options.sourceThreadId, child.id);
  options.navigateToThread(child.id);
  options.onNavigate?.();

  try {
    const { preferences } = await options.listUiPreferences();
    const preference = preferences["sidebar.threadListProvider"];

    if (preference.value !== `${options.pluginId}/tree`) {
      await options.setUiPreference({
        key: "sidebar.threadListProvider",
        value: `${options.pluginId}/tree`,
        expectedRevision: preference.revision,
      });
    }
  } catch {
    options.onViewSwitchError();
  } finally {
    store.finishViewSwitch(options.sourceThreadId);
  }
}

export type RenameState = { kind: "viewing" } | { kind: "editing"; draft: string };

export type RenameEvent =
  | { type: "START"; title: string }
  | { type: "CHANGE"; draft: string }
  | { type: "CANCEL" }
  | { type: "COMMIT" };

export interface RenameTransition {
  readonly next: RenameState;
  readonly committedDraft: string | null;
}

export function transitionRename(state: RenameState, event: RenameEvent): RenameTransition {
  switch (state.kind) {
    case "viewing": {
      switch (event.type) {
        case "START":
          return { next: { kind: "editing", draft: event.title }, committedDraft: null };
        case "CHANGE":
        case "CANCEL":
        case "COMMIT":
          return { next: state, committedDraft: null };
        default:
          return assertNever(event);
      }
    }

    case "editing": {
      switch (event.type) {
        case "START":
          return { next: { kind: "editing", draft: event.title }, committedDraft: null };
        case "CHANGE":
          return { next: { kind: "editing", draft: event.draft }, committedDraft: null };
        case "CANCEL":
          return { next: { kind: "viewing" }, committedDraft: null };
        case "COMMIT":
          return { next: { kind: "viewing" }, committedDraft: state.draft };
        default:
          return assertNever(event);
      }
    }

    default:
      return assertNever(state);
  }
}

export function resolveCommittedTitle(draft: string, currentTitle: string): string | null {
  const next = draft.trim();

  if (!next || next === currentTitle) return null;

  return next;
}

export type TreeRevealState =
  | { kind: "idle" }
  | { kind: "pending_reveal"; threadId: string }
  | { kind: "pending_scroll"; threadId: string }
  | { kind: "settled"; threadId: string };

export type TreeRevealEvent =
  | { type: "ACTIVE_THREAD_CHANGED"; threadId: string | null }
  | { type: "REVEALED"; threadId: string }
  | { type: "SCROLLED"; threadId: string };

export function reduceTreeReveal(state: TreeRevealState, event: TreeRevealEvent): TreeRevealState {
  switch (event.type) {
    case "ACTIVE_THREAD_CHANGED": {
      if (event.threadId === null) return { kind: "idle" };

      switch (state.kind) {
        case "idle":
          return { kind: "pending_reveal", threadId: event.threadId };
        case "pending_reveal":
        case "pending_scroll":
        case "settled":
          return state.threadId === event.threadId
            ? state
            : { kind: "pending_reveal", threadId: event.threadId };
        default:
          return assertNever(state);
      }
    }

    case "REVEALED": {
      switch (state.kind) {
        case "pending_reveal":
          return state.threadId === event.threadId
            ? { kind: "pending_scroll", threadId: event.threadId }
            : state;
        case "idle":
        case "pending_scroll":
        case "settled":
          return state;
        default:
          return assertNever(state);
      }
    }

    case "SCROLLED": {
      switch (state.kind) {
        case "pending_scroll":
          return state.threadId === event.threadId
            ? { kind: "settled", threadId: event.threadId }
            : state;
        case "idle":
        case "pending_reveal":
        case "settled":
          return state;
        default:
          return assertNever(state);
      }
    }

    default:
      return assertNever(event);
  }
}

export interface BranchForestLookup {
  readonly nodes: ReadonlyMap<string, BranchNode>;
  readonly parents: ReadonlyMap<string, string>;
}

export function uncollapseThreadAncestors(
  collapsed: ReadonlySet<string>,
  forest: BranchForestLookup,
  threadId: string,
): Set<string> | null {
  const active = forest.nodes.get(threadId);

  if (!active) return null;

  const keys = [`project:${active.thread.projectId}`];
  let cursor: string | undefined = threadId;
  let root = active;

  while (cursor !== undefined) {
    keys.push(`chat:${cursor}`);
    root = forest.nodes.get(cursor) ?? root;
    cursor = forest.parents.get(cursor);
  }

  keys.push(
    `section:${active.thread.projectId}:${root.pinned ? "pinned" : (root.thread.sectionId ?? "loose")}`,
  );

  if (!keys.some((key) => collapsed.has(key))) return null;

  const next = new Set(collapsed);

  for (const key of keys) next.delete(key);

  return next;
}
