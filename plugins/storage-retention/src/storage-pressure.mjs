import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstatSync, realpathSync, statfsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const fields = [
  "minimumFreeBytes",
  "buildExpectedBytes",
  "vmInstallationBytes",
  "swapHeadroomBytes",
];

async function policy(home) {
  const file = join(home, ".omnyo", "storage-pressure.json");
  let raw;

  try {
    raw = await readFile(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }

  const value = JSON.parse(raw);

  if (
    !value ||
    fields.some(
      (key) =>
        !Number.isSafeInteger(value[key]) ||
        value[key] < (key === "swapHeadroomBytes" ? 0 : 1),
    ) ||
    Object.keys(value).some((key) => !fields.includes(key))
  )
    throw new Error(
      "Invalid storage-pressure.json. Supply positive integer byte counts for " +
        fields.join(", ") +
        ". Swap headroom may be zero.",
    );

  return value;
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

  const db = new DatabaseSync(
    join(home, ".omnyo", "storage-reservations.sqlite"),
  );

  try {
    db.exec(`PRAGMA busy_timeout=2000;
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS claims(
        job TEXT NOT NULL, token TEXT NOT NULL, directory TEXT NOT NULL,
        bytes INTEGER NOT NULL CHECK(bytes>0), floor INTEGER NOT NULL CHECK(floor>=0)
      ) STRICT;`);
    const result = run(db);
    db.exec("COMMIT");

    return result;
  } finally {
    db.close();
  }
}

export async function finishReservation(home, job) {
  try {
    lstatSync(join(home, ".omnyo", "storage-reservations.sqlite"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }

  await transaction(home, (db) =>
    db.prepare("DELETE FROM claims WHERE job=?").run(job),
  );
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

  const claims = [
    {
      directory: realpathSync(directory),
      bytes: storage.budgetBytes ?? config.buildExpectedBytes,
      floor,
    },
  ];

  if (storage.role === "vm-install")
    claims.push({
      directory: realpathSync(tmpdir()),
      bytes: config.vmInstallationBytes,
      floor,
    });

  if (config.swapHeadroomBytes)
    claims.push({
      directory: realpathSync(home),
      bytes: config.swapHeadroomBytes,
      floor,
    });

  const token = randomUUID();

  const previous = await transaction(home, (db) => {
    const prior = db.prepare("SELECT * FROM claims WHERE job=?").all(job);
    const active = db.prepare("SELECT * FROM claims WHERE job<>?").all(job);
    checkCapacity(active, claims, measure);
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
        const add = db.prepare("INSERT INTO claims VALUES(?,?,?,?,?)");

        for (const row of previous)
          add.run(job, row.token, row.directory, row.bytes, row.floor);
      }
    });
}

export async function withBuildReservation(cwd, vmInstall, run) {
  const release = await reserveStorage(homedir(), randomUUID(), cwd, {
    role: vmInstall ? "vm-install" : "build",
    minimumFreeBytes: 0,
  });

  try {
    return await run();
  } finally {
    await release?.();
  }
}
