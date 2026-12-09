import { Buffer } from "node:buffer";
import { join } from "node:path";
import { getSessionById } from "@omnyo/db";
import {
  HOST_FILE_CHUNK_MAX_BYTES,
  HOST_IMAGE_THUMBNAIL_PROTOCOL_VERSION,
  type HostDaemonOnlineRpcResultByType,
} from "@omnyo/host-daemon-contract";
import { ApiError } from "../../errors.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import type { LoggedWorkSessionDeps, ServerLogger } from "../../types.js";
import { callHostRetryableOnlineRpc } from "./online-rpc.js";
import {
  remapDaemonFileRouteError,
  requestMatchesEntityTag,
} from "./daemon-file-response.js";
import { parseSingleByteRange } from "./file-byte-range.js";
import {
  canReadLocalServerHostDirectly,
  serveLocalHostFileStream,
} from "./local-host-file.js";
import {
  fastThumbnailMimeTypes,
  hasCachedThumbnail,
  losslessThumbnailMimeTypes,
  prepareLosslessThumbnail,
  rememberPreparedThumbnail,
  type ThumbnailMode,
} from "../lib/lossless-thumbnails.js";

const THUMBNAIL_TAG_TOKEN = "t1";

const FAST_THUMBNAIL_TAG_TOKEN = "f2";

const FAST_THUMBNAIL_CACHE_CONTROL =
  "private, max-age=300, stale-while-revalidate=86400";

const THUMBNAIL_SOURCE_MAX_BYTES = 16 * 1024 * 1024;

const FILE_READ_AHEAD_CHUNKS = 8;

const MAX_KNOWN_REMOTE_REVISIONS = 4096;

const REMOTE_THUMBNAIL_PATH_PATTERN =
  /\.(?:avif|bmp|gif|heic|heif|jpe?g|png|tiff?|webp)$/iu;

type RemoteThumbnailResult =
  HostDaemonOnlineRpcResultByType["host.read_image_thumbnail"];

const knownRemoteFileRevisions = new Map<string, string>();

const pendingRemoteThumbnails = new Map<string, Promise<RemoteThumbnailResult>>();

