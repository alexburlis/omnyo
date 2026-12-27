import { z } from "zod";
import type { ChoiceItem, InboxEntry, InboxSnapshot } from "./inbox.ts";

export type FeedOverlay =
  | { kind: "choose"; key: string; latch: string; items: readonly ChoiceItem[] }
  | { kind: "wait"; key: string; latch: string; step: "menu" | "date" | "event" }
  | { kind: "stop"; key: string; latch: string }
  | { kind: "bulk"; entries: readonly InboxEntry[] };

export function deriveActiveOverlay(
  overlay: FeedOverlay | null,
  cursorKey: string | null,
  current: Pick<InboxEntry, "latch"> | undefined,
  canConfirmBulk: boolean,
): FeedOverlay | null {
  if (!overlay) return null;

  if (overlay.kind === "bulk") return canConfirmBulk ? overlay : null;

  return overlay.key === cursorKey && overlay.latch === current?.latch ? overlay : null;
}

export type ToastState =
  | { kind: "none" }
  | {
      kind: "undoable";
      id: symbol;
      move: InboxFlight;
      restore: ((snapshot: InboxSnapshot) => InboxSnapshot) | null;
      text: string;
    }
  | { kind: "confirmed"; id: symbol; text: string };

export type ToastEvent =
  | { type: "SHOW"; toast: Exclude<ToastState, { kind: "none" }> }
  | { type: "DOWNGRADE_TO_CONFIRMED"; id: symbol }
  | { type: "UPDATE_TOAST"; id: symbol; toast: Exclude<ToastState, { kind: "none" }> }
  | { type: "CLEAR_IF"; id: symbol }
  | { type: "CLEAR" };

function assertNever(value: never): never {
  throw new Error(`Unhandled state/event: ${JSON.stringify(value)}`);
}

export function transitionToast(state: ToastState, event: ToastEvent): ToastState {
  switch (event.type) {
    case "SHOW":
      return event.toast;
    case "DOWNGRADE_TO_CONFIRMED":
      if (state.kind !== "undoable" || state.id !== event.id) return state;

      return { kind: "confirmed", id: state.id, text: state.text };
    case "UPDATE_TOAST":
      if (state.kind === "none" || state.id !== event.id) return state;

      return event.toast;
    case "CLEAR_IF":
      return state.kind !== "none" && state.id === event.id ? { kind: "none" } : state;
    case "CLEAR":
      return state.kind === "none" ? state : { kind: "none" };
    default:
      return assertNever(event);
  }
}

export type InboxLoad =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; snapshot: InboxSnapshot; failed: boolean };

export type InboxOutcome =
  | { kind: "done"; moveId: string | null; entry: InboxEntry | null }
  | { kind: "updated" }
  | { kind: "refused"; message: string }
  | { kind: "failed"; message?: string; code?: string | null };

const httpErrorSchema = z.object({
  status: z.number(),
  code: z.string().nullable(),
  body: z
    .object({ message: z.string().min(1) })
    .nullish()
    .catch(null),
});

export interface SharedInboxSnapshot {
  snapshot: InboxSnapshot | null;
  status: "error" | "loading" | "ready";
  stale: boolean;
}

export function inboxLoad(shared: SharedInboxSnapshot): InboxLoad {
  if (shared.snapshot === null) return { status: shared.status === "error" ? "error" : "loading" };

  return { status: "ready", snapshot: shared.snapshot, failed: shared.stale };
}

export type InboxFlight = Promise<InboxOutcome | null>;

export interface InboxFlights {
  has: (threadId: string) => boolean;
  start: (threadId: string, run: () => Promise<InboxOutcome>, chained: boolean) => InboxFlight;
  subscribe: (listener: () => void) => () => void;
  snapshot: () => ReadonlySet<string>;
}

export function createInboxFlights(onIdle?: (threadId: string) => void): InboxFlights {
  const flights = new Map<string, InboxFlight>();
  const listeners = new Set<() => void>();
  let pendingIds: ReadonlySet<string> = new Set();

  const notify = () => {
    pendingIds = new Set(flights.keys());

    for (const listener of listeners) listener();
  };

  return {
    has: (threadId: string) => flights.has(threadId),
    subscribe(listener: () => void) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => pendingIds,
    start(threadId: string, run: () => Promise<InboxOutcome>, chained: boolean): InboxFlight {
      const before = flights.get(threadId);
      const had = before !== undefined;

      const flight: InboxFlight =
        before === undefined || !chained
          ? run()
          : before.then(
              (outcome) => (outcome?.kind === "done" ? run() : null),
              () => null,
            );

      flights.set(threadId, flight);

      if (!had) notify();

      void flight
        .finally(() => {
          if (flights.get(threadId) !== flight) return;
          flights.delete(threadId);
          notify();
          onIdle?.(threadId);
        })
        .catch(() => {});

      return flight;
    },
  };
}

export async function undoAfter(
  move: InboxFlight,
  undo: (moveId: string) => Promise<InboxOutcome>,
): InboxFlight {
  const acted = await move;

  if (acted?.kind !== "done" || acted.moveId === null) return null;

  return undo(acted.moveId);
}

type MoveResult = { moveId: string | null; entry: InboxEntry | null };

const codedErrorSchema = z.object({ code: z.string() });

function buildFailedOutcome(
  code: string,
  message: string | undefined,
): Extract<InboxOutcome, { kind: "failed" }> {
  if (message !== undefined) {
    return { kind: "failed", code, message };
  }

  return { kind: "failed", code };
}

export async function inboxOutcome(
  run: () => Promise<MoveResult>,
  refresh: () => void,
): Promise<InboxOutcome> {
  try {
    const result = await run();

    return { kind: "done", moveId: result.moveId, entry: result.entry };
  } catch (error) {
    refresh();
    const parsed = httpErrorSchema.safeParse(error);

    if (!parsed.success) {
      const message =
        error instanceof Error && error.message.trim().length > 0
          ? error.message.trim()
          : undefined;

      const parsedCode = codedErrorSchema.safeParse(error);

      const rawCode =
        parsedCode.success && parsedCode.data.code.trim().length > 0
          ? parsedCode.data.code.trim().toLowerCase()
          : null;

      return buildFailedOutcome(rawCode ?? "request_failed", message);
    }

    if (parsed.data.code === "inbox_updated") return { kind: "updated" };
    const message = parsed.data.body?.message;

    if (parsed.data.status >= 400 && parsed.data.status < 500 && message !== undefined) {
      return { kind: "refused", message };
    }

    return buildFailedOutcome(parsed.data.code?.trim() || `http_${parsed.data.status}`, message);
  }
}
