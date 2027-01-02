// @vitest-environment jsdom

import { createDeferredPromise } from "@omnyo/test-helpers";
import { afterEach, expect, it, vi } from "vitest";

afterEach(async () => {
  const { appQueryClient } = await import("./app-query-client");
  appQueryClient.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.resetModules();
});

async function startDelayedBoot() {
  const { bootPluginFrontends } = await import("./plugin-frontend");

  const { getPluginFrontendDiscoverySnapshot } =
    await import("./plugin-frontend-boot-state");

  const { setPluginErrorReporter } = await import("./plugin-request-error");

  const nativeShell = await import("./native-shell/native-shell");

  const refresh = vi
    .spyOn(nativeShell, "shellRefreshAuth")
    .mockResolvedValue(true);

  vi.useFakeTimers();
  const report = vi.fn();
  setPluginErrorReporter(report);

  const inventory = createDeferredPromise<Response>();
  const fetch = vi.fn().mockReturnValueOnce(inventory.promise);
  vi.stubGlobal("fetch", fetch);

  const settled = vi.fn();
  void bootPluginFrontends().then(settled);
  await vi.advanceTimersByTimeAsync(15_000);
  expect(settled).toHaveBeenCalledOnce();
  expect(getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(false);
  expect(report).not.toHaveBeenCalled();

  return {
    fetch,
    refresh,
    report,
    async finish(status: number) {
      inventory.resolve(Response.json({ plugins: [] }, { status }));
      await vi.advanceTimersByTimeAsync(1);

      return getPluginFrontendDiscoverySnapshot().inventoryLoaded;
    },
  };
}

it("discovers late inventory without a duplicate request or terminal report", async () => {
  const { fetch, finish, report } = await startDelayedBoot();
  expect(await finish(200)).toBe(true);
  expect(fetch).toHaveBeenCalledOnce();
  expect(report).not.toHaveBeenCalled();
});

it("refreshes auth once for a late 401 and discovers the retried inventory", async () => {
  const { fetch, finish, refresh, report } = await startDelayedBoot();
  fetch.mockResolvedValueOnce(Response.json({ plugins: [] }));
  const loaded = await finish(401);
  expect(refresh).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(loaded).toBe(true);
  expect(report).not.toHaveBeenCalled();
});

it.each([401, 403])(
  "clears stale icons and reconciles empty inventory after a late definitive %s",
  async (status) => {
    const { finish, refresh, report } = await startDelayedBoot();
    refresh.mockResolvedValue(false);

    const { setPluginAssetIcons, getPluginAssetIcon } =
      await import("@omnyo/shared-ui/icon-registry");

    setPluginAssetIcons(new Map([["demo/icon", "/stale.svg"]]));
    expect(await finish(status)).toBe(true);
    expect(getPluginAssetIcon("demo/icon")).toBeUndefined();
    expect(refresh).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
    expect(report).not.toHaveBeenCalled();
  },
);

it("does not refresh twice if the retried request also times out", async () => {
  const { fetch, finish, refresh, report } = await startDelayedBoot();
  const retry = createDeferredPromise<Response>();
  fetch.mockReturnValueOnce(retry.promise);
  expect(await finish(401)).toBe(false);
  await vi.advanceTimersByTimeAsync(15_000);
  retry.resolve(Response.json({}, { status: 401 }));
  await vi.advanceTimersByTimeAsync(1);
  expect(refresh).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(report).not.toHaveBeenCalled();
});

it("reports a late 503 exactly once", async () => {
  const { finish, report } = await startDelayedBoot();
  expect(await finish(503)).toBe(false);
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]?.[1]).toMatchObject({
    outcome: "terminal",
    failureClass: "upstream-unavailable",
    status: 503,
  });
});
