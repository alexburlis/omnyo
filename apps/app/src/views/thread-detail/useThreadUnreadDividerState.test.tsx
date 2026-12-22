// @vitest-environment jsdom

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useThreadUnreadDividerState } from "./useThreadUnreadDividerState";

afterEach(() => {
  cleanup();
});

function Probe({
  routeThreadId,
  thread,
}: Parameters<typeof useThreadUnreadDividerState>[0]) {
  const state = useThreadUnreadDividerState({ routeThreadId, thread });

  return (
    <div
      data-placement={JSON.stringify(state.placement)}
      data-auto-scroll={String(state.autoScroll)}
    />
  );
}

describe("useThreadUnreadDividerState", () => {
  it("computes unread divider placement synchronously on the first render", () => {
    const view = render(
      <Probe
        routeThreadId="thr_unread"
        thread={{ id: "thr_unread", lastReadAt: 100, latestAttentionAt: 200 }}
      />,
    );

    const el = view.container.firstElementChild!;
    expect(JSON.parse(el.getAttribute("data-placement")!)).toEqual({
      kind: "after-cutoff",
      cutoffAt: 100,
    });
    expect(el.getAttribute("data-auto-scroll")).toBe("true");
  });

  it("keeps the divider pinned after read tracking updates lastReadAt for the same attentionAt", () => {
    const view = render(
      <Probe
        routeThreadId="thr_unread"
        thread={{ id: "thr_unread", lastReadAt: 100, latestAttentionAt: 200 }}
      />,
    );

    view.rerender(
      <Probe
        routeThreadId="thr_unread"
        thread={{ id: "thr_unread", lastReadAt: 200, latestAttentionAt: 200 }}
      />,
    );

    const el = view.container.firstElementChild!;
    expect(JSON.parse(el.getAttribute("data-placement")!)).toEqual({
      kind: "after-cutoff",
      cutoffAt: 100,
    });
  });

  it("clears immediately when navigating to a different thread", () => {
    const view = render(
      <Probe
        routeThreadId="thr_unread"
        thread={{ id: "thr_unread", lastReadAt: 100, latestAttentionAt: 200 }}
      />,
    );

    view.rerender(
      <Probe
        routeThreadId="thr_other"
        thread={{ id: "thr_unread", lastReadAt: 100, latestAttentionAt: 200 }}
      />,
    );

    const el = view.container.firstElementChild!;
    expect(JSON.parse(el.getAttribute("data-placement")!)).toBeNull();
  });
});
