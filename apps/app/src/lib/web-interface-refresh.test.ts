// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { journalReviewedSubmission } from "./composer-submission-journal";
import { holdWebInterfaceRefresh } from "./web-interface-refresh-blockers";
import { watchWebInterfaceRefresh } from "./web-interface-refresh";

const state = vi.hoisted(() => ({
  changed: undefined as
    | ((message: { entity: string; changes: string[] }) => void)
    | undefined,
  connected: undefined as (() => void) | undefined,
  active: false,
}));

vi.mock("./ws", () => ({
  wsManager: {
    onChanged(listener: typeof state.changed) {
      state.changed = listener;

      return () => {
        state.changed = undefined;
      };
    },
    onConnected(listener: typeof state.connected) {
      state.connected = listener;

      return () => {
        state.connected = undefined;
      };
    },
    onResumed: () => () => {},
  },
}));

vi.mock("./startup-settled", () => ({
  isStartupSettled: () => true,
  subscribeStartupSettled: () => () => {},
}));

vi.mock("./user-activity", () => ({
  isUserActive: () => state.active,
}));

const SOURCE = "a".repeat(40);

const NEXT = "b".repeat(40);

const fetchGeneration = vi.fn<typeof window.fetch>();

const reload = vi.fn();

let stop: (() => void) | undefined;

function generationResponse(sourceCommit: string | null): Response {
  return Response.json({ sourceCommit });
}

function installSourceMeta(): void {
  const meta = document.createElement("meta");
  meta.name = "omnyo-web-source";
  meta.content = SOURCE;
  document.head.append(meta);
}

function start(hasPendingMutations = () => false): void {
  stop = watchWebInterfaceRefresh({ hasPendingMutations, reload });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  vi.stubGlobal("fetch", fetchGeneration);
  state.active = false;
  installSourceMeta();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  document.querySelector('meta[name="omnyo-web-source"]')?.remove();
  document.body.replaceChildren();
  sessionStorage.clear();
  fetchGeneration.mockReset();
  reload.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("web interface refresh", () => {
  it("waits for the diff review edit and the journaled delivery before reloading", async () => {
    fetchGeneration.mockImplementation(async () => generationResponse(NEXT));
    const release = holdWebInterfaceRefresh();
    const editor = document.createElement("textarea");

    editor.setAttribute("data-web-interface-refresh-managed", "");
    document.body.append(editor);
    start();
    editor.focus();
    editor.value = "save this review";
    editor.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(6000);
    expect(reload).not.toHaveBeenCalled();
    const persisted = vi.fn();

    const journal = journalReviewedSubmission(
      {
        version: 1,
        submissionId: "sub_" + "a".repeat(32),
        storeId: "store",
        attachments: [],
        action: {
          kind: "thread-message",
          threadId: "chat",
          message: { input: [{ type: "text", text: "review", mentions: [] }] },
          diffReview: {
            authorId: "me",
            relayUserId: null,
            membershipGeneration: 0,
            projectId: "web",
            environmentId: "env",
            hostId: "host",
            repository: "/repo",
            providerId: "test",
            grantIds: [],
            notes: [{ id: "note", revision: 1, anchorDigest: "a".repeat(64) }],
          },
        },
      },
      persisted,
    );

    expect(persisted).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(reload).not.toHaveBeenCalled();
    journal.complete();
    await vi.advanceTimersByTimeAsync(5000);
    expect(reload).not.toHaveBeenCalled();
    editor.blur();
    await vi.advanceTimersByTimeAsync(5000);
    expect(reload).toHaveBeenCalledTimes(1);
  });
  it("uses the current generation on startup and after a generation event", async () => {
    fetchGeneration.mockResolvedValue(generationResponse(SOURCE));
    start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).not.toHaveBeenCalled();

    fetchGeneration.mockResolvedValue(generationResponse(NEXT));
    state.changed?.({
      entity: "system",
      changes: ["web-generation-changed"],
    });
    await vi.advanceTimersByTimeAsync(1_000);

    expect(fetchGeneration).toHaveBeenLastCalledWith(
      "/_omnyo/web-generation.json",
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("keeps local work through an update and revalidates before refreshing", async () => {
    const draft = document.createElement("form");
    draft.setAttribute("data-web-interface-refresh-blocked", "");
    document.body.append(draft);
    fetchGeneration.mockImplementation(async () => generationResponse(NEXT));
    start();
    await vi.advanceTimersByTimeAsync(6_000);
    expect(reload).not.toHaveBeenCalled();
    expect(fetchGeneration).toHaveBeenCalledTimes(1);

    const release = holdWebInterfaceRefresh();
    draft.remove();

    try {
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reload).not.toHaveBeenCalled();
    } finally {
      release();
    }

    fetchGeneration.mockImplementation(async () => generationResponse(SOURCE));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reload).not.toHaveBeenCalled();
    expect(fetchGeneration).toHaveBeenCalledTimes(2);
  });

  it("defers while the tab is hidden, the user is active, or form input is unsaved", async () => {
    const visibility = vi.spyOn(document, "visibilityState", "get");
    visibility.mockReturnValue("hidden");
    fetchGeneration.mockImplementation(async () => generationResponse(NEXT));
    start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchGeneration).not.toHaveBeenCalled();

    const input = document.createElement("textarea");
    document.body.append(input);
    input.value = "unsaved";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    state.active = true;
    visibility.mockReturnValue("visible");
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).not.toHaveBeenCalled();

    state.active = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reload).not.toHaveBeenCalled();
    input.remove();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("avoids a reload loop if the same old shell loads after a refresh", async () => {
    fetchGeneration.mockImplementation(async () => generationResponse(NEXT));
    start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).toHaveBeenCalledTimes(1);

    stop?.();
    start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("ignores old coordinators and can discover an update after reconnecting", async () => {
    fetchGeneration.mockResolvedValue(
      new Response("<!doctype html>", {
        headers: { "content-type": "text/html" },
      }),
    );
    start();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).not.toHaveBeenCalled();

    fetchGeneration.mockResolvedValue(generationResponse(NEXT));
    state.connected?.();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
