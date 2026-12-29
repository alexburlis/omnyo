import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { createManagedHost } from "./managed-host.js";
import {
  managedExact,
  managedFixture,
  TEST_OWNER,
} from "./managed-test-fixture.js";

type Fixture = Awaited<ReturnType<typeof managedFixture>>;

type Allocation = Awaited<ReturnType<Fixture["allocate"]>>;

async function withdraw(
  f: Fixture,
  item: Allocation,
  destination: string,
  source?: string,
) {
  const observed = await f.host.managedInspect({ id: item.id });

  const proposed = await f.host.managedOwnerDecision({
    ...managedExact(observed),
    actorThreadId: TEST_OWNER,
    decision: {
      action: "release",
      reason: "Finished",
      closeout: {
        outcome: "success",
        retainedOutputs: [
          {
            sourceRelativePath: source,
            path: destination,
            reason: "Final result",
            removalCondition: "Retired by owner",
          },
        ],
      },
    },
  });

  const revoked = await f.host.managedOwnerDecision({
    ...managedExact(proposed),
    actorThreadId: TEST_OWNER,
    decision: { action: "owner-unarchived" },
  });

  return managedExact(revoked);
}

function recordPath(f: Fixture, item: Allocation) {
  return path.join(
    f.options.dataDir,
    "managed-cleanup",
    "allocations",
    item.id + ".json",
  );
}

async function legacy(f: Fixture, item: Allocation) {
  const file = recordPath(f, item);
  const manifest = JSON.parse(await fs.readFile(file, "utf8"));
  delete manifest.outputVerification;
  delete manifest.revocation;
  manifest.version = 1;
  await fs.writeFile(file, JSON.stringify(manifest));

  return fs.readFile(file);
}

it("reconstructs evidence from bytes independent of names, without migrating or releasing legacy scratch", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const dest = path.join(f.root, "result.csv");
    const source = path.join(item.path, "renamed");
    await fs.writeFile(source, "abc");
    await fs.writeFile(path.join(item.path, "result.csv"), "xyz");
    await fs.copyFile(source, dest);
    const exact = await withdraw(f, item, dest);
    const before = await legacy(f, item);
    const host = createManagedHost(f.options);
    expect(await host.managedInvestigate(exact)).toMatchObject({
      declared: 1,
      matched: 1,
      receipt: "match",
      protection: "protected",
      snapshotMatches: true,
      idle: true,
      unaccounted: 1,
      unsafeEntries: 0,
      integrity: "complete",
    });
    await fs.rename(dest, dest + ".old");
    await fs.copyFile(dest + ".old", dest);
    expect(await host.managedInvestigate(exact)).toMatchObject({
      receipt: "different",
      matched: 1,
    });
    await fs.writeFile(dest, "123");
    expect(await host.managedInvestigate(exact)).toMatchObject({
      matched: 0,
      unaccounted: 2,
      integrity: "incomplete",
    });
    expect(await fs.readFile(recordPath(f, item))).toEqual(before);
    expect(await fs.readFile(source, "utf8")).toBe("abc");
    expect(
      await fs.readdir(path.join(f.options.dataDir, "managed-cleanup")),
    ).not.toContain("output-receipts");
  } finally {
    await f.cleanup();
  }
});

it("requires a coherent tree and never assigns an ambiguous historical source", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const dest = path.join(f.root, "tree");
    const source = path.join(item.path, "out");
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, "leaf"), "same");
    await fs.cp(source, dest, { recursive: true });
    await fs.cp(source, path.join(item.path, "replica"), { recursive: true });
    const exact = await withdraw(f, item, dest);
    await legacy(f, item);
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      matched: 1,
      unaccounted: 2,
    });
    await fs.rename(path.join(dest, "leaf"), path.join(dest, "other"));
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      matched: 0,
      integrity: "incomplete",
    });
  } finally {
    await f.cleanup();
  }
});

