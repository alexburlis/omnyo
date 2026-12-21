import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WorkspaceError } from "../../git.js";
import {
  inspectFileStorage,
  type ApfsPrivateSizeProbe,
  probeApfsPrivateSizes,
} from "../accounting.js";
import {
  asPlistDict,
  getPlistArray,
  getPlistString,
  isPlistDict,
  parsePlist,
  type PlistDict,
} from "../plist.js";
import type {
  BackendProbeResult,
  FileStorageInfo,
  MountInfo,
} from "../types.js";
import {
  defaultCommandRunner,
  type CloneImageArgs,
  type CommandRunner,
  type CowStorageBackend,
  type CreateBlankImageArgs,
  type InspectMountArgs,
  type MountImageArgs,
  type UnmountImageArgs,
} from "./types.js";

const PYTHON_CLONEFILE_SCRIPT = [
  "import ctypes, errno, os, sys",
  "libc = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)",
  "rc = libc.clonefile(os.fsencode(sys.argv[1]), os.fsencode(sys.argv[2]), 0)",
  "if rc != 0:",
  "    err = ctypes.get_errno()",
  "    sys.stderr.write(os.strerror(err) + '\\n')",
  "    sys.exit(1)",
].join("\n");

function normalizeDevicePath(devEntry: string | null): string | null {
  if (!devEntry) return null;

  return devEntry.startsWith("/dev/") ? devEntry : `/dev/${devEntry}`;
}

function parseDarwinMajorVersion(release = os.release()): number {
  return Number.parseInt(release.split(".")[0] ?? "0", 10);
}

function parseDfMountPoint(stdout: string): string | null {
  const lines = stdout
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);

  const row = lines.at(-1);

  if (!row || lines.length < 2) {
    return null;
  }

  const match = /^\S+\s+\d+\s+\d+\s+\d+\s+\d+%\s+(.+)$/u.exec(row);

  return match?.[1]?.trim() ?? null;
}

function parseAttachEntities(plistXml: string): {
  devicePath: string | null;
  volumeDevicePath: string | null;
  mountPoint: string | null;
  filesystemType: string | null;
} {
  const root = asPlistDict(parsePlist(plistXml));
  const entities = getPlistArray(root, "system-entities").filter(isPlistDict);

  let wholeDisk: string | null = null;
  let volumeDevice: string | null = null;
  let mountPoint: string | null = null;
  let filesystemType: string | null = null;

  for (const entity of entities) {
    const contentHint = getPlistString(entity, "content-hint");
    const devEntry = normalizeDevicePath(getPlistString(entity, "dev-entry"));
    const entityMountPoint = getPlistString(entity, "mount-point");
    const fsType = getPlistString(entity, "filesystem-type");

    if (contentHint === "GUID_partition_scheme" && devEntry) {
      wholeDisk = devEntry;
    }

    if (contentHint === "Apple_APFS_Volume" || entityMountPoint) {
      volumeDevice = devEntry ?? volumeDevice;
      mountPoint = entityMountPoint ?? mountPoint;
      filesystemType = fsType ?? filesystemType;
    }
  }

  if (!wholeDisk && entities[0]) {
    wholeDisk = normalizeDevicePath(getPlistString(entities[0], "dev-entry"));
  }

  return {
    devicePath: wholeDisk,
    volumeDevicePath: volumeDevice,
    mountPoint,
    filesystemType,
  };
}

