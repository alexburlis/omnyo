import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  parseHostDaemonOnlineRpcResultForCommand,
  type DirectoryEntry,
  type HostDaemonOnlineRpcResult,
  type HostPathEntryKind,
} from "@omnyo/host-daemon-contract";
import type {
  CommandDispatchOptions,
  CommandOf,
} from "../command-dispatch-support.js";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
} from "../command-errors.js";
import { isBlockedHostSkill, SKILL_FILE_NAME } from "../command-discovery.js";
import { isFsErrorWithCode } from "../fs-errors.js";
import { userExecutableProcessOptions } from "../user-executable-env.js";
import { searchInFileSearchWorker } from "./file-search-client.js";
import {
  readFileForTransport,
  readFileChunkForTransport,
  readFileFromGitRef,
  readRootRelativeFileForTransport,
  type ReadFileContentForTransportResult,
} from "./file-read.js";
import { readHostImageThumbnailForTransport } from "./host-image-thumbnail.js";
import { resolveNonSymlinkDirectoryPath } from "./root-path.js";

type HostFileReadOptions = Partial<
  Pick<CommandDispatchOptions, "runtimeManager">
> & { shellPath?: string };

const SAFE_GIT_REF_REGEX = /^[A-Za-z0-9_./~^@-]+$/;

interface HostDiskPathCommand {
  path: string;
  rootPath?: string;
}

function assertSafeGitRef(ref: string): void {
  if (
    ref.length === 0 ||
    ref.startsWith("-") ||
    ref.includes("..") ||
    !SAFE_GIT_REF_REGEX.test(ref)
  ) {
    throw new CommandDispatchError("invalid_ref", `Invalid git ref: ${ref}`);
  }
}

function assertAbsoluteHostDiskPathCommand(command: HostDiskPathCommand): void {
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  const rootPath = command.rootPath;

  if (rootPath !== undefined && !path.isAbsolute(rootPath)) {
    throw new CommandDispatchError("invalid_path", "rootPath must be absolute");
  }
}

export async function listHostFiles(
  command: CommandOf<"host.list_files">,
): Promise<HostDaemonOnlineRpcResult<"host.list_files">> {
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  if (
    command.followRootSymlink &&
    (await isBlockedHostSkill(path.join(command.path, SKILL_FILE_NAME)))
  ) {
    return { files: [], truncated: false };
  }

  try {
    const realRootPath = await resolveNonSymlinkDirectoryPath({
      description: "Path",
      path: command.followRootSymlink
        ? await fs.realpath(command.path)
        : command.path,
    });

    const result = await searchInFileSearchWorker({
      kind: "files",
      discovery: command.discovery,
      root: realRootPath,
      includeFiles: true,
      includeDirectories: false,
      includeHidden: command.includeHidden,
      excludeNames: command.excludeNames,
      respectGitIgnore: command.respectGitIgnore,
      limit: command.limit,
      ...(command.query ? { query: command.query } : {}),
    });

    return parseHostDaemonOnlineRpcResultForCommand(command, result);
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT")) {
      return { files: [], truncated: false };
    }

    throw error;
  }
}

export async function listHostPaths(
  command: CommandOf<"host.list_paths">,
): Promise<HostDaemonOnlineRpcResult<"host.list_paths">> {
  if (!path.isAbsolute(command.path)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  try {
    const realRootPath = await resolveNonSymlinkDirectoryPath({
      description: "Path",
      path: command.path,
    });

    const result = await searchInFileSearchWorker({
      kind: "paths",
      root: realRootPath,
      includeFiles: command.includeFiles,
      includeDirectories: command.includeDirectories,
      includeHidden: command.includeHidden,
      excludeNames: command.excludeNames,
      respectGitIgnore: command.respectGitIgnore,
      limit: command.limit,
      ...(command.query ? { query: command.query } : {}),
    });

    return parseHostDaemonOnlineRpcResultForCommand(command, result);
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT")) {
      return { paths: [], truncated: false };
    }

    throw error;
  }
}

const DIRECTORY_BROWSE_SKIP_NAMES = new Set(["node_modules"]);

function compareDirectoryEntries(a: DirectoryEntry, b: DirectoryEntry): number {
  if (a.kind !== b.kind) {
    return a.kind === "directory" ? -1 : 1;
  }

  return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
}

