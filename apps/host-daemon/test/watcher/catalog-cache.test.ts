import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import {
  CatalogCache,
  catalogWatchTouches,
} from "../../src/watcher/catalog-cache.js";
import { CatalogWatchOwner } from "../../src/catalog-watch-owner.js";
import { createHostWatcher } from "../../src/watcher/index.js";
import { catalogWatchSchema } from "../../src/workspace-read-protocol.js";
import { readMarkdownHeader } from "@omnyo/process-utils";
import { createDeferredPromise } from "@omnyo/test-helpers";

async function fixture(
  run: (root: string, cache: CatalogCache<string>) => Promise<void>,
) {
  const root = await fs.realpath(
    await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-command-cache-")),
  );

  const cache = new CatalogCache<string>({ mode: "observation-only" });

  try {
    await run(root, cache);
  } finally {
    await cache.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
}

describe("observed command catalog", () => {
  it("checks sibling metadata while an earlier file is pending", async () => {
    await fixture(async (root, cache) => {
      const firstPath = path.join(root, "a.md");
      const secondPath = path.join(root, "b.md");
      await fs.writeFile(firstPath, "first");
      await fs.writeFile(secondPath, "second");
      const firstStarted = createDeferredPromise<void>();
      const releaseFirst = createDeferredPromise<void>();
      const originalLstat = fs.lstat.bind(fs);
      let held = false;
      let secondStarted = false;

      const lstat = vi
        .spyOn(fs, "lstat")
        .mockImplementation(async (...args) => {
          if (String(args[0]) === firstPath && !held) {
            held = true;
            firstStarted.resolve();
            await releaseFirst.promise;
          }

          if (String(args[0]) === secondPath) secondStarted = true;

          return originalLstat(...args);
        });

      const reading = cache.get("scope", async (observe) => {
        await observe(root, true);

        return "metadata";
      });

      try {
        await firstStarted.promise;
        await setImmediate();
        expect(secondStarted).toBe(true);
      } finally {
        releaseFirst.resolve();
        await reading;
        lstat.mockRestore();
      }

      expect(await reading).toBe("metadata");
    });
  });

  it("shares in-flight scans and invalidates on stamp change or explicit invalidation", async () => {
    await fixture(async (root, cache) => {
      const file = path.join(root, "SKILL.md");
      await fs.writeFile(file, "old");

      const build = vi.fn(
        async (observe: (target: string) => Promise<void>) => {
          await observe(file);

          return fs.readFile(file, "utf8");
        },
      );

      expect(
        await Promise.all([cache.get("a", build), cache.get("a", build)]),
      ).toEqual(["old", "old"]);
      const before = build.mock.calls.length;
      expect(await cache.get("a", build)).toBe("old");
      expect(build).toHaveBeenCalledTimes(before);

      cache.invalidate();
      expect(await cache.get("a", build)).toBe("old");
      expect(build).toHaveBeenCalledTimes(before + 1);

      await fs.writeFile(file, "updated");
      expect(await cache.get("a", build)).toBe("updated");
    });
  });

  it("never publishes a generation invalidated during its scan", async () => {
    await fixture(async (root, cache) => {
      let builds = 0;

      const value = await cache.get("a", async (observe) => {
        await observe(root);
        builds++;

        if (builds === 1) {
          cache.invalidate();

          return "obsolete";
        }

        return "current";
      });

      expect(value).toBe("current");
    });
  });

  it("returns observed roots and ignored directories for missing targets", async () => {
    await fixture(async (root, cache) => {
      const missing = path.join(root, "missing", "SKILL.md");
      const existing = path.join(root, "unrelated");
      await fs.mkdir(existing);

      const observed = await cache.getSnapshot("key", async (observe) => {
        await observe(missing);

        return "metadata";
      });

      expect(observed.watches).toEqual([
        {
          rootPath: root,
          ignoredPaths: ["**/node_modules/**", "**/.git/**"],
          shallow: true,
          targets: [{ path: missing, shallow: false }],
        },
      ]);
    });
  });

  it("refreshes missing-root preflight without churning on unrelated sibling directories", async () => {
    await fixture(async (root, cache) => {
      const parent = path.join(root, "new-parent");
      const missing = path.join(parent, "missing");

      const build = vi.fn(
        async (observe: (target: string) => Promise<void>) => {
          await observe(missing);

          return "missing";
        },
      );

      const first = await cache.getSnapshot("key", build);
      await fs.mkdir(parent);
      const unrelated = path.join(parent, "unrelated");
      await fs.mkdir(unrelated);
      const second = await cache.getSnapshot("key", build);
      expect(build).toHaveBeenCalledTimes(1);
      expect(first.watches[0]?.rootPath).toBe(root);
      expect(second.watches).toEqual([
        {
          rootPath: parent,
          ignoredPaths: ["**/node_modules/**", "**/.git/**"],
          shallow: true,
          targets: [{ path: missing, shallow: false }],
        },
      ]);
      const anotherUnrelated = path.join(parent, "another-unrelated");
      await fs.mkdir(anotherUnrelated);
      const third = await cache.getSnapshot("key", build);
      expect(third.watches).toEqual(second.watches);
      await fs.rmdir(anotherUnrelated);
      await fs.rmdir(unrelated);
      await fs.rmdir(parent);
      expect((await cache.getSnapshot("key", build)).watches).toEqual(
        first.watches,
      );
      expect(build).toHaveBeenCalledTimes(1);
    });
  });

  it("does not let an evicted pending read replace or charge a recreated key", async () => {
    await fixture(async (root, cache) => {
      const scope = { cwd: root, providerId: "test" };
      const started = createDeferredPromise<void>();
      const release = createDeferredPromise<void>();

      const old = cache.getSnapshot(
        "same",
        async (observe) => {
          await observe(root);
          started.resolve();
          await release.promise;
          await observe(path.join(root, "late"));

          return "x".repeat(9 * 1024 * 1024);
        },
        scope,
      );

      try {
        await started.promise;
        await cache.retain([]);

        const replacement = vi.fn(
          async (observe: (target: string) => Promise<void>) => {
            await observe(root);

            return "replacement";
          },
        );

        await cache.getSnapshot("same", replacement, scope);
        release.resolve();
        expect((await old).value).toHaveLength(9 * 1024 * 1024);
        await cache.getSnapshot(
          "other",
          async () => "y".repeat(8 * 1024 * 1024),
          scope,
        );
        expect(
          (await cache.getSnapshot("same", replacement, scope)).value,
        ).toBe("replacement");
        expect(replacement).toHaveBeenCalledTimes(1);
      } finally {
        release.resolve();
        await old;
      }
    });
  });

  it("keeps each concurrent response bound to its key across pruning", async () => {
    await fixture(async (root, cache) => {
      const released = createDeferredPromise<void>();
      const started = createDeferredPromise<void>();
      const file = path.join(root, "first.md");
      await fs.writeFile(file, "first");

      const build = vi.fn(
        async (observe: (target: string) => Promise<void>) => {
          await observe(file);
          started.resolve();
          await released.promise;

          return "first";
        },
      );

      try {
        const first = cache.getSnapshot("first", build);
        const coalesced = cache.getSnapshot("first", build);
        await started.promise;

        const others = await Promise.all(
          Array.from({ length: 34 }, (_, index) =>
            cache.getSnapshot(`key-${index}`, async (observe) => {
              const target = path.join(root, `missing-${index}`);
              await observe(target);

              return target;
            }),
          ),
        );

        released.resolve();
        const snapshot = await first;
        expect(await coalesced).toEqual(snapshot);
        expect(build).toHaveBeenCalledTimes(1);
        expect(snapshot.watches[0]?.targets).toEqual([
          { path: file, shallow: false },
        ]);

        for (let index = 0; index < others.length; index++)
          expect(others[index]?.watches[0]?.targets).toEqual([
            { path: path.join(root, `missing-${index}`), shallow: false },
          ]);
        await cache.getSnapshot("last", async () => "last");
        expect(snapshot.value).toBe("first");
        expect(snapshot.watches[0]?.targets).toEqual([
          { path: file, shallow: false },
        ]);
      } finally {
        released.resolve();
      }
    });
  });

  it("revalidates file stamps and symlink targets without native events", async () => {
    await fixture(async (root, cache) => {
      const physical = path.join(root, "physical");
      const linked = path.join(root, "linked");
      await fs.mkdir(physical);
      await fs.symlink(physical, linked);
      const file = path.join(linked, "SKILL.md");
      await fs.writeFile(file, "old");
      let edited = false;

      const build = async (observe: (target: string) => Promise<void>) => {
        await observe(file);
        const value = await fs.readFile(file, "utf8");

        if (!edited) {
          edited = true;
          await fs.writeFile(file, "changed during scan");
        }

        return value;
      };

      const first = await cache.getSnapshot("key", build);
      expect(first.value).toBe("changed during scan");
      expect(first.watches.flatMap((watch) => watch.targets)).toEqual(
        expect.arrayContaining([
          { path: file, shallow: false },
          { path: path.join(physical, "SKILL.md"), shallow: false },
        ]),
      );
      await fs.writeFile(file, "changed after retirement");
      expect((await cache.getSnapshot("key", build)).value).toBe(
        "changed after retirement",
      );
    });
  });

  it("keeps the cached observation compact when child stamps complete first", async () => {
    await fixture(async (root, cache) => {
      const child = path.join(root, "child");
      const file = path.join(child, "SKILL.md");
      await fs.mkdir(child);
      await fs.writeFile(file, "metadata");
      const rootStampStarted = createDeferredPromise<void>();
      const releaseRoot = createDeferredPromise<void>();
      const originalLstat = fs.lstat.bind(fs);
      let held = false;

      const lstat = vi
        .spyOn(fs, "lstat")
        .mockImplementation(async (...args) => {
          if (String(args[0]) === root && !held) {
            held = true;
            rootStampStarted.resolve();
            await releaseRoot.promise;
          }

          return originalLstat(...args);
        });

      try {
        const first = await cache.getSnapshot("key", async (observe) => {
          const observingRoot = observe(root);
          await rootStampStarted.promise;
          await observe(file);
          releaseRoot.resolve();
          await observingRoot;

          return "metadata";
        });

        const second = await cache.getSnapshot("key", async () => "unexpected");
        expect(first.watches).toHaveLength(1);
        expect(second.watches).toEqual(first.watches);
      } finally {
        releaseRoot.resolve();
        lstat.mockRestore();
      }
    });
  });

  it("preflights a recursive root once while validating every covered target", async () => {
    await fixture(async (root, cache) => {
      const files = await Promise.all(
        Array.from({ length: 4 }, async (_, index) => {
          const file = path.join(root, `skill-${index}.md`);
          await fs.writeFile(file, "metadata");

          return file;
        }),
      );

      const stat = vi.spyOn(fs, "stat");
      const lstat = vi.spyOn(fs, "lstat");

      try {
        await cache.getSnapshot("key", async (observe) => {
          await observe(root);
          await Promise.all(files.map((file) => observe(file)));

          return "metadata";
        });
        stat.mockClear();
        lstat.mockClear();
        await cache.getSnapshot("key", async () => "unexpected");
        expect(stat.mock.calls.map(([target]) => target)).toEqual([root]);
        expect(lstat.mock.calls.map(([target]) => target).sort()).toEqual(
          [root, ...files].sort(),
        );
      } finally {
        stat.mockRestore();
        lstat.mockRestore();
      }
    });
  });
});

it("shares exact recursive, shallow, and ancestor target matching", () => {
  expect(
    catalogWatchTouches({ path: "/skills", shallow: true }, "/skills/a.md"),
  ).toBe(true);
  expect(
    catalogWatchTouches(
      { path: "/skills", shallow: true },
      "/skills/nested/a.md",
    ),
  ).toBe(false);
  expect(
    catalogWatchTouches(
      { path: "/skills", shallow: false },
      "/skills/nested/a.md",
    ),
  ).toBe(true);
  expect(
    catalogWatchTouches({ path: "/skills/review", shallow: false }, "/skills"),
  ).toBe(true);
  expect(
    catalogWatchTouches({ path: "/skills", shallow: false }, "/other"),
  ).toBe(false);
});

it("reads bounded frontmatter without retaining a large skill body", async () => {
  await fixture(async (root) => {
    const file = path.join(root, "SKILL.md");
    const header = "---\nname: review\ndescription: Review café\n---\n";
    await fs.writeFile(file, header + "body".repeat(1024 * 1024));
    expect(await readMarkdownHeader(file)).toBe(header);
  });
});

it.runIf(process.platform === "darwin")(
  "refreshes the catalog when a watched file link changes destinations",
  async () => {
    await fixture(async (root, cache) => {
      const dir = path.join(root, "provider");
      await fs.mkdir(dir);
      const config = path.join(dir, "config.toml");
      const a = path.join(root, "a");
      const b = path.join(root, "b");
      await fs.writeFile(a, "first");
      await fs.writeFile(b, "second");
      await fs.symlink(a, config);
      const changed = vi.fn();

      const owner = new CatalogWatchOwner(
        createHostWatcher(),
        () => cache.invalidate(),
        changed,
      );

      const read = () =>
        owner.read({ cwd: null, providerId: "test" }, async () => {
          const snapshot = await cache.getSnapshot(
            "config",
            async (observe) => {
              await observe(config);

              return fs.readFile(config, "utf8");
            },
          );

          return {
            result: snapshot.value,
            watches: snapshot.watches.map((watch) =>
              catalogWatchSchema.parse(watch),
            ),
          };
        });

      try {
        expect(await read()).toBe("first");
        changed.mockClear();
        await fs.unlink(config);
        await fs.symlink(b, config);
        await expect
          .poll(() => changed.mock.calls.length, { timeout: 3000 })
          .toBeGreaterThan(0);
        expect(await read()).toBe("second");
      } finally {
        await owner.dispose();
      }
    });
  },
);
