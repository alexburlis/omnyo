// @vitest-environment jsdom

import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCachedQueryData } from "./useCachedQueryData";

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
});
