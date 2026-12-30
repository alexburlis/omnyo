// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { Approval } from "omnyo-plugin-automations/script-approval-schema";
import { sdk } from "@/lib/sdk";
import { useScriptDecision } from "./useAutomationApprovals";

describe("useScriptDecision", () => {
  it("optimistically removes the approval request and restores it on error", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const request = {
      id: "apr_1",
      review: "rev_1",
      scriptId: "scr_1",
      title: "Run nightly job",
      reason: "Needs approval",
      createdAt: 1,
    } as unknown as Approval;

    const queryKey = ["automation-approvals", "user_1"] as const;
    client.setQueryData(queryKey, { requests: [request] });

    let rejectRpc!: (error: Error) => void;
    vi.spyOn(sdk.plugins, "callRpc").mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRpc = reject;
        }),
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );

    const { result } = renderHook(() => useScriptDecision(request), {
      wrapper,
    });

    let settled!: Promise<unknown>;
    act(() => {
      settled = result.current.mutateAsync("approve").catch((error) => error);
    });

    await waitFor(() => {
      expect(
        client.getQueryData<{ requests: Approval[] }>(queryKey)?.requests,
      ).toEqual([]);
    });

    await act(async () => {
      rejectRpc(new Error("RPC failed"));
      await settled;
    });

    expect(
      client.getQueryData<{ requests: Approval[] }>(queryKey)?.requests,
    ).toEqual([request]);
    client.clear();
  });
});
