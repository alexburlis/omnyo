// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { appQueryClient } from "./app-query-client";
import { pluginListQueryKey } from "@/hooks/queries/query-keys";
import { makeInstalledPlugin } from "@/test/fixtures/plugins";
import { definePluginApp } from "./plugin-app-definition";
import { bootPluginFrontends } from "./plugin-frontend";
import { requestToaster } from "@/components/ui/app-toast-runtime";

vi.mock("@/components/ui/app-toast-runtime", () => ({
  requestToaster: vi.fn(),
  whenToasterSettled: () => new Promise<void>(() => {}),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  return { runtime, lazy, state, report, refresh, fetchQuery, warn, client };
}

it.each([
  { delay: 16_200, inventoryDelay: 11_200 },
  { delay: 18_400, inventoryDelay: 11_200 },
  { delay: 19_000, inventoryDelay: 19_000 },
  { delay: 31_200, inventoryDelay: 11_200 },
  { delay: 31_200, inventoryDelay: 19_000 },
])(
  "keeps discovery through a $delay ms runtime import and $inventoryDelay ms inventory",
  async ({ delay, inventoryDelay }) => {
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
      () =>
        new Promise((resolve) => setTimeout(() => resolve([]), inventoryDelay)),
    );

    const loading = lazy.bootPluginFrontends();
    await vi.advanceTimersByTimeAsync(delay);
    expect(report).not.toHaveBeenCalled();
    expect(state.isPluginFrontendDiscovering()).toBe(true);

    const { result, unmount } = renderHook(() => ({
      failed: state.usePluginFrontendLoadFailed(),
      error: state.usePluginFrontendError("sample"),
    }));

    expect(result.current).toEqual({ failed: false, error: null });
    unmount();
    release();
    await vi.dynamicImportSettled();
    expect(fetchQuery).toHaveBeenCalledOnce();
    expect(state.isPluginFrontendDiscovering()).toBe(true);
    await vi.advanceTimersByTimeAsync(inventoryDelay);
    expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(
      true,
    );
    expect(fetchQuery).toHaveBeenCalledOnce();
    await loading;
    expect(report).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  },
);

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
    expect(report).not.toHaveBeenCalled();

    if (superseded) state.setPluginFrontendErrors(new Map());
    await vi.advanceTimersByTimeAsync(1_200);

    expect(refresh).toHaveBeenCalledTimes(superseded ? 0 : 1);
    expect(fetchQuery).toHaveBeenCalledTimes(superseded ? 1 : 2);
    expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(
      !superseded,
    );
    expect(report).not.toHaveBeenCalled();
  },
);

it("reports only the actual inventory failure during recovery", async () => {
  const { runtime, state, report, fetchQuery } = await startupHarness();
  const failure = new Error("Inventory unavailable");
  fetchQuery.mockImplementationOnce(
    () => new Promise((_, reject) => setTimeout(() => reject(failure), 16_200)),
  );
  state.markPluginFrontendBootStarted();
  const loading = runtime.bootPluginFrontends();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(report).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_200);
  await loading;

  const { result, unmount } = renderHook(() =>
    state.usePluginFrontendError("sample"),
  );

  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]?.[0]).toBe(failure);
  expect(result.current?.message).toContain("Inventory unavailable");
  expect(result.current?.errorId).toBe(report.mock.calls[0]?.[0].errorId);
  expect(fetchQuery).toHaveBeenCalledOnce();
  unmount();
});

it("ends a stalled import once and ignores success after recovery expires", async () => {
  const { lazy, state, report, warn } = await startupHarness();
  const boot = vi.fn();
  let release!: () => void;

  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });

  vi.doMock("./plugin-frontend", async () => {
    await pending;

    return { bootPluginFrontends: boot };
  });

  const loading = lazy.bootPluginFrontends();
  await vi.advanceTimersByTimeAsync(31_200);
  expect(report).not.toHaveBeenCalled();
  expect(state.isPluginFrontendDiscovering()).toBe(true);
  await vi.advanceTimersByTimeAsync(28_800);
  await loading;
  expect(state.isPluginFrontendDiscovering()).toBe(false);
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]?.[1]).toMatchObject({
    stage: "startup",
    failureClass: "timeout",
    outcome: "terminal",
  });
  expect(warn).toHaveBeenCalledOnce();
  release();
  await vi.dynamicImportSettled();
  expect(boot).not.toHaveBeenCalled();
  expect(report).toHaveBeenCalledOnce();
});

