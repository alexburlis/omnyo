// @vitest-environment jsdom

import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

async function loadStore() {
  vi.resetModules();

  return import("./kept-thread-views");
}

const view = (threadId: string) => ({ projectId: "project-1", threadId });

describe("kept thread views", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("does not retain ordinary hidden chats when switching on desktop", async () => {
    const store = await loadStore();
    expect(store.KEPT_THREAD_VIEW_LIMIT).toBe(0);

    store.showThreadView("pane-1", view("first"));
    store.showThreadView("pane-1", view("second"));

    const { result } = renderHook(() =>
      store.useKeptThreadViews("pane-1", view("second")),
    );

    expect(result.current.map((entry) => entry.threadId)).toEqual(["second"]);
  });

  it("retains up to MAX_RETAINED_INTERACTIVE_THREAD_VIEWS hidden interactive chats and evicts oldest", async () => {
    const store = await loadStore();
    store.setThreadViewRetainedInteractive("term-0", true);
    store.setThreadViewRetainedInteractive("term-1", true);
    store.setThreadViewRetainedInteractive("term-2", true);

    store.showThreadView("pane-1", view("term-0"));
    store.showThreadView("pane-1", view("term-1"));
    store.showThreadView("pane-1", view("term-2"));
    store.showThreadView("pane-1", view("shown"));

    const { result } = renderHook(() =>
      store.useKeptThreadViews("pane-1", view("shown")),
    );

    const ids = result.current.map((entry) => entry.threadId);

    expect(ids).toHaveLength(store.MAX_RETAINED_INTERACTIVE_THREAD_VIEWS + 1);
    expect(ids).toContain("shown");
    expect(ids).not.toContain("term-0");
    expect(ids).toContain("term-1");
    expect(ids).toContain("term-2");

    store.setThreadViewRetainedInteractive("term-1", false);

    const afterClose = renderHook(() =>
      store.useKeptThreadViews("pane-1", view("shown")),
    );

    expect(afterClose.result.current.map((entry) => entry.threadId)).toEqual([
      "term-2",
      "shown",
    ]);
  });

  it("drops hidden interactive chats immediately on coarse pointers", async () => {
    const originalMatchMedia = window.matchMedia;
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("pointer: coarse"),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    try {
      const store = await loadStore();
      store.setThreadViewRetainedInteractive("first", true);
      store.showThreadView("pane-1", view("first"));
      store.showThreadView("pane-1", view("second"));

      const { result } = renderHook(() =>
        store.useKeptThreadViews("pane-1", view("second")),
      );

      expect(result.current.map((entry) => entry.threadId)).toEqual(["second"]);
    } finally {
      window.matchMedia = originalMatchMedia;
      vi.unstubAllGlobals();
    }
  });

  it("renders the routed chat before the store has recorded it", async () => {
    const store = await loadStore();
    store.setThreadViewRetainedInteractive("earlier", true);
    store.showThreadView("pane-1", view("earlier"));

    const { result } = renderHook(() =>
      store.useKeptThreadViews("pane-1", view("next")),
    );

    expect(result.current.map((entry) => entry.threadId)).toEqual([
      "earlier",
      "next",
    ]);
  });

  it("keeps each pane's chats separate", async () => {
    const store = await loadStore();
    store.setThreadViewRetainedInteractive("right-chat", true);
    store.showThreadView("right", view("right-chat"));
    store.focusThreadViewScope("right");

    const left = renderHook(() =>
      store.useKeptThreadViews("left", view("left-chat")),
    );

    const right = renderHook(() =>
      store.useKeptThreadViews("right", view("right-chat")),
    );

    expect(left.result.current.map((entry) => entry.threadId)).toEqual([
      "left-chat",
    ]);
    expect(right.result.current.map((entry) => entry.threadId)).toEqual([
      "right-chat",
    ]);

    store.releaseThreadViewScope("right");
    right.rerender();

    expect(right.result.current.map((entry) => entry.threadId)).toEqual([
      "right-chat",
    ]);
  });

  it("keeps rendered chats in their first order as chats are added and removed", async () => {
    const store = await loadStore();

    const { result, rerender } = renderHook(
      ({ views }) => store.useStableThreadViewOrder(views),
      { initialProps: { views: [view("a"), view("b")] } },
    );

    rerender({ views: [view("c"), view("b"), view("a")] });
    expect(result.current.map((entry) => entry.threadId)).toEqual([
      "a",
      "b",
      "c",
    ]);

    rerender({ views: [view("c"), view("a")] });
    expect(result.current.map((entry) => entry.threadId)).toEqual(["a", "c"]);
  });
});
