import { describe, expect, it, vi } from "vitest";
import {
  createRetryingModuleLoader,
  schedulePluginFrontendReconcile,
} from "./plugin-frontend-lazy";

describe("createRetryingModuleLoader", () => {
  it("refetches after a rejection instead of replaying it", async () => {
    const load = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("chunk fetch failed"))
      .mockResolvedValue("module");

    const loader = createRetryingModuleLoader(load);

    await expect(loader()).rejects.toThrow("chunk fetch failed");
    await expect(loader()).resolves.toBe("module");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("loads once and shares the result across concurrent callers", async () => {
    const load = vi.fn<() => Promise<string>>().mockResolvedValue("module");
    const loader = createRetryingModuleLoader(load);

    const [first, second] = await Promise.all([loader(), loader()]);

    expect(first).toBe("module");
    expect(second).toBe("module");
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("keeps serving the loaded module without refetching", async () => {
    const load = vi.fn<() => Promise<string>>().mockResolvedValue("module");
    const loader = createRetryingModuleLoader(load);

    await loader();
    await loader();

    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe("schedulePluginFrontendReconcile", () => {
  it("stays a no-op before initial boot unless startIfUnrequested is set", () => {
    expect(() => schedulePluginFrontendReconcile()).not.toThrow();
  });
});

it.each([
  { delay: 6_200, superseded: false },
  { delay: 16_200, superseded: false },
  { delay: 31_200, superseded: false },
  { delay: 31_200, superseded: true },
])(
  "resumes a slow runtime import only while current ($delay ms, superseded=$superseded)",
  async ({ delay, superseded }) => {
    vi.resetModules();

    const [{ bootPluginFrontends }, { setPluginFrontendErrors }] =
      await Promise.all([
        import("./plugin-frontend-lazy"),
        import("./plugin-frontend-boot-state"),
      ]);

    const boot = vi.fn();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let release!: () => void;

    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    vi.doMock("./plugin-frontend", async () => {
      await pending;

      return { bootPluginFrontends: boot };
    });
    vi.useFakeTimers();

    try {
      const loading = bootPluginFrontends();
      await vi.advanceTimersByTimeAsync(delay);
      expect(warn).not.toHaveBeenCalled();

      if (superseded) setPluginFrontendErrors(new Map());
      release();
      await loading;
      await vi.dynamicImportSettled();
      expect(boot).toHaveBeenCalledTimes(superseded ? 0 : 1);
    } finally {
      release();
      vi.useRealTimers();
      vi.doUnmock("./plugin-frontend");
      warn.mockRestore();
    }
  },
);
