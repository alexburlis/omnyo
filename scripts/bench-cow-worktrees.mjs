#!/usr/bin/env node
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { promisify } from "node:util";
import { parseArgs } from "node:util";
import {
  CowWorkspaceEngine,
  inspectFilesStorage,
  inspectVolumeSpace,
} from "../packages/environment-provider-host/src/cow-workspace/index.ts";

const execFileAsync = promisify(execFile);

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;

  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );

  return sorted[idx];
}

async function main() {
  const { values } = parseArgs({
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
  const count = Number.parseInt(values.count ?? "10", 10);
  const deps = values.deps ?? "auto";
  const virtualSizeBytes = values.size ? Number(values.size) : 32 * 1024 ** 3;

  const rootParent = values["work-root"]
    ? path.resolve(values["work-root"])
    : await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-cow-bench-"));

  const cowRoot = path.join(rootParent, "cow-store");
  const mountsRoot = path.join(rootParent, "mounts");
  await fs.mkdir(mountsRoot, { recursive: true });

  const engine = new CowWorkspaceEngine({ cowRoot });
  const createdInstances = [];
  let baseManifest = null;
  const spaceBefore = await inspectVolumeSpace(rootParent);

  try {
    const baseStart = performance.now();
    baseManifest = await engine.prepareBaseImage({
      sourcePath,
      ref: "HEAD",
      prepareDependencies: deps,
      runSetupInBase: false,
      virtualSizeBytes,
    });
    const basePrepareMs = Math.round(performance.now() - baseStart);

    const createDurationsMs = [];
    const repoName = path.basename(sourcePath);

    for (let i = 1; i <= count; i += 1) {
      const targetPath = path.join(mountsRoot, `wt-${i}`, repoName);
      const t0 = performance.now();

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
    }

    const storageBeforeEdits = await inspectFilesStorage(
      createdInstances.map((item) => item.imagePath),
    );

    const privateBytesBeforeEdits = createdInstances.map(
      (item) => storageBeforeEdits.get(item.imagePath)?.privateBytes ?? 0,
    );

    const first = createdInstances[0];
    const second = createdInstances[1];
    let isolationOk = false;

    if (first && second) {
      const probeFile = path.join(first.worktreePath, ".cow-bench-edit.txt");
      await fs.writeFile(probeFile, "isolated-edit\n", "utf8");

      const existsInSecond = await fs
        .lstat(path.join(second.worktreePath, ".cow-bench-edit.txt"))
        .then(() => true)
        .catch(() => false);

      const existsInSource = await fs
        .lstat(path.join(sourcePath, ".cow-bench-edit.txt"))
        .then(() => true)
        .catch(() => false);

      isolationOk = !existsInSecond && !existsInSource;
      await fs.rm(probeFile, { force: true });
    }

    let recoveryOk = false;

    if (first) {
      const backendStatus = await engine.status();

      const firstMountInfo = await execFileAsync(
        "diskutil",
        ["unmount", first.mountPoint],
        { timeout: 30_000 },
      ).then(
        () => true,
        () => false,
      );

      if (firstMountInfo && backendStatus.selectedBackend.supported) {
        if (first.devicePath) {
          await execFileAsync("diskutil", ["eject", first.devicePath], {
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

      const hasBin = await fs
        .lstat(esbuildBin)
        .then(() => true)
        .catch(() => false);

      if (hasBin) {
        const { stdout } = await execFileAsync(esbuildBin, ["--version"], {
          cwd: first.worktreePath,
          timeout: 15_000,
        });

        shimPortableOk = stdout.trim().length > 0;
      }
    }

    const storageAfter = await inspectFilesStorage(
      createdInstances.map((item) => item.imagePath),
    );

    const privateBytesAfter = createdInstances.map(
      (item) => storageAfter.get(item.imagePath)?.privateBytes ?? 0,
    );

    const sortedDurations = [...createDurationsMs].sort((a, b) => a - b);

    const totalPrivateBefore = privateBytesBeforeEdits.reduce(
      (a, b) => a + b,
      0,
    );

    const totalPrivateAfter = privateBytesAfter.reduce((a, b) => a + b, 0);
    const spaceAfter = await inspectVolumeSpace(rootParent);

    const retireStart = performance.now();

    for (const instance of createdInstances.splice(0).reverse()) {
      await engine.retireWorkspace({
        targetOrId: instance.instanceId,
        force: true,
      });
    }

    const retireTotalMs = Math.round(performance.now() - retireStart);

    const report = {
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
      privateBytesBeforeEdits,
      totalPrivateBytesBeforeEdits: totalPrivateBefore,
      avgPrivateBytesBeforeEdits: Math.round(
        totalPrivateBefore / Math.max(1, count),
      ),
      totalPrivateBytesAfterChecks: totalPrivateAfter,
      isolationOk,
      recoveryOk,
      shimPortableOk,
      retireTotalMs,
      backingAvailableBeforeBytes: spaceBefore.availableBytes,
      backingAvailableAfterPeakBytes: spaceAfter.availableBytes,
    };

    if (values.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(JSON.stringify(report, null, 2));
    }
  } finally {
    for (const instance of createdInstances.reverse()) {
      await engine
        .retireWorkspace({ targetOrId: instance.instanceId, force: true })
        .catch(() => undefined);
    }

    if (baseManifest) {
      await engine
        .pruneBases({ sourcePath, keepCount: 0 })
        .catch(() => undefined);
    }

    await fs
      .rm(rootParent, { recursive: true, force: true })
      .catch(() => undefined);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
