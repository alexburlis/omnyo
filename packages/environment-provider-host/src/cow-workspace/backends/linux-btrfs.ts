import fs from "node:fs/promises";
import path from "node:path";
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

export interface LinuxBtrfsBackendOptions {
  runCommand?: CommandRunner;
  platform?: NodeJS.Platform;
}

/**
 * Linux Btrfs copy-on-write subvolume snapshot backend.
 */
export function createLinuxBtrfsBackend(
  options: LinuxBtrfsBackendOptions = {},
): CowStorageBackend {
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const platform = options.platform ?? process.platform;

  async function probe(
    backingDir: string,
    signal?: AbortSignal,
  ): Promise<BackendProbeResult> {
    if (platform !== "linux") {
      return {
        kind: "linux-btrfs",
        supported: false,
        reason: "Btrfs subvolume snapshots require Linux.",
      };
    }

    const statResult = await runCommand(
      "stat",
      ["-f", "-c", "%T", backingDir],
      {
        signal,
        allowFailure: true,
        timeoutMs: 10_000,
      },
    );

    const fsType = statResult.stdout.trim().toLowerCase();

    if (statResult.exitCode !== 0 || fsType !== "btrfs") {
      return {
        kind: "linux-btrfs",
        supported: false,
        reason: `Backing directory ${backingDir} is not on Btrfs (detected ${fsType || "unknown"}).`,
      };
    }

    const toolCheck = await runCommand("btrfs", ["--version"], {
      signal,
      allowFailure: true,
      timeoutMs: 10_000,
    });

    if (toolCheck.exitCode !== 0) {
      return {
        kind: "linux-btrfs",
        supported: false,
        reason: "`btrfs` CLI utilities are unavailable.",
      };
    }

    return {
      kind: "linux-btrfs",
      supported: true,
      reason:
        "Linux Btrfs filesystem supports read-only base subvolumes and writable snapshots.",
    };
  }

  async function createBlankImage(args: CreateBlankImageArgs): Promise<void> {
    await fs.mkdir(path.dirname(args.imagePath), { recursive: true });
    await runCommand("btrfs", ["subvolume", "create", args.imagePath], {
      signal: args.signal,
      timeoutMs: 30_000,
    });
  }

  async function sealBaseImage(
    imagePath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await runCommand(
      "btrfs",
      ["property", "set", "-ts", imagePath, "ro", "true"],
      {
        signal,
        timeoutMs: 30_000,
      },
    );
  }

  async function cloneImage(args: CloneImageArgs): Promise<void> {
    await fs.mkdir(path.dirname(args.targetImagePath), { recursive: true });
    await runCommand(
      "btrfs",
      ["subvolume", "snapshot", args.sourceImagePath, args.targetImagePath],
      {
        signal: args.signal,
        timeoutMs: 30_000,
      },
    );
  }

  async function mountImage(args: MountImageArgs): Promise<MountInfo> {
    await fs.mkdir(path.dirname(args.mountPoint), { recursive: true });

    const exists = await fs
      .lstat(args.mountPoint)
      .then(() => true)
      .catch(() => false);

    if (!exists) {
      await fs.symlink(args.imagePath, args.mountPoint);
    }

    return {
      mounted: true,
      attached: true,
      mountPoint: args.imagePath,
      devicePath: null,
      volumeDevicePath: null,
      volumeUuid: null,
      filesystemType: "btrfs",
    };
  }

  async function unmountImage(args: UnmountImageArgs): Promise<void> {
    const stat = await fs.lstat(args.mountPoint).catch(() => null);

    if (stat?.isSymbolicLink()) {
      await fs.unlink(args.mountPoint);
    }
  }

  async function inspectMount(args: InspectMountArgs): Promise<MountInfo> {
    const exists = await fs
      .lstat(args.imagePath)
      .then((stat) => stat.isDirectory())
      .catch(() => false);

    return {
      mounted: exists,
      attached: exists,
      mountPoint: exists ? args.imagePath : null,
      devicePath: null,
      volumeDevicePath: null,
      volumeUuid: null,
      filesystemType: exists ? "btrfs" : null,
    };
  }

  async function removeImage(
    imagePath: string,
    signal?: AbortSignal,
  ): Promise<void> {
    await runCommand(
      "btrfs",
      ["property", "set", "-ts", imagePath, "ro", "false"],
      {
        signal,
        allowFailure: true,
        timeoutMs: 15_000,
      },
    );
    await runCommand("btrfs", ["subvolume", "delete", imagePath], {
      signal,
      timeoutMs: 60_000,
    });
  }

  async function measureImageStorage(
    imagePath: string,
    signal?: AbortSignal,
  ): Promise<FileStorageInfo> {
    const result = await runCommand("btrfs", ["subvolume", "show", imagePath], {
      signal,
      allowFailure: true,
      timeoutMs: 15_000,
    });

    const exclusiveMatch = /Exclusive:\s+(\d+)/u.exec(result.stdout);
    const referencedMatch = /Referenced:\s+(\d+)/u.exec(result.stdout);
    const referenced = referencedMatch ? Number(referencedMatch[1]) : 0;
    const exclusive = exclusiveMatch ? Number(exclusiveMatch[1]) : referenced;

    return {
      logicalBytes: Number.isFinite(referenced) ? referenced : 0,
      allocatedBytes: Number.isFinite(exclusive) ? exclusive : 0,
      privateBytes: Number.isFinite(exclusive) ? exclusive : 0,
      privateBytesSource: "allocated-blocks",
    };
  }

  return {
    kind: "linux-btrfs",
    imageExtension: ".btrfs",
    usesDiskImageMount: false,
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