function findAttachedImageInHdiutil(
  plistXml: string,
  targetImagePath: string,
): {
  devicePath: string | null;
  volumeDevicePath: string | null;
  mountPoint: string | null;
  filesystemType: string | null;
} | null {
  const root = asPlistDict(parsePlist(plistXml));
  const images = getPlistArray(root, "images").filter(isPlistDict);
  const normalizedTarget = path.resolve(targetImagePath);

  for (const image of images) {
    const imagePath = getPlistString(image, "image-path");

    if (!imagePath || path.resolve(imagePath) !== normalizedTarget) {
      continue;
    }

    const entities = getPlistArray(image, "system-entities").filter(
      isPlistDict,
    );

    let wholeDisk: string | null = null;
    let volumeDevice: string | null = null;
    let mountPoint: string | null = null;
    let filesystemType: string | null = null;

    for (const entity of entities) {
      const contentHint = getPlistString(entity, "content-hint");
      const devEntry = normalizeDevicePath(getPlistString(entity, "dev-entry"));
      const entityMountPoint = getPlistString(entity, "mount-point");

      if (contentHint === "GUID_partition_scheme" && devEntry) {
        wholeDisk = devEntry;
      }

      if (contentHint === "Apple_APFS_Volume" || entityMountPoint) {
        volumeDevice = devEntry ?? volumeDevice;
        mountPoint = entityMountPoint ?? mountPoint;
        filesystemType =
          getPlistString(entity, "filesystem-type") ?? filesystemType;
      }
    }

    if (!wholeDisk && entities[0]) {
      wholeDisk = normalizeDevicePath(getPlistString(entities[0], "dev-entry"));
    }

    return {
      devicePath: wholeDisk,
      volumeDevicePath: volumeDevice,
      mountPoint,
      filesystemType,
    };
  }

  return null;
}

function parseDiskutilInfo(plistXml: string): PlistDict | null {
  try {
    const dict = asPlistDict(parsePlist(plistXml));

    if (dict.Error !== undefined) {
      return null;
    }

    return dict;
  } catch {
    return null;
  }
}

export interface MacosApfsBackendOptions {
  variant: "macos-asif" | "macos-sparseimage";
  runCommand?: CommandRunner;
  privateSizeProbe?: ApfsPrivateSizeProbe;
  platform?: NodeJS.Platform;
  darwinRelease?: string;
}

/**
 * macOS APFS copy-on-write disk image backend supporting ASIF (macOS 26+) and sparseimage (macOS 15+).
 */
