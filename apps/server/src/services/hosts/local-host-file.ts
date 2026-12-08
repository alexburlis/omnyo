import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
// oxlint-disable-next-line no-restricted-imports -- Direct read-only access for un-isolated primary server-machine host files.
import { constants, type BigIntStats } from "node:fs";
// oxlint-disable-next-line no-restricted-imports -- Direct read-only access for un-isolated primary server-machine host files.
import fs from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import mimeTypes from "mime-types";
import { getSessionById } from "@omnyo/db";
import {
  HOST_FILE_CHUNK_MAX_BYTES,
  type HostDaemonOnlineRpcResultByType,
} from "@omnyo/host-daemon-contract";
import { isPathWithinDirectory } from "@omnyo/process-utils";
import { ApiError } from "../../errors.js";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { requestMatchesEntityTag } from "./daemon-file-response.js";
import { parseSingleByteRange } from "./file-byte-range.js";
import { assertHostOnlineReadAdmission } from "./online-rpc.js";
import { isServerMachineHost } from "./primary-host.js";
import {
  fastThumbnailMimeTypes,
  losslessThumbnailMimeTypes,
  prepareLosslessThumbnail,
  type ThumbnailMode,
} from "../lib/lossless-thumbnails.js";

const DIRECT_READ_THRESHOLD_BYTES = 4 * 1024 * 1024;

type FileChunkMetadata = HostDaemonOnlineRpcResultByType["host.read_file_chunk"];

interface ThumbnailRequest {
  width: number;
  mode: ThumbnailMode;
}

export interface LocalHostFileConstants {
  thumbnailTagToken: string;
  fastThumbnailTagToken: string;
  fastThumbnailCacheControl: string;
  thumbnailSourceMaxBytes: number;
}

function isFsErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

function computeFileRevision(stat: BigIntStats): string {
  return createHash("sha256")
    .update(
      Buffer.from(
        [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"),
      ),
    )
    .digest("hex");
}

function isLocalThumbnailSource(
  mimeType: string | null,
  sizeBytes: number,
  mode: ThumbnailMode,
  sourceMaxBytes: number,
): boolean {
  const allowed =
    mode === "fast" ? fastThumbnailMimeTypes : losslessThumbnailMimeTypes;

  return (
    allowed.has(mimeType ?? "") &&
    sizeBytes > 0 &&
    sizeBytes <= sourceMaxBytes
  );
}

async function resolveReadableLocalPath(
  filePath: string,
  rootPath: string,
): Promise<string> {
  if (!isAbsolute(filePath)) {
    throw new ApiError(400, "invalid_path", "Path must be absolute", false);
  }

  if (!isAbsolute(rootPath)) {
    throw new ApiError(400, "invalid_path", "rootPath must be absolute", false);
  }

  let realRootPath: string;

  try {
    const rootStat = await fs.lstat(rootPath);

    if (rootStat.isSymbolicLink()) {
      throw new ApiError(
        400,
        "invalid_path",
        `Root path "${rootPath}" must not be a symlink`,
        false,
      );
    }

    if (!rootStat.isDirectory()) {
      throw new ApiError(
        400,
        "invalid_path",
        `Root path "${rootPath}" is not a directory`,
        false,
      );
    }

    realRootPath = await fs.realpath(rootPath);
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT") || isFsErrorWithCode(error, "ENOTDIR")) {
      throw new ApiError(404, "ENOENT", `Path does not exist: ${filePath}`, false);
    }

    throw error;
  }

  let realResolvedPath: string;

  try {
    realResolvedPath = await fs.realpath(filePath);
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT") || isFsErrorWithCode(error, "ENOTDIR")) {
      throw new ApiError(404, "ENOENT", `Path does not exist: ${filePath}`, false);
    }

    throw error;
  }

  if (!isPathWithinDirectory(realRootPath, realResolvedPath)) {
    throw new ApiError(
      400,
      "invalid_path",
      `Path "${filePath}" escapes read root`,
      false,
    );
  }

  return realResolvedPath;
}

