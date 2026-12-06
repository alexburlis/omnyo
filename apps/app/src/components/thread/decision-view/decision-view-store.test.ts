// @vitest-environment jsdom

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  resetDecisionViewStoreForTests,
  useDecisionViewPresentation,
  useRegisterDecisionViewHost,
  type DecisionViewRequestIdentity,
} from "./decision-view-store";

afterEach(() => {
  cleanup();
  resetDecisionViewStoreForTests();
});

function renderPresentation({
  host = true,
  request,
}: {
  host?: boolean;
  request: DecisionViewRequestIdentity | null;
}) {
  return renderHook(
    (props: { request: DecisionViewRequestIdentity | null }) => {
      useRegisterDecisionViewHost("thr_one", host);

      return useDecisionViewPresentation("thr_one", props.request);
    },
    { initialProps: { request } },
  );
}

describe("decision view presentation", () => {
  it("is not hosted and never expanded without a registered host", () => {
    const { result } = renderPresentation({
      host: false,
      request: { key: "q1:1", optional: false },
    });

    expect(result.current.hosted).toBe(false);
    expect(result.current.expanded).toBe(false);
  });

  it("expands a required set on arrival and remembers minimize per key", () => {
    const { result, rerender } = renderPresentation({
      request: { key: "q1:1", optional: false },
    });

    expect(result.current).toMatchObject({ hosted: true, expanded: true });

    act(() => result.current.minimize());
    expect(result.current.expanded).toBe(false);

    rerender({ request: null });
    expect(result.current.expanded).toBe(false);

    rerender({ request: { key: "q1:1", optional: false } });
    expect(result.current.expanded).toBe(false);

    act(() => result.current.expand());
    expect(result.current.expanded).toBe(true);
  });

  it("auto-expands a new question set even after an earlier one was minimized", () => {
    const { result, rerender } = renderPresentation({
      request: { key: "q1:1", optional: false },
    });

    act(() => result.current.minimize());
    rerender({ request: { key: "q2:1", optional: false } });

    expect(result.current.expanded).toBe(true);
  });

  it("only expands an optional set on expand() and collapses it on minimize()", () => {
    const { result } = renderPresentation({
      request: { key: "o1:1", optional: true },
    });

    expect(result.current.expanded).toBe(false);

    act(() => result.current.expand());
    expect(result.current.expanded).toBe(true);

    act(() => result.current.minimize());
    expect(result.current.expanded).toBe(false);
  });

  it("shares one state between every reader of the same thread", () => {
    const request = { key: "q1:1", optional: false };
    const first = renderPresentation({ request });

    const second = renderHook(() =>
      useDecisionViewPresentation("thr_one", request),
    );

    act(() => second.result.current.minimize());

    expect(first.result.current.expanded).toBe(false);
    expect(second.result.current.expanded).toBe(false);
  });

  it("stops hosting when the last host unmounts", () => {
    const request = { key: "q1:1", optional: false };
    const host = renderPresentation({ request });

    const reader = renderHook(() =>
      useDecisionViewPresentation("thr_one", request),
    );

    expect(reader.result.current.hosted).toBe(true);
    host.unmount();
    expect(reader.result.current.hosted).toBe(false);
  });
});
