import { describe, expect, it } from "vitest";
import { MAX_SCREENSHOT_ATTACHMENTS, type BugContextSnapshot } from "../src/contract.ts";
import type { DraftScreenshotItem } from "../src/image-utils.ts";
import { transitionDialogState, type DialogViewState } from "../src/dialog-state.ts";

function sampleContext(): BugContextSnapshot {
  return {
    capturedAt: "2026-12-04T15:00:00.000Z",
    routePath: "/settings",
    routePattern: "/settings",
    queryKeys: [],
    view: "settings",
    projectId: null,
    threadId: null,
    panel: null,
    surface: "web",
    viewport: { width: 1280, height: 800, dpr: 1, isCompact: false },
    appearance: { colorScheme: "dark", themeClass: null },
    layout: { splitPaneCount: 1, openDialogCount: 0, sidebarVisible: true },
    clientRelease: {
      webRelease: null,
      sourceRevision: null,
      userAgentSummary: "Mozilla/5.0",
    },
    recentErrors: [],
  };
}

function makeUserScreenshot(index: number): DraftScreenshotItem {
  return {
    id: `shot-${index}`,
    attachment: {
      kind: "user-upload",
      filename: `shot-${index}.png`,
      mimeType: "image/png",
      width: 100,
      height: 100,
      base64: "AAAA",
      redacted: false,
    },
    previewUrl: "data:image/png;base64,AAAA",
    byteSize: 3,
  };
}

function openState(includeAuto = false): DialogViewState {
  return transitionDialogState(
    { kind: "closed" },
    {
      type: "OPEN",
      sessionId: "sess-1",
      context: sampleContext(),
      defaultEmail: "",
      includeAutoScreenshotByDefault: includeAuto,
      capturePending: includeAuto,
    },
  );
}

describe("dialog state transitions", () => {
  it("ignores ADD_USER_SCREENSHOT for mismatched sessions and enforces the attachment limit", () => {
    let state = openState(false);

    state = transitionDialogState(state, {
      type: "ADD_USER_SCREENSHOT",
      sessionId: "other-session",
      item: makeUserScreenshot(0),
    });

    if (state.kind !== "composing") throw new Error("Expected composing state");
    expect(state.draft.userScreenshots).toHaveLength(0);

    for (let i = 1; i <= MAX_SCREENSHOT_ATTACHMENTS + 2; i += 1) {
      state = transitionDialogState(state, {
        type: "ADD_USER_SCREENSHOT",
        sessionId: "sess-1",
        item: makeUserScreenshot(i),
      });
    }

    if (state.kind !== "composing") throw new Error("Expected composing state");
    expect(state.draft.userScreenshots).toHaveLength(MAX_SCREENSHOT_ATTACHMENTS);
  });

  it("hydrates default email only when empty and untouched by user", () => {
    let untouched = openState(false);
    untouched = transitionDialogState(untouched, {
      type: "HYDRATE_DEFAULT_EMAIL",
      email: "  saved@example.com  ",
    });

    if (untouched.kind !== "composing") throw new Error("Expected composing state");
    expect(untouched.draft.email).toBe("saved@example.com");
    expect(untouched.draft.showEmailField).toBe(true);

    let edited = openState(false);
    edited = transitionDialogState(edited, { type: "SHOW_EMAIL_FIELD", show: true });
    edited = transitionDialogState(edited, { type: "SET_EMAIL", email: "user@example.com" });
    edited = transitionDialogState(edited, {
      type: "HYDRATE_DEFAULT_EMAIL",
      email: "saved@example.com",
    });

    if (edited.kind !== "composing") throw new Error("Expected composing state");
    expect(edited.draft.email).toBe("user@example.com");
  });
});