async function readLocalBytesVerified(
  file: fs.FileHandle,
  start: number,
  length: number,
  expectedRevision: string,
): Promise<Buffer> {
  const bytes = Buffer.allocUnsafe(length);
  let offset = 0;

  while (offset < length) {
    const { bytesRead } = await file.read(
      bytes,
      offset,
      length - offset,
      start + offset,
    );

    if (bytesRead === 0) break;
    offset += bytesRead;
  }

  if (
    offset !== length ||
    (length > 0 &&
      computeFileRevision(await file.stat({ bigint: true })) !== expectedRevision)
  ) {
    throw new ApiError(
      409,
      "file_changed",
      "File changed during read; retry the request",
      true,
    );
  }

  return bytes;
}

export function canReadLocalServerHostDirectly(
  deps: Pick<LoggedWorkSessionDeps, "config" | "db" | "hub">,
  hostId: string,
): boolean {
  if (!isServerMachineHost(deps, hostId)) {
    return false;
  }

  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  if (sessionId === null) {
    return false;
  }

  const isolation = deps.hub.getVerifiedDaemonIsolation(sessionId);

  if (isolation !== null) {
    return false;
  }

  const session = getSessionById(deps.db, { sessionId });

  return (
    session !== null &&
    session.hostId === hostId &&
    session.status === "active" &&
    session.dataDir === deps.config.dataDir
  );
}

