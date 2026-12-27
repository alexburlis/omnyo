import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MANAGED_HOLDING_MS } from "./managed-contract.js";
import { createManagedHost } from "./managed-host.js";
import {
  managedExact,
  managedFixture,
  TEST_CLOSEOUT,
  TEST_OWNER,
} from "./managed-test-fixture.js";

const volumeIdentity = async () => "135c0e5f-21c1-455f-a136-e7a6a7d73654";

type Fixture = Awaited<ReturnType<typeof managedFixture>>;

async function remount(
  fixture: Fixture,
  mode:
    | "valid"
    | "mixed"
    | "corrupt"
    | "legacy"
    | "foreign"
    | "corrupt-same-device"
    | "root-ctime" = "valid",
) {
  const [item] = await fixture.host.managedList();

  const file = path.join(
    fixture.options.dataDir,
    "managed-cleanup",
    "allocations",
    item!.id + ".json",
  );

  const saved = JSON.parse(await fs.readFile(file, "utf8"));
  const capture = saved.phase.capture;

  const oldDev =
    BigInt(saved.payloadIdentity.dev) +
    (mode === "corrupt-same-device" ? 0n : 1n);

  if (mode === "legacy") delete saved.payloadIdentity.volumeId;
  else saved.payloadIdentity.dev = String(oldDev + 1n);

  if (mode === "foreign")
    saved.payloadIdentity.volumeId = "44c21dda-2ec7-4274-8615-fb2f3be3a98a";

  capture.snapshot.digest = createHash("sha256")
    .update(`remounted-${String(oldDev)}`)
    .digest("hex");

  if (mode === "mixed") delete capture.deviceDigest;

  if (mode === "root-ctime") {
    capture.snapshot.digest = createHash("sha256")
      .update("root-ctime")
      .digest("hex");
    capture.deviceDigest = createHash("sha256")
      .update("root-ctime-device")
      .digest("hex");
    capture.remountedRenamedDigest = createHash("sha256")
      .update("root-ctime-remounted-renamed")
      .digest("hex");
  }

  if (mode === "corrupt" || mode === "corrupt-same-device") {
    capture.snapshot.digest = createHash("sha256")
      .update("corrupt")
      .digest("hex");
    capture.deviceDigest = createHash("sha256")
      .update("corrupt-device")
      .digest("hex");
    capture.renamedDigest = createHash("sha256")
      .update("corrupt-renamed")
      .digest("hex");
    capture.remountedRenamedDigest = createHash("sha256")
      .update("corrupt-remounted-renamed")
      .digest("hex");
  }

  if (item!.phase === "approved")
    saved.hold = {
      code: "snapshot-changed",
      message: "Prior device changed",
      at: Date.now(),
    };
  await fs.writeFile(file, JSON.stringify(saved));
  const [reloaded] = await createManagedHost(fixture.options).managedList();

  return reloaded!;
}

