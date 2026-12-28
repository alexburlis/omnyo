// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { appQueryClient } from "./app-query-client";
import { bootPluginFrontends } from "./plugin-frontend";
import { requestToaster } from "@/components/ui/app-toast-runtime";

vi.mock("@/components/ui/app-toast-runtime", () => ({
  requestToaster: vi.fn(),
  whenToasterSettled: () => new Promise<void>(() => {}),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.doUnmock("./plugin-frontend");
});

it("loads plugin frontends while the lazy host toaster is still unavailable", async () => {
  const fetchQuery = vi
    .spyOn(appQueryClient, "fetchQuery")
    .mockResolvedValue([]);

  const completed = await Promise.race([
    bootPluginFrontends().then(() => true),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 500)),
  ]);

  expect(completed).toBe(true);

  expect(requestToaster).toHaveBeenCalledOnce();
  expect(fetchQuery).toHaveBeenCalledOnce();
});

async function startupHarness() {
  vi.resetModules();

  const [runtime, lazy, state, { appQueryClient: client }, shell, errors] =
    await Promise.all([
      import("./plugin-frontend"),
      import("./plugin-frontend-lazy"),
      import("./plugin-frontend-boot-state"),
      import("./app-query-client"),
      import("./native-shell/native-shell"),
      import("./plugin-request-error"),
    ]);

  vi.useFakeTimers();
  const report = vi.fn();
  errors.setPluginErrorReporter(report);
  const refresh = vi.spyOn(shell, "shellRefreshAuth").mockResolvedValue(true);
  const fetchQuery = vi.spyOn(client, "fetchQuery").mockResolvedValue([]);
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

  return { runtime, lazy, state, report, refresh, fetchQuery, warn };
}

it("keeps the first inventory in discovery after a late runtime import", async () => {
  const { runtime, lazy, state, report, fetchQuery, warn } =
    await startupHarness();

  let release!: () => void;

  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });

  vi.doMock("./plugin-frontend", async () => {
    await pending;

    return runtime;
  });
  fetchQuery.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve([]), 11_200)),
  );

  const loading = lazy.bootPluginFrontends();
  await vi.advanceTimersByTimeAsync(16_200);
  release();
  await loading;
  await vi.dynamicImportSettled();
  expect(fetchQuery).toHaveBeenCalledOnce();
  expect(state.isPluginFrontendDiscovering()).toBe(true);
  await vi.advanceTimersByTimeAsync(11_200);
  expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(true);
  expect(fetchQuery).toHaveBeenCalledOnce();
  expect(report).toHaveBeenCalledOnce();
  expect(warn).toHaveBeenCalledOnce();
});

it.each([false, true])(
  "handles a late inventory 401 only for the owning boot (superseded=%s)",
  async (superseded) => {
    const { runtime, state, report, refresh, fetchQuery } =
      await startupHarness();

    const { OmnyoHttpError } = await import("@omnyo/sdk/browser");

    const error = new OmnyoHttpError({
      status: 401,
      code: "unauthorized",
      message: "Session expired",
      body: {},
    });

    fetchQuery.mockImplementationOnce(
      () => new Promise((_, reject) => setTimeout(() => reject(error), 16_200)),
    );
    state.markPluginFrontendBootStarted();
    const loading = runtime.bootPluginFrontends();
    await vi.advanceTimersByTimeAsync(15_000);
    await loading;
    state.markPluginFrontendsSettled();
    expect(report).toHaveBeenCalledOnce();

    if (superseded) state.setPluginFrontendErrors(new Map());
    await vi.advanceTimersByTimeAsync(1_200);

    expect(refresh).toHaveBeenCalledTimes(superseded ? 0 : 1);
    expect(fetchQuery).toHaveBeenCalledTimes(superseded ? 1 : 2);
    expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(
      !superseded,
    );
    expect(report).toHaveBeenCalledOnce();
  },
);

it("replaces a timeout with the late failure without a second report", async () => {
  const { runtime, state, report, fetchQuery } = await startupHarness();
  const failure = new Error("Inventory unavailable");
  fetchQuery.mockImplementationOnce(
    () => new Promise((_, reject) => setTimeout(() => reject(failure), 16_200)),
  );
  state.markPluginFrontendBootStarted();
  const loading = runtime.bootPluginFrontends();
  await vi.advanceTimersByTimeAsync(16_200);
  await loading;

  const { result, unmount } = renderHook(() =>
    state.usePluginFrontendError("sample"),
  );

  expect(report).toHaveBeenCalledOnce();
  expect(result.current?.message).toContain("Inventory unavailable");
  expect(result.current?.errorId).toBe(report.mock.calls[0]?.[0].errorId);
  expect(fetchQuery).toHaveBeenCalledOnce();
  unmount();
});