it.each(["startup recheck", "plugins changed"])(
  "keeps %s independent of a stalled inventory after retry",
  async (trigger) => {
    const { runtime, state, report, fetchQuery, client } =
      await startupHarness();

    fetchQuery.mockRestore();
    client.setDefaultOptions({ queries: { retry: false } });
    let reject!: (error: Error) => void;

    const held = new Promise<Response>((_, fail) => {
      reject = fail;
    });

    const starting = trigger === "startup recheck";

    const plugins = starting
      ? [makeInstalledPlugin({ id: "sample", status: "starting" })]
      : [];

    const transport = vi
      .fn(async () => Response.json({ plugins: [] }))
      .mockReturnValueOnce(held)
      .mockResolvedValueOnce(Response.json({ plugins }));

    vi.stubGlobal("fetch", transport);

    state.markPluginFrontendBootStarted();
    const loading = runtime.bootPluginFrontends();
    await vi.advanceTimersByTimeAsync(19_000);
    expect(transport).toHaveBeenCalledOnce();
    expect(report).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(11_000);
    await loading;
    expect(report).toHaveBeenCalledOnce();

    const retry = runtime.retryPluginFrontends();
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).toHaveBeenCalledTimes(2);
    await retry;
    expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(
      true,
    );
    expect(
      state
        .getPluginFrontendDiscoverySnapshot()
        .startingPluginIds.has("sample"),
    ).toBe(starting);

    if (!starting) runtime.schedulePluginFrontendReconcile();

    await vi.advanceTimersByTimeAsync(750);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(client.getQueryState(pluginListQueryKey(true))?.fetchStatus).toBe(
      "fetching",
    );
    expect(
      state.getPluginFrontendDiscoverySnapshot().startingPluginIds.size,
    ).toBe(0);
    const settled = renderHook(() => state.usePluginFrontendsSettled());
    expect(settled.result.current).toBe(true);
    settled.unmount();

    reject(new Error("stale failure"));
    await vi.advanceTimersByTimeAsync(0);
    expect(report).toHaveBeenCalledOnce();

    const { result, unmount } = renderHook(() =>
      state.usePluginFrontendError("sample"),
    );

    expect(result.current).toBeNull();
    unmount();
    client.clear();
  },
);

it("retries a delayed startup without waiting for the shared inventory", async () => {
  const { lazy, state, report, fetchQuery, client } = await startupHarness();
  fetchQuery.mockRestore();
  client.setDefaultOptions({ queries: { retry: false } });
  let release!: (response: Response) => void;

  const held = new Promise<Response>((resolve) => {
    release = resolve;
  });

  const transport = vi
    .fn(async () => Response.json({ plugins: [] }))
    .mockReturnValueOnce(held);

  vi.stubGlobal("fetch", transport);

  const first = lazy.bootPluginFrontends();
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(15_000);
  await first;
  expect(state.isPluginFrontendDiscovering()).toBe(true);
  await lazy.bootPluginFrontends();
  expect(transport).toHaveBeenCalledTimes(2);
  expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(true);
  release(
    Response.json({
      plugins: [makeInstalledPlugin({ id: "stale", status: "starting" })],
    }),
  );
  await vi.advanceTimersByTimeAsync(15_000);
  expect(
    state.getPluginFrontendDiscoverySnapshot().startingPluginIds.size,
  ).toBe(0);
  expect(report).not.toHaveBeenCalled();
  client.clear();
});

it("ends recovery once and ignores an inventory that arrives after exhaustion", async () => {
  const { runtime, state, report, fetchQuery } = await startupHarness();
  fetchQuery.mockImplementationOnce(
    () => new Promise((resolve) => setTimeout(() => resolve([]), 31_200)),
  );
  state.markPluginFrontendBootStarted();
  const loading = runtime.bootPluginFrontends();
  await vi.advanceTimersByTimeAsync(15_000);
  await loading;
  expect(report).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]?.[1]).toMatchObject({
    failureClass: "timeout",
    outcome: "terminal",
    stage: "startup",
  });
  await vi.advanceTimersByTimeAsync(1_200);
  expect(report).toHaveBeenCalledOnce();
  expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(
    false,
  );
});

it("keeps a successful retry when the replaced inventory rejects", async () => {
  const { runtime, state, report, fetchQuery } = await startupHarness();
  fetchQuery.mockImplementationOnce(
    () =>
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("stale")), 16_200),
      ),
  );
  const first = runtime.bootPluginFrontends();
  await vi.advanceTimersByTimeAsync(15_000);
  await first;
  await runtime.bootPluginFrontends();
  await vi.advanceTimersByTimeAsync(1_200);
  expect(fetchQuery).toHaveBeenCalledTimes(2);
  expect(state.isPluginFrontendDiscovering()).toBe(false);
  expect(state.getPluginFrontendDiscoverySnapshot().inventoryLoaded).toBe(true);
  expect(report).not.toHaveBeenCalled();
});

function frontendPlugin(id: string, source: string) {
  const bundle = {
    jsUrl: `data:text/javascript,${encodeURIComponent(source)}#bundle`,
    cssUrl: null,
    jsBytes: source.length,
    hash: "0123456789abcdef",
    sdkMajor: 0,
    sdkVersion: "0.1.0",
    compatible: true,
  };

  return makeInstalledPlugin({ id, app: { hasApp: true, bundle } });
}

