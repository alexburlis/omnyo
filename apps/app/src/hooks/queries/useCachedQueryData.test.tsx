// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { subscribeQueryHash, useCachedQueryData } from "./useCachedQueryData";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("useCachedQueryData", () => {
  it("follows cached data without an observer or a missing-queryFn error", () => {
    const consoleError = vi.spyOn(console, "error");
    const queryClient = new QueryClient();
    const queryKey = ["thread", "thr_1"] as const;

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(
      () => useCachedQueryData<{ title: string }>(queryKey),
      { wrapper },
    );

    expect(result.current).toBeUndefined();
    act(() => queryClient.setQueryData(queryKey, { title: "First" }));
    expect(result.current).toEqual({ title: "First" });
    act(() => queryClient.setQueryData(queryKey, { title: "Second" }));
    expect(result.current).toEqual({ title: "Second" });

    expect(
      queryClient.getQueryCache().find({ queryKey })?.getObserversCount(),
    ).toBe(0);
    expect(consoleError).not.toHaveBeenCalled();
  });

  it("shares a single QueryCache subscription across multiple hooks and notifies only matching hashes", () => {
    const queryClient = new QueryClient();
    const keyA = ["thread", "thr_a"] as const;
    const keyB = ["thread", "thr_b"] as const;
    queryClient.setQueryData(keyA, { title: "A0" });
    queryClient.setQueryData(keyB, { title: "B0" });
    const subscribeSpy = vi.spyOn(queryClient.getQueryCache(), "subscribe");
    const listenerA = vi.fn();
    const listenerB = vi.fn();

    const unsubA = subscribeQueryHash(
      queryClient,
      JSON.stringify(keyA),
      listenerA,
    );

    const unsubB = subscribeQueryHash(
      queryClient,
      JSON.stringify(keyB),
      listenerB,
    );

    expect(subscribeSpy).toHaveBeenCalledTimes(1);

    queryClient.setQueryData(keyA, { title: "A" });
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).not.toHaveBeenCalled();

    queryClient.setQueryData(keyB, { title: "B" });
    expect(listenerA).toHaveBeenCalledTimes(1);
    expect(listenerB).toHaveBeenCalledTimes(1);

    unsubA();
    unsubB();
    expect(subscribeSpy).toHaveBeenCalledTimes(1);
  });
});
