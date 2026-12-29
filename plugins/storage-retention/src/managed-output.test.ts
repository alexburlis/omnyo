import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { expect, it } from "vitest";
import {
  MANAGED_HOLDING_MS,
  type ManagedAllocation,
} from "./managed-contract.js";
import { createManagedHost } from "./managed-host.js";
import {
  managedExact,
  managedFixture,
  TEST_OWNER,
} from "./managed-test-fixture.js";

type Fixture = Awaited<ReturnType<typeof managedFixture>>;

function decision(
  f: Fixture,
  item: ManagedAllocation,
  output: string,
  source?: string,
  action: "verify-outputs" | "release" = "release",
) {
  const closeout = {
    outcome: "success" as const,
    retainedOutputs: [
      {
        path: output,
        sourceRelativePath: source,
        reason: "Final output",
        removalCondition: "User retires it",
      },
    ],
  };

  return f.host.managedOwnerDecision({
    ...managedExact(item),
    actorThreadId: TEST_OWNER,
    decision:
      action === "release"
        ? { action, reason: "Completed", closeout }
        : { action, closeout },
  });
}

it("binds a preview and release to the exact source, rechecks before deletion and protects the final copy after purge", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const source = path.join(item.path, "raw");
    const dest = path.join(f.root, "final.txt");
    await fs.writeFile(source, "alpha");
    await fs.writeFile(dest, "bravo");
    const inspected = await f.host.managedInspect({ id: item.id });
    await expect(decision(f, inspected, dest, "raw")).rejects.toThrow(
      "byte-identical",
    );
    await fs.copyFile(source, dest);
    const preview = await decision(f, inspected, dest, "raw", "verify-outputs");
    expect(preview.grant).toBeNull();
    const expected = createHash("sha256").update("alpha").digest("hex");
    expect(preview.outputPreview?.outputs[0]).toMatchObject({
      sourceRelativePath: "raw",
      sha256: expected,
    });
    const [current] = await f.host.managedList({ id: item.id });
    expect(current?.revision).toBe(inspected.revision);
    expect(current?.outputVerification).toBeUndefined();
    expect(current?.outputPreview).toBeUndefined();
    await fs.writeFile(dest, "bravo");
    await expect(decision(f, inspected, dest, "raw")).rejects.toThrow(
      "byte-identical",
    );
    await fs.copyFile(source, dest);
    const released = await decision(f, inspected, dest, "raw");
    expect(released.outputVerification?.outputs).toEqual(
      preview.outputPreview?.outputs,
    );
    const reviewed = await f.host.managedReview(managedExact(released));
    const held = await f.transition(reviewed, "quarantine");
    expect(held.phase).toBe("quarantined");
    f.advance(MANAGED_HOLDING_MS + 1);

    const revoked = await f.host.managedOwnerDecision({
      ...managedExact(held),
      actorThreadId: TEST_OWNER,
      decision: { action: "owner-unarchived" },
    });

    expect(revoked.revocation?.reason).toBe("owner-unarchived");
    await expect(decision(f, revoked, dest)).rejects.toThrow(
      "sourceRelativePath",
    );
    const renewed = await decision(f, revoked, dest, "raw");
    expect(renewed.grant?.recovery).toBe(true);
    expect(renewed.reviewedAt).toBeNull();
    expect(renewed.quarantinedAt).toBeGreaterThan(held.quarantinedAt!);
    const approved = await f.host.managedReview(managedExact(renewed));
    const early = await f.transition(approved, "purge");
    expect(early.hold?.code).toBe("holding-period");
    f.advance(MANAGED_HOLDING_MS + 1);
    const ready = await f.host.managedInspect({ id: item.id });
    expect((await f.transition(ready, "purge")).phase).toBe("removed");
    const restarted = createManagedHost(f.options);
    expect(await restarted.managedList(null)).toEqual([]);
    expect(await restarted.managedKeeperPaths()).toContain(dest);
    expect(await fs.readFile(dest, "utf8")).toBe("alpha");

    const receipt = path.join(
      f.options.dataDir,
      "managed-cleanup",
      "output-receipts",
      item.id + ".json",
    );

    expect(
      JSON.parse(await fs.readFile(receipt, "utf8")).verification.outputs[0]
        .sha256,
    ).toBe(expected);
    await fs.writeFile(receipt, "{}");
    await expect(restarted.managedKeeperPaths()).rejects.toThrow();
  } finally {
    await f.cleanup();
  }
});

