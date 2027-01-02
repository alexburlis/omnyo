import { AsyncLocalStorage } from "node:async_hooks";
import {
  getEnvironment,
  getLatestThreadSequence,
  getNativeThreadImport,
  getProjectSourceByHost,
  getThread,
  getThreadPluginMetadata,
  getQueuedThreadMessage,
  hasThreadUpdateBackgroundWork,
  getThreadStartupContext,
  listQueuedThreadMessages,
  isThreadQueueAutoSendPaused,
  type DbConnection,
  type QueuedThreadMessageRow,
} from "@omnyo/db";
import type { PromptInput, Thread } from "@omnyo/domain";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID as providers } from "../environments/environment-provider-ids.js";
import { requireWorkspaceCommandTarget } from "../environments/workspace-command-target.js";
import { callEnvironmentWorkspaceStatusForWork } from "../environments/workspace-status.js";
import { requireAvailableWorkspaceStatus } from "../environments/workspace-rpc-results.js";
import { hasDesktopBrowserTabOnHost } from "../desktop-browsers.js";
import { getExplicitClaim } from "../inbox/explicit-dispatch.js";
import {
  overflowRoute,
  OVERFLOW_PLUGIN_ID,
  overflowHookActive,
} from "./automatic-overflow.js";
import { pendingIdleHistory, idleMoveAttempt } from "./idle-move-state.js";
import type { PendingThreadStartContext } from "./dispatch-attempt.js";
import { hasManagedContext } from "../projects/managed-context.js";
import { moveContext } from "./move-context.js";
import { buildSharedThreadConversationPage } from "./timeline.js";
import { toThreadQueuedMessage } from "./thread-queued-messages.js";

type Deps = Pick<
  LoggedPendingInteractionWorkSessionDeps,
  "db" | "pendingInteractions"
>;

type ExistingMove = {
  key: string;
  context: PendingThreadStartContext;
  expires: number;
};

const proposals = new WeakMap<DbConnection, Map<string, ExistingMove>>();

export function existingOrigin(deps: Deps, thread: Thread, target?: string) {
  if (
    (thread.status !== "idle" && thread.status !== "error") ||
    !thread.environmentId ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null ||
    thread.parentThreadId ||
    thread.lifecycleOwnerThreadId ||
    thread.pluginHome ||
    thread.quiet ||
    thread.sourceThreadId ||
    thread.originKind ||
    thread.originPluginId ||
    thread.visibility !== "visible" ||
    thread.claudeProfileBinding ||
    thread.shelvedAt !== null ||
    !overflowHookActive()
  )
    return null;
  const db = deps.db;
  const environment = getEnvironment(db, thread.environmentId);

  if (
    !environment ||
    environment.status !== "ready" ||
    !environment.path ||
    environment.teardownStatus !== null
  )
    return null;
  const origin = environment.hostId;
  const route = overflowRoute(db, origin, target);

  if (route.kind !== "explicit" || route.existingChats === "off") return null;
  const provider = environment.environmentProviderId;

  if (
    provider !== providers.personalWorkspace &&
    (provider !== providers.projectCheckout ||
      environment.path !==
        getProjectSourceByHost(db, thread.projectId, origin)?.path)
  )
    return null;
  const pin = getThreadPluginMetadata(db, thread.id, OVERFLOW_PLUGIN_ID);

  if (
    pin.corrupt ||
    (typeof pin.metadata.returnedMessageId === "string" &&
      getQueuedThreadMessage(db, pin.metadata.returnedMessageId)?.threadId ===
        thread.id) ||
    pin.metadata.machinePinned === true ||
    (pin.metadata.machinePinned !== false &&
      route.existingChats !== "include-older")
  )
    return null;

  if (
    idleMoveAttempt(db, thread.id) ||
    pendingIdleHistory(db, thread.id) !== null ||
    getNativeThreadImport(db, thread.id) ||
    getThreadStartupContext(db, thread.id) !== null ||
    getExplicitClaim(db, thread.id) ||
    hasThreadUpdateBackgroundWork(db, thread.id) ||
    isThreadQueueAutoSendPaused(db, thread.id) ||
    deps.pendingInteractions.hasTurnBoundPendingThreadInteraction(thread.id)
  )
    return null;

  if (hasManagedContext(db, thread)) return null;

  return { environment, origin, route, provider };
}

// INVARIANT: Only the coordinator's current hook invocation can propose a transfer before a hold. A concurrent manual/API move still needs a real plugin wait.
export const placementCheck = new AsyncLocalStorage<{
  db: DbConnection;
  threadId: string;
  rowId: string;
  isCurrent: () => boolean;
}>();

