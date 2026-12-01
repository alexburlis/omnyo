function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export type ViewToggleState =
  | { tag: "loading"; requestId: number }
  | { tag: "ready"; provider: string | null; failed: boolean; requestId: number }
  | { tag: "saving"; provider: string | null; target: string; requestId: number };

export type ViewToggleEvent =
  | { type: "REFRESH_START"; requestId: number }
  | { type: "REFRESH_SUCCESS"; requestId: number; provider: string }
  | { type: "REFRESH_ERROR"; requestId: number }
  | { type: "CHOOSE_START"; requestId: number; target: string }
  | { type: "CHOOSE_SUCCESS"; requestId: number; provider: string }
  | { type: "CHOOSE_ERROR"; requestId: number };

export function reduceViewToggle(state: ViewToggleState, event: ViewToggleEvent): ViewToggleState {
  switch (event.type) {
    case "REFRESH_START":
      switch (state.tag) {
        case "loading":
          return { tag: "loading", requestId: event.requestId };
        case "ready":
          return { ...state, requestId: event.requestId };
        case "saving":
          return state;
        default:
          return assertNever(state);
      }

    case "REFRESH_SUCCESS":
      switch (state.tag) {
        case "loading":
        case "ready":
          if (state.requestId !== event.requestId) return state;

          return {
            tag: "ready",
            provider: event.provider,
            failed: false,
            requestId: state.requestId,
          };
        case "saving":
          return state;
        default:
          return assertNever(state);
      }

    case "REFRESH_ERROR":
      switch (state.tag) {
        case "loading":
          if (state.requestId !== event.requestId) return state;

          return {
            tag: "ready",
            provider: null,
            failed: true,
            requestId: state.requestId,
          };
        case "ready":
          if (state.requestId !== event.requestId) return state;

          return { ...state, failed: true };
        case "saving":
          return state;
        default:
          return assertNever(state);
      }

    case "CHOOSE_START":
      switch (state.tag) {
        case "loading":
          return {
            tag: "saving",
            provider: null,
            target: event.target,
            requestId: event.requestId,
          };
        case "ready":
          return {
            tag: "saving",
            provider: state.provider,
            target: event.target,
            requestId: event.requestId,
          };
        case "saving":
          return state;
        default:
          return assertNever(state);
      }

    case "CHOOSE_SUCCESS":
      if (state.tag !== "saving" || state.requestId !== event.requestId) return state;

      return {
        tag: "ready",
        provider: event.provider,
        failed: false,
        requestId: state.requestId,
      };

    case "CHOOSE_ERROR":
      if (state.tag !== "saving" || state.requestId !== event.requestId) return state;

      return {
        tag: "ready",
        provider: state.provider,
        failed: true,
        requestId: state.requestId,
      };

    default:
      return assertNever(event);
  }
}

export type ArchiveState = { tag: "idle" } | { tag: "archiving" } | { tag: "failed" };

export type ArchiveEvent =
  | { type: "ARCHIVE_START" }
  | { type: "ARCHIVE_SUCCESS" }
  | { type: "ARCHIVE_ERROR" }
  | { type: "SUGGESTION_CLEARED" };

export function reduceArchive(state: ArchiveState, event: ArchiveEvent): ArchiveState {
  switch (event.type) {
    case "ARCHIVE_START":
      switch (state.tag) {
        case "idle":
        case "failed":
          return { tag: "archiving" };
        case "archiving":
          return state;
        default:
          return assertNever(state);
      }

    case "ARCHIVE_SUCCESS":
      return state.tag === "archiving" ? { tag: "idle" } : state;

    case "ARCHIVE_ERROR":
      return state.tag === "archiving" ? { tag: "failed" } : state;

    case "SUGGESTION_CLEARED":
      return state.tag === "failed" ? { tag: "idle" } : state;

    default:
      return assertNever(event);
  }
}

export type RevealState =
  | { tag: "awaiting_initial_ready" }
  | { tag: "idle"; lastActiveId: string | null }
  | { tag: "pending"; targetId: string; lastActiveId: string | null };

export type RevealEvent =
  | { type: "READY"; activeThreadId: string | null; isChild: boolean }
  | { type: "ACTIVE_CHANGED"; activeThreadId: string | null }
  | { type: "REVEAL_COMPLETED"; targetId: string }
  | { type: "USER_TOGGLED_COLLAPSE" };

export function reduceReveal(state: RevealState, event: RevealEvent): RevealState {
  switch (event.type) {
    case "READY":
      if (state.tag !== "awaiting_initial_ready") return state;

      if (event.activeThreadId !== null && event.isChild)
        return {
          tag: "pending",
          targetId: event.activeThreadId,
          lastActiveId: event.activeThreadId,
        };

      return { tag: "idle", lastActiveId: event.activeThreadId };

    case "ACTIVE_CHANGED":
      switch (state.tag) {
        case "awaiting_initial_ready":
          return state;
        case "idle":
        case "pending":
          if (event.activeThreadId === state.lastActiveId) return state;

          if (event.activeThreadId === null) return { tag: "idle", lastActiveId: null };

          return {
            tag: "pending",
            targetId: event.activeThreadId,
            lastActiveId: event.activeThreadId,
          };
        default:
          return assertNever(state);
      }

    case "REVEAL_COMPLETED":
      if (state.tag !== "pending" || state.targetId !== event.targetId) return state;

      return { tag: "idle", lastActiveId: state.lastActiveId };

    case "USER_TOGGLED_COLLAPSE":
      if (state.tag !== "pending") return state;

      return { tag: "idle", lastActiveId: state.lastActiveId };

    default:
      return assertNever(event);
  }
}
