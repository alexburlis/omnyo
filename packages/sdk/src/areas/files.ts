import {
  fileLineRangeSchema,
  locateFileLineRange,
  type FileLineRange,
} from "@omnyo/domain";
import type {
  CreateFilePreviewResponse,
  HostFileListResponse,
  HostFileReadContextResponse,
  HostFileReadResponse,
  HostFileWriteResponse,
  HostMkdirResponse,
  HostMovePathResponse,
  HostPathListResponse,
  HostRemovePathResponse,
} from "@omnyo/server-contract";
import { signalRequestArgs, type CreateSdkAreaArgs } from "./common.js";

export interface FileReadArgs {
  hostId?: string;
  path: string;
  rootPath?: string;
  signal?: AbortSignal;
}

export interface FileReadContextArgs extends FileReadArgs {
  ifChanged?: string;
  lineRange?: FileLineRange;
}

export interface FileWriteArgs {
  hostId?: string;
  path: string;
  rootPath?: string;
  content: string;
  contentEncoding?: "utf8" | "base64";
  createParents?: boolean;
  expectedSha256?: string | null;
  mode?: number;
}

export interface FileListArgs {
  discovery?: "icons";
  hostId?: string;
  path: string;
  query?: string;
  limit?: number;
  includeHidden?: boolean;
  excludeNames?: string[];
  signal?: AbortSignal;
}

export interface PathListArgs extends Omit<FileListArgs, "discovery"> {
  includeFiles: boolean;
  includeDirectories: boolean;
}

export interface FileMkdirArgs {
  hostId?: string;
  path: string;
  rootPath?: string;
  recursive?: boolean;
}

export interface FileMoveArgs {
  hostId?: string;
  sourcePath: string;
  destinationPath: string;
  rootPath?: string;
}

export interface FileRemoveArgs {
  hostId?: string;
  path: string;
  rootPath?: string;
  recursive?: boolean;
}

export interface FilePreviewArgs {
  hostId?: string;
  rootPath: string;
  signal?: AbortSignal;
  ttlMs?: number;
}

export type FileReadResult = HostFileReadResponse;

export type FileReadContextResult = HostFileReadContextResponse;

export type FileWriteResult = HostFileWriteResponse;

export type FileListResult = HostFileListResponse;

export type PathListResult = HostPathListResponse;

export type FileMkdirResult = HostMkdirResponse;

export type FileMoveResult = HostMovePathResponse;

export type FileRemoveResult = HostRemovePathResponse;

export type FilePreviewResult = CreateFilePreviewResponse;

export interface FilesArea {
  read(args: FileReadArgs): Promise<FileReadResult>;
  readContext(args: FileReadContextArgs): Promise<FileReadContextResult>;
  write(args: FileWriteArgs): Promise<FileWriteResult>;
  list(args: FileListArgs): Promise<FileListResult>;
  listPaths(args: PathListArgs): Promise<PathListResult>;
  mkdir(args: FileMkdirArgs): Promise<FileMkdirResult>;
  move(args: FileMoveArgs): Promise<FileMoveResult>;
  remove(args: FileRemoveArgs): Promise<FileRemoveResult>;
  createPreview(args: FilePreviewArgs): Promise<FilePreviewResult>;
}

export function createFilesArea(args: CreateSdkAreaArgs): FilesArea {
  const { transport } = args;

  const requestRead = (input: FileReadContextArgs) => {
    const { hostId, path, rootPath, signal, lineRange, ifChanged } = input;

    return transport.readJson(
      transport.api.v1.files.read.$post(
        {
          json: { hostId, path, rootPath },
          ...(lineRange === undefined && ifChanged === undefined
            ? {}
            : {
                query: {
                  ...(lineRange === undefined
                    ? {}
                    : { lines: `${lineRange.start}:${lineRange.end}` }),
                  ...(ifChanged === undefined ? {} : { ifChanged }),
                },
              }),
        },
        ...signalRequestArgs(signal),
      ),
    );
  };

  return {
    async read(input) {
      const { hostId, path, rootPath, signal } = input;
      const result = await requestRead({ hostId, path, rootPath, signal });

      if ("unchanged" in result) {
        throw new Error("Unconditional file read returned unchanged");
      }

      return result;
    },
    async readContext(input) {
      const { ifChanged, lineRange } = input;

      if (lineRange !== undefined) fileLineRangeSchema.parse(lineRange);

      if (ifChanged !== undefined && !/^[a-f0-9]{64}$/iu.test(ifChanged))
        throw new Error("ifChanged requires a SHA-256 digest");
      const result = await requestRead(input);

      if ("unchanged" in result) return result;

      if (ifChanged?.toLowerCase() === result.sha256) {
        const { path, sha256, sizeBytes } = result;

        return { path, sha256, sizeBytes, unchanged: true };
      }

      if (lineRange === undefined || result.linePage !== undefined)
        return result;

      if (result.contentEncoding !== "utf8") {
        throw new Error("--lines requires a UTF-8 file");
      }

      const { start, end, linePage } = locateFileLineRange(
        result.content,
        lineRange,
      );

      return { ...result, content: result.content.slice(start, end), linePage };
    },
    async write(input) {
      return transport.readJson(
        transport.api.v1.files.write.$post({ json: input }),
      );
    },
    async list(input) {
      return transport.readJson(
        transport.api.v1.files.list.$post(
          {
            json: {
              discovery: input.discovery,
              excludeNames: input.excludeNames,
              hostId: input.hostId,
              includeHidden: input.includeHidden,
              limit: input.limit,
              path: input.path,
              query: input.query,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async listPaths(input) {
      return transport.readJson(
        transport.api.v1.files.paths.$post(
          {
            json: {
              excludeNames: input.excludeNames,
              hostId: input.hostId,
              includeDirectories: input.includeDirectories,
              includeFiles: input.includeFiles,
              includeHidden: input.includeHidden,
              limit: input.limit,
              path: input.path,
              query: input.query,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
    async mkdir(input) {
      return transport.readJson(
        transport.api.v1.files.mkdir.$post({ json: input }),
      );
    },
    async move(input) {
      return transport.readJson(
        transport.api.v1.files.move.$post({ json: input }),
      );
    },
    async remove(input) {
      return transport.readJson(
        transport.api.v1.files.remove.$post({ json: input }),
      );
    },
    async createPreview(input) {
      return transport.readJson(
        transport.api.v1.files.previews.$post(
          {
            json: {
              hostId: input.hostId,
              rootPath: input.rootPath,
              ttlMs: input.ttlMs,
            },
          },
          ...signalRequestArgs(input.signal),
        ),
      );
    },
  };
}
