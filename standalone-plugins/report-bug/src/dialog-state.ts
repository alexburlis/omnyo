import { MAX_SCREENSHOT_ATTACHMENTS, type BugContextSnapshot } from "./contract.ts";
import type { DraftScreenshotItem } from "./image-utils.ts";
import type { CapturedViewportScreenshot } from "./redacted-screenshot.ts";

export type AutoCaptureState =
  | { status: "idle" }
  | { status: "capturing" }
  | { status: "ready"; capture: CapturedViewportScreenshot }
  | { status: "unavailable"; reason: string };

export interface BugReportDraft {
  message: string;
  email: string;
  showEmailField: boolean;
  includeAutoScreenshot: boolean;
  userScreenshots: readonly DraftScreenshotItem[];
  contextExpanded: boolean;
}

export type DialogViewState =
  | { kind: "closed" }
  | {
      kind: "composing";
      sessionId: string;
      context: BugContextSnapshot;
      autoCapture: AutoCaptureState;
      draft: BugReportDraft;
      lightboxImage: { title: string; previewUrl: string; redacted: boolean } | null;
      validationError: string | null;
    }
  | {
      kind: "thank-you";
      reportId: string;
      attachmentCount: number;
      delivery: "sending" | "sent";
    };

export type DialogAction =
  | {
      type: "OPEN";
      sessionId: string;
      context: BugContextSnapshot;
      defaultEmail: string;
      includeAutoScreenshotByDefault: boolean;
      capturePending: boolean;
    }
  | {
      type: "AUTO_CAPTURE_STARTED";
      sessionId: string;
    }
  | {
      type: "AUTO_CAPTURE_RESOLVED";
      sessionId: string;
      capture: CapturedViewportScreenshot;
    }
  | {
      type: "AUTO_CAPTURE_FAILED";
      sessionId: string;
      reason: string;
    }
  | { type: "SET_MESSAGE"; message: string }
  | { type: "SET_EMAIL"; email: string }
  | { type: "HYDRATE_DEFAULT_EMAIL"; email: string }
  | { type: "SHOW_EMAIL_FIELD"; show: boolean }
  | { type: "TOGGLE_AUTO_SCREENSHOT"; include: boolean }
  | { type: "ADD_USER_SCREENSHOT"; sessionId: string; item: DraftScreenshotItem }
  | { type: "REMOVE_USER_SCREENSHOT"; id: string }
  | { type: "TOGGLE_CONTEXT_EXPANDED" }
  | {
      type: "OPEN_LIGHTBOX";
      image: { title: string; previewUrl: string; redacted: boolean } | null;
    }
  | { type: "SET_VALIDATION_ERROR"; error: string | null }
  | { type: "OPTIMISTIC_SUBMIT"; reportId: string; attachmentCount: number }
  | { type: "SUBMIT_CONFIRMED"; reportId: string }
  | {
      type: "RESTORE_DRAFT";
      sessionId: string;
      context: BugContextSnapshot;
      autoCapture: AutoCaptureState;
      draft: BugReportDraft;
    }
  | { type: "CLOSE" };

export function createEmptyDraft(
  defaultEmail: string,
  includeAutoScreenshotByDefault: boolean,
): BugReportDraft {
  return {
    message: "",
    email: defaultEmail,
    showEmailField: defaultEmail.trim() !== "",
    includeAutoScreenshot: includeAutoScreenshotByDefault,
    userScreenshots: [],
    contextExpanded: false,
  };
}

