import { execFile } from "node:child_process";
import { readFile, lstat, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import { DEFAULT_FREE_PERCENT } from "./storage-percent.mjs";

const run = promisify(execFile);

const MAC_CAPACITY = `
ObjC.import("Foundation");
function run(args) {
  const url = $.NSURL.fileURLWithPath(args[0]);
  const result = Ref(), error = Ref();
  if (!url.getResourceValueForKeyError(result, $.NSURLVolumeAvailableCapacityForImportantUsageKey, error))
    throw Error(ObjC.unwrap(error[0].localizedDescription));
  return ObjC.unwrap(result[0].stringValue);
}`;

async function macAvailable(directory, signal) {
  const { stdout } = await run(
    "/usr/bin/osascript",
    ["-l", "JavaScript", "-e", MAC_CAPACITY, resolve(directory)],
    { signal, timeout: 3000, maxBuffer: 4096 },
  );

  if (!/^[0-9]+$/u.test(stdout.trim()))
    throw new Error("macOS did not report available disk space.");

  return BigInt(stdout.trim());
}

export async function volumeSpace(directory, signal) {
  const [stats, mac] = await Promise.all([
    statfs(directory, { bigint: true }),
    process.platform === "darwin" ? macAvailable(directory, signal) : null,
  ]);

  const total = stats.blocks * stats.bsize;
  const available = mac ?? stats.bavail * stats.bsize;

  if (total <= 0n || available < 0n || available > total)
    throw new Error("Cannot determine storage capacity.");

  return { total, available, free: stats.bfree * stats.bsize };
}

export function storagePolicyDirectories(home = homedir()) {
  const primary = join(home, ".omnyo");
  const configured = process.env.OMNYO_DATA_DIR?.trim();

  if (configured === "") throw new Error("OMNYO_DATA_DIR must not be empty");

  const data = configured
    ? resolve(configured.replace(/^~(?=[/\\]|$)/, () => home))
    : primary;

  return [...new Set([primary, data])];
}

export async function readPolicyFile(file) {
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
  const { minimumFreePercent = DEFAULT_FREE_PERCENT, reserveBytes = 0 } = value;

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

async function hasBytePolicy(directory) {
  const policies = await Promise.all(
    ["storage-admission.json", "storage-pressure.json"].map(async (name) => {
      try {
        await lstat(join(directory, name));

        return true;
      } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
      }
    }),
  );

  return policies.some(Boolean);
}

export async function storageGuard(directories = storagePolicyDirectories()) {
  const values = await Promise.all(directories.map(readGuard));

  if (values.every((value) => value === null)) {
    const legacy = (await Promise.all(directories.map(hasBytePolicy))).some(
      Boolean,
    );

    return { percent: legacy ? null : DEFAULT_FREE_PERCENT, reserveBytes: 0 };
  }

  return {
    percent: Math.max(...values.map((value) => value?.minimumFreePercent ?? 0)),
    reserveBytes: Math.max(...values.map((value) => value?.reserveBytes ?? 0)),
  };
}
