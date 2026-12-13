import { randomUUID } from "node:crypto";
import {
  CONTENT_SEARCH_TTL_MS,
  type ContentSearchOperation,
  type ContentSearchResult,
} from "@omnyo/host-daemon-contract";
import type {
  ContentSearchRequest,
  ContentSearchResponse,
} from "@omnyo/server-contract";
import type { AppDeps } from "../../types.js";
import { DEFAULT_PATH_LIST_EXCLUDE_NAMES } from "../../routes/route-helpers.js";
import { callHostOnlineRpc } from "../hosts/online-rpc.js";
import { ApiError } from "../../errors.js";

interface Target {
  hostId: string;
  path: string;
}

interface Binding extends Target {
  sessionId: string;
  workerId: string;
  cancelled?: Promise<ContentSearchResult>;
}

const byServer = new WeakMap<AppDeps["hub"], Map<string, Binding>>();

function send(deps: AppDeps, job: Binding, operation: ContentSearchOperation) {
  return callHostOnlineRpc(deps, {
    hostId: job.hostId,
    expectedSessionId: job.sessionId,
    timeoutMs: 6500,
    command: {
      type: "host.content_search_v1",
      sessionId: job.sessionId,
      path: job.path,
      searchId: job.workerId,
      excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
      operation,
    },
  });
}

function dispose(deps: AppDeps, job: Binding): Promise<ContentSearchResult> {
  if (job.cancelled) return job.cancelled;

  if (deps.hub.getDaemonSessionIdForHost(job.hostId) !== job.sessionId) {
    job.cancelled = Promise.resolve({ kind: "expired" });
  } else {
    job.cancelled = send(deps, job, { kind: "cancel" }).catch(() => {
      deps.logger.warn(
        { hostId: job.hostId },
        "Search cancellation unconfirmed. The host expires unused results.",
      );

      return { kind: "failed" as const };
    });
  }

  return job.cancelled;
}

export async function workspaceContentSearch(
  deps: AppDeps,
  {
    userId,
    scope,
    request,
    signal,
    resolve,
  }: {
    userId: string;
    scope: string;
    request: ContentSearchRequest;
    signal: AbortSignal;
    resolve: () => Target;
  },
): Promise<ContentSearchResponse> {
  const key = JSON.stringify([userId, scope, request.searchId]);
  const jobs = byServer.get(deps.hub) ?? new Map<string, Binding>();
  byServer.set(deps.hub, jobs);
  const { operation } = request;
  const previous = jobs.get(key);
  const { path, hostId } = resolve();

  const reply = (result: ContentSearchResult) => ({
    root: path,
    hostId,
    result,
  });

  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  if (
    previous &&
    (previous.hostId !== hostId ||
      previous.path !== path ||
      previous.sessionId !== sessionId)
  ) {
    dispose(deps, previous);

    return reply({ kind: "expired" });
  }

  if (!sessionId)
    throw new ApiError(
      502,
      "host_unavailable",
      "The selected machine is offline.",
    );

  if (!deps.hub.supportsContentSearch(sessionId))
    return reply({ kind: "unsupported" });

  if (!previous && operation.kind !== "start" && operation.kind !== "cancel")
    return reply({ kind: "expired" });

  if (previous?.cancelled) return reply(await previous.cancelled);

  if (previous && operation.kind === "start") return reply({ kind: "busy" });

  if (!previous && jobs.size >= 2048) return reply({ kind: "busy" });

  const job: Binding = previous ?? {
    path,
    hostId,
    sessionId,
    workerId: randomUUID(),
  };

  if (!previous) {
    jobs.set(key, job);
    setTimeout(() => {
      if (jobs.get(key) !== job) return;
      jobs.delete(key);
      dispose(deps, job);
    }, CONTENT_SEARCH_TTL_MS).unref();
  }

  const cancel = () => dispose(deps, job);

  if (operation.kind === "cancel" || signal.aborted) {
    if (!previous) job.cancelled = Promise.resolve({ kind: "cancelled" });

    return reply(await cancel());
  }

  signal.addEventListener("abort", cancel, { once: true });

  try {
    const result = await send(deps, job, operation);

    if (job.cancelled) return reply({ kind: "cancelled" });
    const current = resolve();

    if (
      current.hostId !== hostId ||
      current.path !== path ||
      deps.hub.getDaemonSessionIdForHost(hostId) !== sessionId
    ) {
      cancel();

      return reply({ kind: "expired" });
    }

    if (
      result.kind === "failed" ||
      result.kind === "expired" ||
      result.kind === "timeout"
    )
      cancel();

    return reply(result);
  } catch (error) {
    if (job.cancelled) return reply({ kind: "cancelled" });
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
