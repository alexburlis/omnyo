import { isDocumentVisible } from "./document-visibility";
import { getNativeShell } from "./native-shell/native-shell";
import { isStartupSettled, subscribeStartupSettled } from "./startup-settled";
import { isUserActive } from "./user-activity";
import { readInterfaceSourceCommit } from "./version-summary";
import { isWebInterfaceRefreshBlocked } from "./web-interface-refresh-blockers";
import { wsManager } from "./ws";

const ATTEMPT_KEY = "omnyo.web-interface-refresh.attempt";

const CHECK_DELAY_MS = 1_000;

const BUSY_RECHECK_MS = 5_000;

const REQUEST_TIMEOUT_MS = 10_000;

const SOURCE_COMMIT = /^[a-f0-9]{40}$/u;

const EDITABLE = [
  'input:not([type="hidden"]):not([type="button"]):not([type="submit"])',
  "select",
  "textarea",
  '[contenteditable]:not([contenteditable="false"])',
].join(", ");

const OPEN_OVERLAY = [
  '[role="dialog"]:not([data-state="closed"])',
  '[role="alertdialog"]:not([data-state="closed"])',
  '[role="menu"]:not([data-state="closed"])',
  '[role="listbox"]:not([data-state="closed"])',
].join(", ");

async function readActiveCommit(signal: AbortSignal): Promise<string | null> {
  const response = await window.fetch("/_omnyo/web-generation.json", {
    cache: "no-store",
    redirect: "error",
    signal,
  });

  if (
    !response.ok ||
    !response.headers.get("content-type")?.startsWith("application/json")
  ) {
    return null;
  }

  const body: unknown = await response.json();

  if (
    typeof body !== "object" ||
    body === null ||
    !("sourceCommit" in body) ||
    typeof body.sourceCommit !== "string" ||
    !SOURCE_COMMIT.test(body.sourceCommit)
  ) {
    return null;
  }

  return body.sourceCommit;
}

function reserveRefreshAttempt(loaded: string, active: string): boolean {
  try {
    const attempt = `${loaded}:${active}`;
    const storage = window.sessionStorage;

    if (storage.getItem(ATTEMPT_KEY) === attempt) return false;
    storage.setItem(ATTEMPT_KEY, attempt);

    return true;
  } catch {
    return false;
  }
}

type RefreshState =
  | { kind: "idle" }
  | { kind: "scheduled"; timer: number }
  | { kind: "checking"; controller: AbortController; checkAgain: boolean }
  | { kind: "reloading" }
  | { kind: "disposed" };

