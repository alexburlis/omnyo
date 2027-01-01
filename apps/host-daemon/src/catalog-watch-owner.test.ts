import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHostWatcher, type WatchPathRootArgs } from "./watcher/index.js";
import { expect, it, vi } from "vitest";
import { CatalogWatchOwner } from "./catalog-watch-owner.js";

function fixture() {
  const opened = new Map<string, WatchPathRootArgs>();
  const closed = vi.fn();
  const notify = vi.fn();
  const invalidate = vi.fn();

  const owner = new CatalogWatchOwner(
    {
      ...createHostWatcher(),
      watchPathRoot(args) {
        opened.set(args.rootPath, args);

        return () => {
          closed(args.rootPath);
        };
      },
    },
    invalidate,
    notify,
  );

  return { owner, opened, closed, invalidate, notify };
}

function watches(rootPath: string) {
  return [
    {
      rootPath,
      ignoredPaths: [],
      targets: [{ path: rootPath, shallow: false }],
    },
  ];
}

it("reads the first published value after a shared watch becomes ready", async () => {
  const base = await mkdtemp(
    path.join(os.tmpdir(), "omnyo-catalog-registration-"),
  );

  const file = path.join(base, "skill.md");
  const { owner, opened, closed } = fixture();

  try {
    await writeFile(file, "before");

    const scan = async () => ({
      result: await readFile(file, "utf8"),
      watches: watches(base),
    });

    const a = owner.read({ cwd: "/a", providerId: "test" }, scan);
    const b = owner.read({ cwd: "/b", providerId: "test" }, scan);
    await vi.waitFor(() => expect(opened.has(base)).toBe(true));
    await writeFile(file, "edited during registration");
    opened.get(base)?.onReady();
    expect(await Promise.all([a, b])).toEqual([
      "edited during registration",
      "edited during registration",
    ]);
    expect(closed).not.toHaveBeenCalled();
  } finally {
    await owner.dispose();
    await rm(base, { recursive: true });
  }

  expect(closed.mock.calls).toEqual([[base]]);
});

it("preserves the prior interest on failed replacement and releases the last consumer", async () => {
  const { owner, opened, closed, notify } = fixture();

  const read = (cwd: string, root: string) =>
    owner.read({ cwd, providerId: "test" }, async () => ({
      result: root,
      watches: watches(root),
    }));

  try {
    const initial = Promise.all([read("/a", "/shared"), read("/b", "/shared")]);
    await vi.waitFor(() => expect(opened.has("/shared")).toBe(true));
    opened.get("/shared")?.onReady();
    await initial;
    const failed = read("/a", "/broken");
    const rejected = expect(failed).rejects.toThrow("registration failed");
    await vi.waitFor(() => expect(opened.has("/broken")).toBe(true));
    opened
      .get("/broken")
      ?.onWatchError({ rootPath: "/broken", message: "registration failed" });
    await rejected;
    const replacement = read("/a", "/new");
    await vi.waitFor(() => expect(opened.has("/new")).toBe(true));
    opened.get("/new")?.onReady();
    await replacement;
    expect(closed.mock.calls).toEqual([["/broken"]]);
    await vi.waitFor(() => expect(notify).toHaveBeenCalled());
    notify.mockClear();
    opened.get("/shared")?.onRescanRequired();
    await vi.waitFor(() =>
      expect(notify).toHaveBeenCalledWith([{ cwd: "/b", providerId: "test" }]),
    );
    opened
      .get("/shared")
      ?.onWatchError({ rootPath: "/shared", message: "observer disconnected" });
    await expect(read("/b", "/shared")).rejects.toThrow(
      "observer disconnected",
    );
    opened.get("/shared")?.onReady();
    await expect(read("/b", "/shared")).resolves.toBe("/shared");
    await read("/b", "/new");
    expect(closed.mock.calls).toEqual([["/broken"], ["/shared"]]);
  } finally {
    await owner.dispose();
  }

  expect(closed.mock.calls).toEqual([["/broken"], ["/shared"], ["/new"]]);
});