export function generateClientEventId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);

  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function transitionDialogState(
  state: DialogViewState,
  action: DialogAction,
): DialogViewState {
  switch (action.type) {
    case "OPEN":
      return {
        kind: "composing",
        sessionId: action.sessionId,
        context: action.context,
        autoCapture: action.capturePending ? { status: "capturing" } : { status: "idle" },
        draft: createEmptyDraft(action.defaultEmail, action.includeAutoScreenshotByDefault),
        lightboxImage: null,
        validationError: null,
      };

    case "AUTO_CAPTURE_STARTED":
      if (state.kind !== "composing" || state.sessionId !== action.sessionId) {
        return state;
      }

      return {
        ...state,
        autoCapture: { status: "capturing" },
      };

    case "AUTO_CAPTURE_RESOLVED":
      if (state.kind !== "composing" || state.sessionId !== action.sessionId) {
        return state;
      }

      return {
        ...state,
        autoCapture: { status: "ready", capture: action.capture },
      };

    case "AUTO_CAPTURE_FAILED":
      if (state.kind !== "composing" || state.sessionId !== action.sessionId) {
        return state;
      }

      return {
        ...state,
        autoCapture: { status: "unavailable", reason: action.reason },
      };

    case "SET_MESSAGE":
      if (state.kind !== "composing") return state;

      return {
        ...state,
        validationError: null,
        draft: { ...state.draft, message: action.message },
      };

    case "SET_EMAIL":
      if (state.kind !== "composing") return state;

      return {
        ...state,
        validationError: null,
        draft: { ...state.draft, email: action.email },
      };

    case "HYDRATE_DEFAULT_EMAIL": {
      if (state.kind !== "composing") return state;

      const trimmed = action.email.trim();

      if (state.draft.email.trim() !== "" || state.draft.showEmailField || trimmed === "") {
        return state;
      }

      return {
        ...state,
        draft: {
          ...state.draft,
          email: trimmed,
          showEmailField: true,
        },
      };
    }

    case "SHOW_EMAIL_FIELD":
      if (state.kind !== "composing") return state;

      return {
        ...state,
        draft: { ...state.draft, showEmailField: action.show },
      };

    case "TOGGLE_AUTO_SCREENSHOT":
      if (state.kind !== "composing") return state;

      return {
        ...state,
        draft: { ...state.draft, includeAutoScreenshot: action.include },
      };

    case "ADD_USER_SCREENSHOT": {
      if (state.kind !== "composing" || state.sessionId !== action.sessionId) return state;

      const reservedAuto =
        state.draft.includeAutoScreenshot && state.autoCapture.status === "ready" ? 1 : 0;

      if (state.draft.userScreenshots.length + reservedAuto >= MAX_SCREENSHOT_ATTACHMENTS) {
        return state;
      }

      return {
        ...state,
        validationError: null,
        draft: {
          ...state.draft,
          userScreenshots: [...state.draft.userScreenshots, action.item],
        },
      };
    }

    case "REMOVE_USER_SCREENSHOT":
      if (state.kind !== "composing") return state;

      return {
        ...state,
        draft: {
          ...state.draft,
          userScreenshots: state.draft.userScreenshots.filter((item) => item.id !== action.id),
        },
      };

    case "TOGGLE_CONTEXT_EXPANDED":
      if (state.kind !== "composing") return state;

      return {
        ...state,
        draft: {
          ...state.draft,
          contextExpanded: !state.draft.contextExpanded,
        },
      };

    case "OPEN_LIGHTBOX":
      if (state.kind !== "composing") return state;

      return { ...state, lightboxImage: action.image };

    case "SET_VALIDATION_ERROR":
      if (state.kind !== "composing") return state;

      return { ...state, validationError: action.error };

    case "OPTIMISTIC_SUBMIT":
      return {
        kind: "thank-you",
        reportId: action.reportId,
        attachmentCount: action.attachmentCount,
        delivery: "sending",
      };

    case "SUBMIT_CONFIRMED":
      if (state.kind !== "thank-you" || state.reportId !== action.reportId) {
        return state;
      }

      return { ...state, delivery: "sent" };

    case "RESTORE_DRAFT":
      return {
        kind: "composing",
        sessionId: action.sessionId,
        context: action.context,
        autoCapture: action.autoCapture,
        draft: action.draft,
        lightboxImage: null,
        validationError: null,
      };

    case "CLOSE":
      return { kind: "closed" };
  }
}
