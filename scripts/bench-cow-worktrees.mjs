#!/usr/bin/env node
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs, promisify } from "node:util";

const execFileAsync = promisify(execFile);

async function exists(file) {
  try {
    await fs.lstat(file);

    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function storageSnapshot(storage) {
  const values = [...storage.values()];
  const sources = new Set(values.map((item) => item.privateBytesSource));
  const bytes = values.map((item) => item.privateBytes);

  return {
    bytes,
    total: bytes.reduce((sum, n) => sum + n, 0),
    source: sources.size === 1 ? values[0].privateBytesSource : "mixed",
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;

  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );

  return sorted[idx];
}

export async function benchmark(
  args,
  { CowWorkspaceEngine, inspectFilesStorage, inspectVolumeSpace },
  execute = execFileAsync,
) {
  const { values } = parseArgs({
    args,
    options: {
      source: { type: "string" },
      count: { type: "string" },
      deps: { type: "string" },
      size: { type: "string" },
      "work-root": { type: "string" },
      json: { type: "boolean" },
    },
  });

  const sourcePath = path.resolve(values.source ?? process.cwd());
  const rawCount = values.count ?? "10";
  const count = Number(rawCount);

  if (!/^\d+$/u.test(rawCount) || !Number.isSafeInteger(count) || count === 0)
    throw new Error("--count must be a positive safe integer.");
  const deps = values.deps ?? "auto";
  const virtualSizeBytes = values.size ? Number(values.size) : 32 * 1024 ** 3;

  const parent = path.resolve(values["work-root"] || os.tmpdir());
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, "omnyo-cow-bench-"));
  const mountsRoot = path.join(root, "mounts");
  const createdInstances = [];
  let engine;
  let mounting = false;
  let report;
  const errors = [];

  try {
    await fs.mkdir(mountsRoot);
    engine = new CowWorkspaceEngine({ cowRoot: path.join(root, "cow-store") });
    const spaceBefore = await inspectVolumeSpace(root);
    mounting = true;
    const baseStart = performance.now();

    const baseManifest = await engine.prepareBaseImage({
      sourcePath,
      ref: "HEAD",
      prepareDependencies: deps,
      runSetupInBase: false,
      virtualSizeBytes,
    });

    mounting = false;
    const basePrepareMs = Math.round(performance.now() - baseStart);

    const createDurationsMs = [];
    const repoName = path.basename(sourcePath);

    for (let i = 1; i <= count; i += 1) {
      const targetPath = path.join(mountsRoot, `wt-${i}`, repoName);
      const t0 = performance.now();

      mounting = true;

      const instance = await engine.forkWorkspace({
        sourcePath,
        targetPath,
        branchName: `bench/cow-${Date.now()}-${i}`,
        baseRef: "HEAD",
        branchMode: "reset",
        basePolicy: "require-existing",
        prepareDependencies: deps,
        allowIncrementalSetup: false,
      });

      const elapsed = Math.round(performance.now() - t0);
      createDurationsMs.push(elapsed);
      createdInstances.push(instance);
      mounting = false;
    }

    const images = createdInstances.map((item) => item.imagePath);
    const before = storageSnapshot(await inspectFilesStorage(images));
    const first = createdInstances[0];
    const second = createdInstances[1];
    let isolationOk = false;

    if (first && second) {
      const probeFile = path.join(first.worktreePath, ".cow-bench-edit.txt");
      await fs.writeFile(probeFile, "isolated-edit\n", { flag: "wx" });

      const [existsInSecond, existsInSource] = await Promise.all(
        [second.worktreePath, sourcePath].map((dir) =>
          exists(path.join(dir, ".cow-bench-edit.txt")),
        ),
      );

      isolationOk = !existsInSecond && !existsInSource;
      await fs.rm(probeFile, { force: true });
    }

    let recoveryOk = false;

    if (first) {
      const backendStatus = await engine.status();

      const firstMountInfo = await execute(
        "diskutil",
        ["unmount", first.mountPoint],
        { timeout: 30_000 },
      ).then(
        () => true,
        () => false,
      );

      if (firstMountInfo && backendStatus.selectedBackend.supported) {
        if (first.devicePath) {
          await execute("diskutil", ["eject", first.devicePath], {
            timeout: 30_000,
          }).catch(() => undefined);
        }

        const recovered = await engine.reconcileAll();
        const verifyAfter = await engine.verifyWorkspace(first.instanceId);
        recoveryOk =
          recovered.remounted.includes(first.instanceId) && verifyAfter.ok;
      }
    }

    let shimPortableOk = null;

    if (first) {
      const esbuildBin = path.join(
        first.worktreePath,
        "node_modules",
        ".bin",
        "esbuild",
      );

      if (await exists(esbuildBin)) {
        const { stdout } = await execute(esbuildBin, ["--version"], {
          cwd: first.worktreePath,
          timeout: 15_000,
        });

        shimPortableOk = stdout.trim().length > 0;
      }
    }

    const after = storageSnapshot(await inspectFilesStorage(images));
    const sortedDurations = [...createDurationsMs].sort((a, b) => a - b);
    const spaceAfter = await inspectVolumeSpace(root);
    report = {
      sourcePath,
      backend: baseManifest.backendKind,
      dependenciesPrepared: baseManifest.dependenciesPrepared,
      relocation: baseManifest.relocation,
      count,
      basePrepareMs,
      basePhysicalBytes: baseManifest.physicalBytes,
      createDurationsMs,
      createMinMs: sortedDurations[0] ?? 0,
      createMedianMs: percentile(sortedDurations, 50),
      createP95Ms: percentile(sortedDurations, 95),
      createMaxMs: sortedDurations.at(-1) ?? 0,
      privateBytesBeforeEdits: before.bytes,
      privateBytesSourceBeforeEdits: before.source,
      privateBytesSourceAfterChecks: after.source,
      totalPrivateBytesBeforeEdits: before.total,
      avgPrivateBytesBeforeEdits: Math.round(before.total / count),
      totalPrivateBytesAfterChecks: after.total,
      isolationOk,
      recoveryOk,
      shimPortableOk,
      backingAvailableBeforeBytes: spaceBefore.availableBytes,
      backingAvailableAfterPeakBytes: spaceAfter.availableBytes,
    };
  } catch (error) {
    errors.push(error);
  }

  const priorErrors = errors.length;
  const retireStart = performance.now();

  for (const { instanceId } of createdInstances.reverse()) {
    try {
      await engine.retireWorkspace({ targetOrId: instanceId, force: true });
    } catch (error) {
      errors.push(
        new Error("Could not retire " + instanceId, { cause: error }),
      );
    }
  }

  const retireTotalMs = Math.round(performance.now() - retireStart);

  if (mounting || errors.length > priorErrors) {
    throw new AggregateError(
      errors,
      errors.map((e) => e.message).join("; ") + ". Preserved " + root,
    );
  }

  try {
    await fs.rm(root, { recursive: true });
  } catch (error) {
    throw new AggregateError([...errors, error], "Could not remove " + root);
  }

  if (errors.length) throw errors[0];

  return { ...report, retireTotalMs };
}

if (import.meta.main) {
  try {
    const engine =
      await import("../packages/environment-provider-host/src/cow-workspace/index.ts");

    console.log(
      JSON.stringify(await benchmark(process.argv.slice(2), engine), null, 2),
    );
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
