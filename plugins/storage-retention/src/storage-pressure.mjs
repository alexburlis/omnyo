import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { lstatSync, readdirSync, realpathSync, statfsSync } from "node:fs";
import { readFile, lstat, mkdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";

const fields = [
  "minimumFreeBytes",
  "buildExpectedBytes",
  "vmInstallationBytes",
  "swapHeadroomBytes",
];

const USAGE_SCAN_MAX_MS = 250;

const USAGE_SCAN_MAX_ENTRIES = 25_000;

export const NON_BUILD_QUEUE_MAX_BYTES = 256 * 1024 * 1024;

function storagePolicyDirectories(home = homedir()) {
  const primary = join(home, ".omnyo");
  const configured = process.env.OMNYO_DATA_DIR?.trim();

  if (configured === "") throw new Error("OMNYO_DATA_DIR must not be empty");

  const data = configured
    ? resolve(configured.replace(/^~(?=[/\\]|$)/, () => home))
    : primary;

  return [...new Set([primary, data])];
}

async function readPolicyFile(file) {
  const info = await lstat(file).catch((error) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });

  if (!info) return undefined;

  if (!info.isFile() || info.size > 4096)
    throw new Error("Expected a small regular storage policy file at " + file);
  const raw = await readFile(file, "utf8");

  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error("Invalid JSON in " + file, { cause: error });
  }
}

async function readGuard(directory) {
  const value = await readPolicyFile(join(directory, "storage-guard.json"));

  if (value === undefined) return null;

  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).some(
      (key) => key !== "minimumFreePercent" && key !== "reserveBytes",
    )
  )
    throw new Error(
      "Expected minimumFreePercent or reserveBytes in storage-guard.json.",
    );
  const { minimumFreePercent = 3, reserveBytes = 0 } = value;

  if (!Number.isSafeInteger(reserveBytes) || reserveBytes < 0)
    throw new Error(
      "Set reserveBytes in storage-guard.json to a nonnegative safe integer.",
    );

  if (
    !Number.isInteger(minimumFreePercent) ||
    minimumFreePercent < 1 ||
    minimumFreePercent > 99
  )
    throw new Error(
      "Set minimumFreePercent in storage-guard.json to an integer from 1 to 99.",
    );

  return { minimumFreePercent, reserveBytes };
}

async function storageGuard(directories) {
  const values = await Promise.all(directories.map(readGuard));

  return {
    percent:
      Math.max(...values.map((value) => value?.minimumFreePercent ?? 0)) ||
      null,
    reserveBytes: Math.max(...values.map((value) => value?.reserveBytes ?? 0)),
  };
}

function assertFreePercent({ available, total }, percent) {
  if (
    typeof total !== "bigint" ||
    total <= 0n ||
    typeof available !== "bigint" ||
    available < 0n
  )
    throw new Error("Cannot determine storage capacity.");

  if (available * 100n <= total * BigInt(percent)) {
    throw Object.assign(
      new Error(
        `Storage pressure: ${available} of ${total} bytes free, at or below the ${percent}% limit. Retry when free space increases.`,
      ),
      { code: "STORAGE_PRESSURE" },
    );
  }
}

export async function checkWorkloadStorage(
  request,
  byteAdmission,
  home = homedir(),
) {
  const { percent, reserveBytes } = await storageGuard(
    storagePolicyDirectories(home),
  );

  if (percent === null) {
    await byteAdmission(request);

    return;
  }

  const { directory, expectedBytes = 0, minimumFreeBytes = 0 } = request;
  const space = measure(directory);
  assertFreePercent(space, percent);

  if (
    reserveBytes &&
    Number.isSafeInteger(expectedBytes) &&
    space.available < BigInt(expectedBytes) + BigInt(reserveBytes)
  )
    throw pressure(
      "The requested allocation would consume the configured reserve of " +
        reserveBytes +
        " bytes",
    );

  if (
    !Number.isSafeInteger(expectedBytes) ||
    expectedBytes < 0 ||
    !Number.isSafeInteger(minimumFreeBytes) ||
    minimumFreeBytes < 0 ||
    !Number.isSafeInteger(expectedBytes + minimumFreeBytes) ||
    space.available < BigInt(expectedBytes) + BigInt(minimumFreeBytes)
  )
    throw new Error(
      "The requested allocation and its minimum free space do not fit. No allocation was created.",
    );
}

