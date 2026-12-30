// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import {
  commandRow,
  conversationRow,
} from "@/test/fixtures/thread-timeline-rows";
import { afterEach, describe, expect, it } from "vitest";
import {
  locationOwnsTimelineScroll,
  useTimelineScrollViewState,
} from "./useTimelineScrollViewState";

describe("locationOwnsTimelineScroll", () => {
  it("leaves plain chat entries to the saved position", () => {
    expect(locationOwnsTimelineScroll({ hash: "", state: null })).toBe(false);
    expect(locationOwnsTimelineScroll({ hash: "#", state: {} })).toBe(false);
  });

  it("yields to anchors, message links and search results", () => {
    expect(locationOwnsTimelineScroll({ hash: "#section", state: null })).toBe(
      true,
    );
    expect(locationOwnsTimelineScroll({ hash: "#m=12", state: null })).toBe(
      true,
    );
    expect(
      locationOwnsTimelineScroll({
        hash: "",
        state: { searchMessageSeq: 12, searchThreadId: "thr_a" },
      }),
    ).toBe(true);
  });
});

afterEach(cleanup);

function answer(at: number) {
  return conversationRow({
    id: `answer-${at}`,
    text: "Reply",
    startedAt: at,
    createdAt: at,
    seq: at,
  });
}

function opening(unreadSince: number | null, pending = false) {
  return {
    unreadSince,
    pending,
    rows: [
      answer(100),
      answer(200),
      answer(300),
      commandRow({ id: "tool", command: "pwd", startedAt: 350 }),
      conversationRow({
        id: "user",
        role: "user",
        text: "Question",
        startedAt: 400,
      }),
    ],
  };
}

function usePosition(timeline: ReturnType<typeof opening>) {
  return {
    navigate: useNavigate(),
    state: useTimelineScrollViewState("thr_open", timeline),
  };
}

const latest = {
  kind: "anchor",
  rowId: "answer-300",
  descendantIndex: null,
  offset: 0,
};

it("opens the latest unread reply at its first line and never retargets a live reader", () => {
  const view = renderHook(usePosition, {
    initialProps: opening(100),
    wrapper: MemoryRouter,
  });

  const state = view.result.current.state;
  expect(state.read()).toEqual(latest);

  view.rerender({ ...opening(null), rows: [answer(500)] });
  expect(view.result.current.state).toBe(state);
  expect(state.read()).toEqual(latest);
});

it("keeps the original unread cutoff through catch-up and read acknowledgement", () => {
  const view = renderHook(usePosition, {
    initialProps: opening(100, true),
    wrapper: MemoryRouter,
  });

  expect(view.result.current.state.read()).toEqual({ kind: "bottom" });
  view.rerender(opening(null));
  expect(view.result.current.state.read()).toEqual(latest);
});

it("overrides a previous reading position on a fresh unread visit but yields to a linked message", () => {
  const view = renderHook(usePosition, {
    initialProps: opening(null),
    wrapper: MemoryRouter,
  });

  const saved = {
    ...latest,
    kind: "anchor" as const,
    rowId: "answer-100",
    offset: -30,
  };

  view.result.current.state.write(saved);
  expect(view.result.current.state.read()).toEqual(saved);
  view.rerender(opening(0));
  expect(view.result.current.state.read()).toEqual(saved);

  act(() => {
    void view.result.current.navigate("/");
  });
  expect(view.result.current.state.read()).toEqual(latest);

  act(() => {
    void view.result.current.navigate("/#m=2");
  });
  expect(view.result.current.state.read()).toBeNull();
});

it("avoids a read reply when only user or tool rows follow the cutoff", () => {
  const view = renderHook(usePosition, {
    initialProps: opening(300),
    wrapper: MemoryRouter,
  });

  expect(view.result.current.state.read()).toEqual({ kind: "bottom" });
});
