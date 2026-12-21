import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { WorkspaceError } from "../git.js";
import type { FileStorageInfo, VolumeSpaceInfo } from "./types.js";

const execFileAsync = promisify(execFile);

const storageGuardSchema = z
  .object({
    minimumFreePercent: z.number().int().min(1).max(99).optional(),
    reserveBytes: z.number().int().nonnegative().safe().optional(),
  })
  .strict();

const PYTHON_APFS_PRIVATE_SIZE_SCRIPT = [
  "import ctypes, json, struct, sys",
  "libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib')",
  "class AttrList(ctypes.Structure):",
  "    _fields_ = [('bitmapcount', ctypes.c_ushort), ('reserved', ctypes.c_ushort), ('commonattr', ctypes.c_uint32), ('volattr', ctypes.c_uint32), ('dirattr', ctypes.c_uint32), ('fileattr', ctypes.c_uint32), ('forkattr', ctypes.c_uint32)]",
  "al = AttrList(5, 0, 0, 0, 0, 0, 0x08)",
  "out = {}",
  "for p in sys.argv[1:]:",
  "    buf = ctypes.create_string_buffer(16)",
  "    rc = libc.getattrlist(p.encode('utf-8'), ctypes.byref(al), buf, 16, 0x20)",
  "    if rc == 0:",
  "        length, priv = struct.unpack('<IQ', buf.raw[:12])",
  "        out[p] = priv if length >= 12 else None",
  "    else:",
  "        out[p] = None",
  "sys.stdout.write(json.dumps(out))",
].join("\n");

export type ApfsPrivateSizeProbe = (
  filePaths: readonly string[],
  signal?: AbortSignal,
) => Promise<ReadonlyMap<string, number | null>>;

/**
 * Queries macOS APFS ATTR_CMNEXT_PRIVATESIZE for a batch of files in one helper invocation.
 */
export async function probeApfsPrivateSizes(
  filePaths: readonly string[],
  signal?: AbortSignal,
): Promise<ReadonlyMap<string, number | null>> {
  const result = new Map<string, number | null>();

  if (process.platform !== "darwin" || filePaths.length === 0) {
    return result;
  }

  try {
    const { stdout } = await execFileAsync(
      "python3",
      ["-c", PYTHON_APFS_PRIVATE_SIZE_SCRIPT, ...filePaths],
      {
        signal,
        timeout: 15_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );

    const parsed = JSON.parse(stdout) as Record<string, unknown>;

    for (const filePath of filePaths) {
      const value = parsed[filePath];
      result.set(
        filePath,
        typeof value === "number" && Number.isSafeInteger(value) && value >= 0
          ? value
          : null,
      );
    }
  } catch {
    for (const filePath of filePaths) {
      result.set(filePath, null);
    }
  }

  return result;
}

/**
 * Inspects logical, allocated, and private APFS disk usage for a single file.
 */
export async function inspectFileStorage(
  filePath: string,
  signal?: AbortSignal,
  privateSizeProbe: ApfsPrivateSizeProbe = probeApfsPrivateSizes,
): Promise<FileStorageInfo> {
  const stat = await fs.lstat(filePath, { bigint: true });
  const logicalBytes = Number(stat.size);
  const allocatedBytes = Number(stat.blocks * 512n);

  if (process.platform === "darwin") {
    const probeMap = await privateSizeProbe([filePath], signal);
    const privateSize = probeMap.get(filePath);

    if (
      typeof privateSize === "number" &&
      Number.isSafeInteger(privateSize) &&
      privateSize >= 0
    ) {
      return {
        logicalBytes,
        allocatedBytes,
        privateBytes: privateSize,
        privateBytesSource: "apfs-private-size",
      };
    }
  }

  return {
    logicalBytes,
    allocatedBytes,
    privateBytes: allocatedBytes,
    privateBytesSource: "allocated-blocks",
  };
}

/**
 * Inspects logical, allocated, and private APFS disk usage across multiple files in one batch.
 */
export async function inspectFilesStorage(
  filePaths: readonly string[],
  signal?: AbortSignal,
  privateSizeProbe: ApfsPrivateSizeProbe = probeApfsPrivateSizes,
): Promise<Map<string, FileStorageInfo>> {
  const output = new Map<string, FileStorageInfo>();

  if (filePaths.length === 0) {
    return output;
  }

  const [stats, probeMap] = await Promise.all([
    Promise.all(
      filePaths.map((filePath) => fs.lstat(filePath, { bigint: true })),
    ),
    process.platform === "darwin"
      ? privateSizeProbe(filePaths, signal)
      : Promise.resolve(new Map<string, number | null>()),
  ]);

  for (let i = 0; i < filePaths.length; i += 1) {
    const filePath = filePaths[i]!;
    const stat = stats[i]!;
    const logicalBytes = Number(stat.size);
    const allocatedBytes = Number(stat.blocks * 512n);
    const privateSize = probeMap.get(filePath);

    if (
      typeof privateSize === "number" &&
      Number.isSafeInteger(privateSize) &&
      privateSize >= 0
    ) {
      output.set(filePath, {
        logicalBytes,
        allocatedBytes,
        privateBytes: privateSize,
        privateBytesSource: "apfs-private-size",
      });
    } else {
      output.set(filePath, {
        logicalBytes,
        allocatedBytes,
        privateBytes: allocatedBytes,
        privateBytesSource: "allocated-blocks",
      });
    }
  }

  return output;
}

/**
 * Reads total, available, and free bytes for the volume backing the given path.
 */
export async function inspectVolumeSpace(
  dirPath: string,
): Promise<VolumeSpaceInfo> {
  const info = await fs.statfs(dirPath, { bigint: true });

  return {
    totalBytes: Number(info.blocks * info.bsize),
    availableBytes: Number(info.bavail * info.bsize),
    freeBytes: Number(info.bfree * info.bsize),
  };
}

async function readStorageGuardFile(
  filePath: string,
): Promise<{ minimumFreePercent: number; reserveBytes: number } | null> {
  let raw: string;

  try {
    const stat = await fs.lstat(filePath);

    if (!stat.isFile() || stat.size > 4096) {
      throw new WorkspaceError(
        "cow_storage_guard",
        `Expected a small regular storage policy file at ${filePath}`,
      );
    }

    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return null;
    }

    throw error;
  }

  let parsedJson: unknown;

  try {
    parsedJson = JSON.parse(raw);
  } catch (error) {
    throw new WorkspaceError(
      "cow_storage_guard",
      `Invalid JSON in ${filePath}`,
      {
        cause: error,
      },
    );
  }

  const parsed = storageGuardSchema.safeParse(parsedJson);

  if (!parsed.success) {
    throw new WorkspaceError(
      "cow_storage_guard",
      `Invalid storage guard configuration in ${filePath}`,
    );
  }

  return {
    minimumFreePercent: parsed.data.minimumFreePercent ?? 3,
    reserveBytes: parsed.data.reserveBytes ?? 0,
  };
}

