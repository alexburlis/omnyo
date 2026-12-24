import { lstat, readFile, realpath, statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

function missing(error) {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function bytes(value, positive) {
  return Number.isSafeInteger(value) && (positive ? value > 0 : value >= 0);
}

async function workloadPolicy() {
  const configured = process.env.OMNYO_DATA_DIR?.trim() ?? "~/.omnyo";

  if (!configured) throw new Error("OMNYO_DATA_DIR must not be empty");

  const dataDir =
    configured === "~" ||
    configured.startsWith("~/") ||
    (process.platform === "win32" && configured.startsWith("~\\"))
      ? resolve(homedir(), configured.slice(2))
      : resolve(configured);

  const file = join(dataDir, "storage-admission.json");

  const info = await lstat(file, { bigint: true }).catch((error) => {
    if (missing(error)) return null;
    throw error;
  });

  if (!info) return null;

  if (!info.isFile() || info.size > 4096n)
    throw new Error("Expected a small regular storage-admission.json file.");

  const policy = JSON.parse(await readFile(file, "utf8"));

  if (
    !bytes(policy?.minimumFreeBytes, true) ||
    !bytes(policy?.buildExpectedBytes, true) ||
    !Number.isSafeInteger(
      policy.minimumFreeBytes + policy.buildExpectedBytes,
    ) ||
    Object.keys(policy).length !== 2
  )
    throw new Error(
      "storage-admission.json requires positive integer minimumFreeBytes and buildExpectedBytes.",
    );

  return { ...policy, dev: info.dev };
}

export async function assertBuildStorageAdmission(directory) {
  const policy = await workloadPolicy();

  if (!policy) return;
  const root = await realpath(directory);

  if ((await lstat(root, { bigint: true })).dev !== policy.dev) return;
  await assertStorageAdmission({
    directory: root,
    expectedBytes: policy.buildExpectedBytes,
    minimumFreeBytes: policy.minimumFreeBytes,
  });
}

export async function assertScratchStorageAdmission(request) {
  return measure(request, await workloadPolicy());
}

export function assertStorageAdmission(request) {
  return measure(request, null);
}

async function measure({ directory, expectedBytes, minimumFreeBytes }, policy) {
  if (
    !bytes(expectedBytes, true) ||
    !bytes(minimumFreeBytes, false) ||
    !Number.isSafeInteger(expectedBytes + minimumFreeBytes)
  )
    throw new Error(
      "Storage admission requires a finite positive allocation and a finite reserve.",
    );

  if (
    typeof directory !== "string" ||
    !isAbsolute(directory) ||
    resolve(directory) !== directory
  )
    throw new Error(
      "Storage admission requires an exact absolute destination.",
    );

  let filesystemDirectory = directory;
  let before;

  for (;;) {
    try {
      before = await lstat(filesystemDirectory, { bigint: true });
      break;
    } catch (error) {
      if (
        !missing(error) ||
        dirname(filesystemDirectory) === filesystemDirectory
      )
        throw error;
      filesystemDirectory = dirname(filesystemDirectory);
    }
  }

  if (
    !before.isDirectory() ||
    before.isSymbolicLink() ||
    (await realpath(filesystemDirectory)) !== filesystemDirectory
  )
    throw new Error(
      "Storage admission refuses a symbolic or nonphysical destination.",
    );

  const reserve =
    policy?.dev === before.dev
      ? Math.max(minimumFreeBytes, policy.minimumFreeBytes)
      : minimumFreeBytes;

  if (!Number.isSafeInteger(expectedBytes + reserve))
    throw new Error(
      "Storage admission exceeds the safe integer range. No allocation was created.",
    );

  const space = await statfs(filesystemDirectory, { bigint: true });
  const after = await lstat(filesystemDirectory, { bigint: true });

  if (
    before.dev !== after.dev ||
    before.ino !== after.ino ||
    !after.isDirectory() ||
    (await realpath(filesystemDirectory)) !== filesystemDirectory
  )
    throw new Error("The storage destination changed during admission.");

  if (space.bavail < 0n || space.bsize <= 0n)
    throw new Error("The storage destination has unknown available space.");

  const available = space.bavail * space.bsize;
  const requiredBytes = expectedBytes + reserve;

  if (available < BigInt(requiredBytes))
    throw Object.assign(
      new Error(
        `Storage admission needs ${requiredBytes} bytes but only ${available} bytes are available. No allocation was created.`,
      ),
      { code: "STORAGE_PRESSURE" },
    );

  return {
    directory,
    filesystemDirectory,
    availableBytes: Number(
      available > BigInt(Number.MAX_SAFE_INTEGER)
        ? BigInt(Number.MAX_SAFE_INTEGER)
        : available,
    ),
    requiredBytes,
    expectedBytes,
    minimumFreeBytes: reserve,
  };
}
