import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Context, Hono } from "hono";
import { locateFileLineRange } from "@omnyo/domain";
import {
  hostFileReadContextQuerySchema,
  publicApiRoutes,
  typedRoutes,
  type FileThumbnailQuery,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { ThumbnailMode } from "../services/lib/lossless-thumbnails.js";
import { LOCAL_OWNER_USER_ID } from "@omnyo/db";
import { COMMAND_TIMEOUT_MS } from "../constants.js";
import { withMachineAccess } from "../services/hosts/machine-access.js";
import { ApiError } from "../errors.js";
import { browserRequestProblem } from "../browser-request-guard.js";
import {
  assertHostAllowedForCaller,
  getRequestPrincipal,
  type RequestPrincipal,
} from "../request-context.js";
import type { AppDeps } from "../types.js";
import type { HostDaemonRpcCommand } from "@omnyo/host-daemon-contract";
import {
  callHostOnlineRpcForWork,
  callHostRetryableOnlineRpc,
} from "../services/hosts/online-rpc.js";
import { createAsyncTtlMemo } from "../services/lib/async-ttl-memo.js";
import {
  createDaemonFileContentResponse,
  parseDaemonIfNoneMatch,
  requireDaemonFileContentResult,
  remapDaemonFileRouteError,
} from "../services/hosts/daemon-file-response.js";
import { serveDaemonFileStream } from "../services/hosts/daemon-file-stream.js";
import { createRawFileHeaders } from "../services/hosts/raw-file-headers.js";
import {
  assertUsableHostId,
  requirePrimaryHostId,
} from "../services/hosts/primary-host.js";
import {
  requirePublicProject,
  requireReadyEnvironment,
} from "../services/lib/entity-lookup.js";
import { resolveProjectWorkspaceTarget } from "../services/projects/project-workspace.js";
import {
  requireThreadEnvironmentHostId,
  requireThreadStorageTarget,
} from "../services/threads/thread-storage.js";
import {
  DEFAULT_PATH_LIST_EXCLUDE_NAMES,
  WORKSPACE_PATH_LIST_INCLUDE_HIDDEN,
} from "./route-helpers.js";

const HOST_FILE_LIST_LIMIT_DEFAULT = 1000;

const FILE_LIST_CACHE_TTL_MS = 5_000;

const FILE_PREVIEW_TTL_MS = 10 * 60 * 1000;

const REVISION_REF_PATTERN = /^(?:HEAD|[0-9a-f]{4,40})$/iu;

const WINDOWS_DRIVE_SEGMENT_PATTERN = /^[A-Za-z]:$/u;

interface FilePreviewLease {
  hostId: string;
  ownerUserId: string;
  rootPath: string;
  expiresAtMs: number;
}

interface FileRoot {
  hostId: string;
  rootPath: string;
  ref: string | null;
}

function isAbsoluteHostPath(value: string): boolean {
  return path.posix.isAbsolute(value) || path.win32.isAbsolute(value);
}

function normalizeHostPath(value: string): string {
  return path.win32.isAbsolute(value) && !path.posix.isAbsolute(value)
    ? path.win32.normalize(value)
    : path.posix.normalize(value);
}

function joinHostPath(rootPath: string, segments: string[]): string {
  return path.win32.isAbsolute(rootPath) && !path.posix.isAbsolute(rootPath)
    ? path.win32.join(rootPath, ...segments)
    : path.posix.join(rootPath, ...segments);
}

function requireAbsoluteHostRoot(rootPath: string): string {
  if (!isAbsoluteHostPath(rootPath)) {
    throw new ApiError(400, "invalid_path", "rootPath must be absolute", false);
  }

  return normalizeHostPath(rootPath);
}

function createInvalidFilePathError(): ApiError {
  return new ApiError(400, "invalid_path", "Invalid file path", false);
}

function parseRelativeFileSegments(rawPath: string): string[] {
  const normalizedPath = rawPath.replace(/\\/g, "/");
  const segments = normalizedPath.split("/");

  if (
    normalizedPath.startsWith("/") ||
    normalizedPath.includes("\0") ||
    segments.some(
      (segment) => segment === "" || segment === "." || segment === "..",
    )
  ) {
    throw createInvalidFilePathError();
  }

  return segments;
}

function parseAbsoluteHostFile(rawPath: string): {
  rootPath: string;
  segments: string[];
} {
  const segments = parseRelativeFileSegments(rawPath);
  const [firstSegment, ...rest] = segments;

  if (
    firstSegment === undefined ||
    !WINDOWS_DRIVE_SEGMENT_PATTERN.test(firstSegment)
  ) {
    return { rootPath: "/", segments };
  }

  if (rest.length === 0) {
    throw createInvalidFilePathError();
  }

  return { rootPath: `${firstSegment}\\`, segments: rest };
}

function parseRevisionRef(ref: string): string {
  if (!REVISION_REF_PATTERN.test(ref)) {
    throw new ApiError(400, "invalid_ref", "Invalid revision", false);
  }

  return ref;
}

interface ThumbnailRequest {
  width: number;
  mode: ThumbnailMode;
}

function parseThumbnailRequest(
  query: FileThumbnailQuery | undefined,
): ThumbnailRequest | null {
  if (query?.thumbnailWidth === undefined) return null;

  return {
    width: Number(query.thumbnailWidth),
    mode: query.thumbnailMode ?? "lossless",
  };
}

async function serveRootedFile(
  deps: AppDeps,
  request: Request,
  root: FileRoot,
  segments: string[],
  thumbnail: ThumbnailRequest | null,
): Promise<Response> {
  const filePath = joinHostPath(root.rootPath, segments);

  if (root.ref === null) {
    return serveDaemonFileStream(
      deps,
      { hostId: root.hostId, path: filePath, rootPath: root.rootPath },
      request,
      createRawFileHeaders,
      thumbnail,
    );
  }

  const ifNoneMatch = request.headers.get("if-none-match") ?? undefined;
  const daemonIfNoneMatch = parseDaemonIfNoneMatch(ifNoneMatch);

  const result = await callHostRetryableOnlineRpc(deps, {
    hostId: root.hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "host.read_file",
      path: filePath,
      rootPath: root.rootPath,
      ref: root.ref,
      ...(daemonIfNoneMatch !== undefined
        ? { ifNoneMatch: daemonIfNoneMatch }
        : {}),
    },
  }).catch(remapDaemonFileRouteError);

  return createDaemonFileContentResponse(result, {
    headers: createRawFileHeaders(result),
    ifNoneMatch,
  });
}

