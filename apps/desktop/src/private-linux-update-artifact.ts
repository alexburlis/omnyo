import { open, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { RELEASE_VERSION_PATTERN } from "@omnyo/config/release-version";
import {
  readRuntimeIdentity,
  verifyRuntimeIdentity,
} from "@omnyo/server-archive/runtime-identity";
import {
  desktopPackageFromAsar,
  hashFile,
  verifyExpectedFileDigest,
} from "./private-update-archive-common.js";
import {
  isNewerNativeVersion,
  nativeNumericVersion,
  type PrivateReleaseInfo,
} from "./private-update-config.js";
import type { PrivateUpdateArtifact } from "./private-update-install.js";

const MAX_APPIMAGE_BYTES = 2 * 1024 ** 3;

const ELF_MAGIC = Buffer.from([0x7f, 0x45, 0x4c, 0x46]);

const SQUASHFS_MAGIC = Buffer.from([0x68, 0x73, 0x71, 0x73]);

const SQUASHFS_HEADER_BYTES = 96;

const MAX_FALLBACK_SCAN_BYTES = 2 * 1024 ** 2;

const RUNTIME_PACKAGE_PATH = [
  "app.asar.unpacked",
  "node_modules",
  "omnyo-app",
] as const;

const identitySchema = z
  .object({
    schema: z.literal(1),
    appId: z.enum([
      "dev.omnyo.private",
      "dev.omnyo.private.nightly",
      "dev.omnyo.beta",
    ]),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    runtimeVersion: z.string().regex(RELEASE_VERSION_PATTERN),
    protocolVersion: z.number().int().positive(),
    runtimeSha256: z.string().regex(/^[a-f0-9]{64}$/),
    executable: z
      .string()
      .regex(/^[A-Za-z0-9._-]+$/)
      .refine((value) => value !== "." && value !== ".."),
    executableSha256: z.string().regex(/^[a-f0-9]{64}$/),
    desktopSha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();

function isValidSquashfsHeader(header: Buffer): boolean {
  if (header.length < SQUASHFS_HEADER_BYTES) return false;

  if (!header.subarray(0, 4).equals(SQUASHFS_MAGIC)) return false;

  const major = header.readUInt16LE(28);
  const minor = header.readUInt16LE(30);

  return major === 4 && minor === 0;
}

function readElfEndOffset(header: Buffer): number | null {
  if (header.length < 64) return null;

  if (!header.subarray(0, 4).equals(ELF_MAGIC)) return null;

  const elfClass = header[4];
  const elfEndian = header[5];

  if (elfEndian !== 1) return null;

  if (elfClass === 2) {
    const shoff = header.readBigUInt64LE(40);
    const shentsize = BigInt(header.readUInt16LE(58));
    const shnum = BigInt(header.readUInt16LE(60));

    if (shoff === 0n || shentsize === 0n || shnum === 0n) return 0;

    const end = shoff + shentsize * shnum;

    return end <= BigInt(MAX_APPIMAGE_BYTES) ? Number(end) : null;
  }

  if (elfClass === 1) {
    const shoff = header.readUInt32LE(32);
    const shentsize = header.readUInt16LE(46);
    const shnum = header.readUInt16LE(48);

    if (shoff === 0 || shentsize === 0 || shnum === 0) return 0;

    const end = shoff + shentsize * shnum;

    return end <= MAX_APPIMAGE_BYTES ? end : null;
  }

  return null;
}

export async function verifyAppImageContainer(file: string): Promise<void> {
  const size = (await stat(file)).size;

  if (size <= SQUASHFS_HEADER_BYTES + 64 || size > MAX_APPIMAGE_BYTES) {
    throw new Error("AppImage file size is out of bounds");
  }

  const handle = await open(file, "r");

  try {
    const elfHeader = Buffer.alloc(64);
    const { bytesRead } = await handle.read(elfHeader, 0, 64, 0);

    if (bytesRead !== 64) throw new Error("AppImage ELF header is truncated");

    const elfEnd = readElfEndOffset(elfHeader);

    if (elfEnd === null) {
      throw new Error("AppImage ELF header is invalid");
    }

    if (elfEnd > 0) {
      if (elfEnd + SQUASHFS_HEADER_BYTES > size) {
        throw new Error("AppImage SquashFS payload offset is out of bounds");
      }

      const squashHeader = Buffer.alloc(SQUASHFS_HEADER_BYTES);

      const read = await handle.read(
        squashHeader,
        0,
        SQUASHFS_HEADER_BYTES,
        elfEnd,
      );

      if (
        read.bytesRead === SQUASHFS_HEADER_BYTES &&
        isValidSquashfsHeader(squashHeader)
      ) {
        return;
      }

      throw new Error("AppImage SquashFS superblock is missing at ELF end");
    }

    const scanLength = Math.min(size, MAX_FALLBACK_SCAN_BYTES);
    const scanBuffer = Buffer.alloc(scanLength);
    const scanned = await handle.read(scanBuffer, 0, scanLength, 0);

    if (scanned.bytesRead !== scanLength) {
      throw new Error("AppImage fallback scan read failed");
    }

    for (
      let offset = 64;
      (offset = scanBuffer.indexOf(SQUASHFS_MAGIC, offset)) >= 0;
      offset += 1
    ) {
      if (offset + SQUASHFS_HEADER_BYTES > scanBuffer.length) break;

      if (
        isValidSquashfsHeader(
          scanBuffer.subarray(offset, offset + SQUASHFS_HEADER_BYTES),
        )
      ) {
        return;
      }
    }

    throw new Error("AppImage SquashFS superblock was not found");
  } finally {
    await handle.close();
  }
}

export async function inspectDownloadedPrivateLinuxUpdate(args: {
  file: string;
  release: PrivateReleaseInfo;
  currentVersion: string;
  expectedAppId: string;
  expectedProtocolVersion: number;
}): Promise<PrivateUpdateArtifact> {
  try {
    const expected = await verifyExpectedFileDigest(
      args.file,
      args.release.files[0],
    );

    const metadata = args.release.omnyoPrivate;

    if (
      metadata.platform !== "linux" ||
      metadata.teamId !== "" ||
      metadata.appId !== args.expectedAppId ||
      !isNewerNativeVersion(args.release.version, args.currentVersion) ||
      nativeNumericVersion(metadata.runtimeVersion) !== args.release.version ||
      metadata.protocolVersion < args.expectedProtocolVersion ||
      metadata.runtimeSha256 === undefined ||
      metadata.desktopSha256 === undefined ||
      metadata.executableSha256 === undefined
    ) {
      throw new Error("Linux update release metadata is invalid");
    }

    await verifyAppImageContainer(args.file);

    if ((await hashFile(args.file, "sha512")) !== expected.sha512) {
      throw new Error("Linux update digest changed during inspection");
    }

    return {
      version: args.release.version,
      runtimeVersion: metadata.runtimeVersion,
      protocolVersion: metadata.protocolVersion,
      appId: metadata.appId,
      teamId: "",
      sha512: expected.sha512,
      runtimeSha256: metadata.runtimeSha256,
      desktopSha256: metadata.desktopSha256,
      executableSha256: metadata.executableSha256,
    };
  } catch (error) {
    throw new Error("Private Linux update artifact is invalid", {
      cause: error,
    });
  }
}

export async function inspectInstalledPrivateLinuxUpdate(
  appRoot: string,
): Promise<PrivateUpdateArtifact> {
  try {
    const resources = join(appRoot, "resources");

    const metadata = identitySchema.parse(
      JSON.parse(
        await readFile(join(resources, "private-update-identity.json"), "utf8"),
      ),
    );

    const runtimeRoot = join(resources, ...RUNTIME_PACKAGE_PATH);

    const identity = await readRuntimeIdentity(runtimeRoot);
    await verifyRuntimeIdentity(runtimeRoot, identity);

    const desktop = z
      .object({
        version: z.string(),
        name: z.enum([
          "@omnyo/desktop",
          "omnyo",
          "omnyo-private",
          "omnyo-private-nightly",
        ]),
      })
      .parse(
        JSON.parse(
          desktopPackageFromAsar(join(resources, "app.asar")).toString("utf8"),
        ),
      );

    const expectedDesktopName =
      metadata.appId === "dev.omnyo.beta"
        ? "omnyo"
        : metadata.appId.endsWith(".nightly")
          ? "omnyo-private-nightly"
          : "omnyo-private";

    if (
      (desktop.name !== "@omnyo/desktop" &&
        desktop.name !== expectedDesktopName) ||
      (await hashFile(join(resources, "app.asar"), "sha256")) !==
        metadata.desktopSha256
    ) {
      throw new Error("Linux desktop bundle identity mismatch");
    }

    if (
      metadata.runtimeVersion !== desktop.version ||
      metadata.runtimeVersion !== identity.runtimeVersion ||
      metadata.protocolVersion !== identity.hostDaemonProtocolVersion ||
      metadata.runtimeSha256 !== identity.runtimeSha256 ||
      nativeNumericVersion(metadata.runtimeVersion) !== metadata.version ||
      (await hashFile(join(appRoot, metadata.executable), "sha256")) !==
        metadata.executableSha256
    ) {
      throw new Error("Linux installed update identity mismatch");
    }

    return {
      version: metadata.version,
      runtimeVersion: metadata.runtimeVersion,
      protocolVersion: metadata.protocolVersion,
      appId: metadata.appId,
      teamId: "",
      sha512: "",
      runtimeSha256: metadata.runtimeSha256,
      desktopSha256: metadata.desktopSha256,
      executableSha256: metadata.executableSha256,
    };
  } catch (error) {
    throw new Error("Private Linux installed identity is invalid", {
      cause: error,
    });
  }
}
