import { describe, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { MANAGED_HOLDING_MS } from "./managed-contract.js";
import {
  createManagedHost,
  DEFAULT_ALLOCATION_MAX_SCAN_MS,
  DEFAULT_ALLOCATION_STALL_MS,
  DEFAULT_MAX_ENTRIES,
  summarizeEntries,
} from "./managed-host.js";
import {
  managedExact,
  managedFixture,
  TEST_OWNER,
  TEST_HOST,
  TEST_STORAGE,
  TEST_CLOSEOUT,
} from "./managed-test-fixture.js";

describe("managed allocation conservation", () => {
  it("previews legacy revocations without creating, migrating or pruning records", async () => {
    const f = await managedFixture();

    try {
      expect(await f.host.managedList("recovery-preview")).toEqual([]);
      await expect(fs.stat(f.options.dataDir)).rejects.toMatchObject({
        code: "ENOENT",
      });
      const item = await f.allocate();

      const manifestPath = path.join(
        f.options.dataDir,
        "managed-cleanup",
        "allocations",
        item.id + ".json",
      );

      const before = JSON.stringify({
        ...JSON.parse(await fs.readFile(manifestPath, "utf8")),
        phase: { kind: "kept", capture: null },
        reason: "The owner resumed; its prior cleanup grant is revoked.",
      });

      await fs.writeFile(manifestPath, before);
      expect(await f.host.managedList("recovery-preview")).toMatchObject([
        { id: item.id, phase: "kept", grant: null },
      ]);
      await fs.rename(item.path, item.path + "-moved");
      expect(await f.host.managedList("recovery-preview")).toMatchObject([
        { id: item.id, hold: { code: "path-missing" } },
      ]);
      expect(await fs.readFile(manifestPath, "utf8")).toBe(before);
    } finally {
      await f.cleanup();
    }
  });

  it("looks up one allocation without reading unrelated broken records or refreshing snapshots", async () => {
    const fixture = await managedFixture();

    try {
      const item = await fixture.allocate();
      const brokenId = "88c98341-9005-455f-b4f3-7819571354f6";
      await fs.writeFile(
        path.join(
          fixture.options.dataDir,
          "managed-cleanup",
          "allocations",
          brokenId + ".json",
        ),
        "{",
      );
      expect(await fixture.host.managedList()).toEqual([item]);
      expect(fixture.host.managedListErrors()).toMatchObject([
        { id: brokenId },
      ]);
      expect(await fixture.host.managedList({ id: item.id })).toEqual([item]);
      expect(
        await fixture.host.managedList({
          id: "e968d561-2277-4a75-96bf-48c0f855f751",
        }),
      ).toEqual([]);
      await expect(
        fixture.host.managedList({ id: brokenId }),
      ).rejects.toThrow();
      await expect(
        fixture.host.managedList({ id: "../installation" }),
      ).rejects.toThrow();
    } finally {
      await fixture.cleanup();
    }
  });

  it("refuses real filesystem overcommit before reserving an allocation", async () => {
    const fixture = await managedFixture();

    try {
      await expect(
        fixture.host.managedAllocate({
          hostId: TEST_HOST,
          ownerThreadId: TEST_OWNER,
          projectId: null,
          requestKey: "too-large",
          purpose: "Admission fixture",
          disposition: "keep-until-released",
          storage: {
            ...TEST_STORAGE,
            budgetBytes: Number.MAX_SAFE_INTEGER,
            minimumFreeBytes: 0,
          },
        }),
      ).rejects.toThrow("No allocation was created");
      expect(await fixture.host.managedList()).toEqual([]);
      await expect(
        fs.stat(
          path.join(fixture.options.dataDir, "managed-cleanup", "requests"),
        ),
      ).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await fixture.cleanup();
    }
  });

  it("collects multiple bounded manifest pages without publishing partial inventory", async () => {
    const fixture = await managedFixture();

    try {
      const first = await fixture.allocate();

      const directory = path.join(
        fixture.options.dataDir,
        "managed-cleanup",
        "allocations",
      );

      const manifest = JSON.parse(
        await fs.readFile(path.join(directory, `${first.id}.json`), "utf8"),
      );

      const ids = Array.from({ length: 64 }, () => randomUUID());
      await Promise.all(
        ids.map((id) =>
          fs.writeFile(
            path.join(directory, `${id}.json`),
            JSON.stringify({ ...manifest, id }),
          ),
        ),
      );

      const probes = vi.spyOn(fs, "lstat");

      const clock = vi
        .spyOn(Date, "now")
        .mockImplementation(() => probes.mock.calls.length * 50);

      try {
        const items = await fixture.host.managedList();
        expect(items.map((entry) => entry.id).sort()).toEqual(
          [first.id, ...ids].sort(),
        );
        expect(clock()).toBeGreaterThan(2000);
        probes.mockClear();
        clock.mockImplementation(() => probes.mock.calls.length * 100);

        const warmReads = vi.spyOn(fs, "readFile");

        try {
          expect(await fixture.host.managedList()).toHaveLength(65);

          expect(
            warmReads.mock.calls.filter(([file]) =>
              String(file).startsWith(directory + path.sep),
            ),
          ).toHaveLength(0);
        } finally {
          warmReads.mockRestore();
        }

        probes.mockClear();
        clock.mockImplementation(() =>
          probes.mock.calls.length >= 4 ? 2350 : 0,
        );
        expect(await fixture.host.managedList()).toHaveLength(65);
        probes.mockClear();
        clock.mockImplementation(() => probes.mock.calls.length * 250);
        await expect(fixture.host.managedList()).rejects.toThrow(
          "metadata bound",
        );
        probes.mockClear();
        clock.mockImplementation(() => probes.mock.calls.length * 600);
        await expect(fixture.host.managedList()).rejects.toThrow(
          "metadata bound",
        );
      } finally {
        clock.mockRestore();
        probes.mockRestore();
      }

      await fs.writeFile(
        path.join(directory, `${first.id}.json`),
        JSON.stringify({ ...manifest, id: ids[0] }),
      );
      await expect(fixture.host.managedList({ id: first.id })).rejects.toThrow(
        "manifest identity changed",
      );
      expect(await fixture.host.managedList()).toHaveLength(64);
      expect(fixture.host.managedListErrors()).toMatchObject([
        { id: first.id, message: expect.stringContaining("identity changed") },
      ]);
      await fs.writeFile(path.join(directory, `${first.id}.json`), "{");
      expect(await fixture.host.managedList()).toHaveLength(64);
      expect(fixture.host.managedListErrors()).toMatchObject([
        { id: first.id },
      ]);
    } finally {
      await fixture.cleanup();
    }
  });

  it("reuses validation only for identical manifest bytes and rechecks live quarantine state", async () => {
    const f = await managedFixture();

    try {
      const item = await f.allocate();
      await fs.writeFile(path.join(item.path, "proof"), "original");
      const q = await f.transition(await f.approve(item), "quarantine");

      const file = path.join(
        f.options.dataDir,
        "managed-cleanup",
        "allocations",
        q.id + ".json",
      );

      const source = await fs.readFile(file, "utf8");
      const parsed = vi.spyOn(JSON, "parse");
      const reads = vi.spyOn(fs, "readFile");

      try {
        const [listed] = await f.host.managedList();
        listed!.snapshot!.logicalBytes = 0;
        const aside = path.dirname(q.path) + ".aside";
        await fs.rename(q.path, aside);
        const [missing] = await f.host.managedList();
        expect(missing?.hold?.code).toBe("quarantine-missing");
        expect(missing?.snapshot).toEqual(q.snapshot);
        await fs.rename(aside, q.path);
        expect(await f.host.managedList()).toEqual([q]);
        expect(
          parsed.mock.calls.filter(([raw]) => raw === source),
        ).toHaveLength(1);

        expect(reads.mock.calls.filter(([name]) => name === file)).toHaveLength(
          1,
        );
      } finally {
        reads.mockRestore();
        parsed.mockRestore();
      }

      const changed = source.replace('"kind":"quarantined"', '"kind":"oops"');
      expect(changed).not.toBe(source);
      const original = await fs.stat(file);
      await fs.writeFile(file, changed);
      await fs.utimes(file, original.atime, original.mtime);
      expect(await f.host.managedList()).toEqual([]);
      expect(f.host.managedListErrors()).toMatchObject([{ id: q.id }]);
      await fs.writeFile(file, source);
      expect(await f.host.managedList()).toEqual([q]);
    } finally {
      await f.cleanup();
    }
  });

  it("holds exceeded and legacy budgets without deleting files or inventing approval", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.writeFile(
        path.join(allocation.path, "work"),
        Buffer.alloc(TEST_STORAGE.budgetBytes + 1),
      );
      const held = await fixture.host.managedInspect({ id: allocation.id });
      expect(held.hold?.code).toBe("storage-budget-exceeded");
      expect(held.grant).toBeNull();

      const extended = await fixture.host.managedOwnerDecision({
        ...managedExact(held),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "budget-extend",
          budgetBytes: TEST_STORAGE.budgetBytes * 2,
          reason: "The measured next verification needs this finite extension.",
        },
      });

      expect(extended.storage?.budgetBytes).toBe(TEST_STORAGE.budgetBytes * 2);
      expect(extended.grant).toBeNull();

      const manifestPath = path.join(
        fixture.options.dataDir,
        "managed-cleanup",
        "allocations",
        `${allocation.id}.json`,
      );

      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      delete manifest.storage;
      delete manifest.closeout;
      await fs.writeFile(manifestPath, JSON.stringify(manifest));
      const legacy = await fixture.host.managedInspect({ id: allocation.id });
      expect(legacy.storage).toBeNull();
      expect(legacy.hold?.code).toBe("storage-declaration-unknown");
      await expect(
        fixture.host.managedOwnerDecision({
          ...managedExact(legacy),
          actorThreadId: TEST_OWNER,
          decision: {
            action: "release",
            reason: "Legacy completion",
            closeout: TEST_CLOSEOUT,
          },
        }),
      ).rejects.toThrow("legacy allocation");
      expect((await fs.stat(path.join(allocation.path, "work"))).size).toBe(
        TEST_STORAGE.budgetBytes + 1,
      );
    } finally {
      await fixture.cleanup();
    }
  });

  it("records failure closeout only after keepers leave the disposable allocation", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.writeFile(
        path.join(allocation.path, "proof"),
        "failure evidence",
      );

      const inspected = await fixture.host.managedInspect({
        id: allocation.id,
      });

      await expect(
        fixture.host.managedOwnerDecision({
          ...managedExact(inspected),
          actorThreadId: TEST_OWNER,
          decision: {
            action: "release",
            reason: "Failed producer",
            closeout: {
              outcome: "failure",
              retainedOutputs: [
                {
                  path: path.join(allocation.path, "proof"),
                  reason: "Required failure evidence",
                  removalCondition: "Review finishes",
                },
              ],
            },
          },
        }),
      ).rejects.toThrow("outside");
      const keeper = path.join(fixture.root, "proof");
      await fs.copyFile(path.join(allocation.path, "proof"), keeper);

      const proposed = await fixture.host.managedOwnerDecision({
        ...managedExact(inspected),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "release",
          reason: "Failed producer",
          closeout: {
            outcome: "failure",
            retainedOutputs: [
              {
                path: keeper,
                reason: "Required failure evidence",
                removalCondition: "Review finishes",
              },
            ],
          },
        },
      });

      expect(proposed.closeout?.outcome).toBe("failure");
      expect(proposed.phase).toBe("proposed");
      expect(await fs.readFile(keeper, "utf8")).toBe("failure evidence");
      expect(
        await fs.readFile(path.join(allocation.path, "proof"), "utf8"),
      ).toBe("failure evidence");
    } finally {
      await fixture.cleanup();
    }
  });
  it("scopes retry keys by owner and serializes concurrent allocation retries", async () => {
    const fixture = await managedFixture();

    try {
      const [first, retry] = await Promise.all([
        fixture.allocate("stable"),
        fixture.allocate("stable"),
      ]);

      const other = await fixture.allocate("stable", "thr_otherowner");
      expect(retry.id).toBe(first.id);
      expect(other.id).not.toBe(first.id);
      expect(other.ownerThreadId).toBe("thr_otherowner");
      expect(await fs.readdir(first.path)).toEqual([]);
      expect((await fixture.host.managedList()).length).toBe(2);
    } finally {
      await fixture.cleanup();
    }
  });
  it.each(["review", "quarantine", "purge"] as const)(
    "holds a changed nested keeper at %s even when its root metadata is unchanged",
    async (stage) => {
      let mutate: (() => Promise<void>) | undefined;

      const fixture = await managedFixture({
        fault: async (event) => {
          if (
            (stage === "quarantine" && event === "after-intent") ||
            (stage === "purge" && event === "before-unlink")
          )
            await mutate?.();
        },
      });

      try {
        const allocation = await fixture.allocate();
        await fs.writeFile(path.join(allocation.path, "original"), "saved");
        const keeper = path.join(fixture.root, "keeper");
        const nested = path.join(keeper, "inner", "proof");
        await fs.mkdir(path.dirname(nested), { recursive: true });
        await fs.writeFile(nested, "saved");
        const root = await fs.stat(keeper, { bigint: true });

        const observed = await fixture.host.managedInspect({
          id: allocation.id,
        });

        const proposed = await fixture.host.managedOwnerDecision({
          ...managedExact(observed),
          actorThreadId: TEST_OWNER,
          decision: {
            action: "release",
            reason: "Saved evidence",
            closeout: {
              outcome: "success",
              retainedOutputs: [
                {
                  path: keeper,
                  reason: "Evidence",
                  removalCondition: "Review ends",
                },
              ],
            },
          },
        });

        const change = () =>
          stage === "purge" ? fs.unlink(nested) : fs.writeFile(nested, "other");

        if (stage === "review") await change();

        const reviewed = await fixture.host.managedReview(
          managedExact(proposed),
        );

        let result = reviewed;

        if (stage !== "review") {
          expect(reviewed.phase).toBe("approved");
          mutate = change;
          result = await fixture.transition(reviewed, "quarantine");

          if (stage === "purge") {
            expect(result.phase).toBe("quarantined");
            fixture.advance(MANAGED_HOLDING_MS + 1);
            result = await fixture.transition(result, "purge");
          }
        }

        expect(result.hold?.code).toBe("keeper-changed");
        expect(result.phase).toBe(
          stage === "purge"
            ? "quarantined"
            : stage === "quarantine"
              ? "approved"
              : "proposed",
        );
        expect(await fs.stat(keeper, { bigint: true })).toMatchObject({
          ino: root.ino,
          ctimeNs: root.ctimeNs,
          size: root.size,
        });
        expect(
          await fs.readFile(path.join(result.path, "original"), "utf8"),
        ).toBe("saved");
      } finally {
        await fixture.cleanup();
      }
    },
  );

  it("bounds directory keepers as a group and refuses nested symlinks", async () => {
    const fixture = await managedFixture({ maxEntries: 2 });

    try {
      const allocation = await fixture.allocate();
      const observed = await fixture.host.managedInspect({ id: allocation.id });
      const first = path.join(fixture.root, "first");
      const second = path.join(fixture.root, "second");
      await fs.mkdir(first);
      await fs.mkdir(second);
      await fs.writeFile(path.join(first, "proof"), "saved");

      const release = (...keepers: string[]) =>
        fixture.host.managedOwnerDecision({
          ...managedExact(observed),
          actorThreadId: TEST_OWNER,
          decision: {
            action: "release",
            reason: "Evidence",
            closeout: {
              outcome: "success",
              retainedOutputs: keepers.map((path) => ({
                path,
                reason: "Evidence",
                removalCondition: "Review ends",
              })),
            },
          },
        });

      await expect(release(first, second)).rejects.toThrow(
        "The metadata scan exceeded its entry bound.",
      );
      await fs.symlink(first, path.join(second, "alias"));
      await expect(release(second)).rejects.toThrow("symbolic links");
      expect(
        (await fixture.host.managedInspect({ id: allocation.id })).grant,
      ).toBeNull();
    } finally {
      await fixture.cleanup();
    }
  });

  it("binds initial consumers and keepers to the retry key and protects a replaced keeper", async () => {
    const fixture = await managedFixture();

    try {
      const keeper = path.join(fixture.root, "proof");

      const declaration = {
        hostId: TEST_HOST,
        ownerThreadId: TEST_OWNER,
        projectId: null,
        requestKey: "with-outputs",
        purpose: "Bound producer",
        disposition: "disposable-when-owner-ends" as const,
        storage: {
          ...TEST_STORAGE,
          expectedOutputs: [keeper],
          consumerThreadIds: ["thr_consumer"],
        },
      };

      const first = await fixture.host.managedAllocate(declaration);
      expect(first.consumers).toEqual([
        { threadId: "thr_consumer", releasedAt: null },
      ]);
      const retry = await fixture.host.managedAllocate(declaration);
      expect(retry.id).toBe(first.id);
      await expect(
        fixture.host.managedAllocate({
          ...declaration,
          storage: { ...declaration.storage, expectedOutputs: [] },
        }),
      ).rejects.toThrow("declaration changed");
      const inspected = await fixture.host.managedInspect({ id: first.id });
      const base = { ...managedExact(inspected), actorThreadId: TEST_OWNER };
      await expect(
        fixture.host.managedOwnerDecision({
          ...base,
          decision: { action: "owner-ended" },
        }),
      ).rejects.toThrow("explicit producer closeout");
      await expect(
        fixture.host.managedOwnerDecision({
          ...base,
          decision: {
            action: "release",
            reason: "Done",
            closeout: TEST_CLOSEOUT,
          },
        }),
      ).rejects.toThrow("declared retained output");
      await fs.writeFile(keeper, "saved");

      const proposed = await fixture.host.managedOwnerDecision({
        ...base,
        decision: {
          action: "release",
          reason: "Done",
          closeout: {
            outcome: "success",
            retainedOutputs: [
              {
                path: keeper,
                reason: "Evidence",
                removalCondition: "Review ends",
              },
            ],
          },
        },
      });

      await expect(fixture.host.managedAllocate(declaration)).rejects.toThrow(
        "closed or changed",
      );
      await fs.writeFile(keeper, "different output");
      expect(
        (await fixture.host.managedReview(managedExact(proposed))).hold?.code,
      ).toBe("keeper-changed");
      expect(await fixture.host.managedList()).toHaveLength(1);
    } finally {
      await fixture.cleanup();
    }
  });

  it("keeps active allocation intent through repeated inspect and producer-write cycles", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      let inspected = await fixture.host.managedInspect({ id: allocation.id });

      expect(inspected.phase).toBe("allocated");
      expect(inspected.grant).toBeNull();

      for (const contents of [
        "first producer output",
        "second producer output with more bytes",
      ]) {
        const previousRevision = inspected.revision;
        const previousDigest = inspected.snapshot?.digest;
        await fs.writeFile(path.join(allocation.path, "work"), contents);
        inspected = await fixture.host.managedInspect({ id: allocation.id });

        expect(inspected.phase).toBe("allocated");
        expect(inspected.grant).toBeNull();
        expect(inspected.reviewedAt).toBeNull();
        expect(inspected.revision).toBeGreaterThan(previousRevision);
        expect(inspected.snapshot?.digest).not.toBe(previousDigest);
        expect(
          await fs.readFile(path.join(inspected.path, "work"), "utf8"),
        ).toBe(contents);
      }

      const registered = await fixture.host.managedOwnerDecision({
        ...managedExact(inspected),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "consumer-register",
          consumerThreadId: "thr_intentconsumer",
        },
      });

      expect(registered.phase).toBe("allocated");
      expect(registered.grant).toBeNull();
      expect(registered.reviewedAt).toBeNull();
      expect(registered.consumers).toEqual([
        { threadId: "thr_intentconsumer", releasedAt: null },
      ]);

      const reused = await fixture.host.managedOwnerDecision({
        ...managedExact(registered),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "reuse",
          reason: "The producer is still using its original allocation.",
        },
      });

      expect(reused.phase).toBe("allocated");
      expect(reused.grant).toBeNull();
      expect(reused.reviewedAt).toBeNull();

      const consumerReleased = await fixture.host.managedOwnerDecision({
        ...managedExact(reused),
        actorThreadId: "thr_intentconsumer",
        decision: { action: "consumer-release" },
      });

      expect(consumerReleased.phase).toBe("allocated");
      expect(consumerReleased.grant).toBeNull();

      const ended = await fixture.host.managedOwnerDecision({
        ...managedExact(consumerReleased),
        actorThreadId: TEST_OWNER,
        decision: { action: "owner-ended" },
      });

      expect(ended.phase).toBe("proposed");
      expect(ended.grant?.kind).toBe("owner-ended");
    } finally {
      await fixture.cleanup();
    }
  });

  it("distinguishes a missing quarantine from an unavailable root or replaced parent", async () => {
    const f = await managedFixture();

    try {
      const item = await f.allocate();
      await fs.writeFile(path.join(item.path, "work"), "kept");
      const q = await f.transition(await f.approve(item), "quarantine");
      const list = async () => (await f.host.managedList({ id: q.id }))[0]!;
      const [cached] = await f.host.managedList();
      expect(cached).toEqual(q);
      cached!.purpose = "caller edit";
      expect(await list()).toEqual(q);
      const container = path.dirname(q.path);
      const root = path.dirname(path.dirname(container));
      const marker = path.join(root, ".managed-cleanup.json");
      await fs.rename(marker, marker + ".aside");
      expect((await list()).hold?.code).toBe("quarantine-unverified");
      await fs.rename(marker + ".aside", marker);
      expect(await list()).toEqual(q);
      await fs.rename(q.path, q.originalPath);
      expect((await list()).hold?.code).toBe("quarantine-unverified");
      await fs.rename(q.originalPath, container + ".aside");
      expect((await list()).hold?.code).toBe("quarantine-missing");
      await fs.rename(container, container + ".saved");
      await fs.mkdir(container);
      expect((await list()).hold?.code).toBe("quarantine-unverified");
      expect(
        await fs.readFile(path.join(container + ".aside", "work"), "utf8"),
      ).toBe("kept");
    } finally {
      await f.cleanup();
    }
  });

  it("quarantines and restores exact bytes without reclaiming logical bytes", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.writeFile(
        path.join(allocation.path, "work"),
        "preserve these bytes",
      );
      const approved = await fixture.approve(allocation);
      const quarantined = await fixture.transition(approved, "quarantine");
      expect(quarantined.phase).toBe("quarantined");
      expect(quarantined.removedLogicalBytes).toBe(0);
      expect(
        await fs.readFile(path.join(quarantined.path, "work"), "utf8"),
      ).toBe("preserve these bytes");
      const restored = await fixture.transition(quarantined, "restore");
      expect(restored.phase).toBe("kept");
      expect(restored.grant).toBeNull();
      expect(await fs.readFile(path.join(restored.path, "work"), "utf8")).toBe(
        "preserve these bytes",
      );
      await fs.writeFile(
        path.join(restored.path, "work"),
        "restored producer output",
      );

      const reinspected = await fixture.host.managedInspect({
        id: restored.id,
      });

      expect(reinspected.phase).toBe("kept");
      expect(reinspected.grant).toBeNull();
      expect(reinspected.reviewedAt).toBeNull();
      expect(
        await fs.readFile(path.join(reinspected.path, "work"), "utf8"),
      ).toBe("restored producer output");
    } finally {
      await fixture.cleanup();
    }
  });
  it("unlinks only managed leaf links and hardlink names after the fixed floor", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      const outside = path.join(fixture.root, "external");
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, "canary"), "EXTERNAL CANARY");
      const original = await fs.stat(path.join(outside, "canary"));
      await fs.mkdir(path.join(allocation.path, "internal"));
      await fs.writeFile(
        path.join(allocation.path, "internal", "work"),
        "owned",
      );
      await fs.symlink(
        outside,
        path.join(allocation.path, "external-directory"),
      );
      await fs.symlink(
        path.join(outside, "canary"),
        path.join(allocation.path, "external-file"),
      );
      await fs.symlink(
        path.join(outside, "absent"),
        path.join(allocation.path, "broken"),
      );
      await fs.symlink("internal", path.join(allocation.path, "internal-link"));
      await fs.link(
        path.join(outside, "canary"),
        path.join(allocation.path, "hardlink"),
      );

      const quarantined = await fixture.transition(
        await fixture.approve(allocation),
        "quarantine",
      );

      const early = await fixture.transition(quarantined, "purge");
      expect(early.hold?.code).toBe("holding-period");
      expect(await fs.readFile(path.join(outside, "canary"), "utf8")).toBe(
        "EXTERNAL CANARY",
      );
      fixture.advance(MANAGED_HOLDING_MS + 1);
      const removed = await fixture.transition(early, "purge");
      expect(removed.phase).toBe("removed");
      expect(removed.removedLogicalBytes).toBe(20);
      expect(await fs.readdir(outside)).toEqual(["canary"]);
      expect(await fs.readFile(path.join(outside, "canary"), "utf8")).toBe(
        "EXTERNAL CANARY",
      );
      expect((await fs.stat(path.join(outside, "canary"))).ino).toBe(
        original.ino,
      );
      await expect(fs.lstat(quarantined.path)).rejects.toMatchObject({
        code: "ENOENT",
      });
    } finally {
      await fixture.cleanup();
    }
  });
  it("holds repository markers and existing retention receipts", async () => {
    const fixture = await managedFixture();

    try {
      for (const [index, marker] of [
        ".git",
        "storage-retention.json",
      ].entries()) {
        const allocation = await fixture.allocate(`protected-${index}`);
        await fs.writeFile(path.join(allocation.path, marker), "must survive");

        const inspected = await fixture.host.managedInspect({
          id: allocation.id,
        });

        expect(inspected.hold?.code).toBe(
          index === 0 ? "repository" : "retention-receipt",
        );
        expect(inspected.snapshot).toBeNull();
        expect(
          await fs.readFile(path.join(allocation.path, marker), "utf8"),
        ).toBe("must survive");
      }
    } finally {
      await fixture.cleanup();
    }
  });
  it("invalidates changed snapshots and refuses a late directory-to-link swap", async () => {
    let swap: (() => Promise<void>) | null = null;

    const fixture = await managedFixture({
      fault: async (stage) => {
        if (stage === "after-intent") await swap?.();
      },
    });

    try {
      const allocation = await fixture.allocate();
      const canary = path.join(fixture.root, "outside");
      await fs.mkdir(canary);
      await fs.writeFile(path.join(canary, "canary"), "external");
      await fs.writeFile(path.join(allocation.path, "work"), "owned");
      const approved = await fixture.approve(allocation);
      swap = async () => {
        await fs.rename(allocation.path, `${allocation.path}-saved`);
        await fs.symlink(canary, allocation.path);
      };

      const held = await fixture.transition(approved, "quarantine");
      expect(held.hold).not.toBeNull();
      expect(held.phase).toBe("quarantine-intent");
      expect(await fs.readFile(path.join(canary, "canary"), "utf8")).toBe(
        "external",
      );
      expect(
        await fs.readFile(
          path.join(`${allocation.path}-saved`, "work"),
          "utf8",
        ),
      ).toBe("owned");
    } finally {
      await fixture.cleanup();
    }
  });
  it("keeps restore collisions and revoked quarantined grants intact", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.writeFile(path.join(allocation.path, "work"), "restore me");

      const quarantined = await fixture.transition(
        await fixture.approve(allocation),
        "quarantine",
      );

      await fs.mkdir(allocation.path);
      await fs.writeFile(
        path.join(allocation.path, "other"),
        "do not overwrite",
      );
      const collision = await fixture.transition(quarantined, "restore");
      expect(collision.hold?.code).toBe("restore-collision");

      const resumed = await fixture.host.managedOwnerDecision({
        ...managedExact(collision),
        actorThreadId: TEST_OWNER,
        decision: { action: "owner-unarchived" },
      });

      expect(resumed.grant).toBeNull();
      fixture.advance(MANAGED_HOLDING_MS + 1);
      const held = await fixture.transition(resumed, "purge");
      expect(held.hold?.code).toBe("owner-grant");
      expect(
        await fs.readFile(path.join(quarantined.path, "work"), "utf8"),
      ).toBe("restore me");
      expect(
        await fs.readFile(path.join(allocation.path, "other"), "utf8"),
      ).toBe("do not overwrite");
    } finally {
      await fixture.cleanup();
    }
  });
  it("serializes a keep racing cleanup and never accepts another owner's decision", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.writeFile(path.join(allocation.path, "work"), "owned");
      const approved = await fixture.approve(allocation);
      await expect(
        fixture.host.managedOwnerDecision({
          ...managedExact(approved),
          actorThreadId: "thr_foreignowner",
          decision: {
            action: "release",
            closeout: { outcome: "success", retainedOutputs: [] },
            reason: "forged",
          },
        }),
      ).rejects.toThrow("trusted allocation owner");

      const keep = fixture.host.managedOwnerDecision({
        ...managedExact(approved),
        actorThreadId: TEST_OWNER,
        decision: { action: "keep", reason: "Still useful." },
      });

      const removal = fixture.transition(approved, "quarantine");
      expect((await keep).phase).toBe("kept");
      await expect(removal).rejects.toThrow("allocation changed");
      expect(
        await fs.readFile(path.join(allocation.path, "work"), "utf8"),
      ).toBe("owned");
    } finally {
      await fixture.cleanup();
    }
  });
  it("retains consumer holds and accepts only fresh settled consumer evidence", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();

      const inspected = await fixture.host.managedInspect({
        id: allocation.id,
      });

      const shared = await fixture.host.managedOwnerDecision({
        ...managedExact(inspected),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "consumer-register",
          consumerThreadId: "thr_consumer",
        },
      });

      const approved = await fixture.approve(shared);
      const held = await fixture.transition(approved, "quarantine");
      expect(held.hold?.code).toBe("consumer-hold");

      const quarantined = await fixture.host.managedTransition({
        ...managedExact(held),
        action: "quarantine",
        expiryEnabledAt: null,
        settledConsumerThreadIds: ["thr_consumer"],
      });

      expect(quarantined.phase).toBe("quarantined");
      expect(quarantined.consumers[0]?.releasedAt).toBeNull();
    } finally {
      await fixture.cleanup();
    }
  });
  it("never adopts a replaced root before the first snapshot", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.rename(allocation.path, `${allocation.path}-original`);
      await fs.mkdir(allocation.path);
      await fs.writeFile(
        path.join(allocation.path, "foreign"),
        "never adopted",
      );

      const inspected = await fixture.host.managedInspect({
        id: allocation.id,
      });

      expect(inspected.hold?.code).toBe("root-identity");
      expect(inspected.snapshot).toBeNull();
      expect(
        await fs.readFile(path.join(allocation.path, "foreign"), "utf8"),
      ).toBe("never adopted");
    } finally {
      await fixture.cleanup();
    }
  });
  it("requires renewed review after a quarantined owner revokes and releases again", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.writeFile(path.join(allocation.path, "work"), "renew review");

      const quarantined = await fixture.transition(
        await fixture.approve(allocation),
        "quarantine",
      );

      const kept = await fixture.host.managedOwnerDecision({
        ...managedExact(quarantined),
        actorThreadId: TEST_OWNER,
        decision: { action: "keep", reason: "Useful again." },
      });

      expect(kept.disposition).toBe("keep-until-released");
      await expect(
        fixture.host.managedReview(managedExact(kept)),
      ).rejects.toThrow("missing native owner grant");

      const released = await fixture.host.managedOwnerDecision({
        ...managedExact(kept),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "release",
          closeout: { outcome: "success", retainedOutputs: [] },
          reason: "No longer useful.",
        },
      });

      expect(released.reviewedAt).toBeNull();
      fixture.advance(MANAGED_HOLDING_MS + 1);
      const held = await fixture.transition(released, "purge");
      expect(held.hold?.code).toBe("owner-grant");
      const reviewed = await fixture.host.managedReview(managedExact(held));
      expect((await fixture.transition(reviewed, "purge")).phase).toBe(
        "removed",
      );
    } finally {
      await fixture.cleanup();
    }
  });
  it.each(["content", "metadata"])(
    "renews the restore floor for an aged quarantined %s change",
    async (change) => {
      const fixture = await managedFixture();

      try {
        const allocation = await fixture.allocate();
        await fs.writeFile(
          path.join(allocation.path, "work"),
          "original quarantined bytes",
        );

        const quarantined = await fixture.transition(
          await fixture.approve(allocation),
          "quarantine",
        );

        if (quarantined.quarantinedAt === null)
          throw new Error("The fixture did not enter quarantine.");

        const initialDate = quarantined.quarantinedAt;
        fixture.advance(MANAGED_HOLDING_MS + 10);

        const unchanged = await fixture.host.managedInspect({
          id: quarantined.id,
        });

        expect(unchanged.quarantinedAt).toBe(initialDate);
        expect(unchanged.purgeEligibleAt).toBe(
          initialDate + MANAGED_HOLDING_MS,
        );

        const file = path.join(quarantined.path, "work");

        const contents =
          change === "content"
            ? "new producer bytes need their own restore window"
            : "original quarantined bytes";

        if (change === "content") await fs.writeFile(file, contents);
        else {
          const mode = (await fs.stat(file)).mode & 0o777;
          await fs.chmod(file, mode === 0o600 ? 0o640 : 0o600);
        }

        const changed = await fixture.host.managedInspect({
          id: quarantined.id,
        });

        expect(changed.grant).toBeNull();
        expect(changed.reviewedAt).toBeNull();

        const released = await fixture.host.managedOwnerDecision({
          ...managedExact(changed),
          actorThreadId: TEST_OWNER,
          decision: {
            action: "release",
            closeout: { outcome: "success", retainedOutputs: [] },
            reason: "The changed generation is now disposable.",
          },
        });

        const reviewed = await fixture.host.managedReview(
          managedExact(released),
        );

        const early = await fixture.transition(reviewed, "purge");

        expect(early.phase).toBe("quarantined");
        expect(early.hold?.code).toBe("holding-period");
        expect(changed.quarantinedAt).toBe(
          initialDate + MANAGED_HOLDING_MS + 10,
        );
        expect(changed.purgeEligibleAt).toBe(
          initialDate + MANAGED_HOLDING_MS * 2 + 10,
        );
        expect(await fs.readFile(file, "utf8")).toBe(contents);

        fixture.advance(MANAGED_HOLDING_MS - 1);

        const unchangedAgain = await fixture.host.managedInspect({
          id: quarantined.id,
        });

        expect(unchangedAgain.quarantinedAt).toBe(changed.quarantinedAt);
        expect(unchangedAgain.purgeEligibleAt).toBe(changed.purgeEligibleAt);
        const stillEarly = await fixture.transition(unchangedAgain, "purge");

        expect(stillEarly.hold?.code).toBe("holding-period");
        expect(await fs.readFile(file, "utf8")).toBe(contents);
        fixture.advance(1);
        expect((await fixture.transition(stillEarly, "purge")).phase).toBe(
          "removed",
        );
      } finally {
        await fixture.cleanup();
      }
    },
  );
  it("never shortens a changed quarantine generation floor when the clock moves backwards", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      await fs.writeFile(path.join(allocation.path, "work"), "original");

      const quarantined = await fixture.transition(
        await fixture.approve(allocation),
        "quarantine",
      );

      fixture.advance(-1000);
      await fs.writeFile(
        path.join(quarantined.path, "work"),
        "changed after clock rollback",
      );
      const changed = await fixture.host.managedInspect({ id: quarantined.id });

      expect(changed.grant).toBeNull();
      expect(changed.quarantinedAt).toBe(quarantined.quarantinedAt);
      expect(changed.purgeEligibleAt).toBe(quarantined.purgeEligibleAt);
      expect(await fs.readFile(path.join(changed.path, "work"), "utf8")).toBe(
        "changed after clock rollback",
      );
    } finally {
      await fixture.cleanup();
    }
  });
  it("handles multiple owned hardlink names while preserving the external inode contents", async () => {
    const fixture = await managedFixture();

    try {
      const allocation = await fixture.allocate();
      const external = path.join(fixture.root, "external-hardlink");
      await fs.writeFile(external, "shared bytes");
      await fs.link(external, path.join(allocation.path, "one"));
      await fs.link(external, path.join(allocation.path, "two"));

      const quarantined = await fixture.transition(
        await fixture.approve(allocation),
        "quarantine",
      );

      fixture.advance(MANAGED_HOLDING_MS + 1);
      const removed = await fixture.transition(quarantined, "purge");
      expect(removed.phase).toBe("removed");
      expect(await fs.readFile(external, "utf8")).toBe("shared bytes");
      expect((await fs.stat(external)).nlink).toBe(1);
    } finally {
      await fixture.cleanup();
    }
  });
});