export function registerFileRoutes(app: Hono, deps: AppDeps): void {
  const { get, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const fileRoutes = publicApiRoutes.files;
  const previewRoutes = publicApiRoutes.filePreviews;
  const threadRoutes = publicApiRoutes.threads;
  const environmentRoutes = publicApiRoutes.environments;
  const projectRoutes = publicApiRoutes.projects;
  const previewLeases = new Map<string, FilePreviewLease>();

  const resolveHostId = (
    hostId: string | undefined,
    ownerUserId: string,
  ): string => {
    if (hostId === undefined && ownerUserId !== LOCAL_OWNER_USER_ID) {
      throw new ApiError(400, "invalid_request", "hostId is required");
    }

    return hostId ?? requirePrimaryHostId(deps);
  };

  const requirePrivilegedJsonMutation = (
    context: Parameters<typeof browserRequestProblem>[0],
  ): void => {
    const problem = browserRequestProblem(context, deps, {
      requireJsonForMutation: true,
    });

    if (problem === null) {
      return;
    }

    throw new ApiError(
      problem.status,
      problem.status === 403 ? "forbidden_origin" : "unsupported_media_type",
      problem.error,
      false,
    );
  };

  for (const route of [
    fileRoutes.write,
    fileRoutes.mkdir,
    fileRoutes.move,
    fileRoutes.remove,
  ]) {
    app.use(route.path, async (context, next) => {
      requirePrivilegedJsonMutation(context);
      await next();
    });
  }

  const fileListCache = createAsyncTtlMemo<
    string,
    Awaited<ReturnType<typeof callHostRetryableOnlineRpc<"host.list_files">>>
  >({
    ttlMs: FILE_LIST_CACHE_TTL_MS,
    maxEntries: 512,
    staleWhileRevalidate: true,
  });

  const invalidateFileListHost = (hostId: string): void => {
    const prefix = `${hostId}\0`;
    fileListCache.invalidateWhere((key) => key.startsWith(prefix));
  };

  if (typeof deps.hub?.onChangedMessage === "function") {
    deps.hub.onChangedMessage((message) => {
      if (
        message.entity === "host" &&
        message.changes.some(
          (change) =>
            change === "host-connected" || change === "host-disconnected",
        )
      ) {
        invalidateFileListHost(message.id);
      }
    });
  }

  const runHostFileMutation = async <T>(
    hostId: string,
    run: () => Promise<T>,
  ): Promise<T> => {
    try {
      return await run();
    } finally {
      invalidateFileListHost(hostId);
      deps.workspaceReadCaches.invalidateHost(hostId);
    }
  };

  const runHostFileMutationCommand = <TCommand extends HostDaemonRpcCommand>(
    hostId: string,
    command: TCommand,
  ) =>
    runHostFileMutation(hostId, () =>
      callHostOnlineRpcForWork(deps, {
        hostId,
        timeoutMs: COMMAND_TIMEOUT_MS,
        command,
      }),
    );

  const withHostFileRoute = async <T>(
    context: Pick<Context<{}>, "get" | "req">,
    payload: { hostId?: string | undefined; rootPath?: string | undefined } & (
      | { path: string }
      | { sourcePath: string; destinationPath: string }
    ),
    capability: "read" | "write",
    action: string,
    run: (hostId: string) => Promise<T>,
  ): Promise<T> => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = resolveHostId(payload.hostId, ownerUserId);

    const paths =
      "path" in payload
        ? [payload.path]
        : [payload.sourcePath, payload.destinationPath];

    const detail = [
      action,
      ...paths.map((p) => JSON.stringify(p)),
      ...(payload.rootPath
        ? ["Root: " + JSON.stringify(payload.rootPath)]
        : []),
      ...("recursive" in payload && payload.recursive ? ["Recursive"] : []),
    ].join("\n");

    return withMachineAccess(
      context,
      deps,
      hostId,
      capability,
      action,
      detail,
      async () => {
        assertUsableHostId(deps, { hostId, ownerUserId });

        try {
          return await run(hostId);
        } catch (error) {
          return remapDaemonFileRouteError(error);
        }
      },
    );
  };

  post(fileRoutes.read, (context, payload) =>
    withHostFileRoute(
      context,
      payload,
      "read",
      "read files",
      async (hostId) => {
        const selection = hostFileReadContextQuerySchema.safeParse(
          context.req.query(),
        );

        if (!selection.success) {
          throw new ApiError(
            400,
            "invalid_request",
            selection.error.issues[0]?.message ?? "Invalid file read options",
          );
        }

        const { ifChanged, lines } = selection.data;

        const result = await callHostRetryableOnlineRpc(deps, {
          hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "host.read_file",
            path: payload.path,
            ...(payload.rootPath !== undefined
              ? { rootPath: payload.rootPath }
              : {}),
            ...(ifChanged === undefined
              ? {}
              : { ifNoneMatch: { kind: "sha256", values: [ifChanged] } }),
            ...(lines === undefined ? {} : { lineRange: lines }),
          },
        });

        if (ifChanged === result.sha256) {
          const { path, sha256, sizeBytes } = result;

          return context.json({
            path,
            sha256,
            sizeBytes,
            unchanged: true as const,
          });
        }

        const file = requireDaemonFileContentResult(result);

        if (lines === undefined || file.linePage !== undefined)
          return context.json(file);

        if (file.contentEncoding !== "utf8") {
          throw new ApiError(
            400,
            "file_not_utf8",
            "--lines requires a UTF-8 file",
            false,
          );
        }

        const { start, end, linePage } = locateFileLineRange(
          file.content,
          lines,
        );

        return context.json({
          ...file,
          content: file.content.slice(start, end),
          linePage,
        });
      },
    ),
  );

  post(fileRoutes.write, (context, payload) =>
    withHostFileRoute(
      context,
      payload,
      "write",
      "write files",
      async (hostId) => {
        const result = await runHostFileMutationCommand(hostId, {
          type: "host.write_file",
          path: payload.path,
          content: payload.content,
          contentEncoding: payload.contentEncoding ?? "utf8",
          createParents: payload.createParents ?? false,
          ...(payload.rootPath !== undefined
            ? { rootPath: payload.rootPath }
            : {}),
          ...(payload.expectedSha256 !== undefined
            ? { expectedSha256: payload.expectedSha256 }
            : {}),
          ...(payload.mode !== undefined ? { mode: payload.mode } : {}),
        });

        return context.json(result);
      },
    ),
  );

  post(fileRoutes.list, (context, payload) =>
    withHostFileRoute(
      context,
      payload,
      "read",
      "list files",
      async (hostId) => {
        const limit = payload.limit ?? HOST_FILE_LIST_LIMIT_DEFAULT;

        const includeHidden =
          payload.includeHidden ?? WORKSPACE_PATH_LIST_INCLUDE_HIDDEN;

        const excludeNames = [
          ...(payload.excludeNames ?? DEFAULT_PATH_LIST_EXCLUDE_NAMES),
        ];

        const cacheKey = `${hostId}\0${JSON.stringify([
          payload.discovery,
          payload.path,
          limit,
          includeHidden,
          excludeNames,
          payload.query ?? null,
        ])}`;

        const result = await fileListCache.run(cacheKey, () =>
          callHostRetryableOnlineRpc(deps, {
            hostId,
            timeoutMs: COMMAND_TIMEOUT_MS,
            command: {
              type: "host.list_files",
              discovery: payload.discovery,
              followRootSymlink: false,
              path: payload.path,
              limit,
              includeHidden,
              respectGitIgnore: false,
              excludeNames,
              ...(payload.query !== undefined ? { query: payload.query } : {}),
            },
          }),
        );

        return context.json(result);
      },
    ),
  );

  post(fileRoutes.listPaths, (context, payload) =>
    withHostFileRoute(
      context,
      payload,
      "read",
      "list paths",
      async (hostId) => {
        const result = await callHostRetryableOnlineRpc(deps, {
          hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "host.list_paths",
            path: payload.path,
            limit: payload.limit ?? HOST_FILE_LIST_LIMIT_DEFAULT,
            includeFiles: payload.includeFiles,
            includeDirectories: payload.includeDirectories,
            includeHidden:
              payload.includeHidden ?? WORKSPACE_PATH_LIST_INCLUDE_HIDDEN,
            respectGitIgnore: false,
            excludeNames: [
              ...(payload.excludeNames ?? DEFAULT_PATH_LIST_EXCLUDE_NAMES),
            ],
            ...(payload.query !== undefined ? { query: payload.query } : {}),
          },
        });

        return context.json(result);
      },
    ),
  );

  post(fileRoutes.mkdir, (context, payload) =>
    withHostFileRoute(
      context,
      payload,
      "write",
      "create directories",
      async (hostId) => {
        const result = await runHostFileMutationCommand(hostId, {
          type: "host.mkdir",
          path: payload.path,
          recursive: payload.recursive ?? false,
          ...(payload.rootPath !== undefined
            ? { rootPath: payload.rootPath }
            : {}),
        });

        return context.json(result);
      },
    ),
  );

  post(fileRoutes.move, (context, payload) =>
    withHostFileRoute(
      context,
      payload,
      "write",
      "move files",
      async (hostId) => {
        const result = await runHostFileMutationCommand(hostId, {
          type: "host.move_path",
          sourcePath: payload.sourcePath,
          destinationPath: payload.destinationPath,
          ...(payload.rootPath !== undefined
            ? { rootPath: payload.rootPath }
            : {}),
        });

        return context.json(result);
      },
    ),
  );

  post(fileRoutes.remove, (context, payload) =>
    withHostFileRoute(
      context,
      payload,
      "write",
      "remove files",
      async (hostId) => {
        const result = await runHostFileMutationCommand(hostId, {
          type: "host.remove_path",
          path: payload.path,
          recursive: payload.recursive ?? false,
          ...(payload.rootPath !== undefined
            ? { rootPath: payload.rootPath }
            : {}),
        });

        return context.json(result);
      },
    ),
  );

  post(fileRoutes.createPreview, (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;

    const hostId = resolveHostId(payload.hostId, ownerUserId);
    assertHostAllowedForCaller(context, hostId, "create file previews");
    assertUsableHostId(deps, { hostId, ownerUserId });

    const rootPath = requireAbsoluteHostRoot(payload.rootPath);
    const now = Date.now();

    for (const [id, lease] of previewLeases) {
      if (lease.expiresAtMs <= now) previewLeases.delete(id);
    }

    const id = randomUUID();
    const expiresAtMs = now + (payload.ttlMs ?? FILE_PREVIEW_TTL_MS);
    previewLeases.set(id, { hostId, ownerUserId, rootPath, expiresAtMs });

    return context.json({
      baseUrl: `/api/v1/file-previews/${encodeURIComponent(id)}`,
      expiresAtMs,
    });
  });

  get(previewRoutes.content, async (context, query) => {
    const id = context.req.param("id");
    const lease = previewLeases.get(id);
    const ownerUserId = getRequestPrincipal(context).userId;

    if (!lease || lease.expiresAtMs <= Date.now()) {
      previewLeases.delete(id);
      throw new ApiError(404, "not_found", "File preview expired", false);
    }

    if (lease.ownerUserId !== ownerUserId) {
      throw new ApiError(404, "not_found", "File preview expired", false);
    }

    assertHostAllowedForCaller(context, lease.hostId, "read file previews");
    assertUsableHostId(deps, { hostId: lease.hostId, ownerUserId });

    return serveRootedFile(
      deps,
      context.req.raw,
      { hostId: lease.hostId, rootPath: lease.rootPath, ref: null },
      parseRelativeFileSegments(context.req.param("filePath")),
      parseThumbnailRequest(query),
    );
  });

  get(threadRoutes.storageFile, async (context, query) => {
    const target = await requireThreadStorageTarget(
      deps,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    assertHostAllowedForCaller(
      context,
      target.hostId,
      "read thread storage files",
    );

    return serveRootedFile(
      deps,
      context.req.raw,
      { hostId: target.hostId, rootPath: target.storagePath, ref: null },
      parseRelativeFileSegments(context.req.param("filePath")),
      parseThumbnailRequest(query),
    );
  });

  get(threadRoutes.hostFile, async (context, query) => {
    const hostId = requireThreadEnvironmentHostId(
      deps,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    assertHostAllowedForCaller(context, hostId, "read thread host files");

    const file = parseAbsoluteHostFile(context.req.param("filePath"));

    return serveRootedFile(
      deps,
      context.req.raw,
      { hostId, rootPath: file.rootPath, ref: null },
      file.segments,
      parseThumbnailRequest(query),
    );
  });

  get(publicApiRoutes.hosts.file, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const hostId = context.req.param("id");
    assertHostAllowedForCaller(context, hostId, "read host files");
    assertUsableHostId(deps, { hostId, ownerUserId });
    const file = parseAbsoluteHostFile(context.req.param("filePath"));

    return serveRootedFile(
      deps,
      context.req.raw,
      { hostId, rootPath: file.rootPath, ref: null },
      file.segments,
      parseThumbnailRequest(query),
    );
  });

  get(environmentRoutes.file, async (context, query) => {
    const environment = requireReadyEnvironment(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    assertHostAllowedForCaller(
      context,
      environment.hostId,
      "read environment files",
    );

    return serveRootedFile(
      deps,
      context.req.raw,
      { hostId: environment.hostId, rootPath: environment.path, ref: null },
      parseRelativeFileSegments(context.req.param("filePath")),
      parseThumbnailRequest(query),
    );
  });

  get(environmentRoutes.revisionFile, async (context) => {
    const environment = requireReadyEnvironment(
      deps.db,
      context.req.param("id"),
      getRequestPrincipal(context).userId,
    );

    assertHostAllowedForCaller(
      context,
      environment.hostId,
      "read environment revision files",
    );

    return serveRootedFile(
      deps,
      context.req.raw,
      {
        hostId: environment.hostId,
        rootPath: environment.path,
        ref: parseRevisionRef(context.req.param("ref")),
      },
      parseRelativeFileSegments(context.req.param("filePath")),
      null,
    );
  });

  const serveProjectFile = (
    context: Parameters<typeof assertHostAllowedForCaller>[0],
    request: Request,
    projectId: string,
    hostId: string | undefined,
    filePath: string,
    principal: RequestPrincipal,
    thumbnail: ThumbnailRequest | null,
  ): Promise<Response> => {
    requirePublicProject(deps.db, projectId, { principal, action: "view" });

    const target = resolveProjectWorkspaceTarget(deps, {
      projectId,
      ownerUserId: principal.userId,
      ...(hostId !== undefined ? { hostId } : {}),
    });

    assertHostAllowedForCaller(context, target.hostId, "read project files");

    return serveRootedFile(
      deps,
      request,
      { hostId: target.hostId, rootPath: target.path, ref: null },
      parseRelativeFileSegments(filePath),
      thumbnail,
    );
  };

  get(projectRoutes.file, async (context, query) =>
    serveProjectFile(
      context,
      context.req.raw,
      context.req.param("id"),
      undefined,
      context.req.param("filePath"),
      getRequestPrincipal(context),
      parseThumbnailRequest(query),
    ),
  );

  get(projectRoutes.hostFile, async (context, query) =>
    serveProjectFile(
      context,
      context.req.raw,
      context.req.param("id"),
      context.req.param("hostId"),
      context.req.param("filePath"),
      getRequestPrincipal(context),
      parseThumbnailRequest(query),
    ),
  );
}
