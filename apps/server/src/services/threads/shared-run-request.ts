import { isSharedRunProviderRequest } from "@omnyo/host-daemon-contract";
import { getThread, getEnvironment, getTeamMember } from "@omnyo/db";
import type { Context } from "hono";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  assertHostAllowsExecutionForUser,
  assertSharedSourceUse,
  isSharedRunWorkspace,
  sharedRunId,
  sharedSourceEnvironmentId,
} from "./thread-host-admission.js";

// SAFETY: Only the run's pool capability and verified attribution reach the provider handler.
const providerHeaders = new Set([
  "accept",
  "accept-encoding",
  "content-type",
  "content-length",
  "user-agent",
  "anthropic-version",
  "anthropic-beta",
  "x-request-id",
  "x-omnyo-account-pool-token",
  "x-omnyo-run-id",
  "x-omnyo-run-principal-id",
  "x-omnyo-caller-thread-id",
]);

export async function authenticateSharedRunRequest(
  context: Context,
  deps: AppDeps,
) {
  const runId = context.req.header("x-omnyo-run-id");
  const actor = context.req.header("x-omnyo-run-principal-id");

  const deny = () =>
    new ApiError(
      403,
      "host_execution_forbidden",
      "Invalid shared run authority",
    );

  const url = new URL(context.req.url);
  const bearer = context.req.header("authorization");
  const threadId = context.req.header("x-omnyo-caller-thread-id");

  if (
    context.req.header("upgrade") !== undefined ||
    !actor ||
    !threadId ||
    !runId ||
    !isSharedRunProviderRequest(
      context.req.method,
      url.pathname + url.search,
    ) ||
    !bearer?.startsWith("Bearer ")
  )
    throw deny();
  const key = await deps.machineAuth.verifyDaemonHostKey(bearer.slice(7));

  if (!key) throw deny();
  const thread = getThread(deps.db, threadId);

  const environment = thread?.environmentId
    ? getEnvironment(deps.db, thread.environmentId)
    : null;

  const member = getTeamMember(deps.db, actor);
  const hostId = key.metadata.hostId;

  if (
    !member ||
    !environment ||
    !isSharedRunWorkspace(environment.resource) ||
    thread?.ownerUserId !== actor ||
    environment.hostId !== hostId
  )
    throw deny();

  const verified = assertHostAllowsExecutionForUser(deps, {
    hostId,
    ownerUserId: actor,
  });

  if (!verified || sharedRunId(verified.sessionId, threadId, actor) !== runId)
    throw deny();
  assertSharedSourceUse(
    deps.db,
    sharedSourceEnvironmentId(environment, threadId, actor),
    actor,
  );

  const headers = context.req.raw.headers;

  for (const name of [...headers.keys()]) {
    if (!providerHeaders.has(name)) headers.delete(name);
  }

  return { userId: member.userId, role: member.role };
}