export function createMacosApfsBackend(
  options: MacosApfsBackendOptions,
): CowStorageBackend {
  const { variant } = options;
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const privateSizeProbe = options.privateSizeProbe ?? probeApfsPrivateSizes;
  const platform = options.platform ?? process.platform;
  const darwinMajor = parseDarwinMajorVersion(options.darwinRelease);

  async function resolveVolumeMountPoint(
    targetPath: string,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const canonical = await fs
      .realpath(targetPath)
      .catch(() => path.resolve(targetPath));

    const df = await runCommand("df", ["-P", canonical], {
      signal,
      allowFailure: true,
      timeoutMs: 15_000,
    });

    if (df.exitCode !== 0) {
      return null;
    }

    return parseDfMountPoint(df.stdout);
  }

  async function readDiskutilInfo(
    target: string,
    signal?: AbortSignal,
  ): Promise<PlistDict | null> {
    const result = await runCommand("diskutil", ["info", "-plist", target], {
      signal,
      allowFailure: true,
      timeoutMs: 20_000,
    });

    if (result.exitCode !== 0 || !result.stdout.trim()) {
      return null;
    }

    return parseDiskutilInfo(result.stdout);
  }

  async function probe(
    backingDir: string,
    signal?: AbortSignal,
  ): Promise<BackendProbeResult> {
    if (platform !== "darwin") {
      return {
        kind: variant,
        supported: false,
        reason: `${variant} requires macOS.`,
      };
    }

    if (variant === "macos-asif" && darwinMajor < 25) {
      return {
        kind: variant,
        supported: false,
        reason: `ASIF disk images require macOS 26 or newer (detected Darwin ${darwinMajor}).`,
      };
    }

    if (variant === "macos-sparseimage" && darwinMajor < 24) {
      return {
        kind: variant,
        supported: false,
        reason: `APFS sparseimage fallback requires macOS 15 or newer (detected Darwin ${darwinMajor}).`,
      };
    }

    const mountPoint = await resolveVolumeMountPoint(backingDir, signal);

    if (!mountPoint) {
      return {
        kind: variant,
        supported: false,
        reason: `Cannot determine backing volume for ${backingDir}.`,
      };
    }

    const info = await readDiskutilInfo(mountPoint, signal);
    const fsType = info ? getPlistString(info, "FilesystemType") : null;

    if (fsType?.toLowerCase() !== "apfs") {
      return {
        kind: variant,
        supported: false,
        reason: `Backing directory ${backingDir} is not on an APFS volume (detected ${fsType ?? "unknown"}).`,
      };
    }

    if (variant === "macos-asif") {
      const check = await runCommand("diskutil", ["image", "info", "--help"], {
        signal,
        allowFailure: true,
        timeoutMs: 10_000,
      });

      if (check.exitCode !== 0) {
        return {
          kind: variant,
          supported: false,
          reason: "`diskutil image` is unavailable on this macOS installation.",
        };
      }
    }

    return {
      kind: variant,
      supported: true,
      reason:
        variant === "macos-asif"
          ? "macOS APFS volume supports ASIF disk images and clonefile(2)."
          : "macOS APFS volume supports sparseimage disk images and clonefile(2).",
    };
  }

  async function createBlankImage(args: CreateBlankImageArgs): Promise<void> {
    await fs.mkdir(path.dirname(args.imagePath), { recursive: true });

    const roundedSize = Math.max(
      64 * 1024 * 1024,
      Math.ceil(args.virtualSizeBytes / 4096) * 4096,
    );

    if (variant === "macos-asif") {
      await runCommand(
        "diskutil",
        [
          "image",
          "create",
          "blank",
          "--format",
          "ASIF",
          "--size",
          String(roundedSize),
          "--fs",
          "APFS",
          "--volumeName",
          args.volumeName,
          "--plist",
          args.imagePath,
        ],
        { signal: args.signal, timeoutMs: 120_000 },
      );

      return;
    }

    const sizeMb = Math.max(64, Math.ceil(roundedSize / (1024 * 1024)));
    await runCommand(
      "hdiutil",
      [
        "create",
        "-type",
        "SPARSE",
        "-fs",
        "APFS",
        "-size",
        `${sizeMb}m`,
        "-volname",
        args.volumeName,
        "-plist",
        args.imagePath,
      ],
      { signal: args.signal, timeoutMs: 120_000 },
    );
  }

  async function sealBaseImage(imagePath: string): Promise<void> {
    await fs.chmod(imagePath, 0o444);
  }

  async function cloneImage(args: CloneImageArgs): Promise<void> {
    await fs.mkdir(path.dirname(args.targetImagePath), { recursive: true });

    const [srcStat, dstParentStat] = await Promise.all([
      fs.lstat(args.sourceImagePath, { bigint: true }),
      fs.lstat(path.dirname(args.targetImagePath), { bigint: true }),
    ]);

    if (srcStat.dev !== dstParentStat.dev) {
      throw new WorkspaceError(
        "cow_clone_cross_device",
        "Source base image and destination clone path must share the same APFS volume.",
      );
    }

    const cloneResult = await runCommand(
      "python3",
      [
        "-c",
        PYTHON_CLONEFILE_SCRIPT,
        args.sourceImagePath,
        args.targetImagePath,
      ],
      { signal: args.signal, allowFailure: true, timeoutMs: 30_000 },
    );

    if (cloneResult.exitCode !== 0) {
      await fs.rm(args.targetImagePath, { force: true }).catch(() => undefined);

      const cpResult = await runCommand(
        "/bin/cp",
        ["-c", args.sourceImagePath, args.targetImagePath],
        { signal: args.signal, allowFailure: true, timeoutMs: 30_000 },
      );

      if (cpResult.exitCode !== 0) {
        await fs
          .rm(args.targetImagePath, { force: true })
          .catch(() => undefined);
        throw new WorkspaceError(
          "cow_clone_failed",
          `APFS clonefile failed: ${cpResult.stderr.trim() || cloneResult.stderr.trim()}`,
        );
      }
    }

    await fs.chmod(args.targetImagePath, 0o600);

    const storage = await inspectFileStorage(
      args.targetImagePath,
      args.signal,
      privateSizeProbe,
    );

    if (
      storage.privateBytesSource === "apfs-private-size" &&
      storage.privateBytes > 0
    ) {
      await fs.rm(args.targetImagePath, { force: true }).catch(() => undefined);
      throw new WorkspaceError(
        "cow_clone_not_shared",
        `Cloned disk image unexpectedly consumed ${storage.privateBytes} private bytes instead of sharing blocks.`,
      );
    }
  }

  async function mountImage(args: MountImageArgs): Promise<MountInfo> {
    await fs.mkdir(path.dirname(args.mountPoint), { recursive: true });

    const existing = await inspectMount({
      mountPoint: args.mountPoint,
      imagePath: args.imagePath,
      signal: args.signal,
    });

    if (existing.attached && !existing.mounted && existing.devicePath) {
      await runCommand("diskutil", ["eject", existing.devicePath], {
        signal: args.signal,
        allowFailure: true,
        timeoutMs: 30_000,
      });
    }

    const mountArgs =
      variant === "macos-asif"
        ? [
            "image",
            "attach",
            "--nobrowse",
            ...(args.readOnly ? ["--readOnly"] : []),
            "--plist",
            "--mountPoint",
            args.mountPoint,
            args.imagePath,
          ]
        : [
            "attach",
            "-nobrowse",
            ...(args.readOnly ? ["-readonly"] : []),
            "-plist",
            "-mountpoint",
            args.mountPoint,
            args.imagePath,
          ];

    const result = await runCommand(
      variant === "macos-asif" ? "diskutil" : "hdiutil",
      mountArgs,
      { signal: args.signal, timeoutMs: 60_000 },
    );

    const parsed = parseAttachEntities(result.stdout);
    const targetInfo = parsed.mountPoint ?? args.mountPoint;
    const diskInfo = await readDiskutilInfo(targetInfo, args.signal);
    const volumeUuid = diskInfo ? getPlistString(diskInfo, "VolumeUUID") : null;

    const fsType =
      (diskInfo ? getPlistString(diskInfo, "FilesystemType") : null) ??
      parsed.filesystemType;

    return {
      mounted: true,
      attached: true,
      mountPoint: await fs.realpath(targetInfo).catch(() => targetInfo),
      devicePath: parsed.devicePath,
      volumeDevicePath: parsed.volumeDevicePath,
      volumeUuid,
      filesystemType: fsType,
    };
  }

  async function inspectMount(args: InspectMountArgs): Promise<MountInfo> {
    const parentStat = await fs
      .lstat(path.dirname(args.mountPoint))
      .catch(() => null);

    const mountStat = await fs.lstat(args.mountPoint).catch(() => null);

    if (
      parentStat &&
      mountStat &&
      mountStat.isDirectory() &&
      mountStat.dev !== parentStat.dev
    ) {
      const diskInfo = await readDiskutilInfo(args.mountPoint, args.signal);

      const hdiutil = await runCommand("hdiutil", ["info", "-plist"], {
        signal: args.signal,
        allowFailure: true,
        timeoutMs: 15_000,
      });

      const attached =
        hdiutil.exitCode === 0 && hdiutil.stdout.trim()
          ? findAttachedImageInHdiutil(hdiutil.stdout, args.imagePath)
          : null;

      return {
        mounted: true,
        attached: true,
        mountPoint: await fs
          .realpath(args.mountPoint)
          .catch(() => args.mountPoint),
        devicePath: attached?.devicePath ?? args.devicePath ?? null,
        volumeDevicePath:
          attached?.volumeDevicePath ??
          (diskInfo
            ? normalizeDevicePath(getPlistString(diskInfo, "DeviceIdentifier"))
            : null),
        volumeUuid: diskInfo ? getPlistString(diskInfo, "VolumeUUID") : null,
        filesystemType: diskInfo
          ? getPlistString(diskInfo, "FilesystemType")
          : (attached?.filesystemType ?? null),
      };
    }

    const hdiutil = await runCommand("hdiutil", ["info", "-plist"], {
      signal: args.signal,
      allowFailure: true,
      timeoutMs: 15_000,
    });

    if (hdiutil.exitCode === 0 && hdiutil.stdout.trim()) {
      const attached = findAttachedImageInHdiutil(
        hdiutil.stdout,
        args.imagePath,
      );

      if (attached) {
        return {
          mounted: attached.mountPoint !== null,
          attached: true,
          mountPoint: attached.mountPoint,
          devicePath: attached.devicePath,
          volumeDevicePath: attached.volumeDevicePath,
          volumeUuid: null,
          filesystemType: attached.filesystemType,
        };
      }
    }

    return {
      mounted: false,
      attached: false,
      mountPoint: null,
      devicePath: null,
      volumeDevicePath: null,
      volumeUuid: null,
      filesystemType: null,
    };
  }

  async function unmountImage(args: UnmountImageArgs): Promise<void> {
    const state = await inspectMount({
      mountPoint: args.mountPoint,
      imagePath: args.imagePath,
      devicePath: args.devicePath,
      signal: args.signal,
    });

    const activeMount = state.mountPoint ?? args.mountPoint;

    const parentStat = await fs
      .lstat(path.dirname(activeMount))
      .catch(() => null);

    const mountStat = await fs.lstat(activeMount).catch(() => null);

    const isCurrentlyMounted =
      state.mounted ||
      Boolean(
        parentStat &&
        mountStat &&
        mountStat.isDirectory() &&
        mountStat.dev !== parentStat.dev,
      );

    if (isCurrentlyMounted) {
      const unmount = await runCommand("diskutil", ["unmount", activeMount], {
        signal: args.signal,
        allowFailure: true,
        timeoutMs: 30_000,
      });

      if (unmount.exitCode !== 0) {
        throw new WorkspaceError(
          "worktree_consumer",
          `Cannot unmount ${activeMount}: ${unmount.stderr.trim() || "volume is busy"}`,
        );
      }
    }

    const deviceToEject = state.devicePath ?? args.devicePath;

    if (deviceToEject) {
      const eject = await runCommand("diskutil", ["eject", deviceToEject], {
        signal: args.signal,
        allowFailure: true,
        timeoutMs: 30_000,
      });

      if (eject.exitCode !== 0) {
        const stillAttached = await inspectMount({
          mountPoint: args.mountPoint,
          imagePath: args.imagePath,
          signal: args.signal,
        });

        if (stillAttached.attached) {
          throw new WorkspaceError(
            "cow_detach_failed",
            `Failed to eject ${deviceToEject}: ${eject.stderr.trim()}`,
          );
        }
      }
    }

    const after = await inspectMount({
      mountPoint: args.mountPoint,
      imagePath: args.imagePath,
      signal: args.signal,
    });

    if (after.mounted || after.attached) {
      throw new WorkspaceError(
        "cow_detach_failed",
        `Disk image ${args.imagePath} remained mounted or attached after unmount.`,
      );
    }
  }

  async function removeImage(imagePath: string): Promise<void> {
    await fs.chmod(imagePath, 0o600).catch(() => undefined);
    await fs.rm(imagePath, { force: true });
  }

  function measureImageStorage(
    imagePath: string,
    signal?: AbortSignal,
  ): Promise<FileStorageInfo> {
    return inspectFileStorage(imagePath, signal, privateSizeProbe);
  }

  return {
    kind: variant,
    imageExtension: variant === "macos-asif" ? ".asif" : ".sparseimage",
    usesDiskImageMount: true,
    probe,
    createBlankImage,
    sealBaseImage,
    cloneImage,
    mountImage,
    unmountImage,
    inspectMount,
    removeImage,
    measureImageStorage,
  };
}
