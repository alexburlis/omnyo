import { WorkspaceError } from "../../git.js";
import type {
  BackendProbeResult,
  FileStorageInfo,
  MountInfo,
} from "../types.js";
import {
  defaultCommandRunner,
  type CommandRunner,
  type CowStorageBackend,
} from "./types.js";

export interface WindowsVhdxBackendOptions {
  runCommand?: CommandRunner;
  platform?: NodeJS.Platform;
}

/**
 * Probes Windows differencing VHDX capability and reports explicit fallback until elevated mounting is enabled.
 */
export function createWindowsVhdxBackend(
  options: WindowsVhdxBackendOptions = {},
): CowStorageBackend {
  const runCommand = options.runCommand ?? defaultCommandRunner;
  const platform = options.platform ?? process.platform;

  async function probe(
    _backingDir: string,
    signal?: AbortSignal,
  ): Promise<BackendProbeResult> {
    if (platform !== "win32") {
      return {
        kind: "windows-vhdx",
        supported: false,
        reason: "Differencing VHDX images require Windows.",
      };
    }

    const check = await runCommand(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        "Get-Command New-VHD,Mount-VHD -ErrorAction SilentlyContinue",
      ],
      { signal, allowFailure: true, timeoutMs: 10_000 },
    );

    const hasHyperV = check.exitCode === 0 && check.stdout.includes("New-VHD");

    return {
      kind: "windows-vhdx",
      supported: false,
      reason: hasHyperV
        ? "Hyper-V VHDX cmdlets detected, but unprivileged VHDX mounting is not yet implemented; using conventional worktree mode."
        : "Windows Hyper-V VHDX cmdlets are unavailable; using conventional worktree mode.",
    };
  }

  function unsupported(): never {
    throw new WorkspaceError(
      "cow_backend_unsupported",
      "Windows differencing VHDX backend is probe-only; use conventional worktree mode.",
    );
  }

  return {
    kind: "windows-vhdx",
    imageExtension: ".vhdx",
    usesDiskImageMount: true,
    probe,
    createBlankImage: async () => unsupported(),
    cloneImage: async () => unsupported(),
    mountImage: async () => unsupported(),
    unmountImage: async () => unsupported(),
    inspectMount: async (): Promise<MountInfo> => ({
      mounted: false,
      attached: false,
      mountPoint: null,
      devicePath: null,
      volumeDevicePath: null,
      volumeUuid: null,
      filesystemType: null,
    }),
    removeImage: async () => unsupported(),
    measureImageStorage: async (): Promise<FileStorageInfo> => ({
      logicalBytes: 0,
      allocatedBytes: 0,
      privateBytes: 0,
      privateBytesSource: "allocated-blocks",
    }),
  };
}