export async function browseHostDirectory(
  command: CommandOf<"host.browse_directory">,
): Promise<HostDaemonOnlineRpcResult<"host.browse_directory">> {
  const requestedPath = command.path ?? os.homedir();

  if (!path.isAbsolute(requestedPath)) {
    throw new CommandDispatchError("invalid_path", "Path must be absolute");
  }

  const stat = await fs.stat(requestedPath);

  if (!stat.isDirectory()) {
    throw new CommandDispatchError(
      "invalid_path",
      `Path "${requestedPath}" is not a directory`,
    );
  }

  const directory = await fs.realpath(requestedPath);

  const dirents = await fs.readdir(directory, { withFileTypes: true });
  const entries: DirectoryEntry[] = [];

  for (const dirent of dirents) {
    if (dirent.name.startsWith(".")) continue;

    if (DIRECTORY_BROWSE_SKIP_NAMES.has(dirent.name)) continue;

    const fullPath = path.join(directory, dirent.name);
    let kind: HostPathEntryKind;

    if (dirent.isSymbolicLink()) {
      try {
        kind = (await fs.stat(fullPath)).isDirectory() ? "directory" : "file";
      } catch {
        continue;
      }
    } else if (dirent.isDirectory()) {
      kind = "directory";
    } else if (dirent.isFile()) {
      kind = "file";
    } else {
      continue;
    }

    entries.push({ kind, name: dirent.name, path: fullPath });
  }

  entries.sort(compareDirectoryEntries);

  const parent = path.dirname(directory);

  return {
    directory,
    parent: parent === directory ? null : parent,
    entries,
  };
}

export async function checkHostPathsExist(
  command: CommandOf<"host.paths_exist">,
): Promise<HostDaemonOnlineRpcResult<"host.paths_exist">> {
  const entries = await Promise.all(
    command.paths.map(async (path) => [path, await pathExists(path)] as const),
  );

  return { existence: Object.fromEntries(entries) };
}

export function readHostFile(
  command: CommandOf<"host.read_file"> & { ifNoneMatch?: undefined },
  options?: HostFileReadOptions,
): Promise<ReadFileContentForTransportResult>;
export function readHostFile(
  command: CommandOf<"host.read_file">,
  options?: HostFileReadOptions,
): Promise<HostDaemonOnlineRpcResult<"host.read_file">>;
export async function readHostFile(
  command: CommandOf<"host.read_file">,
  options?: HostFileReadOptions,
): Promise<HostDaemonOnlineRpcResult<"host.read_file">> {
  assertAbsoluteHostDiskPathCommand(command);
  const { ifNoneMatch, lineRange } = command;

  if (command.ref !== undefined) {
    if (command.rootPath === undefined) {
      throw new CommandDispatchError(
        "invalid_path",
        "rootPath is required when ref is set",
      );
    }

    assertSafeGitRef(command.ref);

    return readFileFromGitRef({
      ifNoneMatch,
      lineRange,
      rootPath: command.rootPath,
      resolvedPath: command.path,
      resultPath: command.path,
      ref: command.ref,
      ...userExecutableProcessOptions(
        options?.runtimeManager?.getShellEnv() ?? {},
      ),
      ...(options?.shellPath === undefined
        ? {}
        : { shellPath: options.shellPath }),
    });
  }

  return readFileForTransport({
    ifNoneMatch,
    lineRange,
    resolvedPath: command.path,
    resultPath: command.path,
    ...(command.rootPath !== undefined ? { rootPath: command.rootPath } : {}),
  });
}

export async function readHostFileChunk(
  command: CommandOf<"host.read_file_chunk">,
): Promise<HostDaemonOnlineRpcResult<"host.read_file_chunk">> {
  assertAbsoluteHostDiskPathCommand(command);

  return readFileChunkForTransport({
    resolvedPath: command.path,
    resultPath: command.path,
    rootPath: command.rootPath,
    offset: command.offset,
    length: command.length,
    revision: command.revision,
  });
}

export async function readHostImageThumbnail(
  command: CommandOf<"host.read_image_thumbnail">,
): Promise<HostDaemonOnlineRpcResult<"host.read_image_thumbnail">> {
  assertAbsoluteHostDiskPathCommand(command);

  return readHostImageThumbnailForTransport({
    resolvedPath: command.path,
    resultPath: command.path,
    rootPath: command.rootPath,
    width: command.width,
    mode: command.mode,
    ...(command.ifNoneMatchRevision !== undefined
      ? { ifNoneMatchRevision: command.ifNoneMatchRevision }
      : {}),
  });
}

export async function readHostRelativeFile(
  command: CommandOf<"host.read_file_relative">,
): Promise<HostDaemonOnlineRpcResult<"host.read_file_relative">> {
  if (
    command.followRootSymlink &&
    (await isBlockedHostSkill(path.join(command.rootPath, SKILL_FILE_NAME)))
  ) {
    throw new ExpectedCommandDispatchError("ENOENT", "Skill not available");
  }

  return readRootRelativeFileForTransport({
    followRootSymlink: command.followRootSymlink,
    rootPath: command.rootPath,
    relativePath: command.path,
    dotfiles: command.dotfiles,
  });
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);

    return true;
  } catch (error) {
    if (
      isFsErrorWithCode(error, "ENOENT") ||
      isFsErrorWithCode(error, "ENOTDIR")
    ) {
      return false;
    }

    return true;
  }
}
