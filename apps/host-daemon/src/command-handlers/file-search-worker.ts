import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { ContentIndex } from "./content-search.js";
import type { ContentWorkerRequest } from "./content-search-client.js";
import { discoverProjectIcons } from "./project-icon-search.js";
import { parentPort, workerData } from "node:worker_threads";
import { enableInheritedProcessGroup } from "@omnyo/process-utils";
import { z } from "zod";
import {
  finalizeListedFiles,
  finalizeListedPaths,
  listWorkspacePaths,
  WORKSPACE_PATH_LIST_MAX_ENTRIES,
} from "./file-list.js";
import {
  fileSearchRequestSchema,
  type FileSearchRequest,
  type FileSearchResponse,
} from "./file-search-protocol.js";

const options = z
  .object({ inheritProcessGroup: z.boolean() })
  .parse(workerData);

if (options.inheritProcessGroup) enableInheritedProcessGroup();

const ICON_CACHE_TTL_MS = 5 * 60_000;

const MAX_ICON_CACHE_ENTRIES = 128;

type IconDiscoveryResult = Awaited<ReturnType<typeof discoverProjectIcons>>;

const iconDiscoveryCache = new Map<
  string,
  { value: IconDiscoveryResult; expiresAt: number }
>();

const iconDiscoveryInFlight = new Map<string, Promise<IconDiscoveryResult>>();

async function discoverProjectIconsCached(request: {
  root: string;
  excludeNames: string[];
  limit: number;
}): Promise<IconDiscoveryResult> {
  const hasRootIcon = await lstat(join(request.root, "icon.png")).then(
    (stat) => stat.isFile(),
    (error: unknown) => {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return false;
      throw error;
    },
  );

  // INVARIANT: Git can start or stop tracking an existing root icon without changing the file.
  if (hasRootIcon) return discoverProjectIcons(request);

  const key = JSON.stringify([
    request.root,
    request.limit,
    request.excludeNames,
  ]);

  const now = Date.now();
  const cached = iconDiscoveryCache.get(key);

  if (cached !== undefined) {
    if (cached.expiresAt > now) {
      iconDiscoveryCache.delete(key);
      iconDiscoveryCache.set(key, cached);

      return cached.value;
    }

    iconDiscoveryCache.delete(key);
  }

  const pending = iconDiscoveryInFlight.get(key);

  if (pending !== undefined) return pending;

  const task = discoverProjectIcons(request)
    .then((value) => {
      if (iconDiscoveryCache.size >= MAX_ICON_CACHE_ENTRIES) {
        const oldest = iconDiscoveryCache.keys().next();

        if (!oldest.done) iconDiscoveryCache.delete(oldest.value);
      }

      iconDiscoveryCache.set(key, {
        value,
        expiresAt: Date.now() + ICON_CACHE_TTL_MS,
      });

      return value;
    })
    .finally(() => {
      if (iconDiscoveryInFlight.get(key) === task) {
        iconDiscoveryInFlight.delete(key);
      }
    });

  iconDiscoveryInFlight.set(key, task);

  return task;
}

async function search(request: FileSearchRequest) {
  if (request.discovery === "icons") {
    const icons = await discoverProjectIconsCached({
      root: request.root,
      excludeNames: request.excludeNames,
      limit: request.limit,
    });

    if (!request.query) return icons;

    const result = finalizeListedFiles({
      filePaths: icons.files.map((file) => file.path),
      query: request.query,
      limit: request.limit,
    });

    return { ...result, truncated: icons.truncated || result.truncated };
  }

  const listing = await listWorkspacePaths({
    root: request.root,
    includeFiles: request.includeFiles,
    includeDirectories: request.includeDirectories,
    includeHidden: request.includeHidden,
    excludeNames: request.excludeNames,
    respectGitIgnore: request.respectGitIgnore,
    maxEntries: WORKSPACE_PATH_LIST_MAX_ENTRIES,
  });

  const query = request.query ? { query: request.query } : {};

  const result =
    request.kind === "files"
      ? finalizeListedFiles({
          filePaths: listing.paths.map((entry) => entry.path),
          limit: request.limit,
          ...query,
        })
      : finalizeListedPaths({
          paths: listing.paths,
          limit: request.limit,
          includeFiles: request.includeFiles,
          includeDirectories: request.includeDirectories,
          ...query,
        });

  return { ...result, truncated: result.truncated || listing.truncated };
}

function failure(id: number, error: unknown): FileSearchResponse {
  const code =
    error instanceof Error && "code" in error && typeof error.code === "string"
      ? error.code
      : undefined;

  return {
    id,
    ok: false,
    error: {
      message: error instanceof Error ? error.message : String(error),
      ...(code !== undefined ? { code } : {}),
    },
  };
}

const port = parentPort;

if (port === null) {
  throw new Error("The file search worker must run in a worker thread");
}

let content: ContentIndex | undefined;

async function contentOperation(message: ContentWorkerRequest) {
  const { operation } = message;

  if (operation.kind === "start") {
    content = new ContentIndex(message.path, message.excludeNames, operation);

    return content.start(message.deadline);
  }

  return content?.resolve(operation) ?? { kind: "expired" };
}

port.on("message", (message: ContentWorkerRequest | FileSearchRequest) => {
  if (message.kind === "content") {
    contentOperation(message).then(
      (result) => port.postMessage(result),
      () => port.postMessage({ kind: "failed" }),
    );

    return;
  }

  const request = fileSearchRequestSchema.parse(message);

  search(request).then(
    (result) => {
      const response: FileSearchResponse = {
        id: request.id,
        ok: true,
        result,
      };

      port.postMessage(response);
    },
    (error: unknown) => port.postMessage(failure(request.id, error)),
  );
});