it("isolates a read-only plugin error across subsequent diagnostic publications", async () => {
  const { runtime, state, report, fetchQuery } = await startupHarness();
  fetchQuery.mockResolvedValue([
    frontendPlugin(
      "broken",
      'throw Object.defineProperty(new Error("load failed"), "status", { value: 503 })',
    ),
    frontendPlugin(
      "healthy",
      "export default { __omnyoPluginApp: true, setup() {} }",
    ),
  ]);

  const publications: string[] = [];

  const unsubscribe = runtime.subscribePluginFrontendDiagnostics(() => {
    const diagnostics = runtime.getPluginFrontendDiagnostics();

    if (diagnostics.get("broken")?.status === "failed")
      publications.push(diagnostics.get("healthy")?.status ?? "pending");
  });

  await runtime.bootPluginFrontends();
  unsubscribe();

  const { result, unmount } = renderHook(() => ({
    failed: state.usePluginFrontendLoadFailed(),
    broken: state.usePluginFrontendError("broken"),
    healthy: state.usePluginFrontendError("healthy"),
  }));

  unmount();

  expect(result.current.failed).toBe(false);
  expect(result.current.healthy).toBeNull();
  expect(result.current.broken?.pluginId).toBe("broken");
  expect(report).toHaveBeenCalledOnce();
  expect(report.mock.calls[0]![0]).toBe(result.current.broken);
  expect(publications.length).toBeGreaterThan(1);
  expect(publications.at(-1)).toBe("active");
});

it("retains the timeout classification on the reported import error", async () => {
  const { runtime, report, fetchQuery } = await startupHarness();
  fetchQuery.mockResolvedValue([
    frontendPlugin(
      "slow",
      'throw Object.assign(new Error("load timed out"), { code: "timeout" })',
    ),
  ]);

  await runtime.bootPluginFrontends();

  expect(report).toHaveBeenCalledWith(
    expect.objectContaining({ pluginId: "slow", code: "timeout" }),
    expect.objectContaining({ stage: "startup", failureClass: "timeout" }),
  );
});

it("reports the final bundle fetch error once with its original stack and cause", async () => {
  const { runtime, report, fetchQuery } = await startupHarness();

  const source = `
    throw new TypeError("Failed to fetch dynamically imported module: private-url", {
      cause: new Error(import.meta.url.endsWith("?omnyo_retry=1") ? "retry" : "initial"),
    });
  `;

  fetchQuery.mockResolvedValue([frontendPlugin("sample", source)]);

  await runtime.bootPluginFrontends();

  expect(report).toHaveBeenCalledOnce();
  const [error, diagnostic] = report.mock.calls[0]!;
  expect(error.message).toContain(
    "Failed to fetch dynamically imported module",
  );
  expect(error).toBeInstanceOf(TypeError);
  expect(error.cause.message).toBe("retry");
  expect(error.stack).toContain("data:text/javascript");
  expect(diagnostic).toEqual({
    operation: "plugin",
    dependency: "plugin",
    stage: "startup",
    outcome: "terminal",
    failureClass: "connection",
    failureCode: "web_chunk_load_failed",
  });
});

it("skips a recovering bundle removed through the live scheduler during boot", async () => {
  const { lazy, runtime, fetchQuery, report } = await startupHarness();
  const active = vi.fn();

  const unsubscribe = runtime.subscribePluginFrontendDiagnostics(() => {
    if (runtime.getPluginFrontendDiagnostics().get("slow")?.status === "active")
      active();
  });

  const jsUrl = new URL("/plugins/slow/app.js", window.location.href).href;

  const bundle = {
    jsUrl,
    cssUrl: null,
    jsBytes: 100,
    hash: "v1",
    sdkMajor: 0,
    sdkVersion: "0.1.0",
    compatible: true,
  };

  fetchQuery.mockResolvedValueOnce([
    makeInstalledPlugin({ id: "slow", app: { hasApp: true, bundle } }),
  ]);
  const setup = vi.fn();
  const mount = vi.fn();

  const load = vi.fn(async () => {
    await new Promise((resolve) => setTimeout(resolve, 18_000));

    return {
      default: definePluginApp((app) => {
        setup();
        app.contentScripts.register({ id: "slow", mount });
      }),
    };
  });

  vi.doMock(jsUrl, load);
  const retryUrl = jsUrl + "?omnyo_retry=1";
  vi.doMock(retryUrl, async () => {
    throw new TypeError("Retry failed");
  });

  try {
    const loading = lazy.bootPluginFrontends();
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    await vi.advanceTimersByTimeAsync(16_000);
    lazy.schedulePluginFrontendReconcile();
    await vi.advanceTimersByTimeAsync(2_000);
    await loading;
    await vi.advanceTimersByTimeAsync(250);
    expect(fetchQuery).toHaveBeenCalledTimes(2);
    expect(setup).not.toHaveBeenCalled();
    expect(mount).not.toHaveBeenCalled();
    expect(active).not.toHaveBeenCalled();
    expect(runtime.getPluginFrontendDiagnostics().has("slow")).toBe(false);
    expect(report).not.toHaveBeenCalled();
  } finally {
    unsubscribe();
    vi.doUnmock(jsUrl);
    vi.doUnmock(retryUrl);
  }
});
