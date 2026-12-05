// @vitest-environment jsdom
import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useToolbarScrollEdge } from "./useToolbarScrollEdge";

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function setup() {
  const root = document.createElement("div");
  const first = document.createElement("div");
  const second = document.createElement("div");
  first.dataset.toolbarScrollEdge = "";
  second.dataset.toolbarScrollEdge = "";
  root.append(first, second);
  document.body.append(root);

  const hook = renderHook(({ path }) => useToolbarScrollEdge(root, path), {
    initialProps: { path: "/first" },
  });

  return { root, first, second, ...hook };
}

describe("toolbar scroll edge", () => {
  it("uses one passive capturing listener and changes state only at the first and last scrolled viewport", () => {
    const listener = vi.spyOn(HTMLElement.prototype, "addEventListener");
    const { root, first, second, result } = setup();
    expect(
      listener.mock.calls.filter(
        ([type, , options]) =>
          type === "scroll" &&
          typeof options === "object" &&
          options?.capture === true &&
          options?.passive === true,
      ),
    ).toHaveLength(1);
    expect(
      listener.mock.calls.find(
        ([type, , options]) =>
          type === "scroll" &&
          typeof options === "object" &&
          options?.capture === true &&
          options?.passive === true,
      )?.[2],
    ).toEqual({ capture: true, passive: true });
    const toggle = vi.spyOn(root, "toggleAttribute");
    first.scrollTop = 10;
    fireEvent.scroll(first);
    expect(result.current).toBe(true);
    expect(root.hasAttribute("data-toolbar-scrolled")).toBe(true);
    first.scrollTop = 20;
    fireEvent.scroll(first);
    second.scrollTop = 30;
    fireEvent.scroll(second);
    expect(toggle).toHaveBeenCalledOnce();
    first.scrollTop = 0;
    fireEvent.scroll(first);
    expect(result.current).toBe(true);
    second.scrollTop = 0;
    fireEvent.scroll(second);
    expect(result.current).toBe(false);
    expect(toggle).toHaveBeenCalledTimes(2);
    listener.mockRestore();
  });
  it("ignores unrelated scrolling and clears old page state on navigation", () => {
    const { root, first, result, rerender } = setup();
    const input = document.createElement("textarea");
    root.append(input);
    input.scrollTop = 8;
    fireEvent.scroll(input);
    expect(result.current).toBe(false);
    first.scrollTop = 10;
    fireEvent.scroll(first);
    expect(result.current).toBe(true);
    rerender({ path: "/second" });
    expect(result.current).toBe(false);
    expect(root.hasAttribute("data-toolbar-scrolled")).toBe(false);
  });
  it("removes a detached scroller from the active set", async () => {
    const { first, result } = setup();
    first.scrollTop = 5;
    fireEvent.scroll(first);
    await act(async () => {
      first.remove();
    });
    expect(result.current).toBe(false);
  });
});

it("starts scrolled for an already positioned viewport and reads a lazy replacement", async () => {
  const root = document.createElement("div");
  const initial = document.createElement("div");
  initial.dataset.toolbarScrollEdge = "";
  initial.scrollTop = 20;
  root.append(initial);
  document.body.append(root);

  const { result, rerender } = renderHook(
    ({ path }) => useToolbarScrollEdge(root, path),
    { initialProps: { path: "/initial" } },
  );

  expect(result.current).toBe(true);
  rerender({ path: "/replacement" });
  expect(result.current).toBe(false);
  const next = document.createElement("div");
  next.dataset.toolbarScrollEdge = "";
  next.scrollTop = 30;
  await act(async () => {
    root.replaceChildren(next);
  });
  expect(result.current).toBe(true);
});