export async function serveLocalHostFileStream(
  deps: LoggedWorkSessionDeps,
  target: { hostId: string; path: string; rootPath: string },
  request: Request,
  prepareHeaders: (metadata: FileChunkMetadata) => Headers,
  thumbnail: ThumbnailRequest | null,
  fileConstants: LocalHostFileConstants,
): Promise<Response> {
  assertHostOnlineReadAdmission(deps, target.hostId, {
    type: "host.read_file_chunk",
    path: target.path,
    rootPath: target.rootPath,
    offset: 0,
    length: 0,
    revision: null,
  });

  const readablePath = await resolveReadableLocalPath(
    target.path,
    target.rootPath,
  );

  let file: fs.FileHandle;

  try {
    file = await fs.open(
      readablePath,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
  } catch (error) {
    if (isFsErrorWithCode(error, "ENOENT") || isFsErrorWithCode(error, "ENOTDIR")) {
      throw new ApiError(404, "ENOENT", `Path does not exist: ${target.path}`, false);
    }

    if (isFsErrorWithCode(error, "EISDIR")) {
      throw new ApiError(
        400,
        "invalid_path",
        "Path is a directory, not a file",
        false,
      );
    }

    if (isFsErrorWithCode(error, "ELOOP")) {
      throw new ApiError(
        400,
        "invalid_path",
        `Path "${target.path}" must not be a symlink`,
        false,
      );
    }

    throw error;
  }

  let streamOwnsHandle = false;

  try {
    const stat = await file.stat({ bigint: true });

    if (stat.isDirectory()) {
      throw new ApiError(
        400,
        "invalid_path",
        "Path is a directory, not a file",
        false,
      );
    }

    if (!stat.isFile()) {
      throw new ApiError(
        400,
        "invalid_path",
        "Path is not a regular file",
        false,
      );
    }

    if (stat.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ApiError(
        413,
        "file_too_large",
        "File size exceeds supported byte offsets",
        false,
      );
    }

    const sizeBytes = Number(stat.size);
    const modifiedAtMs = Number(stat.mtimeNs) / 1_000_000;
    const mimeType = mimeTypes.lookup(target.path) || null;
    const revision = computeFileRevision(stat);

    const metadata: FileChunkMetadata = {
      path: target.path,
      sizeBytes,
      modifiedAtMs,
      mimeType,
      revision,
      offset: 0,
      content: new Uint8Array(0),
    };

    const headers = prepareHeaders(metadata);
    let entityTag = `W/"file-${revision}"`;

    if (
      thumbnail !== null &&
      isLocalThumbnailSource(
        mimeType,
        sizeBytes,
        thumbnail.mode,
        fileConstants.thumbnailSourceMaxBytes,
      )
    ) {
      const token =
        thumbnail.mode === "fast"
          ? fileConstants.fastThumbnailTagToken
          : fileConstants.thumbnailTagToken;

      entityTag = `W/"file-${revision}-w${thumbnail.width}-${token}"`;
      headers.set("etag", entityTag);
      headers.set("last-modified", new Date(modifiedAtMs).toUTCString());

      if (!headers.has("cache-control")) {
        headers.set(
          "cache-control",
          thumbnail.mode === "fast"
            ? fileConstants.fastThumbnailCacheControl
            : "private, no-cache",
        );
      }

      if (
        requestMatchesEntityTag(
          request.headers.get("if-none-match") ?? undefined,
          entityTag,
        )
      ) {
        return new Response(null, { status: 304, headers });
      }

      const sourceKey = `host:${target.hostId}:${target.path}:${revision}`;

      const prepared = await prepareLosslessThumbnail(
        sourceKey,
        thumbnail.width,
        {
          read: () => readLocalBytesVerified(file, 0, sizeBytes, revision),
          remote: false,
          sourceKey,
        },
        deps.logger,
        {
          mode: thumbnail.mode,
          cacheDir: join(deps.config.dataDir, "cache", "thumbnails"),
        },
      );

      if (prepared !== null) {
        headers.set("content-type", prepared.mimeType);
        headers.set("content-length", String(prepared.content.length));

        return new Response(
          request.method === "HEAD" ? null : new Uint8Array(prepared.content),
          { status: 200, headers },
        );
      }
    }

    headers.set("accept-ranges", "bytes");
    headers.set("etag", entityTag);
    headers.set("last-modified", new Date(modifiedAtMs).toUTCString());

    if (!headers.has("content-type")) {
      headers.set("content-type", mimeType ?? "application/octet-stream");
    }

    if (!headers.has("cache-control")) {
      headers.set("cache-control", "private, no-cache");
    }

    if (
      headers.get("cache-control") !== "no-store" &&
      requestMatchesEntityTag(
        request.headers.get("if-none-match") ?? undefined,
        entityTag,
      )
    ) {
      return new Response(null, { status: 304, headers });
    }

    let start = 0;
    let end = sizeBytes - 1;
    let status = 200;
    const rangeHeader = request.headers.get("range");

    if (
      request.method === "GET" &&
      rangeHeader &&
      !request.headers.has("if-range")
    ) {
      const range = parseSingleByteRange(rangeHeader, sizeBytes);

      if (range === "unsatisfiable") {
        headers.set("content-range", `bytes */${sizeBytes}`);
        headers.set("content-length", "0");

        return new Response(null, { status: 416, headers });
      }

      if (range) {
        ({ start, end } = range);
        status = 206;
        headers.set("content-range", `bytes ${start}-${end}/${sizeBytes}`);
      }
    }

    const totalLength = Math.max(0, end - start + 1);
    headers.set("content-length", String(totalLength));

    if (request.method === "HEAD" || sizeBytes === 0 || totalLength === 0) {
      return new Response(null, { status, headers });
    }

    if (totalLength <= DIRECT_READ_THRESHOLD_BYTES) {
      const bytes = await readLocalBytesVerified(
        file,
        start,
        totalLength,
        revision,
      );

      return new Response(new Uint8Array(bytes), { status, headers });
    }

    const handleForStream = file;
    let cursor = start;
    let closed = false;

    const closeStreamHandle = () => {
      if (closed) return;
      closed = true;
      void handleForStream.close().catch(() => undefined);
    };

    const body = new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          try {
            request.signal.throwIfAborted();

            if (cursor > end) {
              closeStreamHandle();
              controller.close();

              return;
            }

            const chunkLength = Math.min(
              HOST_FILE_CHUNK_MAX_BYTES,
              end - cursor + 1,
            );

            const bytes = await readLocalBytesVerified(
              handleForStream,
              cursor,
              chunkLength,
              revision,
            );

            cursor += bytes.length;
            controller.enqueue(new Uint8Array(bytes));

            if (cursor > end) {
              closeStreamHandle();
              controller.close();
            }
          } catch (error) {
            closeStreamHandle();
            controller.error(error);
          }
        },
        cancel() {
          closeStreamHandle();
        },
      },
      { highWaterMark: 0 },
    );

    streamOwnsHandle = true;

    return new Response(body, { status, headers });
  } finally {
    if (!streamOwnsHandle) {
      await file.close().catch(() => undefined);
    }
  }
}
