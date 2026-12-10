import { createHash } from "node:crypto";
import * as nodeFileSystem from "node:fs";
import { createRequire } from "node:module";
import type { CentralDirectory, File } from "unzipper";
import { extractFile, statFile } from "@electron/asar";

const fileSystem: typeof nodeFileSystem = process.versions.electron
  ? createRequire(process.execPath)("original-fs")
  : nodeFileSystem;

const { createReadStream } = fileSystem;

const { stat } = fileSystem.promises;

const MAX_ARCHIVE_FILES = 200_000;

const MAX_INVENTORY_FILE_BYTES = 1024 ** 3;

const MAX_INVENTORY_TOTAL_BYTES = 8 * 1024 ** 3;

export function isSymlinkArchiveEntry(entry: File): boolean {
  const mode = Math.floor(entry.externalFileAttributes / 65536) % 65536;

  return Math.floor(mode / 4096) === 10;
}

export function desktopPackageFromAsar(path: string): Buffer {
  const entry = statFile(path, "package.json", false);

  if (
    !("size" in entry) ||
    entry.unpacked ||
    entry.size < 0 ||
    entry.size > 131072
  ) {
    throw new Error();
  }

  return extractFile(path, "package.json", false);
}

export async function hashFile(
  path: string,
  algorithm: "sha256" | "sha512",
): Promise<string> {
  const digest = createHash(algorithm);

  for await (const chunk of createReadStream(path)) {
    digest.update(chunk);
  }

  return digest.digest(algorithm === "sha512" ? "base64" : "hex");
}

export async function entryBytes(entry: File, limit: number): Promise<Buffer> {
  if (
    entry.type !== "File" ||
    entry.uncompressedSize > limit ||
    entry.uncompressedSize < 0
  ) {
    throw new Error();
  }

  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of entry.stream()) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += bytes.length;

    if (size > limit) {
      throw new Error();
    }

    chunks.push(bytes);
  }

  if (size !== entry.uncompressedSize) {
    throw new Error();
  }

  return Buffer.concat(chunks);
}

export async function hashArchiveEntry(
  entry: File,
  maxBytes: number,
): Promise<string> {
  if (
    entry.uncompressedSize > maxBytes ||
    entry.uncompressedSize < 0 ||
    isSymlinkArchiveEntry(entry)
  ) {
    throw new Error();
  }

  const hash = createHash("sha256");
  let size = 0;

  for await (const chunk of entry.stream()) {
    size += chunk.length;

    if (size > entry.uncompressedSize || size > maxBytes) {
      throw new Error();
    }

    hash.update(chunk);
  }

  if (size !== entry.uncompressedSize) {
    throw new Error();
  }

  return hash.digest("hex");
}

export function inventoryPath(path: string): boolean {
  return (
    (path === "package.json" ||
      ["dist/", "server/dist/", "host-daemon/dist/", "app/dist/"].some(
        (prefix) => path.startsWith(prefix),
      )) &&
    path !== "dist/runtime-identity.json" &&
    !path.endsWith(".map")
  );
}

export function validateArchiveEntries(
  archive: CentralDirectory,
): Map<string, File> {
  if (archive.files.length > MAX_ARCHIVE_FILES) {
    throw new Error();
  }

  const entries = new Map<string, File>();

  for (const file of archive.files) {
    const path = file.path;

    if (
      path.startsWith("/") ||
      path.includes("\\") ||
      path.split("/").some((part) => part === "." || part === "..") ||
      entries.has(path)
    ) {
      throw new Error();
    }

    entries.set(path, file);
  }

  return entries;
}

export async function collectRuntimeInventoryHashes(
  files: readonly File[],
  runtimePrefix: string,
): Promise<{ path: string; sha256: string }[]> {
  const pending: { path: string; entry: File }[] = [];
  let total = 0;

  for (const entry of files) {
    if (!entry.path.startsWith(runtimePrefix) || entry.type === "Directory") {
      continue;
    }

    const path = entry.path.slice(runtimePrefix.length);

    if (!inventoryPath(path)) {
      continue;
    }

    if (isSymlinkArchiveEntry(entry)) {
      throw new Error();
    }

    total += entry.uncompressedSize;

    if (
      total > MAX_INVENTORY_TOTAL_BYTES ||
      entry.uncompressedSize > MAX_INVENTORY_FILE_BYTES
    ) {
      throw new Error();
    }

    pending.push({ path, entry });
  }

  const hashed: { path: string; sha256: string }[] = [];

  for (let offset = 0; offset < pending.length; offset += 16) {
    const batch = await Promise.all(
      pending.slice(offset, offset + 16).map(async ({ path, entry }) => ({
        path,
        sha256: await hashArchiveEntry(entry, MAX_INVENTORY_FILE_BYTES),
      })),
    );

    hashed.push(...batch);
  }

  hashed.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return hashed;
}

export async function verifyExpectedFileDigest(
  filePath: string,
  expected: { size: number; sha512: string } | undefined,
  maxBytes?: number,
): Promise<{ size: number; sha512: string }> {
  const info = await stat(filePath);

  if (
    !info.isFile() ||
    !expected ||
    info.size !== expected.size ||
    (maxBytes !== undefined && info.size > maxBytes) ||
    (await hashFile(filePath, "sha512")) !== expected.sha512
  ) {
    throw new Error();
  }

  return expected;
}
