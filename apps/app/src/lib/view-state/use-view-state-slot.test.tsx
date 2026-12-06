// @vitest-environment jsdom

import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { MemoryRouter, useNavigate } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  resetViewStateStoreForTest,
  useViewStateSlot,
  type ViewStateSlot,
} from "./use-view-state-slot";

function isNumber(value: unknown): value is number {
  return typeof value === "number";
}

function renderSlot(slotId = "timeline") {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <MemoryRouter initialEntries={["/threads/a"]}>{children}</MemoryRouter>
    );
  }

  return renderHook(
    () => ({
      slot: useViewStateSlot(slotId, isNumber),
      navigate: useNavigate(),
    }),
    { wrapper: Wrapper },
  );
}

beforeEach(() => {
  sessionStorage.clear();
  resetViewStateStoreForTest();
});

afterEach(cleanup);

describe("useViewStateSlot", () => {
  it("restores each entry's snapshot on Back and Forward", () => {
    const { result } = renderSlot();
    act(() => result.current.slot.write(120));

    act(() => {
      void result.current.navigate("/threads/b");
    });
    expect(result.current.slot.read()).toBeNull();
    act(() => result.current.slot.write(40));

    act(() => {
      void result.current.navigate(-1);
    });
    expect(result.current.slot.read()).toBe(120);

    act(() => {
      void result.current.navigate(1);
    });
    expect(result.current.slot.read()).toBe(40);
  });

  it("gives a fresh entry for the same URL the newest snapshot for that URL", () => {
    const { result } = renderSlot();
    act(() => result.current.slot.write(120));
    act(() => {
      void result.current.navigate("/plugins/tasks/tasks");
    });
    act(() => {
      void result.current.navigate("/threads/a");
    });

    expect(result.current.slot.read()).toBe(120);
  });

  it("keeps a slot object bound to the entry it was returned for", () => {
    const { result } = renderSlot();
    const leaving: ViewStateSlot<number> = result.current.slot;

    act(() => {
      void result.current.navigate("/threads/b");
    });
    leaving.write(75);
    expect(result.current.slot.read()).toBeNull();

    act(() => {
      void result.current.navigate(-1);
    });
    expect(result.current.slot.read()).toBe(75);
  });

  it("reads a value its guard rejects as null", () => {
    const { result } = renderSlot();
    const loose = result.current.slot as unknown as ViewStateSlot<unknown>;
    act(() => loose.write("not a number"));

    expect(result.current.slot.read()).toBeNull();
  });

  it("persists snapshots in this window's session storage", () => {
    const { result } = renderSlot();
    act(() => result.current.slot.write(120));

    expect(sessionStorage.getItem("omnyo.viewState")).toContain("timeline");
    expect(localStorage.getItem("omnyo.viewState")).toBeNull();
  });
});
