import { isPrivateBotThread } from "@omnyo/db";
import { getLatestSessionForHost } from "@omnyo/db";
import { ApiError } from "../../errors.js";
import { assertHostAllowedForActiveCaller } from "../hosts/caller-host-scope.js";
import { joinHostPathSegments } from "../lib/host-path.js";
import type { WorkSessionDeps } from "../../types.js";
import {
  requireConnectedHostSession,
  requireEnvironment,
  requirePublicThread,
} from "../lib/entity-lookup.js";
import {
  threadEnvironmentUnavailableDetails,
  throwThreadEnvironmentUnavailable,
} from "../lib/lifecycle-api-errors.js";

export function threadStorageDirectory(dataDir: string, threadId: string) {
  return joinHostPathSegments(dataDir, "thread-storage", threadId);
}

interface RequireThreadStoragePathArgs {
  hostId: string;
  threadId: string;
}

export async function requireThreadStoragePath(
  deps: WorkSessionDeps,
  args: RequireThreadStoragePathArgs,
): Promise<string> {
  if (isPrivateBotThread(deps.db, args.threadId))
    throw new ApiError(404, "thread_not_found", "Thread not found");
  const session = getLatestSessionForHost(deps.db, { hostId: args.hostId });

  if (session === null) {
    throw new ApiError(
      502,
      "host_unavailable",
      "The host has no known storage location",
      false,
    );
  }

  return threadStorageDirectory(session.dataDir, args.threadId);
}

export async function requireLiveThreadStoragePath(
  deps: WorkSessionDeps,
  args: RequireThreadStoragePathArgs,
): Promise<string> {
  if (isPrivateBotThread(deps.db, args.threadId))
    throw new ApiError(404, "thread_not_found", "Thread not found");
  const session = requireConnectedHostSession(deps, args.hostId);

  return threadStorageDirectory(session.dataDir, args.threadId);
}

export interface ThreadStorageTarget {
  hostId: string;
  storagePath: string;
}

export function requireThreadEnvironmentHostId(
  deps: Pick<WorkSessionDeps, "db">,
  threadId: string,
  ownerUserId?: string,
): string {
  const thread = requirePublicThread(deps.db, threadId, ownerUserId);

  if (!thread.environmentId) {
    throwThreadEnvironmentUnavailable(
      threadEnvironmentUnavailableDetails("never_attached", null),
    );
  }

  return requireEnvironment(deps.db, thread.environmentId, ownerUserId).hostId;
}

export async function requireThreadStorageTarget(
  deps: WorkSessionDeps,
  threadId: string,
  ownerUserId?: string,
): Promise<ThreadStorageTarget> {
  const hostId = requireThreadEnvironmentHostId(deps, threadId, ownerUserId);
  assertHostAllowedForActiveCaller(hostId, "access thread storage");

  return {
    hostId,
    storagePath: await requireThreadStoragePath(deps, { hostId, threadId }),
  };
}
