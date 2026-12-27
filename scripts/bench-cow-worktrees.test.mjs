import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { benchmark } from "./bench-cow-worktrees.mjs";

async function setup(t, overrides = {}) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), "cow-test-"));
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  await fs.writeFile(path.join(parent, "sentinel"), "owned by caller");
  const retired = [];

  const storage = async (images) =>
    new Map(
      images.map((image, index) => [
        image,
        {
          privateBytes: index + 1,
          privateBytesSource: index ? "allocated-blocks" : "apfs-private-size",
        },
      ]),
    );

  const engine = {
    async prepareBaseImage() {
      return {};
    },
    async forkWorkspace({ targetPath }) {
      await fs.mkdir(targetPath, { recursive: true });

      return {
        instanceId: path.basename(path.dirname(targetPath)),
        worktreePath: targetPath,
        imagePath: targetPath,
      };
    },
    async status() {
      return { selectedBackend: { supported: false } };
    },
    async retireWorkspace({ targetOrId }) {
      retired.push(targetOrId);
    },
    async pruneBases() {},
    ...overrides,
  };

  return {
    parent,
    retired,
    run: (...args) =>
      benchmark(
        ["--source", parent, "--work-root", parent, ...args],
        {
          CowWorkspaceEngine: class {
            constructor() {
              return engine;
            }
          },
          inspectVolumeSpace: async () => ({ availableBytes: 100 }),
          inspectFilesStorage: storage,
        },
        async () => {
          throw new Error("No disk operations in this test");
        },
      ),
  };
}

test("removes only the benchmark child and reports the basis of both storage readings", async (t) => {
  const { parent, retired, run } = await setup(t);
  const report = await run("--count", "2", "--json");
  assert.deepEqual(retired, ["wt-2", "wt-1"]);
  assert.deepEqual(await fs.readdir(parent), ["sentinel"]);
  assert.equal(report.isolationOk, true);
  assert.equal(report.shimPortableOk, null);
  assert.equal(report.totalPrivateBytesBeforeEdits, 3);
  assert.equal(report.privateBytesSourceBeforeEdits, "mixed");
  assert.equal(report.privateBytesSourceAfterChecks, "mixed");
});

test("a failed retirement preserves backing data and does not skip other instances", async (t) => {
  const attempted = [];

  const { parent, run } = await setup(t, {
    async retireWorkspace({ targetOrId }) {
      attempted.push(targetOrId);

      if (targetOrId === "wt-2") throw new Error("busy");
    },
  });

  await assert.rejects(run("--count", "3"), /wt-2/);
  assert.deepEqual(attempted, ["wt-3", "wt-2", "wt-1"]);
  assert.equal(
    await fs.readFile(path.join(parent, "sentinel"), "utf8"),
    "owned by caller",
  );

  const [child] = (await fs.readdir(parent)).filter(
    (name) => name !== "sentinel",
  );

  assert.ok(child);
  assert.ok(
    (await fs.stat(path.join(parent, child, "mounts", "wt-2"))).isDirectory(),
  );
});

test("preparation failure leaves the caller's directory intact", async (t) => {
  const { parent, run } = await setup(t, {
    async prepareBaseImage() {
      throw new Error("prepare failed");
    },
  });

  await assert.rejects(run("--count", "1"), /prepare failed/);
  assert.equal(
    await fs.readFile(path.join(parent, "sentinel"), "utf8"),
    "owned by caller",
  );
});

test("invalid fork counts fail before creating a work directory", async (t) => {
  const { parent, run } = await setup(t);

  for (const value of ["0", "-1", "1.5", "junk", "2x", "9007199254740992"])
    await assert.rejects(run("--count", value), /count/);
  assert.deepEqual(await fs.readdir(parent), ["sentinel"]);
  assert.equal(
    (await run("--count", "1")).privateBytesSourceBeforeEdits,
    "apfs-private-size",
  );
  assert.equal((await run()).count, 10);
});

test("probe errors cannot count as confirmed absence", async (t) => {
  const { run, retired } = await setup(t);
  const lstat = fs.lstat;
  t.mock.method(fs, "lstat", async (file, ...args) => {
    if (path.basename(file) === ".cow-bench-edit.txt")
      throw Object.assign(new Error("probe failed"), { code: "EIO" });

    return lstat(file, ...args);
  });
  await assert.rejects(run("--count", "2"), /probe failed/);
  assert.deepEqual(retired, ["wt-2", "wt-1"]);
});