export function watchWebInterfaceRefresh({
  hasPendingMutations,
  reload = () => window.location.reload(),
}: {
  hasPendingMutations: () => boolean;
  reload?: () => void;
}): () => void {
  const loaded = readInterfaceSourceCommit();

  if (loaded === null || !SOURCE_COMMIT.test(loaded)) return () => {};

  const shell = getNativeShell();
  const controller = new AbortController();
  const capture = { capture: true, passive: true, signal: controller.signal };
  const editedControls = new Set<Element>();
  const pressedPointers = new Set<number>();
  let nativeInBackground = false;
  let composing = false;
  let dragging = false;
  let state: RefreshState = { kind: "idle" };

  function isForeground(): boolean {
    return !nativeInBackground && isDocumentVisible() && document.hasFocus();
  }

  function canRefresh(): boolean {
    if (
      !isForeground() ||
      isUserActive() ||
      pressedPointers.size > 0 ||
      composing ||
      dragging ||
      hasPendingMutations() ||
      isWebInterfaceRefreshBlocked()
    ) {
      return false;
    }

    for (const element of editedControls) {
      if (!element.isConnected) editedControls.delete(element);
    }

    const activeEditor = document.activeElement?.closest(EDITABLE) ?? null;

    const isEditing =
      activeEditor !== null &&
      (shell !== null || !activeEditor.closest("[data-promptbox]"));

    const hasOpenOverlay = [...document.querySelectorAll(OPEN_OVERLAY)].some(
      (element) =>
        !element.closest("[hidden], [inert], [data-omnyo-retention-hidden]"),
    );

    return (
      !isEditing &&
      !hasOpenOverlay &&
      document.getSelection()?.isCollapsed !== false &&
      editedControls.size === 0 &&
      !document.querySelector(
        "[data-web-interface-refresh-blocked], [data-app-browser], iframe",
      )
    );
  }

  function schedule(when: "promptly" | "when-idle"): void {
    if (!isStartupSettled() || !isForeground()) return;

    const timer = window.setTimeout(
      () => {
        state = { kind: "idle" };

        if (!isForeground()) return;

        if (when === "when-idle" && !canRefresh()) {
          schedule("when-idle");

          return;
        }

        void check();
      },
      when === "promptly" ? CHECK_DELAY_MS : BUSY_RECHECK_MS,
    );

    state = { kind: "scheduled", timer };
  }

  function requestCheck(): void {
    if (state.kind === "checking") {
      state.checkAgain = true;
    } else if (state.kind === "idle") {
      schedule("promptly");
    }
  }

  async function check(): Promise<void> {
    const checking: Extract<RefreshState, { kind: "checking" }> = {
      kind: "checking",
      controller: new AbortController(),
      checkAgain: false,
    };

    state = checking;

    const timeout = window.setTimeout(
      () => checking.controller.abort(),
      REQUEST_TIMEOUT_MS,
    );

    let active: string | null;

    try {
      active = await readActiveCommit(checking.controller.signal);
    } catch {
      active = null;
    } finally {
      window.clearTimeout(timeout);
    }

    if (state !== checking) return;
    state = { kind: "idle" };

    if (checking.checkAgain) {
      schedule("promptly");

      return;
    }

    if (loaded === null || active === null || loaded === active) return;

    if (!canRefresh()) {
      schedule("when-idle");

      return;
    }

    if (reserveRefreshAttempt(loaded, active)) {
      state = { kind: "reloading" };
      reload();
    }
  }

  function trackEdit(event: Event): void {
    if (!(event.target instanceof Element)) return;
    const control = event.target.closest(EDITABLE);

    if (
      control !== null &&
      !control.closest("[data-promptbox]") &&
      !control.hasAttribute("data-web-interface-refresh-managed")
    ) {
      editedControls.add(control);
    }
  }

  window.addEventListener("input", trackEdit, capture);
  window.addEventListener("change", trackEdit, capture);
  window.addEventListener(
    "compositionstart",
    () => {
      composing = true;
    },
    capture,
  );
  window.addEventListener(
    "compositionend",
    () => {
      composing = false;
    },
    capture,
  );
  window.addEventListener(
    "dragstart",
    () => {
      dragging = true;
    },
    capture,
  );
  window.addEventListener(
    "dragend",
    () => {
      dragging = false;
    },
    capture,
  );
  window.addEventListener(
    "pointerdown",
    (event) => {
      pressedPointers.add(event.pointerId);
    },
    capture,
  );

  const releasePointer = (event: PointerEvent) =>
    pressedPointers.delete(event.pointerId);

  window.addEventListener("pointerup", releasePointer, capture);
  window.addEventListener("pointercancel", releasePointer, capture);
  window.addEventListener(
    "blur",
    () => {
      composing = false;
      dragging = false;
      pressedPointers.clear();
    },
    { signal: controller.signal },
  );

  window.addEventListener("focus", requestCheck, { signal: controller.signal });
  window.addEventListener("pageshow", requestCheck, {
    signal: controller.signal,
  });
  window.addEventListener("online", requestCheck, {
    signal: controller.signal,
  });
  document.addEventListener("visibilitychange", requestCheck, {
    signal: controller.signal,
  });

  const unsubscribeChanged = wsManager.onChanged((message) => {
    if (
      message.entity === "system" &&
      message.changes.includes("web-generation-changed")
    ) {
      requestCheck();
    }
  });

  const unsubscribeStartup = subscribeStartupSettled(requestCheck);
  const unsubscribeConnected = wsManager.onConnected(requestCheck);
  const unsubscribeResumed = wsManager.onResumed(requestCheck);

  const unsubscribeNative = shell?.subscribe((event) => {
    if (event.type === "background") nativeInBackground = true;

    if (event.type === "resume") {
      nativeInBackground = false;
      requestCheck();
    }
  });

  requestCheck();

  return () => {
    controller.abort();
    unsubscribeChanged();
    unsubscribeStartup();
    unsubscribeConnected();
    unsubscribeResumed();
    unsubscribeNative?.();

    if (state.kind === "scheduled") window.clearTimeout(state.timer);

    if (state.kind === "checking") state.controller.abort();
    state = { kind: "disposed" };
  };
}