function rememberKnownRemoteRevision(key: string, revision: string): void {
  knownRemoteFileRevisions.delete(key);
  knownRemoteFileRevisions.set(key, revision);

  while (knownRemoteFileRevisions.size > MAX_KNOWN_REMOTE_REVISIONS) {
    const oldest = knownRemoteFileRevisions.entries().next().value;

    if (oldest === undefined) break;
    knownRemoteFileRevisions.delete(oldest[0]);
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function extractClientThumbnailRevision(
  ifNoneMatch: string | null,
  width: number,
  token: string,
): string | undefined {
  if (ifNoneMatch === null) return undefined;

  const pattern = new RegExp(
    `^(?:W/)?"file-([a-f0-9]{64})-w${width}-${escapeRegExp(token)}"$`,
    "u",
  );

  for (const part of ifNoneMatch.split(",")) {
    const match = pattern.exec(part.trim());

    if (match?.[1] !== undefined) return match[1];
  }

  return undefined;
}

function withAbortSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function coalescedRemoteThumbnailRpc(
  deps: LoggedWorkSessionDeps,
  target: { hostId: string; path: string; rootPath: string },
  thumbnail: ThumbnailRequest,
  ifNoneMatchRevision: string | undefined,
  signal: AbortSignal,
): Promise<RemoteThumbnailResult> {
  const dedupKey = `${target.hostId}\u0000${target.rootPath}\u0000${target.path}\u0000${thumbnail.width}\u0000${thumbnail.mode}\u0000${ifNoneMatchRevision ?? ""}`;
  let pending = pendingRemoteThumbnails.get(dedupKey);

  if (pending === undefined) {
    pending = callHostRetryableOnlineRpc(deps, {
      hostId: target.hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.read_image_thumbnail",
        path: target.path,
        rootPath: target.rootPath,
        width: thumbnail.width,
        mode: thumbnail.mode,
        ...(ifNoneMatchRevision !== undefined ? { ifNoneMatchRevision } : {}),
      },
    }).finally(() => {
      if (pendingRemoteThumbnails.get(dedupKey) === pending) {
        pendingRemoteThumbnails.delete(dedupKey);
      }
    });

    pendingRemoteThumbnails.set(dedupKey, pending);
  }

  return withAbortSignal(pending, signal);
}

type FileChunk = HostDaemonOnlineRpcResultByType["host.read_file_chunk"];

type ReadChunk = (
  offset: number,
  length: number,
  revision: string | null,
  signal: AbortSignal,
) => Promise<FileChunk>;

interface ThumbnailRequest {
  width: number;
  mode: ThumbnailMode;
}

interface ThumbnailResponseArgs {
  cacheDir: string;
  headers: Headers;
  key: string;
  logger: Pick<ServerLogger, "warn">;
  metadata: FileChunk;
  mode: ThumbnailMode;
  read: ReadChunk;
  request: Request;
  sourceKey: string;
  width: number;
}

async function readVerifiedChunk(
  read: ReadChunk,
  metadata: FileChunk,
  offset: number,
  length: number,
  signal: AbortSignal,
): Promise<Uint8Array<ArrayBuffer>> {
  const chunk = await read(offset, length, metadata.revision, signal);
  signal.throwIfAborted();

  if (
    chunk.revision !== metadata.revision ||
    chunk.sizeBytes !== metadata.sizeBytes ||
    chunk.offset !== offset ||
    chunk.content.byteLength !== length
  ) {
    throw new ApiError(
      409,
      "file_changed",
      "File changed or returned an incomplete chunk",
      true,
    );
  }

  return new Uint8Array(chunk.content);
}

function createVerifiedChunkReader(args: {
  read: ReadChunk;
  metadata: FileChunk;
  start: number;
  end: number;
  requestSignal: AbortSignal;
}) {
  const stop = new AbortController();
  const signal = AbortSignal.any([args.requestSignal, stop.signal]);
  const pending: Promise<Uint8Array<ArrayBuffer>>[] = [];
  let nextOffset = args.start;

  function fillQueue(): void {
    while (pending.length < FILE_READ_AHEAD_CHUNKS && nextOffset <= args.end) {
      const offset = nextOffset;
      const length = Math.min(HOST_FILE_CHUNK_MAX_BYTES, args.end - offset + 1);
      nextOffset += length;

      const chunk = readVerifiedChunk(
        args.read,
        args.metadata,
        offset,
        length,
        signal,
      ).catch((error: unknown) => {
        stop.abort(error);
        throw error;
      });

      void chunk.catch(() => undefined);
      pending.push(chunk);
    }
  }

  return {
    async take(): Promise<Uint8Array<ArrayBuffer>> {
      signal.throwIfAborted();
      fillQueue();
      const chunk = pending.shift();

      if (chunk === undefined)
        throw new Error("File chunk stream is exhausted");

      return chunk;
    },
    cancel() {
      stop.abort();
      pending.length = 0;
    },
  };
}

async function readWholeFile(
  read: ReadChunk,
  metadata: FileChunk,
  signal: AbortSignal,
): Promise<Buffer> {
  const content = Buffer.allocUnsafe(metadata.sizeBytes);

  const reader = createVerifiedChunkReader({
    read,
    metadata,
    start: 0,
    end: metadata.sizeBytes - 1,
    requestSignal: signal,
  });

  let offset = 0;

  while (offset < content.length) {
    const bytes = await reader.take();
    content.set(bytes, offset);
    offset += bytes.length;
  }

  return content;
}

function isThumbnailSource(
  metadata: FileChunk,
  mode: ThumbnailMode,
): boolean {
  const allowed =
    mode === "fast" ? fastThumbnailMimeTypes : losslessThumbnailMimeTypes;

  return (
    allowed.has(metadata.mimeType ?? "") &&
    metadata.sizeBytes > 0 &&
    metadata.sizeBytes <= THUMBNAIL_SOURCE_MAX_BYTES
  );
}

async function createThumbnailResponse({
  cacheDir,
  headers,
  key,
  logger,
  metadata,
  mode,
  read,
  request,
  sourceKey,
  width,
}: ThumbnailResponseArgs): Promise<Response> {
  const token =
    mode === "fast" ? FAST_THUMBNAIL_TAG_TOKEN : THUMBNAIL_TAG_TOKEN;

  const entityTag = `W/"file-${metadata.revision}-w${width}-${token}"`;
  headers.set("etag", entityTag);
  headers.set("last-modified", new Date(metadata.modifiedAtMs).toUTCString());

  if (!headers.has("cache-control"))
    headers.set(
      "cache-control",
      mode === "fast" ? FAST_THUMBNAIL_CACHE_CONTROL : "private, no-cache",
    );

  if (
    requestMatchesEntityTag(
      request.headers.get("if-none-match") ?? undefined,
      entityTag,
    )
  ) {
    return new Response(null, { status: 304, headers });
  }

  const thumbnail = await prepareLosslessThumbnail(
    key,
    width,
    {
      read: () => readWholeFile(read, metadata, request.signal),
      remote: true,
      sourceKey,
    },
    logger,
    { mode, cacheDir },
  );

  if (thumbnail === null)
    return createDaemonFileStreamResponse(
      metadata,
      read,
      request,
      headers,
      entityTag,
    );

  headers.set("content-type", thumbnail.mimeType);
  headers.set("content-length", String(thumbnail.content.length));

  return new Response(
    request.method === "HEAD" ? null : new Uint8Array(thumbnail.content),
    { status: 200, headers },
  );
}

export async function serveDaemonFileStream(
  deps: LoggedWorkSessionDeps,
  target: { hostId: string; path: string; rootPath: string },
  request: Request,
  prepareHeaders: (metadata: FileChunk) => Headers,
  thumbnail: ThumbnailRequest | null,
): Promise<Response> {
  if (canReadLocalServerHostDirectly(deps, target.hostId)) {
    return await serveLocalHostFileStream(
      deps,
      target,
      request,
      prepareHeaders,
      thumbnail,
      {
        thumbnailTagToken: THUMBNAIL_TAG_TOKEN,
        fastThumbnailTagToken: FAST_THUMBNAIL_TAG_TOKEN,
        fastThumbnailCacheControl: FAST_THUMBNAIL_CACHE_CONTROL,
        thumbnailSourceMaxBytes: THUMBNAIL_SOURCE_MAX_BYTES,
      },
    ).catch((error) => {
      if (error instanceof ApiError && error.body.code === "file_changed") {
        throw new ApiError(
          409,
          "file_changed",
          "File changed during read; retry the request",
          true,
        );
      }

      return remapDaemonFileRouteError(error);
    });
  }

  const read: ReadChunk = (offset, length, revision, signal) =>
    callHostRetryableOnlineRpc(deps, {
      hostId: target.hostId,
      signal,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: {
        type: "host.read_file_chunk",
        path: target.path,
        rootPath: target.rootPath,
        offset,
        length,
        revision,
      },
    });

  try {
    if (
      thumbnail !== null &&
      REMOTE_THUMBNAIL_PATH_PATTERN.test(target.path)
    ) {
      const sessionId = deps.hub.getDaemonSessionIdForHost(target.hostId);

      const session =
        sessionId === null ? null : getSessionById(deps.db, { sessionId });

      if (
        session !== null &&
        session.protocolVersion >= HOST_IMAGE_THUMBNAIL_PROTOCOL_VERSION
      ) {
        const cacheDir = join(deps.config.dataDir, "cache", "thumbnails");

        const token =
          thumbnail.mode === "fast"
            ? FAST_THUMBNAIL_TAG_TOKEN
            : THUMBNAIL_TAG_TOKEN;

        const revisionKey = `${target.hostId}\u0000${target.rootPath}\u0000${target.path}`;
        const ifNoneMatchHeader = request.headers.get("if-none-match");

        const clientRev = extractClientThumbnailRevision(
          ifNoneMatchHeader,
          thumbnail.width,
          token,
        );

        let ifNoneMatchRevision = clientRev;

        let cachedNotModifiedThumbnail: Awaited<
          ReturnType<typeof hasCachedThumbnail>
        > | null = null;

        let knownSourceKey: string | null = null;

        if (ifNoneMatchRevision === undefined) {
          const knownRev = knownRemoteFileRevisions.get(revisionKey);

          if (knownRev !== undefined) {
            const candidateSourceKey = `host:${target.hostId}:${target.path}:${knownRev}`;

            const cachedEntry = await hasCachedThumbnail(
              candidateSourceKey,
              thumbnail.width,
              thumbnail.mode,
              cacheDir,
            );

            if (cachedEntry.hit && cachedEntry.thumbnail !== null) {
              ifNoneMatchRevision = knownRev;
              knownSourceKey = candidateSourceKey;
              cachedNotModifiedThumbnail = cachedEntry;
            }
          }
        }

        let thumbResult = await coalescedRemoteThumbnailRpc(
          deps,
          target,
          thumbnail,
          ifNoneMatchRevision,
          request.signal,
        );

        request.signal.throwIfAborted();

        rememberKnownRemoteRevision(revisionKey, thumbResult.revision);

        let entityTag = `W/"file-${thumbResult.revision}-w${thumbnail.width}-${token}"`;
        let sourceKey = `host:${target.hostId}:${target.path}:${thumbResult.revision}`;

        if (
          cachedNotModifiedThumbnail !== null &&
          sourceKey !== knownSourceKey
        ) {
          cachedNotModifiedThumbnail = null;
        }

        if (
          thumbResult.outcome === "not_modified" &&
          !requestMatchesEntityTag(ifNoneMatchHeader ?? undefined, entityTag)
        ) {
          cachedNotModifiedThumbnail ??= await hasCachedThumbnail(
            sourceKey,
            thumbnail.width,
            thumbnail.mode,
            cacheDir,
          );

          if (
            !cachedNotModifiedThumbnail.hit ||
            cachedNotModifiedThumbnail.thumbnail === null
          ) {
            cachedNotModifiedThumbnail = null;
            thumbResult = await coalescedRemoteThumbnailRpc(
              deps,
              target,
              thumbnail,
              undefined,
              request.signal,
            );
            request.signal.throwIfAborted();
            rememberKnownRemoteRevision(revisionKey, thumbResult.revision);
            entityTag = `W/"file-${thumbResult.revision}-w${thumbnail.width}-${token}"`;
            sourceKey = `host:${target.hostId}:${target.path}:${thumbResult.revision}`;
          }
        }

        const metadata: FileChunk = {
          path: thumbResult.path,
          sizeBytes: thumbResult.sizeBytes,
          modifiedAtMs: thumbResult.modifiedAtMs,
          mimeType: thumbResult.mimeType,
          revision: thumbResult.revision,
          offset: 0,
          content:
            thumbResult.outcome === "original_inline"
              ? thumbResult.content
              : new Uint8Array(0),
        };

        const headers = prepareHeaders(metadata);

        if (!isThumbnailSource(metadata, thumbnail.mode)) {
          return await createDaemonFileStreamResponse(
            metadata,
            read,
            request,
            headers,
          );
        }

        headers.set("etag", entityTag);
        headers.set(
          "last-modified",
          new Date(metadata.modifiedAtMs).toUTCString(),
        );

        if (!headers.has("cache-control")) {
          headers.set(
            "cache-control",
            thumbnail.mode === "fast"
              ? FAST_THUMBNAIL_CACHE_CONTROL
              : "private, no-cache",
          );
        }

        if (thumbResult.outcome === "not_modified") {
          if (
            requestMatchesEntityTag(ifNoneMatchHeader ?? undefined, entityTag)
          ) {
            return new Response(null, { status: 304, headers });
          }

          const cached =
            cachedNotModifiedThumbnail ??
            (await hasCachedThumbnail(
              sourceKey,
              thumbnail.width,
              thumbnail.mode,
              cacheDir,
            ));

          if (cached.hit && cached.thumbnail !== null) {
            headers.set("content-type", cached.thumbnail.mimeType);
            headers.set(
              "content-length",
              String(cached.thumbnail.content.length),
            );

            return new Response(
              request.method === "HEAD"
                ? null
                : new Uint8Array(cached.thumbnail.content),
              { status: 200, headers },
            );
          }
        }

        if (thumbResult.outcome === "thumbnail") {
          const mimeType = thumbResult.thumbnailMimeType ?? "image/webp";

          rememberPreparedThumbnail(
            sourceKey,
            thumbnail.width,
            thumbnail.mode,
            cacheDir,
            {
              content: Buffer.from(thumbResult.content),
              etag: entityTag,
              mimeType,
            },
          );

          if (
            requestMatchesEntityTag(ifNoneMatchHeader ?? undefined, entityTag)
          ) {
            return new Response(null, { status: 304, headers });
          }

          headers.set("content-type", mimeType);
          headers.set("content-length", String(thumbResult.content.byteLength));

          return new Response(
            request.method === "HEAD"
              ? null
              : new Uint8Array(thumbResult.content),
            { status: 200, headers },
          );
        }

        if (
          thumbResult.outcome === "original_inline" ||
          thumbResult.outcome === "original_stream"
        ) {
          rememberPreparedThumbnail(
            sourceKey,
            thumbnail.width,
            thumbnail.mode,
            cacheDir,
            null,
          );

          return await createDaemonFileStreamResponse(
            metadata,
            read,
            request,
            headers,
            entityTag,
          );
        }

        if (thumbResult.outcome === "unsupported") {
          return await createThumbnailResponse({
            cacheDir,
            headers,
            key: sourceKey,
            logger: deps.logger,
            metadata,
            mode: thumbnail.mode,
            read,
            request,
            sourceKey,
            width: thumbnail.width,
          });
        }
      }
    }

    const firstLength =
      request.method === "GET" &&
      thumbnail === null &&
      !request.headers.has("range") &&
      !request.headers.has("if-none-match") &&
      /\.(?:avif|gif|jpe?g|png|webp)$/iu.test(target.path)
        ? HOST_FILE_CHUNK_MAX_BYTES
        : 0;

    const metadata = await read(0, firstLength, null, request.signal);
    request.signal.throwIfAborted();

    if (
      metadata.offset !== 0 ||
      metadata.content.byteLength !== Math.min(firstLength, metadata.sizeBytes)
    )
      throw new ApiError(
        409,
        "file_changed",
        "Incomplete initial file chunk",
        true,
      );
    const headers = prepareHeaders(metadata);

    if (thumbnail !== null && isThumbnailSource(metadata, thumbnail.mode)) {
      const sourceKey = `host:${target.hostId}:${target.path}:${metadata.revision}`;

      return await createThumbnailResponse({
        cacheDir: join(deps.config.dataDir, "cache", "thumbnails"),
        headers,
        key: sourceKey,
        logger: deps.logger,
        metadata,
        mode: thumbnail.mode,
        read,
        request,
        sourceKey,
        width: thumbnail.width,
      });
    }

    return await createDaemonFileStreamResponse(
      metadata,
      read,
      request,
      headers,
    );
  } catch (error) {
    if (error instanceof ApiError && error.body.code === "file_changed") {
      throw new ApiError(
        409,
        "file_changed",
        "File changed during read; retry the request",
        true,
      );
    }

    return remapDaemonFileRouteError(error);
  }
}

export async function createDaemonFileStreamResponse(
  metadata: FileChunk,
  read: ReadChunk,
  request: Request,
  headers = new Headers(),
  entityTag = `W/"file-${metadata.revision}"`,
): Promise<Response> {
  headers.set("accept-ranges", "bytes");
  headers.set("etag", entityTag);
  headers.set("last-modified", new Date(metadata.modifiedAtMs).toUTCString());

  if (!headers.has("content-type"))
    headers.set(
      "content-type",
      metadata.mimeType ?? "application/octet-stream",
    );

  if (!headers.has("cache-control"))
    headers.set("cache-control", "private, no-cache");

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
  let end = metadata.sizeBytes - 1;
  let status = 200;
  const rangeHeader = request.headers.get("range");

  if (
    request.method === "GET" &&
    rangeHeader &&
    !request.headers.has("if-range")
  ) {
    const range = parseSingleByteRange(rangeHeader, metadata.sizeBytes);

    if (range === "unsatisfiable") {
      headers.set("content-range", `bytes */${metadata.sizeBytes}`);
      headers.set("content-length", "0");

      return new Response(null, { status: 416, headers });
    }

    if (range) {
      ({ start, end } = range);
      status = 206;
      headers.set(
        "content-range",
        `bytes ${start}-${end}/${metadata.sizeBytes}`,
      );
    }
  }

  headers.set("content-length", String(end - start + 1));

  if (request.method === "HEAD" || metadata.sizeBytes === 0) {
    return new Response(null, { status, headers });
  }

  const initial = metadata.content.subarray(start, end + 1);

  if (initial.byteLength === end - start + 1)
    return new Response(new Uint8Array(initial), { status, headers });

  const reader = createVerifiedChunkReader({
    read,
    metadata,
    start: start + initial.byteLength,
    end,
    requestSignal: request.signal,
  });

  let next = start;

  let first: Uint8Array<ArrayBuffer> | null =
    initial.byteLength > 0 ? new Uint8Array(initial) : await reader.take();

  let cancelled = false;

  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          request.signal.throwIfAborted();
          const bytes = first ?? (await reader.take());
          first = null;

          if (cancelled) return;
          next += bytes.length;
          controller.enqueue(bytes);

          if (next > end) controller.close();
        } catch (error) {
          reader.cancel();

          if (!cancelled) controller.error(error);
        }
      },
      cancel() {
        cancelled = true;
        first = null;
        reader.cancel();
      },
    },
    { highWaterMark: 0 },
  );

  return new Response(body, { status, headers });
}
