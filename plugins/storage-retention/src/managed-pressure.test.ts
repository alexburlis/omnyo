import { volumeSpace } from "omnyo-environment-provider-host/storage-guard";
import { statfsSync } from "node:fs";
import { mkdir, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { createManagedHost } from "./managed-host.js";
import {
  managedFixture,
  managedExact,
  TEST_HOST,
  TEST_OWNER,
  TEST_STORAGE,
  TEST_CLOSEOUT,
} from "./managed-test-fixture.js";

vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();

  return { ...fs, statfsSync: vi.fn(fs.statfsSync) };
});

async function stableCapacity(home: string) {
  const space = await statfs(home, { bigint: true });
  const meter = vi.mocked(statfsSync);
  meter.mockReturnValue(space);
  onTestFinished(() => {
    meter.mockReset();
  });

  return {
    available: Number(space.bavail * space.bsize),
    consume(bytes: number) {
      meter.mockReturnValue({
        ...space,
        bavail: space.bavail - BigInt(Math.ceil(bytes / Number(space.bsize))),
      });
    },
  };
}

async function pressureFixture(fault?: Parameters<typeof managedFixture>[0]) {
  const f = await managedFixture(fault);
  onTestFinished(f.cleanup);
  const space = await statfs(f.home);
  const available = space.bavail * space.bsize;
  const budgetBytes = Math.floor(available / 10);
  const config = join(f.home, ".omnyo");
  await mkdir(config);
  vi.stubEnv("OMNYO_DATA_DIR", config);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  await writeFile(
    join(config, "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: Math.floor(available * 0.85),
      buildExpectedBytes: 1,
      vmInstallationBytes: Number.MAX_SAFE_INTEGER,
      swapHeadroomBytes: 0,
    }),
  );

  const request = {
    hostId: TEST_HOST,
    ownerThreadId: TEST_OWNER,
    projectId: null,
    requestKey: "one",
    purpose: "Build fixture",
    disposition: "disposable-when-owner-ends",
    storage: { ...TEST_STORAGE, role: "build", budgetBytes },
  } as const;

  return { f, request, budgetBytes };
}

it("applies the percentage guard to scratch creation and extension and keeps the VM staging check", async () => {
  const { f, request, budgetBytes } = await pressureFixture();
  const directory = join(f.home, ".omnyo");
  await writeFile(
    join(directory, "storage-admission.json"),
    JSON.stringify({
      minimumFreeBytes: Number.MAX_SAFE_INTEGER - 1,
      buildExpectedBytes: 1,
    }),
  );
  await writeFile(
    join(directory, "storage-guard.json"),
    JSON.stringify({ minimumFreePercent: 1 }),
  );
  const space = await volumeSpace(f.home);

  if (space.available * 100n < space.total) {
    await expect(f.host.managedAllocate(request)).rejects.toThrow(/1%/);

    return;
  }

  const first = await f.host.managedAllocate(request);
  await expect(
    f.host.managedOwnerDecision({
      ...managedExact(first),
      actorThreadId: TEST_OWNER,
      decision: {
        action: "budget-extend",
        budgetBytes: budgetBytes + 1,
        reason: "Extend within available space",
      },
    }),
  ).resolves.toMatchObject({ storage: { budgetBytes: budgetBytes + 1 } });
  await expect(
    f.host.managedAllocate({
      ...request,
      requestKey: "vm",
      storage: { ...request.storage, role: "vm-install" },
    }),
  ).rejects.toMatchObject({ code: "STORAGE_PRESSURE" });
});

it("keeps a budget across restart, replaces it on extension and returns it after closeout", async () => {
  const { f, request, budgetBytes } = await pressureFixture();
  const first = await f.host.managedAllocate(request);
  const restarted = createManagedHost(f.options);
  expect((await restarted.managedAllocate(request)).id).toBe(first.id);
  const second = { ...request, requestKey: "two" };
  await expect(restarted.managedAllocate(second)).rejects.toMatchObject({
    code: "STORAGE_PRESSURE",
  });

  const extended = await restarted.managedOwnerDecision({
    ...managedExact(first),
    actorThreadId: TEST_OWNER,
    decision: {
      action: "budget-extend",
      budgetBytes: budgetBytes + 1,
      reason: "One more byte",
    },
  });

  const inspected = await restarted.managedInspect({ id: extended.id });
  await restarted.managedOwnerDecision({
    ...managedExact(inspected),
    actorThreadId: TEST_OWNER,
    decision: {
      action: "release",
      reason: "Build completed",
      closeout: TEST_CLOSEOUT,
    },
  });
  await expect(
    restarted.managedAllocate({
      ...second,
      storage: { ...second.storage, role: "vm-install" },
    }),
  ).rejects.toMatchObject({ code: "STORAGE_PRESSURE" });
  await expect(restarted.managedAllocate(second)).resolves.toMatchObject({
    phase: "allocated",
  });
});

it("returns the reserved bytes after a fault before the ticket completes", async () => {
  const { f, request } = await pressureFixture({
    fault: () => {
      throw new Error("fixture failure");
    },
  });

  await expect(f.host.managedAllocate(request)).rejects.toThrow(
    "fixture failure",
  );
  const host = createManagedHost({ ...f.options, fault: undefined });
  await expect(
    host.managedAllocate({ ...request, requestKey: "retry" }),
  ).resolves.toMatchObject({ phase: "allocated" });
});