it("stops only the last scope's subscription and fences a read retired during registration", async () => {
  const { owner, opened, closed } = fixture();
  const a = { cwd: "/a", providerId: "test" };
  const b = { cwd: "/b", providerId: "test" };

  const discover = async () => ({
    result: "shared",
    watches: watches("/shared"),
  });

  try {
    const ready = Promise.all([
      owner.read(a, discover),
      owner.read(b, discover),
    ]);

    await vi.waitFor(() => expect(opened.has("/shared")).toBe(true));
    opened.get("/shared")?.onReady();
    await ready;
    await owner.retain([a]);
    expect(closed).not.toHaveBeenCalled();

    const changing = owner.read(a, async () => ({
      result: "next",
      watches: watches("/next"),
    }));

    const rejected = expect(changing).rejects.toThrow("released");
    await vi.waitFor(() => expect(opened.has("/next")).toBe(true));
    await owner.retain([]);
    await rejected;
    expect(closed.mock.calls).toEqual([["/shared"], ["/next"]]);
  } finally {
    await owner.dispose();
  }
});

it("does not emit dirty notifications when onWatchError fires before onReady and clears dirty on release", async () => {
  const { owner, opened, notify } = fixture();
  const scope = { cwd: "/pre-ready", providerId: "test" };

  try {
    const read = owner.read(scope, async () => ({
      result: "ok",
      watches: watches("/pre-ready"),
    }));

    const rejected = expect(read).rejects.toThrow("initial watch failure");
    await vi.waitFor(() => expect(opened.has("/pre-ready")).toBe(true));
    opened.get("/pre-ready")?.onWatchError({
      rootPath: "/pre-ready",
      message: "initial watch failure",
    });
    await rejected;
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(notify).not.toHaveBeenCalled();

    const readyRead = owner.read(scope, async () => ({
      result: "ok",
      watches: watches("/pre-ready-2"),
    }));

    await vi.waitFor(() => expect(opened.has("/pre-ready-2")).toBe(true));
    opened.get("/pre-ready-2")?.onReady();
    await readyRead;
    opened.get("/pre-ready-2")?.onRescanRequired();
    await owner.retain([]);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(notify).not.toHaveBeenCalled();
  } finally {
    await owner.dispose();
  }
});

it.each([
  "Watched path does not exist yet: /work/.agents",
  "error watching /work/.codex: No such file or directory",
  "inotify_add_watch on '/work/.codex' failed: No such file or directory",
])(
  "re-resolves an optional root after a registration race (%s)",
  async (message) => {
    const { owner, opened, closed, invalidate } = fixture();

    const scan = vi
      .fn()
      .mockResolvedValueOnce({
        result: "old",
        watches: watches("/work/.agents"),
      })
      .mockResolvedValue({ result: "fresh", watches: watches("/work") });

    try {
      const work = owner.read({ cwd: "/work", providerId: "test" }, scan);
      void work.catch(() => undefined);
      await vi.waitFor(() => expect(opened.has("/work/.agents")).toBe(true));
      opened
        .get("/work/.agents")!
        .onWatchError({ rootPath: "/work/.agents", message });
      await vi.waitFor(() => expect(opened.has("/work")).toBe(true));
      opened.get("/work")!.onReady();
      await expect(work).resolves.toBe("fresh");
      expect(invalidate).toHaveBeenCalled();
      expect(closed).toHaveBeenCalledWith("/work/.agents");
    } finally {
      await owner.dispose();
    }
  },
);

it("preserves shallow flag and separates shallow from recursive subscriptions on the same root", async () => {
  const { owner, opened } = fixture();

  const openedCalls: WatchPathRootArgs[] = [];

  const separateOwner = new CatalogWatchOwner(
    {
      ...createHostWatcher(),
      watchPathRoot(args) {
        openedCalls.push(args);

        return () => undefined;
      },
    },
    vi.fn(),
    vi.fn(),
  );

  try {
    const shallowRead = separateOwner.read(
      { cwd: "/a", providerId: "test" },
      async () => ({
        result: "shallow",
        watches: [
          {
            rootPath: "/shared",
            ignoredPaths: [],
            shallow: true,
            targets: [{ path: "/shared/missing", shallow: false }],
          },
        ],
      }),
    );

    await vi.waitFor(() => expect(openedCalls).toHaveLength(1));
    expect(openedCalls[0]?.shallow).toBe(true);
    openedCalls[0]?.onReady();
    await expect(shallowRead).resolves.toBe("shallow");

    const recursiveRead = separateOwner.read(
      { cwd: "/b", providerId: "test" },
      async () => ({
        result: "recursive",
        watches: watches("/shared"),
      }),
    );

    await vi.waitFor(() => expect(openedCalls).toHaveLength(2));
    expect(openedCalls[1]?.shallow).toBeUndefined();
    openedCalls[1]?.onReady();
    await expect(recursiveRead).resolves.toBe("recursive");
    expect(opened.size).toBe(0);
  } finally {
    await separateOwner.dispose();
    await owner.dispose();
  }
});
