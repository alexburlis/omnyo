import {
  getEnvironment,
  getHost,
  getThread,
  LOCAL_OWNER_USER_ID,
  type DbQueryConnection,
} from "@omnyo/db";
import type { Thread } from "@omnyo/domain";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { isServerMachineHost } from "../hosts/primary-host.js";

export function assertHostAllowsExecutionForUser(
  deps: Pick<AppDeps, "config" | "db">,
  args: { hostId: string; ownerUserId: string },
): void {
  const host = getHost(deps.db, args.hostId);

  if (!host || host.destroyedAt !== null || host.phase === "destroyed") {
    throw new ApiError(404, "host_not_found", "Host not found");
  }

  if (host.phase === "removing") {
    throw new ApiError(
      409,
      "machine_removing",
      "Machine removal has begun; this thread is read-only",
    );
  }

  if (host.ownerUserId !== args.ownerUserId) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "Threads can only run on hosts you own",
    );
  }

  if (host.executionEnabled !== 1) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "This host is not enabled for agent execution",
    );
  }

  if (
    isServerMachineHost(deps, host.id) &&
    args.ownerUserId !== LOCAL_OWNER_USER_ID
  ) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "The server machine only runs owner threads",
    );
  }
}

export function assertThreadHostAcceptsWork(
  db: DbQueryConnection,
  thread: Pick<Thread, "environmentId"> & { id?: string; ownerUserId?: string },
  config?: AppDeps["config"],
): void {
  if (thread.environmentId === null) return;
  const environment = getEnvironment(db, thread.environmentId);

  if (environment === null) return;
  const host = getHost(db, environment.hostId);

  if (host?.phase === "removing") {
    throw new ApiError(
      409,
      "machine_removing",
      "Machine removal has begun; this thread is read-only",
    );
  }

  if (
    host !== null &&
    (host.destroyedAt !== null || host.phase === "destroyed")
  ) {
    throw new ApiError(404, "host_not_found", "Host not found");
  }

  if (host === null) return;

  const ownerUserId =
    thread.ownerUserId ??
    (thread.id !== undefined
      ? getThread(db, thread.id)?.ownerUserId
      : undefined);

  if (ownerUserId === undefined) return;

  if (host.ownerUserId !== ownerUserId) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "Threads can only run on hosts you own",
    );
  }

  if (host.executionEnabled !== 1) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "This host is not enabled for agent execution",
    );
  }

  if (
    config !== undefined &&
    isServerMachineHost({ config }, host.id) &&
    ownerUserId !== LOCAL_OWNER_USER_ID
  ) {
    throw new ApiError(
      403,
      "host_execution_forbidden",
      "The server machine only runs owner threads",
    );
  }
}