it("matches saved direct output bytes, distinguishes metadata drift and requires thread protection", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const dir = path.join(f.root, "thread-storage", TEST_OWNER);
    await fs.mkdir(dir, { recursive: true });
    const marker = path.join(dir, "storage-retention.json");
    const dest = path.join(dir, "result");
    await fs.writeFile(marker, "{}");
    await fs.writeFile(dest, "abc");
    const exact = await withdraw(f, item, dest);
    await fs.rename(dest, dest + ".old");
    await fs.copyFile(dest + ".old", dest);
    await fs.unlink(marker);
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      receipt: "metadata-only",
      matched: 1,
      protection: "missing",
    });
    await fs.writeFile(dest, "xyz");
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      receipt: "different",
      matched: 0,
      integrity: "changed",
    });
    await fs.unlink(dest);
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      receipt: "missing",
      matched: 0,
      integrity: "incomplete",
    });
    await expect(fs.stat(marker)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await f.cleanup();
  }
});

it("does not substitute an unrelated duplicate for a changed mapped file", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const dest = path.join(f.root, "result");
    const source = path.join(item.path, "source");
    await fs.writeFile(source, "approved");
    await fs.copyFile(source, dest);
    await fs.copyFile(source, path.join(item.path, "duplicate"));
    const exact = await withdraw(f, item, dest, "source");
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      matched: 1,
      unaccounted: 1,
      snapshotMatches: true,
    });
    await fs.writeFile(source, "modified");
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      snapshotMatches: false,
      matched: 0,
      integrity: "changed",
    });
    await expect(
      f.host.managedInvestigate({ ...exact, revision: exact.revision + 1 }),
    ).rejects.toThrow("allocation changed");
  } finally {
    await f.cleanup();
  }
});

it("rejects linked children and ambiguous names before accepting a directory copy", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const dest = path.join(f.root, "result");
    const source = path.join(item.path, "folder");
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, "report"), "final");
    await fs.cp(source, dest, { recursive: true });
    const exact = await withdraw(f, item, dest, "folder");
    const linked = path.join(dest, "link");
    await fs.link(path.join(dest, "report"), linked);
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      matched: 0,
      unsafeEntries: 1,
    });
    await fs.unlink(linked);
    await fs.writeFile(path.join(source, "\uFFFD"), "other");
    expect(await f.host.managedInvestigate(exact)).toMatchObject({
      matched: 0,
      snapshotMatches: false,
      unsafeEntries: 1,
    });
  } finally {
    await f.cleanup();
  }
});

it("discards a stale probe when the recorded owner decision changes during inspection", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const dest = path.join(f.root, "result");
    await fs.writeFile(dest, "fixture");
    await fs.copyFile(dest, path.join(item.path, "original"));
    const exact = await withdraw(f, item, dest, "original");

    const host = createManagedHost({
      ...f.options,
      inspectProcesses: async () => {
        await f.host.managedOwnerDecision({
          ...exact,
          actorThreadId: TEST_OWNER,
          decision: { action: "keep", reason: "Owner resumed" },
        });

        return { kind: "idle" };
      },
    });

    await expect(host.managedInvestigate(exact)).rejects.toThrow(
      "changed during investigation",
    );
    const [current] = await f.host.managedList({ id: item.id });
    expect(current?.revocation?.reason).toBe("keep");
    expect(current?.grant).toBeNull();
  } finally {
    await f.cleanup();
  }
});

it("excludes links and protected data, and never treats failed process evidence or a bounded scan as idle proof", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const dest = path.join(f.root, "result");
    await fs.writeFile(dest, "fixture");
    await fs.copyFile(dest, path.join(item.path, ".env"));
    await fs.symlink(dest, path.join(item.path, "symbolic"));
    const exact = await withdraw(f, item, dest);
    const before = await legacy(f, item);

    const host = createManagedHost({
      ...f.options,
      inspectProcesses: async () => ({
        kind: "unknown",
        message: "Probe unavailable",
      }),
    });

    expect(await host.managedInvestigate(exact)).toMatchObject({
      idle: false,
      matched: 0,
      unsafeEntries: 2,
      integrity: "incomplete",
    });
    const bounded = createManagedHost({ ...f.options, maxEntries: 1 });
    expect(await bounded.managedInvestigate(exact)).toMatchObject({
      integrity: "unavailable",
      snapshotMatches: false,
    });
    await expect(
      host.managedInvestigate(exact, AbortSignal.abort()),
    ).rejects.toThrow();
    expect(await fs.readFile(recordPath(f, item))).toEqual(before);
  } finally {
    await f.cleanup();
  }
});
