import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import parcelWatcher from "@parcel/watcher";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RootSubscription,
  prepareFSEventsSubscribeOptions,
} from "../../src/watcher/root-subscription.js";
import type { ParcelWatcherSubscribeOptions } from "../../src/watcher/parcel-watcher-backend.js";
import { acquireSharedRootSubscription } from "../../src/watcher/shared-root-subscription.js";

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);

  return fs.realpath(dir);
}

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await Promise.all(
    tempDirs
      .splice(0)
      .map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("prepareFSEventsSubscribeOptions", () => {
  it("leaves up to 8 literal paths untouched on darwin", () => {
    const opts: ParcelWatcherSubscribeOptions = {
      ignore: [
        ".git",
        "**/node_modules/**",
        /cache/,
        "dir-a",
        "dir-b",
        "dir-c",
        "dir-d",
        "dir-e",
        "dir-f",
        "dir-g",
      ],
    };

    expect(prepareFSEventsSubscribeOptions("/repo", opts, "darwin")).toBe(opts);
  });

  it("leaves more than 8 literal paths untouched on linux", () => {
    const opts: ParcelWatcherSubscribeOptions = {
      ignore: Array.from({ length: 12 }, (_, index) => `dir-${index}`),
    };

    expect(prepareFSEventsSubscribeOptions("/repo", opts, "linux")).toBe(opts);
  });

  it("caps literal exclusions at 8 on darwin, prioritizes heavy dirs, and converts overflow to globs", () => {
    const pattern = /cache/;

    const opts: ParcelWatcherSubscribeOptions = {
      ignore: [
        "**/custom/**",
        pattern,
        "alpha",
        "beta",
        "gamma",
        "delta",
        "epsilon",
        ".git",
        "node_modules",
        ".next",
        ".build",
        "DerivedData",
        ".turbo",
        "dist",
        "target",
        "omega/sub",
      ],
    };

    const prepared = prepareFSEventsSubscribeOptions("/repo", opts, "darwin");
    expect(prepared?.ignore).toContain(pattern);

    const ignore =
      prepared?.ignore?.filter((entry) => typeof entry === "string") ?? [];

    const literals = ignore.filter((entry) => !/[*?[\]{}]/u.test(entry));
    const globs = ignore.filter((entry) => /[*?[\]{}]/u.test(entry));

    expect(literals).toHaveLength(8);
    expect(literals).toEqual(
      expect.arrayContaining([
        ".git",
        "node_modules",
        "DerivedData",
        ".next",
        ".build",
        ".turbo",
        "target",
        "dist",
      ]),
    );
    expect(globs).toEqual(
      expect.arrayContaining([
        "**/custom/**",
        "{alpha,alpha/**}",
        "{beta,beta/**}",
        "{omega/sub,omega/sub/**}",
      ]),
    );
  });
});

describe("RootSubscription shallow watches and backoff stability", () => {
  it("uses kqueue with */* and existing child dirs on darwin", async () => {
    const root = await makeTempDir("omnyo-shallow-opts-");
    const childA = path.join(root, "alpha");
    const childB = path.join(root, "beta");
    await fs.mkdir(childA);
    await fs.mkdir(childB);
    const seen: (ParcelWatcherSubscribeOptions | undefined)[] = [];

    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (_dir, _cb, opts) => {
        seen.push(opts);

        return { unsubscribe: async () => undefined };
      },
    );

    const sub = new RootSubscription({
      rootPath: root,
      subscribeOptions: { ignore: ["**/node_modules/**"] },
      shallow: true,
      platform: "darwin",
      retryDelayMs: 50,
      maxRetryDelayMs: 500,
      onEvents: () => undefined,
      onDroppedEvents: () => undefined,
      onWatchError: () => undefined,
    });

    try {
      sub.start();
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]).toEqual({
        backend: "kqueue",
        ignore: ["**/node_modules/**", "*/*", childA, childB],
      });
    } finally {
      await sub.dispose();
    }
  });

  it("omits kqueue backend on linux for shallow watches", async () => {
    const root = await makeTempDir("omnyo-shallow-linux-");
    const child = path.join(root, "alpha");
    await fs.mkdir(child);
    const seen: (ParcelWatcherSubscribeOptions | undefined)[] = [];

    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (_dir, _cb, opts) => {
        seen.push(opts);

        return { unsubscribe: async () => undefined };
      },
    );

    const sub = new RootSubscription({
      rootPath: root,
      subscribeOptions: { ignore: ["**/node_modules/**"] },
      shallow: true,
      platform: "linux",
      retryDelayMs: 50,
      maxRetryDelayMs: 500,
      onEvents: () => undefined,
      onDroppedEvents: () => undefined,
      onWatchError: () => undefined,
    });

    try {
      sub.start();
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      expect(seen[0]).toEqual({
        ignore: ["**/node_modules/**", "*/*", child],
      });
    } finally {
      await sub.dispose();
    }
  });

  it("does not reset retry backoff immediately when a subscription fails right after subscribing", async () => {
    const root = await makeTempDir("omnyo-backoff-stability-");
    const attemptTimes: number[] = [];

    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (_dir, cb) => {
        attemptTimes.push(Date.now());
        queueMicrotask(() => {
          cb(new Error(`Watched path does not exist yet: ${root}`), []);
        });

        return { unsubscribe: async () => undefined };
      },
    );

    const sub = new RootSubscription({
      rootPath: root,
      retryDelayMs: 80,
      maxRetryDelayMs: 1_000,
      retryResetStabilityMs: 10_000,
      onEvents: () => undefined,
      onDroppedEvents: () => undefined,
      onWatchError: () => undefined,
    });

    try {
      sub.start();
      await vi.waitFor(() => expect(attemptTimes).toHaveLength(3), {
        timeout: 2_000,
        interval: 20,
      });

      const firstGap = attemptTimes[1]! - attemptTimes[0]!;
      const secondGap = attemptTimes[2]! - attemptTimes[1]!;

      expect(firstGap).toBeGreaterThanOrEqual(70);
      expect(secondGap).toBeGreaterThanOrEqual(firstGap + 60);
    } finally {
      await sub.dispose();
    }
  });

  it("distinguishes regular expressions from other patterns in shared subscriptions", async () => {
    const root = await makeTempDir("omnyo-shared-patterns-");

    const subscribe = vi
      .spyOn(parcelWatcher, "subscribe")
      .mockImplementation(async () => ({ unsubscribe: async () => undefined }));

    const onReady = vi.fn();

    const subscriptions = [/cache/, /cache/, /dist/, "/cache/"].map((entry) =>
      acquireSharedRootSubscription({
        rootPath: root,
        subscribeOptions: { ignore: [entry] },
        retryDelayMs: 50,
        maxRetryDelayMs: 500,
        onEvents: () => undefined,
        onReady,
        onDroppedEvents: () => undefined,
        onWatchError: () => undefined,
      }),
    );

    try {
      await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(4));
      expect(subscribe).toHaveBeenCalledTimes(3);
    } finally {
      await Promise.all(subscriptions.map((sub) => sub.dispose()));
    }
  });

  it("reports a lost watch to new listeners until the shared root recovers", async () => {
    const root = await makeTempDir("omnyo-recover-root-");

    const subscribe = vi.spyOn(parcelWatcher, "subscribe").mockResolvedValue({
      unsubscribe: async () => undefined,
    });

    const onReady = vi.fn();
    const onWatchError = vi.fn();

    const args = {
      rootPath: root,
      retryDelayMs: 200,
      maxRetryDelayMs: 200,
      onEvents: () => undefined,
      onReady,
      onWatchError,
      onDroppedEvents: () => undefined,
    };

    const first = acquireSharedRootSubscription(args);
    let second: typeof first | undefined;

    try {
      await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(1));
      subscribe.mock.calls[0]![1](new Error("ENOENT: root moved"), []);
      second = acquireSharedRootSubscription(args);
      await Promise.resolve();
      expect(onWatchError).toHaveBeenCalledTimes(2);
      expect(onReady).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(onReady).toHaveBeenCalledTimes(3));
      expect(subscribe).toHaveBeenCalledTimes(2);
    } finally {
      await first.dispose();
      await second?.dispose();
    }
  });

  it("shares one underlying subscription across identical consumers until the last disposes", async () => {
    const root = await makeTempDir("omnyo-shared-sub-");
    const unsubscribe = vi.fn(async () => undefined);
    let subscribeCalls = 0;

    let emit:
      | ((err: Error | null, events: parcelWatcher.Event[]) => void)
      | undefined;

    vi.spyOn(parcelWatcher, "subscribe").mockImplementation(
      async (_dir, cb) => {
        subscribeCalls += 1;
        emit = cb;

        return { unsubscribe };
      },
    );

    const firstEvents: string[] = [];
    const secondEvents: string[] = [];
    const firstReady = vi.fn();
    const secondReady = vi.fn();

    const first = acquireSharedRootSubscription({
      rootPath: root,
      subscribeOptions: { ignore: ["b", "a"] },
      retryDelayMs: 50,
      maxRetryDelayMs: 500,
      onEvents: (events) => firstEvents.push(...events.map((e) => e.path)),
      onReady: firstReady,
      onDroppedEvents: () => undefined,
      onWatchError: () => undefined,
    });

    const second = acquireSharedRootSubscription({
      rootPath: root,
      subscribeOptions: { ignore: ["a", "b"] },
      retryDelayMs: 50,
      maxRetryDelayMs: 500,
      onEvents: (events) => secondEvents.push(...events.map((e) => e.path)),
      onReady: secondReady,
      onDroppedEvents: () => undefined,
      onWatchError: () => undefined,
    });

    try {
      await vi.waitFor(() => expect(firstReady).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(secondReady).toHaveBeenCalledTimes(1));
      expect(subscribeCalls).toBe(1);

      await first.dispose();
      expect(unsubscribe).not.toHaveBeenCalled();

      emit?.(null, [{ path: path.join(root, "file.txt"), type: "update" }]);
      await vi.waitFor(() => expect(secondEvents).toHaveLength(1));
      expect(firstEvents).toHaveLength(0);
    } finally {
      await second.dispose();
    }

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe.skipIf(process.platform !== "darwin")(
  "kqueue shallow integration on darwin",
  () => {
    it("does not lose direct updates because a sibling link is dangling", async () => {
      const root = await makeTempDir("omnyo-shallow-dangling-");
      await fs.symlink("missing", path.join(root, "broken"));
      const target = path.join(root, "config.toml");
      await fs.writeFile(target, "before");
      const onReady = vi.fn();
      const onWatchError = vi.fn();
      const onEvents = vi.fn();

      const sub = new RootSubscription({
        rootPath: root,
        shallow: true,
        retryDelayMs: 250,
        maxRetryDelayMs: 500,
        onEvents,
        onReady,
        onDroppedEvents: () => undefined,
        onWatchError,
      });

      try {
        sub.start();
        await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());
        await fs.writeFile(target, "after");
        await vi.waitFor(() =>
          expect(onEvents).toHaveBeenCalledWith(
            expect.arrayContaining([expect.objectContaining({ path: target })]),
          ),
        );
        expect(onWatchError).not.toHaveBeenCalled();
      } finally {
        await sub.dispose();
      }
    });

    it("reports direct file updates and new child dirs while ignoring nested writes", async () => {
      const root = await makeTempDir("omnyo-kqueue-shallow-");
      const existingDir = path.join(root, "existing-dir");
      const directFile = path.join(root, "direct.md");
      await fs.mkdir(existingDir);
      await fs.writeFile(directFile, "v1");

      const seen: string[] = [];
      const errors: string[] = [];
      let ready!: () => void;

      const readyPromise = new Promise<void>((resolve) => {
        ready = resolve;
      });

      const sub = new RootSubscription({
        rootPath: root,
        shallow: true,
        retryDelayMs: 50,
        maxRetryDelayMs: 500,
        onEvents: (events) => {
          for (const event of events) {
            seen.push(path.resolve(root, event.path));
          }
        },
        onReady: () => ready(),
        onDroppedEvents: () => undefined,
        onWatchError: (message) => errors.push(message),
      });

      try {
        sub.start();
        await readyPromise;

        const createdDir = path.join(root, "new-dir");
        await fs.writeFile(directFile, "v2");
        await fs.mkdir(createdDir);
        await fs.writeFile(path.join(existingDir, "nested.txt"), "ignored");
        await fs.writeFile(path.join(createdDir, "nested-new.txt"), "ignored");

        await vi.waitFor(
          () => {
            expect(seen).toContain(directFile);
            expect(seen).toContain(createdDir);
          },
          { timeout: 5_000, interval: 50 },
        );

        await new Promise((resolve) => setTimeout(resolve, 250));
        expect(errors).toEqual([]);
        expect(seen).not.toContain(path.join(existingDir, "nested.txt"));
        expect(seen).not.toContain(path.join(createdDir, "nested-new.txt"));
      } finally {
        await sub.dispose();
      }
    });
  },
);
