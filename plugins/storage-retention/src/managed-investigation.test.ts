import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import { MANAGED_HOLDING_MS } from "./managed-contract.js";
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

async function legacyApproval(
  f: Fixture,
  extra?: (payload: string) => Promise<void>,
) {
  const item = await f.allocate();
  const thread = path.join(f.root, "thread-storage", TEST_OWNER);
  const marker = path.join(thread, "storage-retention.json");
  const file = recordPath(f, item);
  const src = path.join(item.path, "stage");
  const dest = path.join(thread, "published");
  const bundle = path.join(f.root, "bundle");
  const source = path.join(item.path, "renamed");
  await fs.mkdir(thread, { recursive: true });
  await fs.writeFile(marker, "{}");
  await fs.mkdir(src);
  await fs.writeFile(path.join(src, "leaf"), "folder result");
  await fs.cp(src, bundle, { recursive: true });
  await fs.writeFile(source, "saved");
  await fs.writeFile(path.join(item.path, "temporary"), "other");
  await fs.copyFile(source, dest);
  await extra?.(item.path);
  const current = await f.host.managedInspect({ id: item.id });

  const proposed = await f.host.managedOwnerDecision({
    ...managedExact(current),
    actorThreadId: TEST_OWNER,
    decision: {
      action: "release",
      reason: "Completed",
      producer: { revision: current.revision, binding: "a".repeat(64) },
      closeout: {
        outcome: "success",
        retainedOutputs: [dest, bundle].map((target) => ({
          path: target,
          reason: "Final result",
          removalCondition: "Retired by owner",
        })),
      },
    },
  });

  const approved = await f.host.managedReview(managedExact(proposed));
  const before = await legacy(f, approved);

  return {
    exact: managedExact(approved),
    file,
    before,
    dest,
    bundle,
    source,
    marker,
  };
}