async function readPolicy(file, keys) {
  const value = await readPolicyFile(file);

  if (value === undefined) return null;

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

async function policy(dirs) {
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

export function checkCapacity(existing, requested, measure, percent = null) {
  const volumes = new Map();

  const measurements = new Map();

  for (const claim of percent === null
    ? [...requested, ...existing]
    : requested) {
    const { directory, bytes, floor } = claim;

    if (!measurements.has(directory)) {
      const space = measure(directory);

      if (percent !== null) assertFreePercent(space, percent);
      measurements.set(directory, space);
    }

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
  const { bavail, bsize, blocks } = statfsSync(directory, { bigint: true });
  const after = lstatSync(directory, { bigint: true });

  if (
    after.dev !== stat.dev ||
    after.ino !== stat.ino ||
    realpathSync(directory) !== directory
  )
    throw new Error("The storage reservation destination changed.");

  if (bsize <= 0n || bavail < 0n) throw new Error("Unknown storage capacity.");

  return { device: stat.dev, available: bavail * bsize, total: blocks * bsize };
}

function claimKey(claim) {
  return `${claim.job}\0${claim.token}\0${claim.directory}`;
}

function isSimpleJobSegment(job) {
  return (
    typeof job === "string" &&
    job.length > 0 &&
    job !== "." &&
    job !== ".." &&
    !job.includes("/") &&
    !job.includes("\\")
  );
}

function resolveClaimUsageDirectory(claim) {
  if (
    typeof claim.usage_directory === "string" &&
    claim.usage_directory.length > 0
  )
    return claim.usage_directory;

  if (!isSimpleJobSegment(claim.job)) return null;

  try {
    const marker = lstatSync(join(claim.directory, ".managed-cleanup.json"));

    if (!marker.isFile() || marker.isSymbolicLink()) return null;
    const realRoot = realpathSync(claim.directory);

    for (const entry of readdirSync(claim.directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const candidate = join(claim.directory, entry.name, claim.job);

      try {
        const st = lstatSync(candidate);

        if (!st.isDirectory() || st.isSymbolicLink()) continue;
        const realCandidate = realpathSync(candidate);

        if (realCandidate.startsWith(realRoot + sep)) return realCandidate;
      } catch (error) {
        if (error.code === "ENOENT" || error.code === "ENOTDIR") continue;
      }
    }
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
  }

  return null;
}

function measureDirectoryAllocatedBytes(
  directory,
  { maxMs = USAGE_SCAN_MAX_MS, maxEntries = USAGE_SCAN_MAX_ENTRIES } = {},
) {
  let rootStat;

  try {
    rootStat = lstatSync(directory, { bigint: true });
  } catch (error) {
    if (
      error.code === "ENOENT" ||
      error.code === "ENOTDIR" ||
      error.code === "EACCES" ||
      error.code === "EPERM"
    )
      return 0n;
    throw error;
  }

  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return 0n;

  const rootDev = rootStat.dev;
  const deadline = Date.now() + maxMs;
  const seen = new Set();
  const stack = [directory];
  let entries = 0;
  let bytes = 0n;

  while (stack.length > 0 && entries < maxEntries && Date.now() < deadline) {
    const current = stack.pop();
    let st;

    try {
      st = lstatSync(current, { bigint: true });
    } catch (error) {
      if (
        error.code === "ENOENT" ||
        error.code === "ENOTDIR" ||
        error.code === "EACCES" ||
        error.code === "EPERM"
      )
        continue;
      throw error;
    }

    if (st.isSymbolicLink() || st.dev !== rootDev) continue;
    entries += 1;

    if (st.isDirectory()) {
      let children;

      try {
        children = readdirSync(current);
      } catch (error) {
        if (
          error.code === "ENOENT" ||
          error.code === "ENOTDIR" ||
          error.code === "EACCES" ||
          error.code === "EPERM"
        )
          continue;
        throw error;
      }

      for (const name of children) stack.push(join(current, name));
    } else if (st.isFile()) {
      const id = `${st.dev}:${st.ino}`;

      if (seen.has(id)) continue;
      seen.add(id);
      bytes +=
        process.platform !== "win32" &&
        typeof st.blocks === "bigint" &&
        st.blocks >= 0n
          ? st.blocks * 512n
          : st.size;
    }
  }

  return bytes;
}

function ensureClaimsSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS claims(
        job TEXT NOT NULL, token TEXT NOT NULL, directory TEXT NOT NULL,
        bytes INTEGER NOT NULL CHECK(bytes>0), floor INTEGER NOT NULL CHECK(floor>=0),
        usage_directory TEXT,
        baseline_bytes INTEGER NOT NULL DEFAULT 0
      ) STRICT;
      CREATE TABLE IF NOT EXISTS runners(job TEXT PRIMARY KEY,pid INTEGER NOT NULL, child INTEGER) STRICT;`);

  const cols = new Set(
    db
      .prepare("PRAGMA table_info(claims)")
      .all()
      .map((row) => row.name),
  );

  if (!cols.has("usage_directory"))
    db.exec("ALTER TABLE claims ADD COLUMN usage_directory TEXT");

  if (!cols.has("baseline_bytes"))
    db.exec(
      "ALTER TABLE claims ADD COLUMN baseline_bytes INTEGER NOT NULL DEFAULT 0",
    );
}

async function readClaimSnapshots(home, job) {
  const dbPath = join(home, ".omnyo", "storage-reservations.sqlite");

  try {
    lstatSync(dbPath);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(dbPath, { readOnly: true });

  try {
    db.exec("PRAGMA busy_timeout=500;");

    const table = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='claims'",
      )
      .get();

    if (!table) return [];

    const cols = new Set(
      db
        .prepare("PRAGMA table_info(claims)")
        .all()
        .map((row) => row.name),
    );

    const usageExpr = cols.has("usage_directory")
      ? "usage_directory"
      : "NULL AS usage_directory";

    const baselineExpr = cols.has("baseline_bytes")
      ? "baseline_bytes"
      : "0 AS baseline_bytes";

    return db
      .prepare(
        `SELECT job, token, directory, bytes, floor, ${usageExpr}, ${baselineExpr} FROM claims WHERE job<>?`,
      )
      .all(job);
  } finally {
    db.close();
  }
}

async function transaction(home, run) {
  const { DatabaseSync } = await import("node:sqlite");
  await mkdir(join(home, ".omnyo"), { recursive: true, mode: 0o700 });

  const db = new DatabaseSync(
    join(home, ".omnyo", "storage-reservations.sqlite"),
  );

  try {
    db.exec("PRAGMA busy_timeout=2000; BEGIN IMMEDIATE;");
    ensureClaimsSchema(db);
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

function insertClaims(db, rows) {
  if (!rows.length) return;
  const keys = Object.keys(rows[0]);
  const columns = keys.map((key) => '"' + key.replaceAll('"', '""') + '"');
  const placeholders = keys.map(() => "?");

  const insert = db.prepare(
    `INSERT INTO claims(${columns.join(",")}) VALUES(${placeholders.join(",")})`,
  );

  for (const row of rows) insert.run(...keys.map((key) => row[key]));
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

function unknownMemoryPressure(cause) {
  return Object.assign(
    new Error(
      "Cannot read macOS memory pressure. Check the system memory probe before retrying.",
      { cause },
    ),
    { code: "MEMORY_PRESSURE_UNKNOWN" },
  );
}

export function checkMemoryPressure(level, { allowWarning = false } = {}) {
  const value = level.trim();

  if (value === "1" || (value === "2" && allowWarning)) return;

  if (value !== "2" && value !== "4") throw unknownMemoryPressure();

  const severity = value === "2" ? "warning" : "critical";
  throw Object.assign(
    new Error(
      `macOS memory pressure is at the ${severity} level. Wait for normal memory pressure before starting new work.`,
    ),
    { code: "MEMORY_PRESSURE", severity },
  );
}

export async function reserveStorage(home, job, directory, storage) {
  const dirs = storagePolicyDirectories(home);

  const [config, { percent, reserveBytes }] = await Promise.all([
    policy(dirs),
    storageGuard(dirs),
  ]);

  if (reserveBytes && !config)
    throw new Error(
      "reserveBytes requires storage-pressure.json for build estimates and outstanding reservations.",
    );

  if (!config && percent === null) return null;
  const accountForClaims = percent === null || reserveBytes > 0;

  const destination = realpathSync(directory);
  const staging = storage.role === "vm-install" ? realpathSync(tmpdir()) : null;

  function checkPercentage() {
    const requested = [
      {
        directory: destination,
        bytes: storage.budgetBytes ?? 0,
        floor: storage.minimumFreeBytes,
      },
    ];

    if (staging !== null)
      requested.push({
        directory: staging,
        bytes: config?.vmInstallationBytes ?? 0,
        floor: storage.minimumFreeBytes,
      });

    if (config?.swapHeadroomBytes)
      requested.push({ directory: realpathSync(home), bytes: 0, floor: 0 });
    checkCapacity([], requested, measure, percent);
  }

  if (!config) {
    checkPercentage();

    return null;
  }

  if (process.platform === "darwin" && config.swapHeadroomBytes > 0) {
    const { stdout } = await promisify(execFile)(
      "/usr/sbin/sysctl",
      ["-n", "kern.memorystatus_vm_pressure_level"],
      { timeout: 2000 },
    ).catch((cause) => {
      throw unknownMemoryPressure(cause);
    });

    checkMemoryPressure(stdout, {
      allowWarning:
        storage.releasePromotion === true &&
        storage.build === false &&
        storage.role === "build",
    });
  }

  const floor = Math.max(
    storage.minimumFreeBytes,
    config.minimumFreeBytes,
    reserveBytes,
  );

  const defaultBudgetBytes =
    storage.build === false
      ? Math.min(config.buildExpectedBytes, NON_BUILD_QUEUE_MAX_BYTES)
      : config.buildExpectedBytes;

  const usageDirectory =
    typeof storage.usageDirectory === "string" &&
    storage.usageDirectory.length > 0
      ? storage.usageDirectory
      : null;

  const baselineBytes =
    Number.isSafeInteger(storage.baselineBytes) && storage.baselineBytes > 0
      ? storage.baselineBytes
      : 0;

  const claims = [
    {
      directory: destination,
      bytes: storage.budgetBytes ?? defaultBudgetBytes,
      floor,
      usageDirectory,
      baselineBytes,
    },
  ];

  if (staging !== null)
    claims.push({
      directory: staging,
      bytes: config.vmInstallationBytes,
      floor,
      usageDirectory: null,
      baselineBytes: 0,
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

  const preRead = accountForClaims ? await readClaimSnapshots(home, job) : [];
  const availBeforeByDir = new Map();

  for (const dir of accountForClaims
    ? new Set([
        ...capacityRequests.map((claim) => claim.directory),
        ...preRead.map((claim) => claim.directory),
      ])
    : []) {
    try {
      availBeforeByDir.set(dir, measure(dir));
    } catch (error) {
      if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
    }
  }

  const effectiveByKey = new Map();

  for (const claim of preRead) {
    const usageDir = resolveClaimUsageDirectory(claim);

    if (usageDir === null) continue;
    const observed = measureDirectoryAllocatedBytes(usageDir);

    const baseline = BigInt(
      Number.isSafeInteger(claim.baseline_bytes) && claim.baseline_bytes > 0
        ? claim.baseline_bytes
        : 0,
    );

    const consumed = observed > baseline ? observed - baseline : 0n;
    const rawBytes = BigInt(claim.bytes);
    const effective = rawBytes > consumed ? rawBytes - consumed : 0n;
    effectiveByKey.set(claimKey(claim), effective);
  }

  const measureSafe = (dir) => {
    const cur = measure(dir);

    if (
      percent !== null &&
      capacityRequests.some((claim) => claim.directory === dir)
    )
      assertFreePercent(cur, percent);
    const before = availBeforeByDir.get(dir);

    if (
      before &&
      before.device === cur.device &&
      before.available < cur.available
    )
      return { device: cur.device, available: before.available };

    return cur;
  };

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

    if (accountForClaims) {
      const active = db.prepare("SELECT * FROM claims WHERE job<>?").all(job);

      const effectiveActive = active.map((row) => {
        const eff = effectiveByKey.get(claimKey(row));

        return eff === undefined ? row : { ...row, bytes: eff };
      });

      checkCapacity(effectiveActive, capacityRequests, measureSafe);
    } else checkPercentage();

    db.prepare("DELETE FROM claims WHERE job=?").run(job);
    insertClaims(
      db,
      claims.map(
        ({ directory, bytes, floor, usageDirectory, baselineBytes }) => ({
          job,
          token,
          directory,
          bytes,
          floor,
          usage_directory: usageDirectory,
          baseline_bytes: baselineBytes,
        }),
      ),
    );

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
        insertClaims(db, previous);
      }
    });
}

export function reserveBuild(cwd, vmInstall, job, options = {}) {
  return reserveStorage(homedir(), job, cwd, {
    role: vmInstall ? "vm-install" : "build",
    build: vmInstall ? true : options.build !== false,
    releasePromotion: Boolean(options.releasePromotion),
    minimumFreeBytes: 0,
    transient: true,
  });
}

export async function prepareBuildReservation(cwd, vmInstall, job, options) {
  const release = await reserveBuild(cwd, vmInstall, job, options);

  const trackChild = release
    ? async (pid) => {
        await transaction(homedir(), (db) =>
          db.prepare("UPDATE runners SET child=? WHERE job=?").run(pid, job),
        );
      }
    : undefined;

  return { release, trackChild };
}

export async function withBuildReservation(
  cwd,
  vmInstall,
  run,
  job = randomUUID(),
  options = {},
) {
  const { release, trackChild } = await prepareBuildReservation(
    cwd,
    vmInstall,
    job,
    options,
  );

  try {
    return await run(trackChild);
  } finally {
    await release?.();
  }
}
