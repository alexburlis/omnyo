// @vitest-environment jsdom

import { act, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderSlot, type RenderedSlot } from "@omnyo/plugin-sdk/testing/app";
import type { PluginRpcCallOptions } from "@omnyo/plugin-sdk";

const callState: {
  call: (
    method: string,
    input?: unknown,
    options?: PluginRpcCallOptions,
  ) => Promise<unknown>;
} = {
  call: () => Promise.reject(new TypeError("Failed to fetch")),
};

let activeRpc = {
  call: (method: string, input?: unknown, options?: PluginRpcCallOptions) =>
    callState.call(method, input, options),
};

vi.mock("@omnyo/plugin-sdk/app", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@omnyo/plugin-sdk/app")>();

  return {
    ...actual,
    useRpc: () => activeRpc,
  };
});

const { UsagePanel } = await import("./usage-panel.tsx");

const mounts: RenderedSlot[] = [];

afterEach(() => {
  for (const mounted of mounts.splice(0)) mounted.lifecycle.unmount();
  cleanup();
  vi.useRealTimers();
});

describe("UsagePanel disconnect retry options", () => {
  it("marks the first three snapshot retries and omits the flag on the terminal call", async () => {
    vi.useFakeTimers();

    const calls: Array<{
      method: string;
      input: unknown;
      options: PluginRpcCallOptions | undefined;
    }> = [];

    activeRpc = {
      call: (method, input, options) => {
        calls.push({ method, input, options });

        return callState.call(method, input, options);
      },
    };
    callState.call = () => Promise.reject(new TypeError("Failed to fetch"));

    const mounted = renderSlot(
      { component: UsagePanel },
      { layout: "rail" },
      { pluginId: "omnyo--account-usage" },
    );

    mounts.push(mounted);

    await act(async () => {});
    expect(calls).toHaveLength(1);
    await act(async () => vi.advanceTimersByTimeAsync(1_000));
    expect(calls).toHaveLength(2);
    await act(async () => vi.advanceTimersByTimeAsync(2_000));
    expect(calls).toHaveLength(3);
    await act(async () => vi.advanceTimersByTimeAsync(4_000));
    expect(calls).toHaveLength(4);
    await act(async () => vi.advanceTimersByTimeAsync(22_999));
    expect(calls).toEqual([
      {
        method: "snapshot",
        input: null,
        options: { willRetryOnDisconnect: true },
      },
      {
        method: "snapshot",
        input: null,
        options: { willRetryOnDisconnect: true },
      },
      {
        method: "snapshot",
        input: null,
        options: { willRetryOnDisconnect: true },
      },
      { method: "snapshot", input: null, options: undefined },
    ]);
  });
});
