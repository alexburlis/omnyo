import { EventEmitter } from "node:events";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIsolatedWatchManager } from "./workspace-observer-client.js";
import type { WorkspaceObserverResponse } from "./workspace-observer-protocol.js";

type SentCommand = { kind: string; id: number } & Record<string, unknown>;

class FakeObserverChild extends EventEmitter {
  connected = true;
  static watchFailure: string | undefined;
  readonly sent: SentCommand[] = [];

  constructor(readonly pid: number) {
    super();
  }

  send(command: SentCommand, callback?: (error: Error | null) => void) {
    this.sent.push(command);
    callback?.(null);

    if (
      FakeObserverChild.watchFailure &&
      command.kind === "watch" &&
      (command.watch as { rootPath: string }).rootPath === "/work/.agents"
    ) {
      const message = FakeObserverChild.watchFailure;
      queueMicrotask(() =>
        this.reply({
          kind: "failure",
          id: command.id,
          message,
        }),
      );

      return true;
    }

    queueMicrotask(() =>
      this.reply({
        kind: "result",
        id: command.id,
        workspaceWatches: 0,
        threadStorageTargets: 0,
      }),
    );

    return true;
  }

  reply(message: WorkspaceObserverResponse) {
    this.emit("message", message);
  }

  kill() {
    this.connected = false;

    return true;
  }

  disconnect() {
    this.connected = false;
  }

  unref() {}
}

const { children } = vi.hoisted(() => ({
  children: [] as FakeObserverChild[],
}));

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();

  return {
    ...original,
    fork: () => {
      const child = new FakeObserverChild(1000 + children.length);
      children.push(child);
      queueMicrotask(() => child.reply({ kind: "ready" }));

      return child;
    },
  };
});

const managers: { shutdown: () => Promise<void> }[] = [];

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.shutdown()));
  children.length = 0;
  FakeObserverChild.watchFailure = undefined;
});

describe("createIsolatedWatchManager thread-storage watches", () => {
  it("sends each thread's storage path and routes changes by watch id", async () => {
    const manager = createIsolatedWatchManager({
      logger: { warn: () => undefined },
      threadStorageRootPath: "/storage",
    });

    managers.push(manager);
    const onFirstChange = vi.fn();
    const onSecondChange = vi.fn();

    manager.hostWatcher.watchThreadStorage({
      threadStoragePath: "/storage/thr_first",
      onChange: onFirstChange,
      onWatchError: () => undefined,
    });
    manager.hostWatcher.watchThreadStorage({
      threadStoragePath: "/storage/thr_second",
      onChange: onSecondChange,
      onWatchError: () => undefined,
    });

    await vi.waitFor(() =>
      expect(
        children[0]?.sent.filter((command) => command.kind === "watch"),
      ).toHaveLength(2),
    );

    const child = children[0];

    if (child === undefined) throw new Error("Observer child did not start");
    const watches = child.sent.filter((command) => command.kind === "watch");

    expect(watches.map((command) => command.watch)).toEqual([
      { kind: "thread-storage", rootPath: "/storage/thr_first" },
      { kind: "thread-storage", rootPath: "/storage/thr_second" },
    ]);

    const secondWatchId = watches[1]?.watchId;

    if (typeof secondWatchId !== "number")
      throw new Error("Watch command has no watch id");
    child.reply({ kind: "watch-storage-change", watchId: secondWatchId });

    expect(onSecondChange).toHaveBeenCalledTimes(1);
    expect(onFirstChange).not.toHaveBeenCalled();
  });

  it("silently recycles an oversized observer child and restores watches without emitting errors", async () => {
    const rssByPid = new Map<number, number>([
      [1000, 64 * 1024 * 1024],
      [1001, 48 * 1024 * 1024],
    ]);

    const info = vi.fn();
    const warn = vi.fn();
    const onWatchError = vi.fn();
    const onStatusError = vi.fn();

    const manager = createIsolatedWatchManager({
      logger: { info, warn },
      threadStorageRootPath: "/storage",
      onWorkspaceStatusWatchError: onStatusError,
      readProcessMemory: async (pids) => {
        const result = new Map<number, number>();

        for (const pid of pids) {
          const rss = rssByPid.get(pid);

          if (rss !== undefined) result.set(pid, rss);
        }

        return result;
      },
    });

    managers.push(manager);

    manager.hostWatcher.watchThreadStorage({
      threadStoragePath: "/storage/thr_first",
      onChange: () => undefined,
      onWatchError,
    });

    await vi.waitFor(() =>
      expect(
        children[0]?.sent.filter((command) => command.kind === "watch"),
      ).toHaveLength(1),
    );

    expect(await manager.recycleIfOversized(128 * 1024 * 1024)).toBe(false);
    expect(children).toHaveLength(1);

    rssByPid.set(1000, 140 * 1024 * 1024);
    expect(await manager.recycleIfOversized(128 * 1024 * 1024)).toBe(true);
    expect(children).toHaveLength(2);
    expect(
      children[1]?.sent.filter((command) => command.kind === "watch"),
    ).toHaveLength(1);
    expect(onWatchError).not.toHaveBeenCalled();
    expect(onStatusError).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
  });
});

it.each([
  "Watched path does not exist yet: /work/.agents",
  "Operation not permitted",
])(
  "keeps a healthy sibling when registration is rejected during startup (%s)",
  async (message) => {
    FakeObserverChild.watchFailure = message;
    const manager = createIsolatedWatchManager({ logger: { warn: vi.fn() } });
    managers.push(manager);

    const first = vi.fn(),
      second = vi.fn();

    for (const [rootPath, onWatchError] of [
      ["/work/.agents", first],
      ["/other", second],
    ] as const) {
      manager.hostWatcher.watchPathRoot!({
        rootPath,
        ignoredPaths: [],
        onReady: vi.fn(),
        onChange: vi.fn(),
        onWatchError,
        onRescanRequired: vi.fn(),
      });
    }

    await vi.waitFor(() =>
      expect(first).toHaveBeenCalledExactlyOnceWith({
        rootPath: "/work/.agents",
        message,
      }),
    );
    expect(second).not.toHaveBeenCalled();
    expect(children[0]?.sent.filter((x) => x.kind === "watch")).toHaveLength(2);
  },
);

it.each(["shallow", "exact"] as const)(
  "forwards %s path watches over observer IPC",
  async (mode) => {
    const manager = createIsolatedWatchManager({ logger: { warn: vi.fn() } });
    managers.push(manager);

    manager.hostWatcher.watchPathRoot!({
      rootPath: "/shallow-root",
      ignoredPaths: ["**/node_modules/**"],
      mode,
      onReady: vi.fn(),
      onChange: vi.fn(),
      onWatchError: vi.fn(),
      onRescanRequired: vi.fn(),
    });

    await vi.waitFor(() =>
      expect(
        children[0]?.sent.filter((command) => command.kind === "watch"),
      ).toHaveLength(1),
    );

    expect(
      children[0]?.sent.find((command) => command.kind === "watch")?.watch,
    ).toEqual({
      kind: "path",
      rootPath: "/shallow-root",
      ignoredPaths: ["**/node_modules/**"],
      mode,
    });
  },
);
