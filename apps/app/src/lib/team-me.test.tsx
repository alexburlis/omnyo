// @vitest-environment jsdom
import { renderHook, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchWithAppSurface } from "./app-surface";
import { DEFAULT_SOLO_TEAM_ME, useTeamMe } from "./team";

vi.mock("./app-surface", async (original) => ({
  ...(await original<typeof import("./app-surface")>()),
  fetchWithAppSurface: vi.fn(),
}));

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useSystemRealtimeSubscription: () => {},
  useHostListRealtimeSubscription: () => {},
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderMembership() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });

  return renderHook(() => useTeamMe(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

describe("team membership authority", () => {
  it("does not turn a network failure into owner permissions", async () => {
    vi.mocked(fetchWithAppSurface).mockRejectedValue(
      new TypeError("network unavailable"),
    );
    const { result } = renderMembership();
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.data).toBeUndefined();
  });

  it("retains the old-server 404 compatibility response", async () => {
    vi.mocked(fetchWithAppSurface).mockResolvedValue(
      new Response(null, { status: 404 }),
    );
    const { result } = renderMembership();
    await waitFor(() =>
      expect(result.current.data).toEqual(DEFAULT_SOLO_TEAM_ME),
    );
  });
});