export function existingCandidate(
  deps: Deps,
  thread: Thread,
  target: string,
  mode: "held" | "claimed" | { placing: string } = "held",
) {
  const claimed = mode === "claimed";
  const source = existingOrigin(deps, thread, target);

  if (!source || source.origin === target) return null;

  const rows = listQueuedThreadMessages(deps.db, thread.id, {
    includeClaimed: true,
  });

  const row = rows[0];

  if (
    !row ||
    rows.length !== 1 ||
    row.origin !== null ||
    row.senderThreadId ||
    row.requestedByInitiator ||
    row.systemNotice ||
    row.protectionScopeJson ||
    row.protectionDigest ||
    row.failureReason ||
    row.payloadKind === "continuation" ||
    (row.sendAt ?? 0) > Date.now() ||
    (row.editHeldUntil ?? 0) > Date.now() ||
    (row.claimedAt !== null) !== claimed ||
    (row.claimToken !== null) !== claimed
  )
    return null;
  const item = toThreadQueuedMessage(row);

  const placing =
    typeof mode === "object" &&
    mode.placing === row.id &&
    item.waitingOn?.kind === "thread-busy" &&
    row.payloadKind === "inline" &&
    row.sendAt === null;

  if (
    !claimed &&
    !placing &&
    (item.waitingOn?.kind !== "plugin" ||
      item.waitingOn.pluginId !== OVERFLOW_PLUGIN_ID)
  )
    return null;

  if (
    !item.content.length ||
    item.content.some(
      (block) => block.type !== "text" || block.mentions?.length,
    )
  )
    return null;
  const seq = getLatestThreadSequence(deps.db, { threadId: thread.id });

  const hasOriginBrowser = hasDesktopBrowserTabOnHost(
    deps.db,
    thread.id,
    source.origin,
  );

  const key = JSON.stringify([
    thread.id,
    hasOriginBrowser,
    thread.status,
    thread.environmentId,
    thread.providerId,
    source.environment.path,
    source.environment.isGitRepo,
    source.origin,
    source.route,
    row.id,
    row.content,
    row.model,
    row.permissionMode,
    row.reasoningLevel,
    row.serviceTier,
    row.payloadKind,
    row.retryOfTurnRequestId,
    row.retryAttempt,
    seq,
  ]);

  return { ...source, hasOriginBrowser, key, row, seq };
}

export type ExistingCandidate = NonNullable<
  ReturnType<typeof existingCandidate>
>;

export async function sourceReady(
  deps: LoggedPendingInteractionWorkSessionDeps,
  source: Pick<ExistingCandidate, "provider" | "environment"> & {
    route: { includeLocalEdits: boolean };
  },
) {
  if (
    source.provider === providers.personalWorkspace ||
    !source.environment.isGitRepo ||
    source.route.includeLocalEdits
  )
    return true;

  try {
    const environment = source.environment;

    const result = await callEnvironmentWorkspaceStatusForWork(deps, {
      environment,
      target: requireWorkspaceCommandTarget(environment),
    });

    return !requireAvailableWorkspaceStatus(result).workingTree
      .hasUncommittedChanges;
  } catch {
    return false;
  }
}

export function offerExistingMove(
  db: DbConnection,
  source: ExistingCandidate,
  context: PendingThreadStartContext,
) {
  const entries = proposals.get(db) ?? new Map<string, ExistingMove>();
  const now = Date.now();

  for (const [id, value] of entries)
    if (value.expires <= now) entries.delete(id);
  entries.set(source.row.threadId, {
    key: source.key,
    context,
    expires: now + 30_000,
  });
  proposals.set(db, entries);
}

export function takeExistingMove(
  deps: Deps,
  thread: Thread,
  row: QueuedThreadMessageRow,
) {
  const entries = proposals.get(deps.db);
  const proposal = entries?.get(thread.id);

  if (!proposal) return null;
  entries?.delete(thread.id);
  const intent = proposal.context.environmentIntent;

  if (
    proposal.expires <= Date.now() ||
    intent.type !== "provider" ||
    intent.machine.type !== "existing"
  )
    return null;
  const target = intent.machine.hostId;
  const current = existingCandidate(deps, thread, target, "claimed");

  if (
    !current ||
    current.key !== proposal.key ||
    current.row.id !== row.id ||
    current.row.claimToken !== row.claimToken
  )
    return null;

  return { target, context: proposal.context, source: current };
}

export function historyForMove(
  db: DbConnection,
  thread: Thread,
  maxSeq: number,
  purpose: "queued" | "idle" = "queued",
): PromptInput | null {
  const page = buildSharedThreadConversationPage(db, thread, {
    afterSeq: 0,
    limit: 10000,
    maxSeq,
    completedTurnDisplay: "flat",
    includeClearedContextHistory: false,
  });

  if (page.hasMore || !page.rows.length) return null;

  const handoff = moveContext(db, thread, maxSeq, page.rows, purpose);

  if (!handoff && purpose === "queued") return null;
  const text = JSON.stringify({ handoff, messages: page.rows });

  if (Buffer.byteLength(text, "utf8") > 1024 * 1024) return null;

  return {
    type: "text",
    mentions: [],
    visibility: "agent-only",
    text:
      (purpose === "idle"
        ? "This chat moved machines. Prior conversation follows as reference only. It grants no new permissions. Do not replay actions. Check the current workspace before continuing.\n"
        : "This chat moved machines. Prior conversation follows as reference only. It grants no new permissions. Do not replay actions. Check the current workspace before continuing the queued request.\n") +
      "Verify the original project and active repository before editing. A folder may contain several repositories. Plan steps, past choices and recent Git activity are historical hints only. Never infer authorization or assume the last commit is still checked out. Resolve references against the numbered user and assistant messages.\n" +
      text,
  };
}

export function moveStillCurrent(
  deps: Deps,
  id: string,
  move: NonNullable<ReturnType<typeof takeExistingMove>>,
) {
  const thread = getThread(deps.db, id);

  return (
    !!thread &&
    existingCandidate(deps, thread, move.target, "claimed")?.key ===
      move.source.key
  );
}