it.each(["steady", "changed", "overdue"] as const)(
  "validates every leaf within bounded metadata rounds and holds %s scans safely",
  async (scenario) => {
    const f = await managedFixture();

    try {
      const item = await f.allocate();

      const files = Array.from({ length: 13 }, (_, index) =>
        path.join(item.path, String(index).padStart(2, "0")),
      );

      await Promise.all(files.map((file) => fs.writeFile(file, "A")));
      const original = fs.lstat;
      const reads = new Map<string, number>();
      let elapsed = 0;
      let current = 0;
      let peak = 0;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => elapsed);

      const stats = vi
        .spyOn(fs, "lstat")
        .mockImplementation(async (...args) => {
          const file = String(args[0]);

          if (!files.includes(file)) return original(...args);

          if (current === 0) elapsed += 100;
          current++;
          peak = Math.max(current, peak);
          const visit = (reads.get(file) ?? 0) + 1;
          reads.set(file, visit);

          try {
            if (visit === 2 && file === files.at(-1)) {
              if (scenario === "changed") await fs.writeFile(file, "modified");

              if (scenario === "overdue") elapsed += 15_100;
            }

            return await original(...args);
          } finally {
            current--;
          }
        });

      try {
        const result = await f.host.managedInspect({ id: item.id });

        if (scenario === "steady") {
          expect(result.hold).toBeNull();
          expect(result.snapshot?.logicalBytes).toBe(13);
          expect([...reads.values()]).toEqual(files.map(() => 2));
        } else {
          expect(result.hold?.code).toBe(
            scenario === "changed" ? "snapshot-changed" : "inspection-bound",
          );
          expect(result.grant).toBeNull();
        }

        expect(peak).toBeLessThanOrEqual(32);
        expect(current).toBe(0);
      } finally {
        stats.mockRestore();
        clock.mockRestore();
      }
    } finally {
      await f.cleanup();
    }
  },
);