describe("managed approvals after a volume remount", () => {
  it("retries a held approval directly and preserves the purge deadline across remounts", async () => {
    const f = await managedFixture({ volumeIdentity });

    try {
      const item = await f.allocate();
      await fs.writeFile(path.join(item.path, "output"), "retained");
      const approved = await f.approve(item);
      const held = await remount(f);
      expect(held.hold?.code).toBe("snapshot-changed");
      await expect(f.transition(approved, "quarantine")).rejects.toThrow(
        "allocation changed",
      );
      const moved = await f.transition(held, "quarantine");
      expect(moved.phase).toBe("quarantined");
      expect(await fs.readFile(path.join(moved.path, "output"), "utf8")).toBe(
        "retained",
      );
      const after = await remount(f);
      const early = await f.transition(after, "purge");
      expect(early.hold?.code).toBe("holding-period");
      expect(early.quarantinedAt).toBe(moved.quarantinedAt);
      f.advance(MANAGED_HOLDING_MS + 1);
      expect((await f.transition(early, "purge")).phase).toBe("removed");
    } finally {
      await f.cleanup();
    }
  });

  it("keeps the approved fingerprint through inspection, release, review and restore", async () => {
    const f = await managedFixture({ volumeIdentity });

    try {
      const item = await f.allocate();
      await f.host.managedInspect({ id: item.id });
      await f.host.managedOwnerDecision({
        ...managedExact(await remount(f)),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "release",
          closeout: TEST_CLOSEOUT,
          reason: "Done",
        },
      });

      const approved = await f.host.managedReview(
        managedExact(await remount(f)),
      );

      expect(approved.phase).toBe("approved");
      const held = await remount(f);
      const inspected = await f.host.managedInspect({ id: item.id });
      expect(inspected).toEqual({ ...held, hold: null });
      await f.transition(inspected, "quarantine");
      const restored = await f.transition(await remount(f), "restore");
      expect(restored.phase).toBe("kept");
      expect(restored.grant).toBeNull();
    } finally {
      await f.cleanup();
    }
  });

  it.each(["mixed", "corrupt", "legacy", "foreign"] as const)(
    "holds a %s capture without sufficient identity evidence",
    async (mode) => {
      const f = await managedFixture({ volumeIdentity });

      try {
        const item = await f.allocate();
        await fs.writeFile(path.join(item.path, "proof"), "original");
        await f.approve(item);
        const result = await f.transition(await remount(f, mode), "quarantine");
        expect(result.phase).toBe("approved");
        expect(result.hold?.code).toBe(
          mode === "foreign" ? "root-identity" : "snapshot-changed",
        );
        expect(await fs.readFile(path.join(item.path, "proof"), "utf8")).toBe(
          "original",
        );
      } finally {
        await f.cleanup();
      }
    },
  );

  it("protects a same-size edit through an external hard link and revokes approval on inspection", async () => {
    const f = await managedFixture({ volumeIdentity });

    try {
      const item = await f.allocate();
      const external = path.join(f.root, "external");
      await fs.writeFile(external, "before");
      await fs.link(external, path.join(item.path, "output"));
      await f.approve(item);
      const prior = await remount(f);
      await fs.writeFile(external, "edited");
      await fs.utimes(external, 100, 100);
      expect((await f.transition(prior, "quarantine")).hold?.code).toBe(
        "snapshot-changed",
      );
      expect(await f.host.managedInspect({ id: item.id })).toMatchObject({
        phase: "kept",
        grant: null,
      });
      expect(await fs.readFile(path.join(item.path, "output"), "utf8")).toBe(
        "edited",
      );
    } finally {
      await f.cleanup();
    }
  });

  it.each(["busy", "unknown"] as const)(
    "still checks %s process state",
    async (kind) => {
      const f = await managedFixture({
        volumeIdentity,
        inspectProcesses: async () => ({ kind, message: "Held" }),
      });

      try {
        const item = await f.allocate();
        await f.approve(item);
        const result = await f.transition(await remount(f), "quarantine");
        expect(result.phase).toBe("approved");
        expect(result.hold?.code).toBe(
          kind === "busy" ? "process-busy" : "process-inspection-unknown",
        );
        expect((await fs.stat(item.path)).isDirectory()).toBe(true);
      } finally {
        await f.cleanup();
      }
    },
  );

  it("preserves consumer holds after a remount", async () => {
    const f = await managedFixture({ volumeIdentity });

    try {
      const item = await f.allocate();

      const shared = await f.host.managedOwnerDecision({
        ...managedExact(item),
        actorThreadId: TEST_OWNER,
        decision: {
          action: "consumer-register",
          consumerThreadId: "thr_consumer",
        },
      });

      await f.approve(shared);
      const held = await f.transition(await remount(f), "quarantine");
      expect(held.hold?.code).toBe("consumer-hold");
      expect(held.phase).toBe("approved");
    } finally {
      await f.cleanup();
    }
  });

  it("holds an edit made after the remounted tree passes its first check", async () => {
    let output: string | undefined;

    const f = await managedFixture({
      volumeIdentity,
      fault: async (stage) => {
        if (output && stage === "after-intent")
          await fs.writeFile(output, "still working");
      },
    });

    try {
      const item = await f.allocate();
      output = path.join(item.path, "progress");
      await fs.writeFile(output, "started");
      await f.approve(item);
      const stopped = await f.transition(await remount(f), "quarantine");
      expect(stopped.phase).toBe("quarantine-intent");
      expect(stopped.hold?.code).toBe("snapshot-changed");
      expect(await fs.readFile(output, "utf8")).toBe("still working");
    } finally {
      await f.cleanup();
    }
  });

  it.each([
    ["corrupt-same-device", "after-intent", "snapshot-changed"],
    ["root-ctime", "after-intent", "snapshot-changed"],
    ["foreign", "after-rename", "root-identity"],
  ] as const)(
    "holds an interrupted move on a %s mismatch",
    async (mode, fault, code) => {
      const f = await managedFixture({
        volumeIdentity,
        fault: (stage) => {
          if (stage === fault) throw new Error("interrupted");
        },
      });

      try {
        const item = await f.allocate();
        await f.transition(await f.approve(item), "quarantine");
        await remount(f, mode);

        const [result] = await createManagedHost(f.options).managedReconcile({
          id: item.id,
        });

        expect(result?.phase).toBe("quarantine-intent");
        expect(result?.hold?.code).toBe(code);
      } finally {
        await f.cleanup();
      }
    },
  );

  it.each([
    ["quarantine", "after-intent", "approved"],
    ["quarantine", "after-rename", "quarantined"],
    ["restore", "after-intent", "quarantined"],
    ["restore", "after-rename", "kept"],
  ] as const)(
    "checks the surviving tree on interrupted %s %s",
    async (action, fault, expected) => {
      let armed = false;

      const f = await managedFixture({
        volumeIdentity,
        fault: (stage) => {
          if (armed && stage === fault) throw new Error("interrupted");
        },
      });

      try {
        const item = await f.allocate();
        const approved = await f.approve(item);

        const before =
          action === "restore"
            ? await f.transition(approved, "quarantine")
            : approved;

        armed = true;
        const stopped = await f.transition(before, action);
        expect(stopped.phase).toBe(action + "-intent");
        await remount(f);

        const [recovered] = await createManagedHost(f.options).managedReconcile(
          { id: item.id },
        );

        expect(recovered?.phase).toBe(expected);

        if (action === "restore") expect(recovered?.grant).toBeNull();
        expect(recovered?.hold).toBeNull();
      } finally {
        await f.cleanup();
      }
    },
  );
});
