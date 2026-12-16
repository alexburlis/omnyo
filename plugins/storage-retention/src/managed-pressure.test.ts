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
