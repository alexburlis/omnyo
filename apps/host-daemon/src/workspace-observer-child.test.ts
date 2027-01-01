import { EventEmitter } from "node:events";
import path from "node:path";
import { createDeferredPromise } from "@omnyo/test-helpers";
import parcelWatcher from "@parcel/watcher";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createIsolatedWatchManager } from "./workspace-observer-client.js";
import { forkManagedIpcChild } from "./lib/managed-child-ipc.js";

vi.mock("./lib/managed-child-ipc.js", () => ({
  forkManagedIpcChild: vi.fn(),
  abandonManagedChild: vi.fn(),
}));

vi.mock("@omnyo/process-utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@omnyo/process-utils")>()),
  enableInheritedProcessGroup: vi.fn(),
}));

vi.mock("@parcel/watcher", () => ({ default: { subscribe: vi.fn() } }));

const pathExists = vi.hoisted(() => vi.fn(async (_path: string) => true));

vi.mock("./watcher/path-exists.js", () => ({ pathExists }));

const slow = path.resolve("slow");

const healthy = path.resolve("healthy");

const subscribe = vi.mocked(parcelWatcher.subscribe);

let manager: ReturnType<typeof createIsolatedWatchManager>;

function watch(rootPath: string) {
  const onReady = vi.fn();
  const onChange = vi.fn();
  const onWatchError = vi.fn();

  const stop = manager.hostWatcher.watchPathRoot!({
    rootPath,
    ignoredPaths: [],
    onChange,
    onReady,
    onWatchError,
    onRescanRequired: vi.fn(),
  });

  return { onReady, onChange, onWatchError, stop };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  const inbox = new EventEmitter();

  const child = Object.assign(new EventEmitter(), {
    send: (message: unknown) => inbox.emit("message", message),
  });

  vi.mocked(forkManagedIpcChild).mockReturnValue({
    child: child as unknown as ReturnType<typeof forkManagedIpcChild>["child"],
    entry: "observer.js",
  });
  vi.stubGlobal(
    "process",
    Object.create(process, {
      connected: { value: true },
      on: { value: inbox.on.bind(inbox) },
      send: { value: (message: unknown) => child.emit("message", message) },
    }),
  );
  subscribe
    .mockReset()
    .mockResolvedValue({ unsubscribe: vi.fn(async () => undefined) });
  manager = createIsolatedWatchManager({ logger: { warn: vi.fn() } });
});

afterEach(async () => {
  try {
    await manager.shutdown();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.clearAllMocks();
  }
});

it("cancels a watch before readiness without a later observer timeout", async () => {
  const pending = createDeferredPromise<parcelWatcher.AsyncSubscription>();
  subscribe.mockReturnValueOnce(pending.promise);
  const first = watch(slow);
  const sibling = watch(healthy);
  await import("./workspace-observer-child.js");
  await vi.advanceTimersByTimeAsync(0);
  expect(subscribe.mock.calls[0]?.[0]).toBe(slow);
  await first.stop();
  const unsubscribe = vi.fn(async () => undefined);
  pending.resolve({ unsubscribe });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(unsubscribe).toHaveBeenCalledTimes(1);
  expect(first.onReady).not.toHaveBeenCalled();
  expect(first.onWatchError).not.toHaveBeenCalled();
  expect(sibling.onWatchError).not.toHaveBeenCalled();
  expect(sibling.onReady).toHaveBeenCalledTimes(1);
});

it("keeps live siblings during delayed readiness and reports only the slow watch", async () => {
  const pending = createDeferredPromise<parcelWatcher.AsyncSubscription>();
  subscribe.mockReturnValueOnce(pending.promise);
  const first = watch(slow);
  const sibling = watch(healthy);
  await import("./workspace-observer-child.js");
  await vi.advanceTimersByTimeAsync(0);
  expect(sibling.onReady).toHaveBeenCalledTimes(1);
  const changes = [{ type: "update" as const, path: path.join(healthy, "a") }];
  subscribe.mock.calls[1]![1](null, changes);
  expect(sibling.onChange).toHaveBeenCalledExactlyOnceWith(changes);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(sibling.onWatchError).not.toHaveBeenCalled();
  expect(first.onReady).not.toHaveBeenCalled();
  expect(first.onWatchError).toHaveBeenCalledExactlyOnceWith({
    rootPath: slow,
    message: expect.stringContaining("timed out"),
  });
  pending.resolve({ unsubscribe: vi.fn(async () => undefined) });
  await vi.advanceTimersByTimeAsync(0);
  expect(first.onReady).toHaveBeenCalledTimes(1);
  expect(forkManagedIpcChild).toHaveBeenCalledTimes(1);
});

it("stops a timed-out watch even while its filesystem preflight is blocked", async () => {
  const pending = createDeferredPromise<boolean>();
  pathExists.mockReturnValueOnce(pending.promise);
  const first = watch(slow);
  const sibling = watch(healthy);
  await import("./workspace-observer-child.js");
  await vi.advanceTimersByTimeAsync(10_000);
  expect(first.onWatchError).toHaveBeenCalledOnce();
  expect(sibling.onReady).toHaveBeenCalledOnce();
  const stopped = vi.fn();
  const stopping = Promise.resolve(first.stop()).then(stopped);

  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(stopped).toHaveBeenCalledOnce();
  } finally {
    pending.resolve(true);
    await stopping;
  }

  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(sibling.onWatchError).not.toHaveBeenCalled();
  expect(forkManagedIpcChild).toHaveBeenCalledTimes(1);
});

it.each([
  `inotify_add_watch on '${slow}' failed: Permission denied`,
  `error watching ${slow}: No such file or directory`,
  `error watching ${slow}: Operation not permitted`,
])(
  "isolates a native registration failure and retries the root once available (%s)",
  async (message) => {
    subscribe.mockRejectedValueOnce(new Error(message));
    const first = watch(slow);
    const sibling = watch(healthy);
    await import("./workspace-observer-child.js");
    await vi.advanceTimersByTimeAsync(500);
    expect(sibling.onWatchError).not.toHaveBeenCalled();
    expect(sibling.onReady).toHaveBeenCalledTimes(1);
    expect(first.onWatchError).toHaveBeenCalledExactlyOnceWith({
      rootPath: slow,
      message,
    });
    expect(first.onReady).toHaveBeenCalledTimes(1);
    expect(forkManagedIpcChild).toHaveBeenCalledTimes(1);
  },
);
