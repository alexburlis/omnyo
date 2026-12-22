#!/usr/bin/env node
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  link,
  lstat,
  mkdir,
  readFile,
  realpath,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { withBuildQueue } from "./build-queue.mjs";
import { resolveGitCommonCacheDir } from "./lib/build-cache.mjs";
import { writeAtomicRecord } from "./lib/release-record.mjs";

const execFileAsync = promisify(execFile);

const repoRoot = fileURLToPath(new URL("../", import.meta.url));

const SHA_PATTERN = /^[0-9a-f]{40}$/u;

const LOCK_STAMP_FILE = ".omnyo-lockfile.sha256";

export function defaultLaneDir(home = homedir()) {
  return join(home, "worktrees", "omnyo", "release-lane");
}

export function sha256Hex(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function run(bin, args, cwd, env = process.env, timeout = 600_000) {
  const { stdout } = await execFileAsync(bin, args, {
    cwd,
    env,
    timeout,
    maxBuffer: 32 * 1024 * 1024,
  });

  return stdout.trim();
}

async function readProcessStart(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return null;
  }

  try {
    const { stdout } = await execFileAsync(
      "/bin/ps",
      ["-p", String(pid), "-o", "lstart="],
      {
        env: { ...process.env, LC_ALL: "C" },
        encoding: "utf8",
        timeout: 5_000,
      },
    );

    const trimmed = stdout.trim();

    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }

  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
}

async function isLeaseAlive(lease) {
  if (!lease || typeof lease !== "object") {
    return false;
  }

  if (!isPidAlive(lease.pid)) {
    return false;
  }

  if (typeof lease.processStart === "string" && lease.processStart.length > 0) {
    const observedStart = await readProcessStart(lease.pid);

    if (observedStart === null) {
      return isPidAlive(lease.pid);
    }

    if (observedStart !== lease.processStart) {
      return false;
    }
  }

  return true;
}

async function canonicalLanePath(laneDir) {
  let current = resolve(laneDir);
  const missing = [];

  for (;;) {
    try {
      const resolved = await realpath(current);

      return missing.length > 0 ? join(resolved, ...missing) : resolved;
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw error;
      }

      const parent = dirname(current);

      if (parent === current) {
        return missing.length > 0 ? join(current, ...missing) : current;
      }

      missing.unshift(basename(current));
      current = parent;
    }
  }
}

const CORRUPT_LOCK_GRACE_MS = 5_000;