it("does not persist a hold when inspection is aborted and persists deterministic keeper holds on owner-ended", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    await fs.writeFile(path.join(item.path, "artifact"), "bytes");
    const inspected = await f.host.managedInspect({ id: item.id });
    expect(inspected.hold).toBeNull();

    const controller = new AbortController();
    controller.abort(new Error("reconciliation cancelled"));
    await expect(
      f.host.managedInspect({ id: item.id }, controller.signal),
    ).rejects.toThrow();
    const [afterAbort] = await f.host.managedList({ id: item.id });
    expect(afterAbort?.hold).toBeNull();

    const keeper = path.join(f.options.homeDirectory!, "keeper.txt");
    await fs.writeFile(keeper, "keep");

    const released = await f.host.managedOwnerDecision({
      ...managedExact(afterAbort!),
      actorThreadId: TEST_OWNER,
      decision: {
        action: "release",
        reason: "done",
        closeout: {
          outcome: "success",
          retainedOutputs: [
            { path: keeper, reason: "kept", removalCondition: "manual" },
          ],
        },
      },
    });

    await fs.unlink(keeper);

    const held = await f.host.managedOwnerDecision({
      ...managedExact(released),
      actorThreadId: TEST_OWNER,
      decision: { action: "owner-ended" },
    });

    expect(held.hold?.code).toBe("keeper-missing");
    expect(held.revision).toBe(released.revision + 1);
  } finally {
    await f.cleanup();
  }
});

