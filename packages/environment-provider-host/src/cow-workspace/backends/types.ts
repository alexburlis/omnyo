import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type {
  BackendProbeResult,
  CowBackendKind,
  FileStorageInfo,
  MountInfo,
} from "../types.js";

const execFileAsync = promisify(execFile);

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options?: {
    cwd?: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    allowFailure?: boolean;
    maxBuffer?: number;
  },
) => Promise<CommandResult>;

/**
 * Executes an external command asynchronously without blocking the event loop.
 */
export const defaultCommandRunner: CommandRunner = async (
  command,
  args,
  options = {},
) => {
  try {
    const result = await execFileAsync(command, [...args], {
      cwd: options.cwd,
      timeout: options.timeoutMs ?? 120_000,
      signal: options.signal,
      maxBuffer: options.maxBuffer ?? 16 * 1024 * 1024,
      encoding: "utf8",
    });

    return {
      stdout: result.stdout,
      stderr: result.stderr,
      exitCode: 0,
    };
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }

    const err = error as {
      code?: number | string;
      stdout?: string;
      stderr?: string;
      message?: string;
    };

    const exitCode = typeof err.code === "number" ? err.code : 1;
    const stdout = typeof err.stdout === "string" ? err.stdout : "";

    const stderr =
      typeof err.stderr === "string" && err.stderr.length > 0
        ? err.stderr
        : (err.message ?? String(error));

    if (options.allowFailure) {
      return { stdout, stderr, exitCode };
    }

    throw new Error(
      `${command} ${args.join(" ")} failed (exit ${exitCode}): ${stderr.trim()}`,
    );
  }
};

export interface CreateBlankImageArgs {
  imagePath: string;
  virtualSizeBytes: number;
  volumeName: string;
  signal?: AbortSignal;
}

export interface CloneImageArgs {
  sourceImagePath: string;
  targetImagePath: string;
  signal?: AbortSignal;
}

export interface MountImageArgs {
  imagePath: string;
  mountPoint: string;
  readOnly?: boolean;
  signal?: AbortSignal;
}

export interface UnmountImageArgs {
  mountPoint: string;
  devicePath: string | null;
  imagePath: string;
  signal?: AbortSignal;
}

export interface InspectMountArgs {
  mountPoint: string;
  imagePath: string;
  devicePath?: string | null;
  signal?: AbortSignal;
}

export interface CowStorageBackend {
  readonly kind: CowBackendKind;
  readonly imageExtension: string;
  readonly usesDiskImageMount: boolean;
  probe(backingDir: string, signal?: AbortSignal): Promise<BackendProbeResult>;
  createBlankImage(args: CreateBlankImageArgs): Promise<void>;
  sealBaseImage?(imagePath: string, signal?: AbortSignal): Promise<void>;
  cloneImage(args: CloneImageArgs): Promise<void>;
  mountImage(args: MountImageArgs): Promise<MountInfo>;
  unmountImage(args: UnmountImageArgs): Promise<void>;
  inspectMount(args: InspectMountArgs): Promise<MountInfo>;
  removeImage(imagePath: string, signal?: AbortSignal): Promise<void>;
  measureImageStorage(
    imagePath: string,
    signal?: AbortSignal,
  ): Promise<FileStorageInfo>;
}
