import {
  isPreparationRetired,
  getEnvironment,
  getHost,
  getQueuedThreadMessage,
  getThreadPluginMetadata,
  type DbQueryConnection,
} from "@omnyo/db";
import { parseStoredQueuedThreadMessageWaitingOn } from "./thread-queued-messages.js";
import {
  environmentAttemptSchema,
  sameEnvironmentAttempt,
  type EnvironmentAttempt,
} from "../environments/environment-attempt.js";
import { getEnvironmentProvider } from "../plugins/plugin-extension-bridge.js";
import { ENVIRONMENT_HOOK_TIMEOUT_MS } from "../environments/environment-hooks.js";
import { OVERFLOW_PLUGIN_ID } from "./automatic-overflow.js";

type ReturnNotice = {
  kind: "waiting" | "blocked";
  title: string;
  detail: string;
  retryAt?: number;
};

export type ReturnedStart = {
  messageId: string;
  workspace: EnvironmentAttempt | null;
  cleanup: ReturnNotice | null;
};

export function getReturnedStart(
  db: DbQueryConnection,
  threadId: string,
): ReturnedStart | null {
  const { metadata } = getThreadPluginMetadata(
    db,
    threadId,
    OVERFLOW_PLUGIN_ID,
  );

  const messageId = metadata.returnedMessageId;

  if (typeof messageId !== "string") return null;
  const message = getQueuedThreadMessage(db, messageId);

  if (
    message?.threadId !== threadId ||
    parseStoredQueuedThreadMessageWaitingOn(message)?.kind === "superseded"
  )
    return null;

  return returnedStart(db, threadId, messageId, metadata.returnedWorkspace);
}

export function returnedStart(
  db: DbQueryConnection,
  threadId: string,
  messageId: string,
  value: unknown,
): ReturnedStart {
  if (value == null) return { messageId, workspace: null, cleanup: null };
  const ref = environmentAttemptSchema.safeParse(value);

  return {
    messageId,
    workspace: ref.success ? ref.data : null,
    cleanup: ref.success
      ? cleanupNotice(db, threadId, ref.data)
      : blocked(
          "Omnyo could not verify the previous workspace. Your message is saved.",
        ),
  };
}

export function acceptsReturnedStart(
  start: ReturnedStart | null,
  messageId?: string,
): boolean {
  return (
    start === null || (start.cleanup === null && start.messageId === messageId)
  );
}

function blocked(detail: string): ReturnNotice {
  return { kind: "blocked", title: "Cleanup needs attention", detail };
}

function cleanupNotice(
  db: DbQueryConnection,
  threadId: string,
  ref: EnvironmentAttempt,
): ReturnNotice | null {
  const {
    id,
    environmentProviderId: provider,
    environmentProviderPluginId: plugin,
  } = ref;

  const row = getEnvironment(db, id);

  if (
    !row ||
    !sameEnvironmentAttempt(row, ref) ||
    (row.ownerThreadId !== null && row.ownerThreadId !== threadId)
  )
    return blocked(
      "The previous workspace changed. Verify its owner before resuming.",
    );

  if (isPreparationRetired(row)) return null;
  const host = row.hostId && getHost(db, row.hostId);

  if (!host || host.destroyedAt !== null)
    return blocked(
      "The previous machine is unavailable. Verify its workspace before resuming.",
    );
  const machine = host.name;

  if (row.teardownStatus === "removed") {
    return blocked(
      `Omnyo cannot confirm that cleanup on ${machine} finished. Check the workspace before resuming.`,
    );
  }

  if (
    row.ownerThreadId === null &&
    row.status === "ready" &&
    row.teardownStatus === null &&
    row.path !== null
  )
    return null;

  if (getEnvironmentProvider(provider)?.pluginId !== plugin)
    return blocked(
      `The workspace provider for ${machine} is unavailable or has changed. Restore the original provider to continue.`,
    );

  if (row.teardownStatus === "failed" && row.retireAt === null)
    return blocked(
      `Automatic cleanup stopped on ${machine} after ${row.teardownAttempt} ${row.teardownAttempt === 1 ? "attempt" : "attempts"}. Your message is saved. Check workspace ${row.id} and confirm cleanup has stopped before retrying.`,
    );

  const now = Date.now();

  if (
    row.teardownStatus === "failed" &&
    row.retireAt !== null &&
    row.retireAt > now
  )
    return {
      kind: "waiting",
      title: `Cleanup on ${machine} failed`,
      retryAt: row.retireAt,
      detail: "Your message is saved. Omnyo will retry cleanup automatically.",
    };

  if (
    now - Math.max(row.updatedAt, row.retireAt ?? 0) >=
    ENVIRONMENT_HOOK_TIMEOUT_MS
  )
    return blocked(
      `Omnyo cannot confirm progress on ${machine}. Check the workspace before retrying. Your message is saved.`,
    );

  return {
    kind: "waiting",
    title:
      row.teardownStatus === "running" && row.teardownAttempt > 0
        ? `Cleaning up on ${machine}`
        : `Waiting for cleanup on ${machine}`,
    detail:
      "Your message is saved. It will return to the original machine’s queue when the workspace is safe to use.",
  };
}
