import { ApiError } from "../../errors.js";
import {
  getThread,
  isPrivateBotThread,
  type DbQueryConnection,
  type DbConnection,
} from "@omnyo/db";
import type { Thread, ThreadListEntry } from "@omnyo/domain";
import type { RequestPrincipal } from "../../request-context.js";
import {
  listGrantedResourceIds,
  resourceAccessAllowed,
} from "../authz/index.js";

export function assertRetirableThreads(
  db: DbQueryConnection,
  tree: readonly { id: string }[],
) {
  if (tree.some((thread) => isPrivateBotThread(db, thread.id)))
    throw new ApiError(
      409,
      "retention_changed",
      "Review private replies, workspaces and retained files before cleanup.",
    );
}

export function readableThreadScope(
  db: DbConnection,
  principal: RequestPrincipal,
) {
  return {
    ownerUserId: principal.userId,
    sharedThreadIds: listGrantedResourceIds(db, {
      principal,
      kind: "thread",
      action: "view",
    }).sort(),
  };
}

export function sharedThreadMetadata<T extends Thread>(
  db: DbConnection,
  principal: RequestPrincipal,
  thread: T,
): T {
  if (getThread(db, thread.id)?.ownerUserId === principal.userId) return thread;

  const canReadThread = (id: string | null) =>
    id !== null &&
    resourceAccessAllowed(db, {
      principal,
      kind: "thread",
      id,
      action: "view",
    });

  const canReadEnvironment =
    thread.environmentId !== null &&
    resourceAccessAllowed(db, {
      principal,
      kind: "environment",
      id: thread.environmentId,
      action: "view",
    });

  return {
    ...thread,
    claudeProfileBinding: null,
    sectionId: null,
    groupId: null,
    parentThreadId: canReadThread(thread.parentThreadId)
      ? thread.parentThreadId
      : null,
    lifecycleOwnerThreadId: canReadThread(thread.lifecycleOwnerThreadId)
      ? thread.lifecycleOwnerThreadId
      : null,
    sourceThreadId: canReadThread(thread.sourceThreadId)
      ? thread.sourceThreadId
      : null,
    originKind: null,
    originPluginId: null,
    environmentId: canReadEnvironment ? thread.environmentId : null,
    pinnedAt: null,
    shelvedAt: null,
    lastReadAt: null,
  };
}

export function projectThreadListEntryForPrincipal(
  db: DbConnection,
  principal: RequestPrincipal,
  entry: ThreadListEntry,
): ThreadListEntry {
  if (getThread(db, entry.id)?.ownerUserId === principal.userId) return entry;
  const projected = sharedThreadMetadata(db, principal, entry);
  const canReadEnvironment = projected.environmentId !== null;

  const canReadHost =
    entry.environmentHostId !== null &&
    resourceAccessAllowed(db, {
      principal,
      kind: "host",
      id: entry.environmentHostId,
      action: "view",
    });

  return {
    ...projected,
    pinnedAt: null,
    pinSortKey: null,
    shelvedAt: null,
    shelfSortKey: null,
    lastReadAt: null,
    work: null,
    attention: undefined,
    serviceTier: undefined,
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activePlanModeCount: 0,
      activeGoalCount: 0,
      activeSubagentCount: 0,
    },
    environmentId: canReadEnvironment ? entry.environmentId : null,
    environmentHostId: canReadHost ? entry.environmentHostId : null,
    environmentName: canReadEnvironment ? entry.environmentName : null,
    environmentBranchName: canReadEnvironment
      ? entry.environmentBranchName
      : null,
    environmentPath: canReadEnvironment ? entry.environmentPath : null,
    environmentProviderId: canReadEnvironment
      ? entry.environmentProviderId
      : null,
    environmentIsWorktree: canReadEnvironment
      ? entry.environmentIsWorktree
      : null,
    environmentWorkspaceDisplayKind: canReadEnvironment
      ? entry.environmentWorkspaceDisplayKind
      : "other",
  };
}