it.each(["native-release", "owner-ended"])(
  "rebuilds %s file and directory receipts once and restarts review without touching the payload",
  async (kind) => {
    const f = await managedFixture({
      volumeIdentity: async () => "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    });

    try {
      const { exact, file, before, dest, bundle, source } =
        await legacyApproval(f);

      const saved = JSON.parse(before.toString("utf8"));

      if (kind === "owner-ended") {
        saved.phase.authority.grant = {
          kind,
          at: saved.phase.authority.grant.at,
        };
        saved.payloadIdentity.dev = String(
          BigInt(saved.payloadIdentity.dev) + 1n,
        );
        saved.phase.capture.snapshot.digest = "e".repeat(64);
        exact.snapshotDigest = saved.phase.capture.snapshot.digest;
        await fs.writeFile(file, JSON.stringify(saved));
      }

      const original = await fs.readFile(file);
      const host = createManagedHost(f.options);
      const preview = await host.managedReceiptPreview(exact);
      expect(preview.allocation.phase).toBe("approved");
      expect(preview.outputs).toEqual([
        {
          path: dest,
          sourceRelativePath: "renamed",
          sha256: createHash("sha256").update("saved").digest("hex"),
        },
        {
          path: bundle,
          sourceRelativePath: "stage",
          sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
        },
      ]);
      expect(await fs.readFile(file)).toEqual(original);
      f.advance(1000);
      const request = { ...exact, previewDigest: preview.digest };
      const repaired = await host.managedReceiptRepair(request);
      expect(repaired).toMatchObject({
        phase: "proposed",
        revision: exact.revision + 1,
        grant: { ...saved.phase.authority.grant, recovery: true },
        reason: saved.reason,
        reviewedAt: null,
        quarantinedAt: null,
        snapshot: { digest: exact.snapshotDigest },
        outputVerification: { version: 1, outputs: preview.outputs },
      });
      expect(repaired.closeout?.retainedOutputs).toEqual(
        preview.outputs.map(({ sourceRelativePath }, index) => ({
          ...saved.closeout.retainedOutputs[index],
          sourceRelativePath,
        })),
      );
      expect(await fs.readFile(source, "utf8")).toBe("saved");
      expect(await fs.readFile(dest, "utf8")).toBe("saved");
      await expect(host.managedReceiptRepair(request)).rejects.toThrow(
        "allocation changed",
      );
      const restarted = createManagedHost(f.options);
      const renewed = managedExact(repaired);
      await expect(restarted.managedReceiptPreview(renewed)).rejects.toThrow(
        "approved legacy",
      );
      expect(await restarted.managedInvestigate(renewed)).toMatchObject({
        receipt: "match",
        matched: 2,
        unaccounted: 1,
        integrity: "complete",
      });
      const reviewed = await restarted.managedReview(renewed);
      const held = await f.transition(reviewed, "quarantine");
      expect(held.phase).toBe("quarantined");
      expect(held.purgeEligibleAt).toBe(
        held.quarantinedAt! + MANAGED_HOLDING_MS,
      );
    } finally {
      await f.cleanup();
    }
  },
);

it("binds the entire legacy grant, stored identities and output mappings to the preview", async () => {
  const f = await managedFixture();

  try {
    const { exact, file, before, dest, bundle, marker } =
      await legacyApproval(f);

    const preview = await f.host.managedReceiptPreview(exact);
    const request = { ...exact, previewDigest: preview.digest };
    const saved = JSON.parse(before.toString("utf8"));
    saved.phase.authority.grant.producer.binding = "b".repeat(64);
    await fs.writeFile(file, JSON.stringify(saved));
    await expect(f.host.managedReceiptRepair(request)).rejects.toThrow(
      "preview changed",
    );

    const fields = await Promise.all(
      [dest, bundle].map(async (target) => {
        const stats = await fs.lstat(target, { bigint: true });

        return [
          target,
          String(stats.ino),
          String(stats.ctimeNs),
          String(stats.size),
        ];
      }),
    );

    saved.keeperDigest = createHash("sha256")
      .update(JSON.stringify(fields))
      .digest("hex");
    await fs.writeFile(file, JSON.stringify(saved));
    await expect(f.host.managedReceiptPreview(exact)).rejects.toThrow(
      "identities",
    );
    await fs.writeFile(file, before);
    await fs.unlink(marker);
    await expect(f.host.managedReceiptRepair(request)).rejects.toThrow(
      "storage-retention.json",
    );
    await fs.writeFile(marker, "{}");
    await fs.rename(dest, dest + ".old");
    await fs.copyFile(dest + ".old", dest);
    await expect(f.host.managedReceiptRepair(request)).rejects.toThrow(
      "identities",
    );
    expect(await fs.readFile(file)).toEqual(before);
  } finally {
    await f.cleanup();
  }
});

it("does not save a receipt if the retained bytes change during the final process check", async () => {
  const f = await managedFixture();

  try {
    const { exact, file, before, dest } = await legacyApproval(f);
    const preview = await f.host.managedReceiptPreview(exact);
    let inspections = 0;

    const host = createManagedHost({
      ...f.options,
      inspectProcesses: async () => {
        if (++inspections === 2) await fs.writeFile(dest, "other");

        return { kind: "idle" };
      },
    });

    await expect(
      host.managedReceiptRepair({ ...exact, previewDigest: preview.digest }),
    ).rejects.toThrow("byte-identical");
    expect(await fs.readFile(file)).toEqual(before);
  } finally {
    await f.cleanup();
  }
});

it.each(["ambiguous", "sensitive", "symlink"])(
  "rejects a legacy receipt with %s scratch contents",
  async (kind) => {
    const f = await managedFixture();

    try {
      const { exact, file, before } = await legacyApproval(
        f,
        async (payload) => {
          if (kind === "symlink")
            await fs.symlink("renamed", path.join(payload, "alias"));
          else
            await fs.writeFile(
              path.join(payload, kind === "sensitive" ? ".env" : "duplicate"),
              "saved",
            );
        },
      );

      await expect(f.host.managedReceiptPreview(exact)).rejects.toThrow(
        kind === "ambiguous" ? "unique" : "Unsafe scratch",
      );
      expect(await fs.readFile(file)).toEqual(before);
    } finally {
      await f.cleanup();
    }
  },
);

it("rejects uncertain process evidence, stale snapshots, and ineligible owner decisions without migration", async () => {
  const f = await managedFixture();

  try {
    const { exact, file, before, source } = await legacyApproval(f);
    const preview = await f.host.managedReceiptPreview(exact);
    const request = { ...exact, previewDigest: preview.digest };

    const unknown = createManagedHost({
      ...f.options,
      inspectProcesses: async () => ({
        kind: "unknown",
        message: "Probe unavailable",
      }),
    });

    await expect(unknown.managedReceiptRepair(request)).rejects.toThrow(
      "Probe unavailable",
    );
    const saved = JSON.parse(before.toString("utf8"));
    const { phase, closeout } = saved;
    const { authority } = phase;

    for (const change of [
      { phase: { ...phase, authority: { ...authority, reviewedAt: null } } },
      {
        phase: {
          ...phase,
          authority: { ...authority, grant: { kind: "native-release", at: 1 } },
        },
      },
      { hold: { code: "busy", message: "Held", at: 1 } },
      { consumers: [{ threadId: "thr_consumer", releasedAt: null }] },
      { closeout: { ...closeout, outcome: "failure" } },
      {
        closeout: {
          ...closeout,
          retainedOutputs: closeout.retainedOutputs.map((entry: object) => ({
            ...entry,
            sourceRelativePath: "renamed",
          })),
        },
      },
      { outputVerification: { version: 1, verifiedAt: 1, outputs: [] } },
      {
        storage: {
          ...saved.storage,
          expectedOutputs: [path.join(f.root, "absent")],
        },
      },
      { keeperDigest: undefined },
    ]) {
      const record = JSON.stringify({ ...saved, ...change });
      await fs.writeFile(file, record);
      await expect(f.host.managedReceiptPreview(exact)).rejects.toThrow();
      expect(await fs.readFile(file, "utf8")).toBe(record);
    }

    await fs.writeFile(file, before);
    await fs.writeFile(source, "different");
    await expect(f.host.managedReceiptRepair(request)).rejects.toThrow(
      "snapshot changed",
    );
    expect(await fs.readFile(file)).toEqual(before);
  } finally {
    await f.cleanup();
  }
});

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