/**
 * Enforces Omnyo storage-guard.json limits against the backing host volume.
 */
export async function checkBackingStorageAdmission(args: {
  backingDir: string;
  requiredBytes: number;
  homeDir?: string;
}): Promise<VolumeSpaceInfo> {
  const home = args.homeDir ?? homedir();
  const primary = path.join(home, ".omnyo");
  const configured = process.env.OMNYO_DATA_DIR?.trim();

  const dataDir =
    configured && configured.length > 0
      ? path.resolve(configured.replace(/^~(?=[/\\]|$)/u, () => home))
      : primary;

  const directories = [...new Set([primary, dataDir])];

  const guards = await Promise.all(
    directories.map((directory) =>
      readStorageGuardFile(path.join(directory, "storage-guard.json")),
    ),
  );

  const minimumFreePercent = Math.max(
    0,
    ...guards.map((guard) => guard?.minimumFreePercent ?? 0),
  );

  const reserveBytes = Math.max(
    0,
    ...guards.map((guard) => guard?.reserveBytes ?? 0),
  );

  const space = await inspectVolumeSpace(args.backingDir);
  const total = BigInt(space.totalBytes);
  const available = BigInt(space.availableBytes);
  const required = BigInt(Math.max(0, Math.ceil(args.requiredBytes)));
  const reserve = BigInt(reserveBytes);

  if (total <= 0n || available < 0n) {
    throw new WorkspaceError(
      "cow_storage_guard",
      `Cannot determine backing volume capacity for ${args.backingDir}`,
    );
  }

  if (minimumFreePercent > 0) {
    const remainingAfter = available - required;

    if (
      remainingAfter < 0n ||
      remainingAfter * 100n <= total * BigInt(minimumFreePercent)
    ) {
      throw new WorkspaceError(
        "cow_storage_pressure",
        `Backing storage pressure on ${args.backingDir}: ${space.availableBytes} of ${space.totalBytes} bytes free, requiring ${args.requiredBytes} bytes while preserving >${minimumFreePercent}% free.`,
      );
    }
  }

  if (reserve > 0n && available < required + reserve) {
    throw new WorkspaceError(
      "cow_storage_pressure",
      `Backing storage reserve exceeded on ${args.backingDir}: ${space.availableBytes} bytes free, requiring ${args.requiredBytes} plus ${reserveBytes} reserve bytes.`,
    );
  }

  return space;
}