describe("WP-8B compact manifests, auto-pruning, isolation, and admin override", () => {
  it("compacts legacy v1 manifests with capture.entries[] into compact v2 on read", async () => {
    const f = await managedFixture();

    try {
      const item = await f.allocate();
      await fs.writeFile(path.join(item.path, "data.bin"), "hello");
      const inspected = await f.host.managedInspect({ id: item.id });

      const file = path.join(
        f.options.dataDir,
        "managed-cleanup",
        "allocations",
        `${item.id}.json`,
      );

      const compact = JSON.parse(await fs.readFile(file, "utf8"));
      expect(compact.version).toBe(2);
      expect(compact.phase.capture.entries).toBeUndefined();

      const fakeEntries = Array.from({ length: 500 }, (_, i) => ({
        relative: i === 0 ? "" : `file-${i}`,
        kind: i === 0 ? "directory" : "file",
        dev: "1",
        ino: String(i + 1),
        mode: "33188",
        nlink: "1",
        size: "10",
        mtimeNs: "100",
        ctimeNs: "100",
        link: null,
      }));

      const legacy = {
        ...compact,
        version: 1,
        phase: {
          ...compact.phase,
          capture: {
            snapshot: inspected.snapshot,
            entries: fakeEntries,
          },
        },
      };

      await fs.writeFile(file, JSON.stringify(legacy));
      const beforeBytes = (await fs.stat(file)).size;
      expect(beforeBytes).toBeGreaterThan(50_000);

      const [loaded] = await f.host.managedList();
      expect(loaded?.id).toBe(item.id);
      expect(loaded?.snapshot).toEqual({
        ...inspected.snapshot!,
        entryCount: 500,
      });

      const afterRaw = await fs.readFile(file, "utf8");
      const after = JSON.parse(afterRaw);
      expect(after.version).toBe(2);
      expect(after.phase.capture.entries).toBeUndefined();
      expect(Buffer.byteLength(afterRaw)).toBeLessThan(1500);
    } finally {
      await f.cleanup();
    }
  });

  it("auto-prunes removed and missing-payload manifests while keeping healthy siblings", async () => {
    const f = await managedFixture();

    try {
      const removedItem = await f.allocate("removed-one");
      const missingItem = await f.allocate("missing-one");
      const keptMissing = await f.allocate("kept-missing-one");
      const keeperMissing = await f.allocate("keeper-missing-one");
      const healthyItem = await f.allocate("healthy-one");

      const dir = path.join(
        f.options.dataDir,
        "managed-cleanup",
        "allocations",
      );

      const removedManifest = JSON.parse(
        await fs.readFile(path.join(dir, `${removedItem.id}.json`), "utf8"),
      );

      await fs.writeFile(
        path.join(dir, `${removedItem.id}.json`),
        JSON.stringify({
          ...removedManifest,
          phase: {
            kind: "removed",
            removedLogicalBytes: 42,
            removedAt: Date.now(),
          },
        }),
      );

      const approvedMissing = await f.approve(missingItem);

      const missingManifest = JSON.parse(
        await fs.readFile(path.join(dir, `${approvedMissing.id}.json`), "utf8"),
      );

      await fs.rm(approvedMissing.path, { recursive: true, force: true });
      await fs.writeFile(
        path.join(dir, `${approvedMissing.id}.json`),
        JSON.stringify({
          ...missingManifest,
          hold: { code: "path-missing", message: "gone", at: Date.now() },
        }),
      );

      const keptManifest = JSON.parse(
        await fs.readFile(path.join(dir, `${keptMissing.id}.json`), "utf8"),
      );

      await fs.rm(keptMissing.path, { recursive: true, force: true });
      await fs.writeFile(
        path.join(dir, `${keptMissing.id}.json`),
        JSON.stringify({
          ...keptManifest,
          phase: { kind: "kept", capture: null },
          hold: { code: "path-missing", message: "gone", at: Date.now() },
        }),
      );

      const approvedWithKeeper = await f.approve(keeperMissing);

      const keeperManifest = JSON.parse(
        await fs.readFile(
          path.join(dir, `${approvedWithKeeper.id}.json`),
          "utf8",
        ),
      );

      await fs.rm(approvedWithKeeper.path, { recursive: true, force: true });
      await fs.writeFile(
        path.join(dir, `${approvedWithKeeper.id}.json`),
        JSON.stringify({
          ...keeperManifest,
          storage: {
            ...keeperManifest.storage,
            expectedOutputs: ["/tmp/some-keeper"],
          },
          hold: { code: "path-missing", message: "gone", at: Date.now() },
        }),
      );

      await f.host.managedList("recovery-preview");

      for (const id of [removedItem.id, missingItem.id])
        await expect(
          fs.stat(path.join(dir, `${id}.json`)),
        ).resolves.toBeDefined();
      const listed = await f.host.managedList();
      expect(listed.map((item) => item.id).sort()).toEqual(
        [healthyItem.id, keptMissing.id, keeperMissing.id].sort(),
      );
      await expect(
        fs.stat(path.join(dir, `${removedItem.id}.json`)),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        fs.stat(path.join(dir, `${missingItem.id}.json`)),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        fs.stat(path.join(dir, `${keptMissing.id}.json`)),
      ).resolves.toBeDefined();
      await expect(
        fs.stat(path.join(dir, `${keeperMissing.id}.json`)),
      ).resolves.toBeDefined();
    } finally {
      await f.cleanup();
    }
  });

  it("supports admin override to purge a stuck held/revoked item while still enforcing .git and retention-receipt safety", async () => {
    const f = await managedFixture();

    try {
      const stuck = await f.allocate("stuck-item");
      await fs.writeFile(path.join(stuck.path, "scratch.tmp"), "temp");

      const kept = await f.host.managedOwnerDecision({
        ...managedExact(await f.host.managedInspect({ id: stuck.id })),
        actorThreadId: TEST_OWNER,
        decision: { action: "keep", reason: "held" },
      });

      expect(kept.grant).toBeNull();

      const approved = await f.host.managedReview({
        ...managedExact(kept),
        override: true,
      });

      expect(approved.phase).toBe("approved");
      expect(approved.grant?.kind).toBe("admin-override");

      const quarantined = await f.host.managedTransition({
        ...managedExact(approved),
        action: "quarantine",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      expect(quarantined.phase).toBe("quarantined");

      const purged = await f.host.managedTransition({
        ...managedExact(quarantined),
        action: "purge",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      expect(purged.phase).toBe("removed");
      expect(await f.host.managedList()).toEqual([]);

      const withReceipt = await f.allocate("receipt-protected");
      await fs.writeFile(
        path.join(withReceipt.path, "storage-retention.json"),
        "{}",
      );

      const inspectedReceipt = await f.host.managedInspect({
        id: withReceipt.id,
      });

      const heldReceipt = await f.host.managedReview({
        ...managedExact(inspectedReceipt),
        override: true,
      });

      expect(heldReceipt.phase).not.toBe("approved");
      expect(heldReceipt.hold?.code).toBe("retention-receipt");

      const withGit = await f.allocate("git-protected");
      await fs.mkdir(path.join(withGit.path, ".git"));
      const inspectedGit = await f.host.managedInspect({ id: withGit.id });

      const heldGit = await f.host.managedReview({
        ...managedExact(inspectedGit),
        override: true,
      });

      expect(heldGit.phase).not.toBe("approved");
      expect(heldGit.hold?.code).toBe("repository");
    } finally {
      await f.cleanup();
    }
  });

  it("prunes missing-container approved manifests without outputs or consumers while preserving protected ones", async () => {
    const f = await managedFixture();

    try {
      const dir = path.join(
        f.options.dataDir,
        "managed-cleanup",
        "allocations",
      );

      const gone = await f.allocate("gone-container");
      const withOutputs = await f.allocate("with-outputs");
      const replaced = await f.allocate("replaced-container");

      const approvedGone = await f.approve(gone);
      const goneContainer = path.dirname(approvedGone.path);

      const goneManifest = JSON.parse(
        await fs.readFile(path.join(dir, `${approvedGone.id}.json`), "utf8"),
      );

      await fs.rm(goneContainer, { recursive: true, force: true });
      await fs.writeFile(
        path.join(dir, `${approvedGone.id}.json`),
        JSON.stringify({
          ...goneManifest,
          hold: { code: "path-missing", message: "gone", at: Date.now() },
        }),
      );

      const approvedWithOutputs = await f.approve(withOutputs);

      const outputsManifest = JSON.parse(
        await fs.readFile(
          path.join(dir, `${approvedWithOutputs.id}.json`),
          "utf8",
        ),
      );

      await fs.rm(path.dirname(approvedWithOutputs.path), {
        recursive: true,
        force: true,
      });
      await fs.writeFile(
        path.join(dir, `${approvedWithOutputs.id}.json`),
        JSON.stringify({
          ...outputsManifest,
          closeout: {
            outcome: "success",
            retainedOutputs: [
              {
                path: "/tmp/retained-proof.txt",
                reason: "Proof",
                removalCondition: "Retired",
              },
            ],
          },
          hold: { code: "path-missing", message: "gone", at: Date.now() },
        }),
      );

      const approvedReplaced = await f.approve(replaced);
      const replacedContainer = path.dirname(approvedReplaced.path);

      const replacedManifest = JSON.parse(
        await fs.readFile(
          path.join(dir, `${approvedReplaced.id}.json`),
          "utf8",
        ),
      );

      await fs.rm(replacedContainer, { recursive: true, force: true });
      await fs.mkdir(replacedContainer, { recursive: true });
      await fs.writeFile(
        path.join(dir, `${approvedReplaced.id}.json`),
        JSON.stringify({
          ...replacedManifest,
          hold: { code: "path-missing", message: "gone", at: Date.now() },
        }),
      );

      const listed = await f.host.managedList();
      expect(listed.map((item) => item.id).sort()).toEqual(
        [withOutputs.id, replaced.id].sort(),
      );
      await expect(
        fs.stat(path.join(dir, `${gone.id}.json`)),
      ).rejects.toMatchObject({ code: "ENOENT" });
      await expect(
        fs.stat(path.join(dir, `${withOutputs.id}.json`)),
      ).resolves.toBeDefined();
      await expect(
        fs.stat(path.join(dir, `${replaced.id}.json`)),
      ).resolves.toBeDefined();
    } finally {
      await f.cleanup();
    }
  });

  it("allows override purge of legacy allocations when retained outputs still exist while preserving missing-keeper holds and mid-transition rechecks", async () => {
    const f = await managedFixture();

    try {
      const dir = path.join(
        f.options.dataDir,
        "managed-cleanup",
        "allocations",
      );

      const receiptsDir = path.join(
        f.options.dataDir,
        "managed-cleanup",
        "output-receipts",
      );

      const makeLegacy = async (label: string, keeperContent: string) => {
        const allocated = await f.allocate(label);
        await fs.writeFile(path.join(allocated.path, "scratch.tmp"), label);
        const keeper = path.join(f.root, `${label}-output.txt`);
        await fs.writeFile(keeper, keeperContent);

        const released = await f.host.managedOwnerDecision({
          ...managedExact(await f.host.managedInspect({ id: allocated.id })),
          actorThreadId: TEST_OWNER,
          decision: {
            action: "release",
            reason: "done",
            closeout: {
              outcome: "success",
              retainedOutputs: [
                {
                  path: keeper,
                  reason: "Final output",
                  removalCondition: "Retired",
                },
              ],
            },
          },
        });

        const approved = await f.host.managedReview(managedExact(released));
        const manifestPath = path.join(dir, `${approved.id}.json`);
        const raw = JSON.parse(await fs.readFile(manifestPath, "utf8"));
        delete raw.outputVerification;
        await fs.writeFile(manifestPath, JSON.stringify(raw));

        return {
          allocated,
          keeper,
          manifestPath,
          item: await f.host.managedInspect({ id: approved.id }),
        };
      };

      const untouched = await makeLegacy("legacy-untouched", "v1");

      const strictHold = await f.host.managedTransition({
        ...managedExact(untouched.item),
        action: "quarantine",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
      });

      expect(strictHold.hold?.code).toBe("keeper-changed");

      const reviewed = await f.host.managedReview({
        ...managedExact(strictHold),
        override: true,
      });

      expect(reviewed.phase).toBe("approved");
      expect(reviewed.outputVerification?.outputs[0]?.path).toBe(
        untouched.keeper,
      );
      expect(
        JSON.parse(await fs.readFile(untouched.manifestPath, "utf8"))
          .outputVerification.outputs[0].sha256,
      ).toBe(createHash("sha256").update("v1").digest("hex"));

      const quarantined = await f.host.managedTransition({
        ...managedExact(reviewed),
        action: "quarantine",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      expect(quarantined.phase).toBe("quarantined");

      const purgedUntouched = await f.host.managedTransition({
        ...managedExact(quarantined),
        action: "purge",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      expect(purgedUntouched.phase).toBe("removed");
      expect(await fs.readFile(untouched.keeper, "utf8")).toBe("v1");
      expect(
        JSON.parse(
          await fs.readFile(
            path.join(receiptsDir, `${untouched.allocated.id}.json`),
            "utf8",
          ),
        ).verification.outputs[0].sha256,
      ).toBe(createHash("sha256").update("v1").digest("hex"));

      const edited = await makeLegacy("legacy-edited", "original");

      const editedQuarantined = await f.host.managedTransition({
        ...managedExact(edited.item),
        action: "quarantine",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      expect(editedQuarantined.phase).toBe("quarantined");

      const editedRaw = JSON.parse(
        await fs.readFile(edited.manifestPath, "utf8"),
      );

      delete editedRaw.outputVerification;
      editedRaw.hold = {
        code: "keeper-changed",
        message: "legacy hold",
        at: Date.now(),
      };
      await fs.writeFile(edited.manifestPath, JSON.stringify(editedRaw));
      await fs.writeFile(edited.keeper, "updated-after-closeout");

      const editedStrict = await f.host.managedTransition({
        ...managedExact(
          await f.host.managedInspect({ id: edited.allocated.id }),
        ),
        action: "purge",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
      });

      expect(editedStrict.phase).toBe("quarantined");
      expect(editedStrict.hold?.code).toBe("keeper-changed");

      const editedPurged = await f.host.managedTransition({
        ...managedExact(editedStrict),
        action: "purge",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      expect(editedPurged.phase).toBe("removed");
      expect(await fs.readFile(edited.keeper, "utf8")).toBe(
        "updated-after-closeout",
      );
      expect(
        JSON.parse(
          await fs.readFile(
            path.join(receiptsDir, `${edited.allocated.id}.json`),
            "utf8",
          ),
        ).verification.outputs[0].sha256,
      ).toBe(
        createHash("sha256").update("updated-after-closeout").digest("hex"),
      );

      const missing = await makeLegacy("legacy-missing", "gone");
      await fs.unlink(missing.keeper);

      const missingHeld = await f.host.managedReview({
        ...managedExact(missing.item),
        override: true,
      });

      expect(missingHeld.phase).toBe("approved");
      expect(missingHeld.hold?.code).toBe("keeper-missing");
      expect(
        await fs.readFile(
          path.join(missing.allocated.path, "scratch.tmp"),
          "utf8",
        ),
      ).toBe("legacy-missing");

      const raced = await makeLegacy("legacy-raced", "before-race");

      const racedQuarantined = await f.host.managedTransition({
        ...managedExact(raced.item),
        action: "quarantine",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      const racedRaw = JSON.parse(
        await fs.readFile(raced.manifestPath, "utf8"),
      );

      delete racedRaw.outputVerification;
      await fs.writeFile(raced.manifestPath, JSON.stringify(racedRaw));

      const racingHost = createManagedHost({
        ...f.options,
        fault: async (stage, id) => {
          if (stage === "before-unlink" && id === raced.allocated.id)
            await fs.writeFile(raced.keeper, "tampered-mid-purge");
        },
      });

      const racedResult = await racingHost.managedTransition({
        ...managedExact(
          await racingHost.managedInspect({ id: raced.allocated.id }),
        ),
        action: "purge",
        settledConsumerThreadIds: [],
        expiryEnabledAt: null,
        override: true,
      });

      expect(racedResult.phase).toBe(racedQuarantined.phase);
      expect(racedResult.hold?.code).toBe("keeper-changed");
      expect(
        JSON.parse(await fs.readFile(raced.manifestPath, "utf8"))
          .outputVerification,
      ).toBeUndefined();
    } finally {
      await f.cleanup();
    }
  });
});

describe("managed large-tree inspection and volume retry", () => {
  it("streams summarizeEntries with exact SHA-256 parity across empty, mixed, and cross-device entries", () => {
    const hash = (value: unknown) =>
      createHash("sha256").update(JSON.stringify(value)).digest("hex");

    const base = {
      relative: "",
      kind: "directory" as const,
      dev: "100",
      ino: "1",
      mode: "16877",
      nlink: "2",
      size: "0",
      mtimeNs: "10",
      ctimeNs: "20",
      link: null,
    };

    const file = {
      relative: 'dir/with "quotes" & üñîçødé.txt',
      kind: "file" as const,
      dev: "100",
      ino: "2",
      mode: "33188",
      nlink: "1",
      size: "42",
      mtimeNs: "30",
      ctimeNs: "40",
      link: null,
    };

    const symlink = {
      relative: "link",
      kind: "symlink" as const,
      dev: "100",
      ino: "3",
      mode: "41471",
      nlink: "1",
      size: "5",
      mtimeNs: "50",
      ctimeNs: "60",
      link: '../"target"',
    };

    const otherDev = { ...file, relative: "other", dev: "200", ino: "4" };

    for (const entries of [
      [],
      [base],
      [base, file, symlink],
      [base, file, otherDev],
    ]) {
      const result = summarizeEntries(entries, 42, 1234, undefined, 4096);
      expect(result.snapshot.digest).toBe(hash(entries));
      expect(result.snapshot.entryCount).toBe(entries.length);
      expect(result.snapshot.logicalBytes).toBe(42);
      expect(result.snapshot.allocatedBytes).toBe(4096);

      if (entries.length > 0) {
        expect(result.renamedDigest).toBe(
          hash(
            entries.map((item, i) =>
              i === 0 ? { ...item, ctimeNs: "0" } : item,
            ),
          ),
        );
      } else {
        expect(result.renamedDigest).toBeUndefined();
      }

      const sameDev =
        entries.length > 0 && entries.every((e) => e.dev === entries[0]!.dev);

      if (sameDev) {
        expect(result.deviceDigest).toBe(
          hash(entries.map((item) => ({ ...item, dev: "0" }))),
        );
        expect(result.remountedRenamedDigest).toBe(
          hash(
            entries.map((item, i) =>
              i === 0
                ? { ...item, dev: "0", ctimeNs: "0" }
                : { ...item, dev: "0" },
            ),
          ),
        );
      } else {
        expect(result.deviceDigest).toBeUndefined();
        expect(result.remountedRenamedDigest).toBeUndefined();
      }
    }

    const mismatch = summarizeEntries([base, file], 42, 1234, "0".repeat(64));
    expect(mismatch.snapshot.digest).toBe("0".repeat(64));
    expect(mismatch.renamedDigest).toBeUndefined();
    expect(mismatch.deviceDigest).toBeUndefined();
    expect(mismatch.remountedRenamedDigest).toBeUndefined();
  });

  it("keeps the original owner-end permission pending when its final scan hits a bound", async () => {
    const f = await managedFixture();

    try {
      const item = await f.allocate();
      const observed = await f.host.managedInspect({ id: item.id });

      const decision = {
        ...managedExact(observed),
        actorThreadId: TEST_OWNER,
        decision: { action: "owner-ended" as const },
      };

      f.options.maxEntries = 0;
      const result = await f.host.managedOwnerDecision(decision);
      expect(result).toMatchObject({
        revision: observed.revision,
        grant: null,
        hold: { code: "inspection-bound" },
      });
      delete f.options.maxEntries;

      const retried = await f.host.managedOwnerDecision({
        ...decision,
        decision: {
          action: "owner-ended",
          retry: { hostId: TEST_HOST, projectId: null },
        },
      });

      expect(retried.grant?.kind).toBe("owner-ended");
      expect(retried.hold).toBeNull();
    } finally {
      await f.cleanup();
    }
  });

  it("raises default entry cap to 1M while keeping explicit bounds enforced", async () => {
    expect(DEFAULT_MAX_ENTRIES).toBe(1_048_576);
    expect(DEFAULT_ALLOCATION_STALL_MS).toBe(15_000);
    expect(DEFAULT_ALLOCATION_MAX_SCAN_MS).toBe(180_000);
    const f = await managedFixture({ maxEntries: 2 });

    try {
      const item = await f.allocate();
      await fs.writeFile(path.join(item.path, "a"), "1");
      await fs.writeFile(path.join(item.path, "b"), "2");
      const bounded = await f.host.managedInspect({ id: item.id });
      expect(bounded.hold?.code).toBe("inspection-bound");
    } finally {
      await f.cleanup();
    }
  });

  it.each(["progressing", "stalled", "over-cap"] as const)(
    "applies progress-aware scan bounds for %s allocation walks",
    async (scenario) => {
      const f = await managedFixture();

      try {
        const item = await f.allocate();

        const files = Array.from({ length: 320 }, (_, i) =>
          path.join(item.path, String(i).padStart(3, "0")),
        );

        await Promise.all(files.map((file) => fs.writeFile(file, "x")));
        const original = fs.lstat;
        let elapsed = 0;
        let current = 0;
        let batches = 0;
        const clock = vi.spyOn(Date, "now").mockImplementation(() => elapsed);

        const stats = vi
          .spyOn(fs, "lstat")
          .mockImplementation(async (...args) => {
            const file = String(args[0]);

            if (!files.includes(file)) return original(...args);

            if (current === 0) {
              batches++;

              if (scenario === "progressing") elapsed += 760;
              else if (scenario === "stalled" && batches === 3)
                elapsed += DEFAULT_ALLOCATION_STALL_MS + 100;
              else if (scenario === "over-cap" && batches === 3)
                elapsed += DEFAULT_ALLOCATION_MAX_SCAN_MS + 100;
            }

            current++;

            try {
              return await original(...args);
            } finally {
              current--;
            }
          });

        try {
          const result = await f.host.managedInspect({ id: item.id });

          if (scenario === "progressing") {
            expect(result.hold).toBeNull();
            expect(result.snapshot?.entryCount).toBe(321);
            expect(elapsed).toBeGreaterThan(DEFAULT_ALLOCATION_STALL_MS);
          } else {
            expect(result.hold?.code).toBe("inspection-bound");
          }
        } finally {
          stats.mockRestore();
          clock.mockRestore();
        }
      } finally {
        await f.cleanup();
      }
    },
  );

  it("evicts failed volumeIdentity lookups so subsequent inspections recover", async () => {
    let attempts = 0;

    const f = await managedFixture({
      volumeIdentity: async () => {
        attempts++;

        if (attempts === 1)
          throw new Error("Command failed: /usr/sbin/diskutil info -plist");

        return "11111111-1111-4111-8111-111111111111";
      },
    });

    try {
      await expect(f.allocate()).rejects.toThrow("diskutil");
      const recovered = await f.allocate();
      expect(recovered.phase).toBe("allocated");
      expect(attempts).toBeGreaterThanOrEqual(2);
    } finally {
      await f.cleanup();
    }
  });
});