async function tryReapStaleLock(lockFile) {
  let info;

  try {
    info = await lstat(lockFile);
  } catch (error) {
    if (error?.code === "ENOENT") return true;
    throw error;
  }

  let owner = null;
  let corrupt = false;

  try {
    owner = JSON.parse(await readFile(lockFile, "utf8"));
  } catch {
    corrupt = true;
  }

  const dead =
    !corrupt && owner && typeof owner === "object"
      ? !(await isLeaseAlive(owner))
      : corrupt && Date.now() - info.mtimeMs >= CORRUPT_LOCK_GRACE_MS;

  if (!dead) return false;

  const targetKey =
    !corrupt && typeof owner?.token === "string" && owner.token.length > 0
      ? owner.token
      : `ino-${info.ino}`;

  const reapDir = `${lockFile}.reap-${targetKey}`;

  try {
    await mkdir(reapDir, { mode: 0o700 });
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }

  try {
    const freshInfo = await lstat(lockFile).catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });

    if (!freshInfo) return true;

    if (corrupt) {
      if (freshInfo.ino === info.ino) {
        await unlink(lockFile).catch(() => undefined);

        return true;
      }

      return false;
    }

    const freshOwner = await readRawLease(lockFile).catch(() => null);

    if (
      freshOwner?.token === owner.token &&
      !(await isLeaseAlive(freshOwner))
    ) {
      await unlink(lockFile).catch(() => undefined);

      return true;
    }

    return false;
  } finally {
    await rm(reapDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function withLeaseLock(leasePath, fn) {
  const lockFile = leasePath + ".lock";
  await mkdir(dirname(leasePath), { recursive: true, mode: 0o700 });
  const processStart = await readProcessStart(process.pid);
  const token = randomUUID();
  const tmpFile = `${lockFile}.tmp-${token}`;

  for (let attempt = 0; attempt < 40; attempt++) {
    await writeFile(
      tmpFile,
      JSON.stringify({
        token,
        pid: process.pid,
        processStart,
        acquiredAtMs: Date.now(),
      }) + "\n",
      { mode: 0o600 },
    );

    let acquired = false;

    try {
      await link(tmpFile, lockFile);
      acquired = true;
    } catch (error) {
      if (error?.code !== "EEXIST") {
        throw error;
      }
    } finally {
      await unlink(tmpFile).catch(() => undefined);
    }

    if (acquired) {
      try {
        return await fn();
      } finally {
        const current = await readRawLease(lockFile).catch(() => null);

        if (current?.token === token) {
          await unlink(lockFile).catch(() => undefined);
        }
      }
    }

    if (await tryReapStaleLock(lockFile)) {
      continue;
    }

    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }

  throw new Error(`Timed out acquiring release-lane lease lock at ${lockFile}`);
}

export async function leasePathForLane(
  laneDir = defaultLaneDir(),
  sourceRepo = repoRoot,
) {
  const canonical = await canonicalLanePath(laneDir);

  const leaseDir = resolveGitCommonCacheDir(
    sourceRepo,
    "release-lane-leases",
    join(dirname(canonical), ".omnyo-release-lane-leases"),
  );

  return join(leaseDir, sha256Hex(canonical) + ".json");
}

async function readRawLease(leasePath) {
  try {
    const info = await lstat(leasePath);

    if (!info.isFile()) {
      throw new Error(`Expected a regular release-lane lease at ${leasePath}`);
    }

    return JSON.parse(await readFile(leasePath, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null;
    }

    throw error;
  }
}

export async function readReleaseLaneLease(
  laneDir = defaultLaneDir(),
  sourceRepo = repoRoot,
) {
  const leasePath = await leasePathForLane(laneDir, sourceRepo);
  const lease = await readRawLease(leasePath);

  if (!lease) {
    return null;
  }

  const active = await isLeaseAlive(lease);

  return { ...lease, leasePath, active };
}

export async function acquireReleaseLaneLease({
  laneDir = defaultLaneDir(),
  sourceRepo = repoRoot,
  owner,
  generationId,
  commit,
  pid = process.pid,
}) {
  if (typeof owner !== "string" || !owner.trim()) {
    throw new Error("Expected a non-empty lease owner");
  }

  if (typeof generationId !== "string" || !generationId.trim()) {
    throw new Error("Expected a non-empty lease generationId");
  }

  if (!SHA_PATTERN.test(commit ?? "")) {
    throw new Error("Expected lease commit to be a 40-character hex SHA");
  }

  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("Expected a positive integer lease pid");
  }

  const leasePath = await leasePathForLane(laneDir, sourceRepo);
  const processStart = await readProcessStart(pid);

  if (!isPidAlive(pid) || processStart === null) {
    throw new Error(`Lease pid ${pid} is not alive`);
  }

  return withLeaseLock(leasePath, async () => {
    const existing = await readRawLease(leasePath);

    if (existing) {
      if (await isLeaseAlive(existing)) {
        if (
          existing.owner === owner.trim() &&
          existing.generationId === generationId.trim() &&
          existing.commit === commit &&
          existing.pid === pid &&
          (!existing.processStart || existing.processStart === processStart)
        ) {
          return { ...existing, leasePath, active: true, reused: true };
        }

        throw new Error(
          `Release lane is leased by "${existing.owner}" (generation=${existing.generationId}, commit=${existing.commit}, pid=${existing.pid})`,
        );
      }

      await rm(leasePath, { force: true });
    }

    const record = {
      leaseId: randomUUID(),
      owner: owner.trim(),
      generationId: generationId.trim(),
      commit,
      pid,
      processStart,
      acquiredAt: new Date().toISOString(),
    };

    await writeAtomicRecord(leasePath, JSON.stringify(record, null, 2) + "\n", {
      exclusive: true,
    });

    return { ...record, leasePath, active: true, reused: false };
  });
}

export async function releaseReleaseLaneLease({
  laneDir = defaultLaneDir(),
  sourceRepo = repoRoot,
  owner,
  generationId,
  leaseId,
}) {
  if (typeof owner !== "string" || !owner.trim()) {
    throw new Error("Expected a non-empty lease owner");
  }

  if (typeof leaseId !== "string" || !leaseId.trim()) {
    throw new Error(
      "Expected the exact leaseId to release a release-lane lease",
    );
  }

  const leasePath = await leasePathForLane(laneDir, sourceRepo);

  return withLeaseLock(leasePath, async () => {
    const existing = await readRawLease(leasePath);

    if (!existing) {
      return { released: false, reason: "absent", leasePath };
    }

    if (
      existing.owner !== owner.trim() ||
      existing.leaseId !== leaseId.trim() ||
      (generationId !== undefined && existing.generationId !== generationId)
    ) {
      throw new Error(
        `Cannot release release-lane lease owned by "${existing.owner}" (generation=${existing.generationId})`,
      );
    }

    await rm(leasePath, { force: true });

    return {
      released: true,
      leaseId: existing.leaseId,
      owner: existing.owner,
      generationId: existing.generationId,
      leasePath,
    };
  });
}

export async function prepareReleaseLane({
  sourceRepo = repoRoot,
  laneDir = defaultLaneDir(),
  commit,
  forceInstall = false,
  skipFetch = false,
  leaseOwner,
  generationId,
  acquireLease = false,
  pid = process.pid,
}) {
  const startedAt = Date.now();
  const targetDir = resolve(laneDir);

  if (commit !== undefined && !SHA_PATTERN.test(commit)) {
    throw new Error("Expected --commit to be a 40-character hex SHA");
  }

  if (acquireLease && (!leaseOwner?.trim() || !generationId?.trim())) {
    throw new Error(
      "--acquire-lease requires --lease-owner and --generation-id",
    );
  }

  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error("Expected a positive integer lease pid");
  }

  const effectiveOwner = leaseOwner?.trim() || `prepare-lane:${pid}`;
  const effectiveGeneration = generationId?.trim() || randomUUID();

  if (!skipFetch) {
    await run("git", ["fetch", "origin", "main"], sourceRepo);
  }

  const targetCommit =
    commit ?? (await run("git", ["rev-parse", "origin/main"], sourceRepo));

  const lease = await acquireReleaseLaneLease({
    laneDir: targetDir,
    sourceRepo,
    owner: effectiveOwner,
    generationId: effectiveGeneration,
    commit: targetCommit,
    pid,
  });

  const ownsLease = !lease.reused;
  let keepLease = acquireLease || !ownsLease;

  try {
    if (!existsSync(targetDir)) {
      await mkdir(dirname(targetDir), { recursive: true });
      await run(
        "git",
        ["worktree", "add", "--detach", targetDir, targetCommit],
        sourceRepo,
      );
    } else {
      const status = await run("git", ["status", "--porcelain"], targetDir);

      if (status) {
        throw new Error(
          `Release lane at ${targetDir} has uncommitted changes; inspect before reusing.`,
        );
      }

      if (!skipFetch) {
        await run("git", ["fetch", "origin", "main"], targetDir);
      }

      const head = await run("git", ["rev-parse", "HEAD"], targetDir);

      if (head !== targetCommit) {
        await run("git", ["switch", "--detach", targetCommit], targetDir);
      }
    }

    const electronCacheDir = resolveGitCommonCacheDir(
      targetDir,
      "electron",
      join(targetDir, ".omnyo-electron-cache"),
    );

    await mkdir(electronCacheDir, { recursive: true });

    const lockBytes = await readFile(join(targetDir, "pnpm-lock.yaml"));
    const lockHash = sha256Hex(lockBytes);
    const stampPath = join(targetDir, "node_modules", LOCK_STAMP_FILE);

    const previousHash = existsSync(stampPath)
      ? (await readFile(stampPath, "utf8")).trim()
      : null;

    const hasNodeModules = existsSync(join(targetDir, "node_modules", ".bin"));

    const installNeeded =
      forceInstall || !hasNodeModules || previousHash !== lockHash;

    if (installNeeded) {
      await withBuildQueue(
        { label: "release-lane-install", cwd: targetDir, priority: "release" },
        async () => {
          await run(
            "pnpm",
            ["install", "--frozen-lockfile"],
            targetDir,
            { ...process.env, ELECTRON_CACHE: electronCacheDir },
            900_000,
          );
        },
      );
      await mkdir(join(targetDir, "node_modules"), { recursive: true });
      await writeFile(stampPath, lockHash + "\n", "utf8");
    }

    const verifiedHead = await run("git", ["rev-parse", "HEAD"], targetDir);

    if (verifiedHead !== targetCommit) {
      throw new Error(
        `Release lane HEAD drifted (${verifiedHead} !== ${targetCommit}) during preparation`,
      );
    }

    if (commit === undefined && !skipFetch) {
      const currentMain = await run(
        "git",
        ["rev-parse", "origin/main"],
        sourceRepo,
      );

      if (currentMain !== targetCommit) {
        throw new Error(
          `origin/main advanced during lane preparation (${targetCommit} -> ${currentMain})`,
        );
      }
    }

    return {
      laneDir: targetDir,
      commit: targetCommit,
      lockHash,
      installed: installNeeded,
      electronCacheDir,
      ...(acquireLease ? { lease } : {}),
      elapsedMs: Date.now() - startedAt,
    };
  } catch (error) {
    if (ownsLease) keepLease = false;
    throw error;
  } finally {
    if (!keepLease) {
      await releaseReleaseLaneLease({
        laneDir: targetDir,
        sourceRepo,
        owner: lease.owner,
        generationId: lease.generationId,
        leaseId: lease.leaseId,
      }).catch(() => undefined);
    }
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const { values } = parseArgs({
      options: {
        commit: { type: "string" },
        dir: { type: "string" },
        "source-repo": { type: "string" },
        pid: { type: "string" },
        "force-install": { type: "boolean" },
        "skip-fetch": { type: "boolean" },
        "lease-owner": { type: "string" },
        "generation-id": { type: "string" },
        "lease-id": { type: "string" },
        "acquire-lease": { type: "boolean" },
        "release-lease": { type: "boolean" },
        "lease-status": { type: "boolean" },
      },
    });

    const laneDir = values.dir ?? defaultLaneDir();

    const sourceRepo = values["source-repo"]
      ? resolve(values["source-repo"])
      : repoRoot;

    const acquireLease = Boolean(values["acquire-lease"]);

    if (
      acquireLease &&
      !values["lease-status"] &&
      !values["release-lease"] &&
      values.pid === undefined
    ) {
      throw new Error(
        "CLI --acquire-lease requires --pid <owner-pid> of a long-lived process",
      );
    }

    const pid = values.pid !== undefined ? Number(values.pid) : process.pid;

    const result = values["lease-status"]
      ? {
          laneDir: resolve(laneDir),
          lease: await readReleaseLaneLease(laneDir, sourceRepo),
        }
      : values["release-lease"]
        ? await releaseReleaseLaneLease({
            laneDir,
            sourceRepo,
            owner: values["lease-owner"],
            generationId: values["generation-id"],
            leaseId: values["lease-id"],
          })
        : await prepareReleaseLane({
            sourceRepo,
            commit: values.commit,
            laneDir,
            forceInstall: Boolean(values["force-install"]),
            skipFetch: Boolean(values["skip-fetch"]),
            leaseOwner: values["lease-owner"],
            generationId: values["generation-id"],
            acquireLease,
            pid,
          });

    process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  } catch (error) {
    process.stderr.write((error?.message ?? String(error)) + "\n");
    process.exitCode = 1;
  }
}
