import type { SnapshotPayload } from "./contract";
import type { Selection } from "./selection";

export type Idle = { kind: "idle"; instantClose: boolean };

export type Picking = { kind: "picking"; hint: HTMLElement; trigger: Element | null };

/** `element` is the picked node, kept so the dialog can keep it outlined; `snapshot` freezes click-time DOM/style/layout state. */
export type Draft = {
  kind: "draft";
  selection: Selection;
  snapshot: SnapshotPayload;
  element: Element;
  pick: number;
  session: string;
};

export type PickerState = Idle | Picking | Draft;

export function idlePickerState(instantClose = false): Idle {
  return { kind: "idle", instantClose };
}

export function initialPickerState(): Idle {
  return idlePickerState(false);
}

/**
 * The draft session names the composer's draft key. Dismissing the dialog keeps it, so the
 * typed request and attachments are still there on the next pick; sending starts a new one,
 * because the sent chat already took that draft.
 */
export function draftSessionAfterClose<Session extends string>(
  session: Session,
  reason: "dismiss" | "send",
  createSession: () => Session,
): Session {
  return reason === "send" ? createSession() : session;
}

export function isInstantDialogClose(state: PickerState): boolean {
  return state.kind === "idle" && state.instantClose;
}

export function shouldPreventCloseAutoFocus(state: PickerState): boolean {
  return isInstantDialogClose(state);
}

export function shouldUnmountDialog(draft: Draft | null, instantClose: boolean): boolean {
  return draft === null && instantClose;
}

export function blurDialogFocus(doc: Document): void {
  const focused = doc.activeElement;
  const ElementCtor = doc.defaultView?.HTMLElement ?? globalThis.HTMLElement;

  if (
    ElementCtor !== undefined &&
    focused instanceof ElementCtor &&
    focused.closest("[data-self-improvement-dialog]") !== null
  ) {
    focused.blur();
  }
}