it("releases active reservation on keep and counts only unconsumed budget headroom on reuse", async () => {
  const f = await managedFixture();
  onTestFinished(f.cleanup);
  const { available } = await stableCapacity(f.home);
  const budgetBytes = 1_500_000;
  const headroomBytes = 2_000_000;
  const config = join(f.home, ".omnyo");
  await mkdir(config);
  vi.stubEnv("OMNYO_DATA_DIR", config);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  await writeFile(
    join(config, "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: Math.max(1, available - headroomBytes),
      buildExpectedBytes: 1,
      vmInstallationBytes: Number.MAX_SAFE_INTEGER,
      swapHeadroomBytes: 0,
    }),
  );

  const request = {
    hostId: TEST_HOST,
    ownerThreadId: TEST_OWNER,
    projectId: null,
    requestKey: "one",
    purpose: "Keep & reuse fixture",
    disposition: "disposable-when-owner-ends",
    storage: { ...TEST_STORAGE, role: "build", budgetBytes },
  } as const;

  const allocated = await f.host.managedAllocate(request);
  const second = { ...request, requestKey: "two" };

  await expect(f.host.managedAllocate(second)).rejects.toMatchObject({
    code: "STORAGE_PRESSURE",
  });

  const kept = await f.host.managedOwnerDecision({
    ...managedExact(allocated),
    actorThreadId: TEST_OWNER,
    decision: {
      action: "keep",
      reason: "Retain on disk until needed",
    },
  });

  expect(kept.phase).toBe("kept");

  const allocatedSecond = await f.host.managedAllocate(second);
  expect(allocatedSecond.phase).toBe("allocated");

  const inspectedSecond = await f.host.managedInspect({
    id: allocatedSecond.id,
  });

  await f.host.managedOwnerDecision({
    ...managedExact(inspectedSecond),
    actorThreadId: TEST_OWNER,
    decision: {
      action: "release",
      reason: "Done",
      closeout: TEST_CLOSEOUT,
    },
  });

  const written = new Uint8Array(Math.floor(budgetBytes * 0.6));
  const payloadFile = join(kept.path, "artifact.bin");
  await writeFile(payloadFile, written);

  const inspected = await f.host.managedInspect({ id: kept.id });

  const reused = await f.host.managedOwnerDecision({
    ...managedExact(inspected),
    actorThreadId: TEST_OWNER,
    decision: {
      action: "reuse",
      reason: "Append more artifacts",
    },
  });

  expect(reused.phase).toBe("kept");

  const { DatabaseSync } = await import("node:sqlite");

  const database = new DatabaseSync(
    join(f.home, ".omnyo", "storage-reservations.sqlite"),
  );

  const claim = database
    .prepare("SELECT bytes FROM claims WHERE job = ?")
    .get(kept.id) as { bytes: number } | undefined;

  database.close();

  expect(claim).toBeDefined();
  expect(claim!.bytes).toBeLessThanOrEqual(budgetBytes - written.byteLength);
  expect(claim!.bytes).toBeGreaterThan(0);
});

it("does not double-count written managed scratch bytes against subsequent allocations", async () => {
  const f = await managedFixture();
  onTestFinished(f.cleanup);
  const { available, consume } = await stableCapacity(f.home);
  const budgetBytes = 2_000_000;
  const writtenBytes = 1_200_000;
  const config = join(f.home, ".omnyo");
  await mkdir(config);
  vi.stubEnv("OMNYO_DATA_DIR", config);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  await writeFile(
    join(config, "storage-pressure.json"),
    JSON.stringify({
      minimumFreeBytes: Math.max(1, available - 2_600_000),
      buildExpectedBytes: 1,
      vmInstallationBytes: Number.MAX_SAFE_INTEGER,
      swapHeadroomBytes: 0,
    }),
  );

  const first = await f.host.managedAllocate({
    hostId: TEST_HOST,
    ownerThreadId: TEST_OWNER,
    projectId: null,
    requestKey: "first-written",
    purpose: "Writes 60% of budget",
    disposition: "disposable-when-owner-ends",
    storage: { ...TEST_STORAGE, role: "build", budgetBytes },
  });

  await writeFile(join(first.path, "blob.bin"), new Uint8Array(writtenBytes));
  consume(writtenBytes);

  const second = await f.host.managedAllocate({
    hostId: TEST_HOST,
    ownerThreadId: TEST_OWNER,
    projectId: null,
    requestKey: "second-fits",
    purpose: "Fits remaining headroom without double-counting",
    disposition: "disposable-when-owner-ends",
    storage: { ...TEST_STORAGE, role: "build", budgetBytes: 400_000 },
  });

  expect(second.phase).toBe("allocated");

  await expect(
    f.host.managedAllocate({
      hostId: TEST_HOST,
      ownerThreadId: TEST_OWNER,
      projectId: null,
      requestKey: "third-exceeds",
      purpose: "Exceeds actual remaining headroom",
      disposition: "disposable-when-owner-ends",
      storage: { ...TEST_STORAGE, role: "build", budgetBytes: 800_000 },
    }),
  ).rejects.toMatchObject({ code: "STORAGE_PRESSURE" });
});

it("keeps the existing scratch claim when the combined reserve blocks an extension", async () => {
  const { f, request, budgetBytes } = await pressureFixture();
  const guard = join(f.home, ".omnyo", "storage-guard.json");
  await writeFile(
    guard,
    JSON.stringify({ minimumFreePercent: 1, reserveBytes: budgetBytes }),
  );
  const first = await f.host.managedAllocate(request);
  await expect(
    f.host.managedOwnerDecision({
      ...managedExact(first),
      actorThreadId: TEST_OWNER,
      decision: {
        action: "budget-extend",
        budgetBytes: budgetBytes * 2,
        reason: "Attempt larger budget",
      },
    }),
  ).rejects.toMatchObject({ code: "STORAGE_PRESSURE" });
  await expect(
    f.host.managedAllocate({ ...request, requestKey: "second" }),
  ).rejects.toMatchObject({ code: "STORAGE_PRESSURE" });
  expect(await f.host.managedList()).toEqual([first]);
});
