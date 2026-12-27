import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createConnection, installedPlugins, migrate } from "@omnyo/db";
import {
  DEFAULT_COW_BASE_RETENTION_MS,
  DEFAULT_LOCAL_BUILD_MIN_AGE_MS,
  DEFAULT_WORKFLOW_ARTIFACT_RETENTION_MS,
  runDataDirRetentionSweep,
} from "./data-dir-retention.js";

const NOW = 1_800_000_000_000;

async function touchWithMtime(
  targetPath: string,
  mtimeMs: number,
): Promise<void> {
  const date = new Date(mtimeMs);
  await fs.utimes(targetPath, date, date);
}

async function writeAgedFile(
  filePath: string,
  content: string,
  mtimeMs: number,
): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, content, "utf8");
  await touchWithMtime(filePath, mtimeMs);
}

describe("runDataDirRetentionSweep", () => {
  let dataDir: string;

  beforeEach(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-retention-"));
  });

  afterEach(async () => {
    await fs.rm(dataDir, { recursive: true, force: true });
  });

  it("prunes old unused local-builds while keeping active builds, latest N, and recent builds", async () => {
    const db = createConnection(":memory:");
    migrate(db);

    try {
      const pluginDir = path.join(
        dataDir,
        "plugins",
        "local-builds",
        "chat-topics",
      );

      const activeBuild = path.join(pluginDir, "active-old");
      const oldestUnused = path.join(pluginDir, "unused-old-1");
      const newerUnused = path.join(pluginDir, "unused-old-2");
      const latest1 = path.join(pluginDir, "latest-1");
      const latest2 = path.join(pluginDir, "latest-2");
      const veryRecent = path.join(pluginDir, "very-recent");

      const oldTime = NOW - DEFAULT_LOCAL_BUILD_MIN_AGE_MS - 10_000;

      for (const [dir, mtime] of [
        [activeBuild, oldTime - 50_000],
        [oldestUnused, oldTime - 40_000],
        [newerUnused, oldTime - 30_000],
        [latest2, oldTime + 1_000],
        [latest1, oldTime + 2_000],
        [veryRecent, NOW - 1_000],
      ] as const) {
        await writeAgedFile(path.join(dir, "index.js"), "x".repeat(128), mtime);
        await touchWithMtime(dir, mtime);
      }

      db.insert(installedPlugins)
        .values({
          id: "chat-topics",
          source: `path:${activeBuild}`,
          sourceKind: "path",
          sourcePath: activeBuild,
          rootDir: activeBuild,
          version: "1.0.0",
          installedAt: oldTime,
          updatedAt: oldTime,
        })
        .run();

      const dryRun = await runDataDirRetentionSweep({
        dataDir,
        db,
        now: NOW,
        dryRun: true,
        keepBuildsPerPlugin: 2,
      });

      expect(dryRun.localBuilds.pruned).toBe(3);
      expect(dryRun.localBuilds.skippedActive).toBe(1);
      expect(existsSync(oldestUnused)).toBe(true);
      expect(existsSync(activeBuild)).toBe(true);

      const real = await runDataDirRetentionSweep({
        dataDir,
        db,
        now: NOW,
        keepBuildsPerPlugin: 2,
      });

      expect(real.localBuilds.pruned).toBe(3);
      expect(real.localBuilds.reclaimedBytes).toBe(384);
      expect(existsSync(activeBuild)).toBe(true);
      expect(existsSync(latest1)).toBe(true);
      expect(existsSync(veryRecent)).toBe(true);
      expect(existsSync(latest2)).toBe(false);
      expect(existsSync(oldestUnused)).toBe(false);
      expect(existsSync(newerUnused)).toBe(false);
    } finally {
      db.$client.close();
    }
  });

  it("prunes stale automation-workflow artifact entries while preserving active workflows and state/config", async () => {
    const oldTime = NOW - DEFAULT_WORKFLOW_ARTIFACT_RETENTION_MS - 1_000;
    const recentTime = NOW - 1_000;

    const idleWorkflow = path.join(dataDir, "automation-workflows", "idle-wf");
    const oldEvidence = path.join(idleWorkflow, "evidence", "old-run");
    const freshEvidence = path.join(idleWorkflow, "evidence", "fresh-run");
    const stateFile = path.join(idleWorkflow, "state", "cursor.json");
    const configFile = path.join(idleWorkflow, "automation.toml");
    const oldPyCache = path.join(idleWorkflow, "__pycache__");

    await writeAgedFile(path.join(oldEvidence, "log.txt"), "old", oldTime);
    await touchWithMtime(oldEvidence, oldTime);
    await writeAgedFile(path.join(freshEvidence, "log.txt"), "new", recentTime);
    await touchWithMtime(freshEvidence, recentTime);
    await writeAgedFile(stateFile, "{}", oldTime);
    await writeAgedFile(configFile, "name = 'idle'", oldTime);
    await writeAgedFile(path.join(oldPyCache, "a.pyc"), "bin", oldTime);
    await touchWithMtime(oldPyCache, oldTime);

    const activeWorkflow = path.join(
      dataDir,
      "automation-workflows",
      "active-wf",
    );

    const activeOldEvidence = path.join(activeWorkflow, "evidence", "old-run");
    await writeAgedFile(
      path.join(activeOldEvidence, "log.txt"),
      "keep",
      oldTime,
    );
    await touchWithMtime(activeOldEvidence, oldTime);

    const report = await runDataDirRetentionSweep({
      dataDir,
      now: NOW,
      activeWorkflowIds: new Set(["active-wf"]),
    });

    expect(report.automationWorkflows.pruned).toBe(2);
    expect(report.automationWorkflows.skippedActive).toBe(1);
    expect(existsSync(oldEvidence)).toBe(false);
    expect(existsSync(oldPyCache)).toBe(false);
    expect(existsSync(freshEvidence)).toBe(true);
    expect(existsSync(stateFile)).toBe(true);
    expect(existsSync(configFile)).toBe(true);
    expect(existsSync(activeOldEvidence)).toBe(true);
  });

  it("prunes unreferenced stale cow-workspace bases and fails closed on active references, locks, staging, or corrupt manifests", async () => {
    const oldTime = NOW - DEFAULT_COW_BASE_RETENTION_MS - 1_000;
    const cowRoot = path.join(dataDir, "cow-workspaces");
    const staleUnreferenced = path.join(cowRoot, "bases", "hash-stale");
    const staleReferenced = path.join(cowRoot, "bases", "hash-ref");
    const freshUnreferenced = path.join(cowRoot, "bases", "hash-fresh");

    await writeAgedFile(
      path.join(staleUnreferenced, "1.asif"),
      "aaaa",
      oldTime,
    );
    await touchWithMtime(staleUnreferenced, oldTime);
    await writeAgedFile(path.join(staleReferenced, "1.asif"), "bbbb", oldTime);
    await touchWithMtime(staleReferenced, oldTime);
    await writeAgedFile(
      path.join(freshUnreferenced, "1.asif"),
      "cccc",
      NOW - 1_000,
    );
    await touchWithMtime(freshUnreferenced, NOW - 1_000);

    const instancesDir = path.join(cowRoot, "instances");
    await fs.mkdir(instancesDir, { recursive: true });
    await fs.writeFile(
      path.join(instancesDir, "inst-1.json"),
      JSON.stringify({ repoHash: "hash-ref" }),
      "utf8",
    );

    const locksDir = path.join(cowRoot, "locks");
    await fs.mkdir(locksDir, { recursive: true });
    await fs.mkdir(path.join(locksDir, "repo.lock"));

    const locked = await runDataDirRetentionSweep({ dataDir, now: NOW });
    expect(locked.cowWorkspaceBases.skippedReason).toBe("active-lock");
    expect(locked.cowWorkspaceBases.pruned).toBe(0);
    expect(existsSync(staleUnreferenced)).toBe(true);
    await fs.rm(path.join(locksDir, "repo.lock"), { recursive: true });

    const stagingDir = path.join(cowRoot, "staging");
    await fs.mkdir(stagingDir, { recursive: true });
    await fs.writeFile(path.join(stagingDir, "tmp"), "x", "utf8");

    const staged = await runDataDirRetentionSweep({ dataDir, now: NOW });
    expect(staged.cowWorkspaceBases.skippedReason).toBe("active-staging");
    expect(existsSync(staleUnreferenced)).toBe(true);
    await fs.rm(path.join(stagingDir, "tmp"));

    await fs.writeFile(
      path.join(instancesDir, "bad.json"),
      "{not-json",
      "utf8",
    );

    const corrupt = await runDataDirRetentionSweep({ dataDir, now: NOW });
    expect(corrupt.cowWorkspaceBases.skippedReason).toBe(
      "unreadable-instance-manifest",
    );
    expect(existsSync(staleUnreferenced)).toBe(true);
    await fs.rm(path.join(instancesDir, "bad.json"));

    const clean = await runDataDirRetentionSweep({ dataDir, now: NOW });
    expect(clean.cowWorkspaceBases.skippedReason).toBeNull();
    expect(clean.cowWorkspaceBases.pruned).toBe(1);
    expect(clean.cowWorkspaceBases.skippedActive).toBe(1);
    expect(clean.cowWorkspaceBases.skippedRecent).toBe(1);
    expect(existsSync(staleUnreferenced)).toBe(false);
    expect(existsSync(staleReferenced)).toBe(true);
    expect(existsSync(freshUnreferenced)).toBe(true);
  });
});
