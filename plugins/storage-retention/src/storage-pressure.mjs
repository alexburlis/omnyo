import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstatSync, realpathSync, statfsSync } from "node:fs";
import { readFile, lstat, mkdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const fields = [
  "minimumFreeBytes",
  "buildExpectedBytes",
  "vmInstallationBytes",
  "swapHeadroomBytes",
];

export const NON_BUILD_QUEUE_MAX_BYTES = 256 * 1024 * 1024;

async function readPolicy(file, keys) {
  let raw;

  try {
    const st = await lstat(file);

    if (!st.isFile() || st.size > 4096)
      throw new Error("Expected a small regular storage policy file.");
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }

  const value = JSON.parse(raw);

  if (
    !value ||
    keys.some(
      (key) =>
        !Number.isSafeInteger(value[key]) ||
        value[key] < (key === "swapHeadroomBytes" ? 0 : 1),
    ) ||
    (keys !== fields &&
      !Number.isSafeInteger(
        value.minimumFreeBytes + value.buildExpectedBytes,
      )) ||
    Object.keys(value).some((key) => !keys.includes(key))
  )
    throw new Error(
      "Invalid " +
        (keys === fields ? "storage-pressure.json" : "storage-admission.json") +
        ". Check byte counts for " +
        keys.join(", "),
    );

  return value;
}

async function policy(home) {
  const primary = join(home, ".omnyo");
  const configured = process.env.OMNYO_DATA_DIR?.trim();

  if (configured === "") throw new Error("OMNYO_DATA_DIR must not be empty");

  const data = configured
    ? resolve(configured.replace(/^~(?=[/\\]|$)/, () => home))
    : primary;

  const dirs = [...new Set([primary, data])];

  const result = {
    minimumFreeBytes: 0,
    buildExpectedBytes: 0,
    vmInstallationBytes: 0,
    swapHeadroomBytes: 0,
  };

  for (const dir of dirs) {
    const config = await readPolicy(join(dir, "storage-pressure.json"), fields);

    if (config)
      for (const key of fields)
        result[key] = Math.max(result[key], config[key]);
  }

  if (!result.minimumFreeBytes) return null;

  for (const dir of dirs) {
    const legacy = await readPolicy(
      join(dir, "storage-admission.json"),
      fields.slice(0, 2),
    );

    if (legacy)
      for (const key of fields.slice(0, 2))
        result[key] = Math.max(result[key], legacy[key]);
  }

  return result;
}

function pressure(reason) {
  return Object.assign(
    new Error(
      "Storage pressure: " + reason + ". Retry after active work finishes.",
    ),
    { code: "STORAGE_PRESSURE" },
  );
}

export function checkCapacity(existing, requested, measure) {
  const volumes = new Map();

  const measurements = new Map();

  for (const claim of [...requested, ...existing]) {
    const { directory, bytes, floor } = claim;

    if (!measurements.has(directory))
      measurements.set(directory, measure(directory));
    const { device, available } = measurements.get(directory);

    if (!volumes.has(device) && !requested.includes(claim)) continue;

    if (available < 0n) throw new Error("Unknown free space for " + directory);
    const volume = volumes.get(device) ?? { bytes: 0n, floor: 0, available };
    volume.bytes += BigInt(bytes);
    volume.floor = Math.max(volume.floor, floor);

    if (available < volume.available) volume.available = available;
    volumes.set(device, volume);
  }

  for (const { bytes, floor, available } of volumes.values()) {
    if (bytes + BigInt(floor) > available)
      throw pressure(
        `${bytes} bytes reserved including this job plus a ${floor} byte floor exceed ${available} bytes available`,
      );
  }
}

function measure(directory) {
  const stat = lstatSync(directory, { bigint: true });

  if (!stat.isDirectory() || realpathSync(directory) !== directory)
    throw new Error("Storage reservation requires a physical directory.");
  const { bavail, bsize } = statfsSync(directory, { bigint: true });
  const after = lstatSync(directory, { bigint: true });

  if (
    after.dev !== stat.dev ||
    after.ino !== stat.ino ||
    realpathSync(directory) !== directory
  )
    throw new Error("The storage reservation destination changed.");

  if (bsize <= 0n || bavail < 0n) throw new Error("Unknown storage capacity.");

  return { device: stat.dev, available: bavail * bsize };
}

async function transaction(home, run) {
  const { DatabaseSync } = await import("node:sqlite");
  await mkdir(join(home, ".omnyo"), { recursive: true, mode: 0o700 });

  const db = new DatabaseSync(
    join(home, ".omnyo", "storage-reservations.sqlite"),
  );

  try {
    db.exec(`PRAGMA busy_timeout=2000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS claims(
        job TEXT NOT NULL, token TEXT NOT NULL, directory TEXT NOT NULL,
        bytes INTEGER NOT NULL CHECK(bytes>0), floor INTEGER NOT NULL CHECK(floor>=0)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS runners(job TEXT PRIMARY KEY,pid INTEGER NOT NULL, child INTEGER) STRICT;`);
    const result = run(db);
    db.exec("COMMIT");

    return result;
  } finally {
    db.close();
  }
}

function absent(pid) {
  if (!Number.isSafeInteger(pid) || pid === 0) return false;

  try {
    process.kill(pid, 0);

    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

function releaseJob(db, job) {
  db.prepare("DELETE FROM claims WHERE job=?").run(job);
  db.prepare("DELETE FROM runners WHERE job=?").run(job);
}

function recoverExited(db) {
  for (const { job, pid, child } of db.prepare("SELECT * FROM runners").all()) {
    if (!absent(pid)) continue;

    if (
      child !== null &&
      (!absent(child) || (process.platform !== "win32" && !absent(-child)))
    )
      continue;
    releaseJob(db, job);
  }
}

export async function finishReservation(home, job) {
  try {
    lstatSync(join(home, ".omnyo", "storage-reservations.sqlite"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }

  await transaction(home, (db) => releaseJob(db, job));
}

export function checkMemoryPressure(level) {
  if (level.trim() !== "1")
    throw pressure("macOS memory pressure is elevated or unknown");
}

export async function reserveStorage(home, job, directory, storage) {
  const config = await policy(home);

  if (!config) return null;

  if (process.platform === "darwin" && config.swapHeadroomBytes > 0) {
    const { stdout } = await promisify(execFile)(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      { timeout: 2000 },
    );

    checkMemoryPressure(stdout);
  }

  const floor = Math.max(storage.minimumFreeBytes, config.minimumFreeBytes);

  const defaultBudgetBytes =
    storage.build === false
      ? Math.min(config.buildExpectedBytes, NON_BUILD_QUEUE_MAX_BYTES)
      : config.buildExpectedBytes;

  const claims = [
    {
      directory: realpathSync(directory),
      bytes: storage.budgetBytes ?? defaultBudgetBytes,
      floor,
    },
  ];

  if (storage.role === "vm-install")
    claims.push({
      directory: realpathSync(tmpdir()),
      bytes: config.vmInstallationBytes,
      floor,
    });

  const resolvedHome = realpathSync(home);

  const capacityRequests =
    config.swapHeadroomBytes > 0
      ? [
          ...claims,
          {
            directory: resolvedHome,
            bytes: 0,
            floor: floor + config.swapHeadroomBytes,
          },
        ]
      : claims;

  const token = randomUUID();

  const previous = await transaction(home, (db) => {
    recoverExited(db);

    if (config.swapHeadroomBytes > 0) {
      db.prepare(
        `DELETE FROM claims
         WHERE directory = ?
           AND bytes = ?
           AND EXISTS (
             SELECT 1 FROM claims AS other
             WHERE other.job = claims.job
               AND other.token = claims.token
               AND other.directory <> claims.directory
           )`,
      ).run(resolvedHome, config.swapHeadroomBytes);
    }

    if (storage.transient)
      db.prepare("INSERT OR IGNORE INTO runners(job,pid) VALUES (?,?)").run(
        job,
        process.pid,
      );
    const prior = db.prepare("SELECT * FROM claims WHERE job=?").all(job);
    const active = db.prepare("SELECT * FROM claims WHERE job<>?").all(job);
    checkCapacity(active, capacityRequests, measure);
    db.prepare("DELETE FROM claims WHERE job=?").run(job);
    const add = db.prepare("INSERT INTO claims VALUES(?,?,?,?,?)");

    for (const claim of claims)
      add.run(job, token, claim.directory, claim.bytes, claim.floor);

    return prior;
  });

  return () =>
    transaction(home, (db) => {
      const removed = db
        .prepare("DELETE FROM claims WHERE job=? AND token=?")
        .run(job, token);

      if (removed.changes) {
        if (!previous.length)
          db.prepare("DELETE FROM runners WHERE job=?").run(job);
        const add = db.prepare("INSERT INTO claims VALUES(?,?,?,?,?)");

        for (const row of previous)
          add.run(job, row.token, row.directory, row.bytes, row.floor);
      }
    });
}

export function reserveBuild(cwd, vmInstall, job, options = {}) {
  return reserveStorage(homedir(), job, cwd, {
    role: vmInstall ? "vm-install" : "build",
    build: vmInstall ? true : options.build !== false,
    minimumFreeBytes: 0,
    transient: true,
  });
}

export async function withBuildReservation(
  cwd,
  vmInstall,
  run,
  job = randomUUID(),
  options = {},
) {
  const release = await reserveBuild(cwd, vmInstall, job, options);

  try {
    const trackChild = release
      ? async (pid) =>
          transaction(homedir(), (db) =>
            db.prepare("UPDATE runners SET child=? WHERE job=?").run(pid, job),
          )
      : undefined;

    return await run(trackChild);
  } finally {
    await release?.();
  }
}
