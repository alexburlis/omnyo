import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ASSET_ERROR_RECOVERY_SCRIPT,
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  isChunkLoadError,
  loadChunkWithRetry,
  reloadOnceForChunkError,
} from "./chunk-recovery";

function installBrowserWindow({
  href = "https://omnyohq.com/features",
  storageThrows = false,
}: {
  href?: string;
  storageThrows?: boolean;
} = {}) {
  const storage = new Map<string, string>();
  const reload = vi.fn();
  const assign = vi.fn();

  const guard = () => {
    if (storageThrows) throw new Error("SecurityError");
  };

  const fakeWindow = {
    location: { href, reload, assign },
    sessionStorage: {
      getItem: (key: string) => {
        guard();

        return storage.get(key) ?? null;
      },
      setItem: (key: string, value: string) => {
        guard();
        storage.set(key, value);
      },
    },
  };

  vi.stubGlobal("window", fakeWindow);

  return { storage, reload, assign };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("isChunkLoadError", () => {
  it("recognizes browser module and CSS preload failures", () => {
    expect(
      isChunkLoadError(
        new TypeError(
          "Failed to fetch dynamically imported module: https://omnyohq.com/assets/inbox.visual-B9VvrUBJ.js",
        ),
      ),
    ).toBe(true);
    expect(isChunkLoadError(new Error("Importing a module script failed"))).toBe(
      true,
    );
    expect(
      isChunkLoadError(
        new Error("wrap", { cause: new Error("Unable to preload CSS for x") }),
      ),
    ).toBe(true);
    expect(isChunkLoadError("Loading chunk 42 failed")).toBe(true);
    expect(isChunkLoadError(new Error("Unrelated validation error"))).toBe(
      false,
    );
  });
});

it("reads the inline asset recovery settings and reloads at most once", () => {
  const values = new Map<string, string>();
  const on = vi.fn();
  const reload = vi.fn();

  runInNewContext(ASSET_ERROR_RECOVERY_SCRIPT, {
    document: {
      currentScript: {
        dataset: {
          reloadStorageKey: CHUNK_RELOAD_STORAGE_KEY,
          reloadCooldownMs: String(CHUNK_RELOAD_COOLDOWN_MS),
        },
      },
    },
    sessionStorage: {
      getItem: values.get.bind(values),
      setItem: values.set.bind(values),
    },
    window: {
      addEventListener: on,
      location: { href: "https://omnyohq.com/", reload },
    },
  });

  expect(on).toHaveBeenCalledWith("error", expect.any(Function), true);
  const event = { target: { tagName: "SCRIPT", src: "/assets/chunk.js" } };
  const recover = on.mock.calls[0]?.[1];
  recover(event);
  recover(event);

  expect(values.has(CHUNK_RELOAD_STORAGE_KEY)).toBe(true);
  expect(reload).toHaveBeenCalledTimes(1);
});

describe("reloadOnceForChunkError", () => {
  it("reloads once per destination within the cooldown window", () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(100_000);
    const { reload, assign, storage } = installBrowserWindow();

    expect(reloadOnceForChunkError()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(storage.has(CHUNK_RELOAD_STORAGE_KEY)).toBe(true);

    now.mockReturnValue(100_000 + CHUNK_RELOAD_COOLDOWN_MS - 1);
    expect(reloadOnceForChunkError()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);

    expect(reloadOnceForChunkError("/guides/switch-to-omnyo")).toBe(true);
    expect(assign).toHaveBeenCalledWith(
      "https://omnyohq.com/guides/switch-to-omnyo",
    );

    now.mockReturnValue(100_000 + CHUNK_RELOAD_COOLDOWN_MS + 1);
    expect(reloadOnceForChunkError()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("refuses to loop if sessionStorage throws", () => {
    const { reload } = installBrowserWindow({ storageThrows: true });

    expect(reloadOnceForChunkError()).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe("loadChunkWithRetry", () => {
  it("retries once on a transient chunk error and resolves", async () => {
    installBrowserWindow();

    const loader = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(
        new TypeError("Failed to fetch dynamically imported module: /assets/a.js"),
      )
      .mockResolvedValueOnce("loaded");

    await expect(loadChunkWithRetry(loader)).resolves.toBe("loaded");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("rethrows non-chunk errors immediately without retrying", async () => {
    installBrowserWindow();

    const loader = vi
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error("Boom"));

    await expect(loadChunkWithRetry(loader)).rejects.toThrow("Boom");
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("triggers a single reload if retry fails with a chunk error, and throws if cooldown already active", async () => {
    vi.spyOn(Date, "now").mockReturnValue(50_000);
    const { reload } = installBrowserWindow();
    const err = new TypeError("Failed to fetch dynamically imported module");
    const loader = vi.fn<() => Promise<string>>().mockRejectedValue(err);

    const pending = loadChunkWithRetry(loader);

    const race = await Promise.race([
      pending.then(
        () => "resolved",
        () => "rejected",
      ),
      new Promise<string>((resolve) => setTimeout(() => resolve("pending"), 250)),
    ]);

    expect(race).toBe("pending");
    expect(loader).toHaveBeenCalledTimes(2);
    expect(reload).toHaveBeenCalledTimes(1);

    await expect(loadChunkWithRetry(loader)).rejects.toThrow(err);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