it("keeps a later source when its copy disappears after the first unlink", async () => {
  let copiesGone = 0;
  let dest = "";

  const f = await managedFixture({
    fault: async (event) => {
      if (event === "after-unlink" && copiesGone++ === 0) await fs.unlink(dest);
    },
  });

  try {
    const item = await f.allocate();
    dest = path.join(f.root, "saved");
    await fs.writeFile(path.join(item.path, "z-first"), "temporary");
    await fs.writeFile(path.join(item.path, "a-last"), "unique");
    await fs.writeFile(dest, "unique");
    const current = await f.host.managedInspect({ id: item.id });

    const approved = await f.host.managedReview(
      managedExact(await decision(f, current, dest, "a-last")),
    );

    const quarantine = await f.transition(approved, "quarantine");
    f.advance(MANAGED_HOLDING_MS + 1);
    const result = await f.transition(quarantine, "purge");
    expect(result.phase).toBe("purge-intent");
    expect(result.hold).not.toBeNull();
    expect(
      await fs.readFile(path.join(quarantine.path, "a-last"), "utf8"),
    ).toBe("unique");
  } finally {
    await f.cleanup();
  }
});

it("checks directory names and nested bytes and detects changes after approval", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const source = path.join(item.path, "tree");
    const dest = path.join(f.root, "renamed");
    await fs.mkdir(source);
    await fs.mkdir(dest);
    await fs.writeFile(path.join(source, "a"), "data");
    await fs.writeFile(path.join(dest, "b"), "data");
    const inspected = await f.host.managedInspect({ id: item.id });
    await expect(decision(f, inspected, dest, "tree")).rejects.toThrow(
      "byte-identical",
    );
    await fs.rename(path.join(dest, "b"), path.join(dest, "a"));

    const approved = await f.host.managedReview(
      managedExact(await decision(f, inspected, dest, "tree")),
    );

    await fs.writeFile(path.join(dest, "a"), "more");
    const result = await f.transition(approved, "quarantine");
    expect(result.hold?.code).toBe("keeper-mismatch");
    expect(await fs.readFile(path.join(source, "a"), "utf8")).toBe("data");
  } finally {
    await f.cleanup();
  }
});

it("refuses path escapes, other allocations, aliases, empty copies and unprotected chat destinations", async () => {
  const f = await managedFixture();

  try {
    const item = await f.allocate();
    const other = await f.allocate("other");
    const src = path.join(item.path, "source");
    const dest = path.join(f.root, "copy");
    const chat = path.join(f.root, "thread-storage", TEST_OWNER);
    await fs.mkdir(chat, { recursive: true });
    await fs.writeFile(src, "safe");
    await fs.copyFile(src, dest);
    await fs.symlink(src, path.join(item.path, "alias"));
    const inspected = await f.host.managedInspect({ id: item.id });

    for (const source of [
      "../source",
      "/absolute",
      "a//b",
      "a/./b",
      "a\\..\\b",
      "alias",
    ])
      await expect(decision(f, inspected, dest, source)).rejects.toThrow();
    await expect(decision(f, inspected, other.path)).rejects.toThrow(
      "managed scratch",
    );
    const keeper = path.join(chat, "proof.txt");
    const nested = path.join(chat, "thread-storage", TEST_OWNER);
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, "storage-retention.json"), "{}");
    await fs.copyFile(src, path.join(nested, "proof.txt"));
    await expect(
      decision(f, inspected, path.join(nested, "proof.txt"), "source"),
    ).rejects.toThrow("storage-retention.json");
    const excluded = path.join(f.root, ".env");
    await fs.copyFile(src, excluded);
    await expect(decision(f, inspected, excluded)).rejects.toThrow(
      "Credential stores",
    );
    await fs.copyFile(src, keeper);
    await expect(decision(f, inspected, keeper, "source")).rejects.toThrow(
      "storage-retention.json",
    );
    await fs.writeFile(path.join(chat, "storage-retention.json"), "{}");
    await fs.link(src, path.join(f.root, "link"));
    const linked = await f.host.managedInspect({ id: item.id });
    await expect(
      decision(f, linked, path.join(f.root, "link"), "source"),
    ).rejects.toThrow("independent");
    await fs.writeFile(path.join(item.path, "empty"), "");
    await fs.writeFile(dest, "");
    const next = await f.host.managedInspect({ id: item.id });
    await expect(decision(f, next, dest, "empty")).rejects.toThrow("nonempty");
    expect(
      (await decision(f, next, keeper)).outputVerification?.outputs,
    ).toEqual([{ path: keeper }]);
  } finally {
    await f.cleanup();
  }
});
