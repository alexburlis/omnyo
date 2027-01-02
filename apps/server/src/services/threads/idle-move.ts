import {
  findLatestUnresolvedClientTurnRequestIdAfterSequence,
  findLastCompletedRootStoredTurn,
  getEnvironment,
  getHost,
  getLatestThreadSequence,
  getProjectExecutionDefaults,
  getLastStoredTurnRequestEvent,
  getThreadHistoryEpoch,
  listPendingInteractionsByThread,
  getNativeThreadImport,
  getProjectSourceByHost,
  getThread,
  getThreadPluginMetadata,
  getThreadStartupContext,
  hasThreadUpdateBackgroundWork,
  isThreadQueueAutoSendPaused,
  listPublicHosts,
  listQueuedThreadMessages,
  patchThreadPluginMetadata,
  noopNotifier,
  threadIdleMoves,
  updateThread,
  getPreparingEnvironment,
  type DbConnection,
  type DbTransaction,
  type EnvironmentRow,
} from "@omnyo/db";
import {
  clampPermissionModeToCeiling,
  threadScope,
  type Thread,
} from "@omnyo/domain";
import type {
  IdleMoveListing,
  IdleMoveRequest,
  IdleMoveResult,
} from "@omnyo/server-contract";
import { and, eq } from "drizzle-orm";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import { audienceForThread } from "../../ws/audience.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID as providers } from "../environments/environment-provider-ids.js";
import {
  cancelProviderEnvironmentCreation,
  markProviderEnvironmentAttached,
  prepareDetachedWorkspace,
  requestEnvironmentRemoval,
  sweepProviderEnvironment,
} from "../environments/environment-engine.js";
import {
  getExplicitClaim,
  getOpenExplicitWait,
} from "../inbox/explicit-dispatch.js";
import { getNonDestroyedHostWithStatus } from "../lib/entity-lookup.js";
import { getEnvironmentProvider } from "../plugins/plugin-extension-bridge.js";
import {
  isServerMoveFrozen,
  isServerMoveSnapshotFenced,
} from "../server-move/freeze-state.js";
import {
  isHostUpdateDraining,
  isServerUpdateDraining,
} from "../system/server-update-drain.js";
import {
  OVERFLOW_PLUGIN_ID,
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  isDefaultCheckout,
  verifyCopySource,
} from "./automatic-overflow.js";
import { assertOrdinaryThread } from "./bot-guard.js";
import {
  idleMoveFilePreview,
  prepareIdleMoveFiles,
  prepareInParallel,
} from "./idle-move-files.js";
import { sourceReady } from "./existing-overflow.js";
import { machineMoveMessage } from "./machine-moves.js";
import { stageThreadPreviews } from "./move-previews.js";
import { idleHistory } from "./idle-move-history.js";
import { idleConflict, idleMoveAttempt } from "./idle-move-state.js";
import { resolveExistingThreadPermissionMode } from "./thread-execution-plan.js";
import { buildExecutionOptionsNow } from "./thread-commands.js";
import { isThreadContinuationInFlight } from "./thread-continuation-admission.js";
import { withThreadContextClearGuard } from "./thread-context-mutation-guard.js";
import {
  resolveProviderOperationContext,
  prepareProviderEnvironment,
} from "./thread-environment-placement.js";
import {
  appendThreadEventInTransaction,
  getActiveTurnId,
  requireDispatchableProviderThreadId,
} from "./thread-events.js";
import {
  assertHostAllowsExecutionForUser,
  isSharedRunWorkspace,
} from "./thread-host-admission.js";
import {
  hasLiveThreadStartInFlight,
  hasLiveThreadStopInFlight,
} from "./thread-lifecycle.js";
import { resolvePendingThreadSessionOptions } from "./thread-session-options.js";
import { getThreadPromptBannerActivity } from "./thread-runtime-display.js";
import { readPendingReturn } from "./temporary-copy-return-state.js";
import { clearThreadPluginInstructionSnapshots } from "./thread-runtime-config.js";
import {
  hostRpcTargetProbe,
  routeWaitingStartMove,
  type MoveRoute,
  type StartMoveTargetProbe,
} from "./thread-start-move.js";

export type ReturnOrigin = {
  hostId: string;
  sourcePath: string;
  sourceId: string;
  isAgentWorkspace: boolean;
};

export interface MoveIdleThreadOptions {
  pinMachine?: boolean;
  message?: string;
  commitReturn?: (tx: DbTransaction) => void;
}

export function readTemporaryCopyReturnOrigin(
  db: DbConnection,
  thread: Pick<Thread, "projectId">,
  environment: EnvironmentRow,
): ReturnOrigin | null {
  if (
    environment.environmentProviderId !==
      TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID ||
    environment.environmentProviderPluginId !== "environment-temporary-copy"
  ) {
    return null;
  }

  const inputs = environment.environmentProviderSelection?.inputs;

  const originHostId =
    inputs &&
    typeof inputs === "object" &&
    !Array.isArray(inputs) &&
    typeof inputs.sourceHostId === "string"
      ? inputs.sourceHostId
      : null;

  const sourcePath =
    inputs &&
    typeof inputs === "object" &&
    !Array.isArray(inputs) &&
    typeof inputs.sourcePath === "string"
      ? inputs.sourcePath
      : null;

  const folderSourceId =
    inputs &&
    typeof inputs === "object" &&
    !Array.isArray(inputs) &&
    inputs.folderSourceId !== undefined
      ? inputs.folderSourceId
      : undefined;

  const originRegistered =
    originHostId !== null
      ? getProjectSourceByHost(db, thread.projectId, originHostId)
      : null;

  if (
    !originHostId ||
    !sourcePath ||
    originHostId === environment.hostId ||
    !originRegistered ||
    originRegistered.path !== sourcePath ||
    (folderSourceId !== undefined && folderSourceId !== originRegistered.id)
  ) {
    return null;
  }

  return {
    hostId: originHostId,
    sourcePath,
    sourceId: originRegistered.id,
    isAgentWorkspace: folderSourceId !== undefined,
  };
}

type Choice = Extract<IdleMoveRequest, { kind: "move" }>;

type Owner = { threadId: string; ownerUserId: string };

type Args = Choice & Owner;

const running = new WeakMap<DbConnection, Map<string, AbortController>>();

export function hasPendingIdleMoveWork(
  deps: LoggedPendingInteractionWorkSessionDeps,
  thread: Thread,
): boolean {
  const { db } = deps;
  const threadId = thread.id;

  return (
    getThreadStartupContext(db, threadId) !== null ||
    Boolean(getOpenExplicitWait(db, threadId)) ||
    Boolean(getExplicitClaim(db, threadId)) ||
    hasThreadUpdateBackgroundWork(db, threadId) ||
    isThreadQueueAutoSendPaused(db, threadId) ||
    listPendingInteractionsByThread(db, {
      threadId,
      statuses: ["pending", "resolving"],
    }).length > 0 ||
    getActiveTurnId(deps, threadId) !== null ||
    Boolean(
      findLatestUnresolvedClientTurnRequestIdAfterSequence(db, {
        threadId,
        afterSequence:
          findLastCompletedRootStoredTurn(db, { threadId })
            ?.completedSequence ?? 0,
      }),
    ) ||
    hasLiveThreadStartInFlight(threadId) ||
    hasLiveThreadStopInFlight(threadId) ||
    isThreadContinuationInFlight(threadId) ||
    getThreadPromptBannerActivity(deps, thread).activeGoalCount > 0 ||
    listQueuedThreadMessages(db, threadId, { includeClaimed: true }).length > 0
  );
}

function source(deps: LoggedPendingInteractionWorkSessionDeps, owner: Owner) {
  const thread = getThread(deps.db, owner.threadId);

  if (
    !thread ||
    thread.ownerUserId !== owner.ownerUserId ||
    thread.deletedAt !== null
  )
    throw new ApiError(404, "thread_not_found", "Chat not found.");
  assertOrdinaryThread(deps.db, thread.id);

  if (
    thread.status !== "idle" ||
    !thread.environmentId ||
    thread.archivedAt !== null ||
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
    getNativeThreadImport(deps.db, thread.id)
  )
    idleConflict("Only an idle, independent chat can move.");
  const { db } = deps;

  if (hasPendingIdleMoveWork(deps, thread))
    idleConflict(
      "Finish pending work and clear the queue before moving this chat.",
    );
  requireDispatchableProviderThreadId(deps, thread.id);
  const pin = getThreadPluginMetadata(db, thread.id, OVERFLOW_PLUGIN_ID);

  if (
    pin.corrupt ||
    (pin.metadata.machinePinned !== undefined &&
      typeof pin.metadata.machinePinned !== "boolean")
  )
    idleConflict("This chat’s machine preference cannot be verified.");
  const environment = getEnvironment(db, thread.environmentId);

  if (
    !environment ||
    !environment.path ||
    environment.status !== "ready" ||
    environment.teardownStatus !== null ||
    isSharedRunWorkspace(environment.resource) ||
    environment.projectId !== thread.projectId
  )
    idleConflict("The current workspace is unavailable.");
  const provider = environment.environmentProviderId;

  const registered = getProjectSourceByHost(
    db,
    thread.projectId,
    environment.hostId,
  );

  let returnOrigin: ReturnOrigin | null = null;

  if (provider === TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID) {
    returnOrigin = readTemporaryCopyReturnOrigin(db, thread, environment);

    if (returnOrigin === null)
      idleConflict(
        "The original checkout changed, so this temporary copy cannot return.",
      );
  } else if (
    provider !== providers.personalWorkspace &&
    (provider !== providers.projectCheckout ||
      environment.path !== registered?.path ||
      !isDefaultCheckout(
        environment.environmentProviderSelection?.inputs ?? null,
        registered.path,
      ))
  )
    idleConflict("This workspace cannot move to another machine.");
  assertHostAllowsExecutionForUser(deps, {
    hostId: environment.hostId,
    ownerUserId: owner.ownerUserId,
    ownerOnly: true,
  });
  const sequence = getLatestThreadSequence(db, { threadId: thread.id });

  return {
    thread,
    environment,
    registered,
    provider,
    returnOrigin,
    sequence,
    pin: pin.metadata.machinePinned,
  };
}

function target(
  deps: LoggedPendingInteractionWorkSessionDeps,
  current: ReturnType<typeof source>,
  hostId: string,
  includeLocalEdits: boolean,
) {
  const { thread, environment, provider, registered, returnOrigin } = current;
  const origin = environment.hostId;

  if (
    isServerMoveFrozen(deps.db) ||
    isServerMoveSnapshotFenced(deps.db) ||
    isServerUpdateDraining(deps, hostId) ||
    isHostUpdateDraining(deps, origin)
  )
    idleConflict("A machine is updating. Try the move again later.");

  if (hostId === origin) idleConflict("The chat is already on this machine.");
  assertHostAllowsExecutionForUser(deps, {
    hostId,
    ownerUserId: thread.ownerUserId,
    ownerOnly: true,
  });
  const host = getHost(deps.db, hostId);
  const session = deps.hub.getDaemonSessionIdForHost(hostId);

  if (
    !host ||
    host.type !== "persistent" ||
    host.phase !== "active" ||
    host.availability !== "available" ||
    !session ||
    getNonDestroyedHostWithStatus(deps, hostId)?.status !== "connected"
  )
    idleConflict("Choose an available, connected machine.");

  if (returnOrigin !== null) {
    if (hostId !== returnOrigin.hostId) {
      const originName =
        getHost(deps.db, returnOrigin.hostId)?.name || "its original machine";

      idleConflict(`Temporary copies can only return to ${originName}.`);
    }

    if (
      environment.isGitRepo &&
      getNonDestroyedHostWithStatus(deps, origin)?.status !== "connected"
    )
      idleConflict(
        "Reconnect this machine to verify the temporary copy before returning.",
      );

    if (includeLocalEdits)
      idleConflict(
        "Commit or discard local edits in the temporary copy before returning.",
      );
  }

  if (
    provider === providers.projectCheckout &&
    getNonDestroyedHostWithStatus(deps, origin)?.status !== "connected"
  )
    idleConflict("Reconnect the original machine to copy its checkout.");

  if (
    includeLocalEdits &&
    (provider !== providers.projectCheckout || !environment.isGitRepo)
  )
    idleConflict("Local edits are only available for Git checkouts.");

  const defaults = getProjectExecutionDefaults(deps.db, {
    projectId: thread.projectId,
  });

  const hasModel =
    thread.modelOverride != null ||
    getLastStoredTurnRequestEvent(deps.db, thread.id) !== null ||
    defaults?.providerId === thread.providerId;

  const execution = hasModel
    ? buildExecutionOptionsNow(
        deps,
        {},
        { threadId: thread.id, projectDefaults: defaults },
      )
    : {
        model: null,
        permissionMode: resolveExistingThreadPermissionMode(deps, thread.id),
      };

  if (
    clampPermissionModeToCeiling({
      ceiling: host.maxPermissionMode,
      permissionMode: execution.permissionMode,
    }) !== execution.permissionMode
  )
    idleConflict("The machine’s permission ceiling is too low.");

  const route: MoveRoute | ReturnType<typeof routeWaitingStartMove> =
    returnOrigin !== null
      ? {
          environmentProviderId: providers.projectCheckout,
          inputs: { path: returnOrigin.sourcePath },
        }
      : routeWaitingStartMove(provider, {
          inputs: null,
          originHostId: origin,
          originSourcePath: registered?.path ?? null,
          ...(provider === providers.projectCheckout
            ? {
                includeLocalEdits,
                ...(!environment.isGitRepo && registered
                  ? { folderSourceId: registered.id }
                  : {}),
              }
            : {}),
          targetHasCheckout: false,
          temporaryCopyAvailable:
            getEnvironmentProvider(TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID) !==
            undefined,
        });

  if ("kind" in route) idleConflict(route.message);
  const record = getEnvironmentProvider(route.environmentProviderId);

  if (!record) idleConflict("Required workspace provider unavailable.");
  const selections = resolvePendingThreadSessionOptions(deps.db, thread.id);

  if (execution.model === null && Object.keys(selections).length)
    idleConflict("Choose a model to verify its options before moving.");

  return {
    execution,
    route,
    record,
    selections,
    version: JSON.stringify([
      thread.providerId,
      current.pin,
      getThreadHistoryEpoch(deps.db, thread.id),
      record.pluginId,
      registered?.id,
      returnOrigin,
      environment.path,
      execution,
      selections,
      session,
      route,
    ]),
  };
}

function safeReason(error: unknown) {
  return error instanceof ApiError && error.status < 500
    ? error.message
    : "Could not prepare this machine. Check its connection and workspace.";
}

export async function listIdleMachines(
  deps: LoggedPendingInteractionWorkSessionDeps,
  owner: Owner,
): Promise<IdleMoveListing | null> {
  const candidate = getThread(deps.db, owner.threadId);

  if (
    !candidate ||
    candidate.status !== "idle" ||
    listQueuedThreadMessages(deps.db, owner.threadId, { includeClaimed: true })
      .length
  )
    return null;
  const current = source(deps, owner);
  const { environment, thread, provider, sequence } = current;
  idleHistory(deps.db, thread, sequence);
  const project = provider === providers.projectCheckout;

  const originName = current.returnOrigin
    ? getHost(deps.db, current.returnOrigin.hostId)?.name ||
      "its original machine"
    : null;

  const notice = current.returnOrigin
    ? current.returnOrigin.isAgentWorkspace
      ? `Return to the original folder on ${originName}.`
      : `Return to the original checkout on ${originName}. Commits copy back.`
    : project
      ? environment.isGitRepo
        ? "Temporary copy. Setup hooks may run."
        : "Agent workspace only. Project files stay here."
      : "Personal workspace. Only portable attachments follow.";

  const machines = await Promise.all(
    listPublicHosts(deps.db, { ownerUserId: owner.ownerUserId })
      .filter((h) => h.id !== environment.hostId)
      .map(async (h) => {
        const info = { hostId: h.id, name: h.name };

        try {
          const { route } = target(deps, current, h.id, false);

          return {
            ...info,
            eligible: true,
            environmentProviderId: route.environmentProviderId,
            reason: await idleMoveFilePreview(deps, thread, h.id),
          };
        } catch (error) {
          return {
            ...info,
            eligible: false,
            environmentProviderId: null,
            reason: safeReason(error),
          };
        }
      }),
  );

  return {
    machines,
    originHostId: environment.hostId,
    environmentId: environment.id,
    sequence,
    supportsLocalEdits: project && !!environment.isGitRepo,
    activeMoveId: idleMoveAttempt(deps.db, thread.id)?.moveId ?? null,
    notice: notice + " Pin this chat to the chosen machine. No agent starts.",
  };
}

function check(deps: LoggedPendingInteractionWorkSessionDeps, args: Args) {
  const current = source(deps, args);

  if (
    current.sequence !== args.expectedSequence ||
    current.environment.id !== args.expectedEnvironmentId ||
    current.environment.hostId !== args.expectedHostId
  )
    idleConflict("The chat changed. Refresh and choose a machine again.");
  const checked = target(deps, current, args.hostId, args.includeLocalEdits);

  return { ...current, ...checked };
}

async function prepareAndCommit(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: Args,
  signal: AbortSignal,
  probe: StartMoveTargetProbe,
  options?: MoveIdleThreadOptions,
) {
  const initial = check(deps, args);

  const { thread, route, execution, selections, record, sequence, version } =
    initial;

  const checkCheckout = async () => {
    if (
      !(await sourceReady(deps, {
        environment: initial.environment,
        provider:
          initial.provider === TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID
            ? providers.projectCheckout
            : initial.provider,
        route: { includeLocalEdits: args.includeLocalEdits },
      }))
    )
      idleConflict(
        initial.returnOrigin !== null
          ? "Commit or discard local edits in the temporary copy before returning."
          : "Check the original workspace for local edits or choose Include local edits.",
      );
  };

  const { threadId, hostId, ownerUserId, moveId } = args;

  const verify = () => {
    signal.throwIfAborted();

    if (
      idleMoveAttempt(deps.db, threadId)?.moveId !== moveId ||
      check(deps, args).version !== version
    )
      idleConflict("The chat or its destination changed while moving.");

    if (route.environmentProviderId === TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID)
      verifyCopySource(deps, {
        projectId: thread.projectId,
        ownerUserId,
        hostId,
        inputs: route.inputs,
        idleOrigin: args.expectedHostId,
      });
  };

  const provider = { hostId, providerId: thread.providerId, ownerUserId };
  idleHistory(deps.db, thread, sequence);

  const checkProvider = async () => {
    if (!(await probe.agentReady(provider)))
      idleConflict("The agent is unavailable on the destination.");

    if (
      execution.model !== null &&
      !(await probe.modelOffered({
        ...provider,
        model: execution.model,
        selections,
      }))
    )
      idleConflict(
        "The model or its options are unavailable on the destination.",
      );
  };

  await checkProvider();
  verify();
  await checkCheckout();
  verify();

  const operation = await resolveProviderOperationContext(
    deps,
    { ...thread, environmentId: null },
    {
      type: "provider",
      environmentProviderId: route.environmentProviderId,
      inputs: route.inputs,
      machine: { type: "existing", hostId },
      selectionResolved: false,
    },
    record,
    null,
  );

  if (!operation || operation.host.id !== hostId)
    idleConflict("Unable to prepare the selected workspace.");
  verify();

  const previous = getPreparingEnvironment(deps.db, threadId);

  if (previous && previous.teardownStatus !== "removed")
    idleConflict("The previous workspace is still being cleaned up.");

  const decision = prepareProviderEnvironment(deps, record, operation, {
    advance: false,
  });

  if (decision.action === "reject") idleConflict(decision.message);
  const reserved = getPreparingEnvironment(deps.db, threadId);

  if (!reserved || reserved.status !== "creating" || reserved.hostId !== hostId)
    idleConflict("Unable to reserve the workspace.");

  // INVARIANT: Only an admitted move overlaps staging with creation. Setup hooks wait for verified files.
  const [[files, checkPreviews], ready] = await prepareInParallel(
    signal,
    (staging) =>
      prepareInParallel(
        staging,
        (signal) =>
          prepareIdleMoveFiles(deps, { thread, hostId, moveId, signal }),
        (signal) =>
          stageThreadPreviews(deps, {
            thread,
            ownerUserId,
            origin: args.expectedHostId,
            target: hostId,
            sequence,
            signal,
          }),
      ),
    (creation, staged) =>
      prepareDetachedWorkspace(
        deps,
        record,
        reserved,
        operation,
        creation,
        verify,
        staged,
      ),
  );

  verify();
  await checkCheckout();
  await checkProvider();
  verify();
  deps.db.transaction(
    (tx) => {
      verify();
      files(tx);
      checkPreviews?.();
      const environment = getEnvironment(tx, ready.id);

      if (
        !environment ||
        environment.teardownStatus !== null ||
        environment.ownerThreadId !== threadId ||
        environment.status !== "ready" ||
        !environment.path ||
        environment.hostId !== hostId ||
        environment.projectId !== thread.projectId
      )
        idleConflict("The destination is no longer ready.");
      markProviderEnvironmentAttached(tx, threadId, ready.id);
      updateThread(tx, noopNotifier, threadId, { environmentId: ready.id });

      if (
        options?.pinMachine !== false &&
        !patchThreadPluginMetadata(tx, {
          threadId,
          pluginId: OVERFLOW_PLUGIN_ID,
          set: { machinePinned: true },
          remove: [],
        }).ok
      )
        idleConflict("Unable to pin this chat. Check its machine preferences.");

      options?.commitReturn?.(tx);

      const boundary = appendThreadEventInTransaction(tx, {
        type: "system/operation",
        threadId,
        environmentId: ready.id,
        scope: threadScope(),
        data: {
          operation: "idle_machine_move",
          operationId: moveId,
          status: "completed",
          message:
            options?.message ??
            machineMoveMessage(deps.db, args.expectedHostId, hostId),
        },
      });

      const changed = tx
        .update(threadIdleMoves)
        .set({ status: "moved", sequence: boundary })
        .where(
          and(
            eq(threadIdleMoves.moveId, moveId),
            eq(threadIdleMoves.status, "preparing"),
          ),
        )
        .run();

      if (changed.changes !== 1)
        idleConflict("This move is no longer current.");
    },
    { behavior: "immediate" },
  );
  clearThreadPluginInstructionSnapshots(threadId);
  deps.hub.notifyThread(
    threadId,
    options?.commitReturn
      ? ["events-appended", "environment-changed", "queue-changed"]
      : ["events-appended", "environment-changed"],
    audienceForThread(deps.db, threadId),
  );

  if (initial.returnOrigin !== null) {
    requestEnvironmentRemoval(deps, initial.environment.id);
    await sweepProviderEnvironment(deps, initial.environment.id).catch(
      (error) =>
        deps.logger.warn(
          {
            threadId,
            environmentId: initial.environment.id,
            error: error instanceof Error ? error.message : String(error),
          },
          "Temporary copy cleanup after return will retry",
        ),
    );
  }
}

function outcome(row: typeof threadIdleMoves.$inferSelect): IdleMoveResult {
  return { moveId: row.moveId, kind: row.status, message: row.detail };
}

export function recoverIdleMoves(
  deps: LoggedPendingInteractionWorkSessionDeps,
) {
  const active = running.get(deps.db);

  for (const row of deps.db
    .select()
    .from(threadIdleMoves)
    .where(eq(threadIdleMoves.status, "preparing"))
    .all()) {
    if (active?.has(row.moveId)) continue;
    deps.db
      .update(threadIdleMoves)
      .set({
        status: "failed",
        detail:
          "The coordinator restarted before the move completed. Check the workspace before retrying.",
      })
      .where(
        and(
          eq(threadIdleMoves.moveId, row.moveId),
          eq(threadIdleMoves.status, "preparing"),
        ),
      )
      .run();
    void cancelProviderEnvironmentCreation(deps, row.threadId).catch(() =>
      deps.logger.warn(
        { threadId: row.threadId },
        "Interrupted move cleanup pending",
      ),
    );
  }
}

export async function moveIdleThread(
  deps: LoggedPendingInteractionWorkSessionDeps,
  args: Owner & IdleMoveRequest,
  probe: StartMoveTargetProbe = hostRpcTargetProbe(deps),
  options?: MoveIdleThreadOptions,
): Promise<IdleMoveResult> {
  const { db } = deps;
  const { threadId, moveId } = args;
  const thread = getThread(db, threadId);

  if (
    !thread ||
    thread.ownerUserId !== args.ownerUserId ||
    thread.deletedAt !== null
  )
    throw new ApiError(404, "thread_not_found", "Chat not found.");
  const active = running.get(db) ?? new Map<string, AbortController>();
  running.set(db, active);

  const saved = db
    .select()
    .from(threadIdleMoves)
    .where(eq(threadIdleMoves.moveId, moveId))
    .get();

  if (saved && saved.threadId !== threadId)
    idleConflict("Move ID already in use.");

  if (args.kind !== "move") {
    if (!saved) idleConflict("No matching move. Refresh the chat.");

    if (args.kind === "cancel" && saved.status === "preparing")
      active.get(moveId)?.abort();

    return outcome(saved);
  }

  const request = JSON.stringify([
    args.expectedEnvironmentId,
    args.expectedHostId,
    args.expectedSequence,
    args.hostId,
    args.includeLocalEdits,
  ]);

  if (saved) {
    if (saved.request !== request)
      idleConflict("This move ID belongs to a different request.");

    return outcome(saved);
  }

  const controller = new AbortController();

  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(30 * 60_000),
  ]);

  return withThreadContextClearGuard(threadId, async () => {
    db.transaction(
      (tx) => {
        check(deps, args);

        if (!options?.commitReturn && readPendingReturn(tx, threadId))
          idleConflict(
            "A return to the original machine is already scheduled.",
          );

        if (idleMoveAttempt(tx, threadId))
          idleConflict("A move is already being prepared.");

        const pending = getPreparingEnvironment(tx, threadId);

        if (pending && pending.teardownStatus !== "removed")
          idleConflict("Workspace setup is already in progress.");
        tx.insert(threadIdleMoves)
          .values({
            threadId,
            moveId,
            targetHostId: args.hostId,
            status: "preparing",
            request,
            createdAt: Date.now(),
          })
          .run();
      },
      { behavior: "immediate" },
    );
    active.set(moveId, controller);

    try {
      await prepareAndCommit(deps, args, signal, probe, options);
    } catch (error) {
      const cancelled = controller.signal.aborted;

      const detail = cancelled
        ? "Move cancelled."
        : signal.aborted
          ? "Move expired. Check your workspace before retrying."
          : safeReason(error);

      const changed = db
        .update(threadIdleMoves)
        .set({ status: cancelled ? "cancelled" : "failed", detail })
        .where(
          and(
            eq(threadIdleMoves.moveId, moveId),
            eq(threadIdleMoves.status, "preparing"),
          ),
        )
        .run();

      if (changed.changes === 1) {
        await cancelProviderEnvironmentCreation(deps, threadId).catch(() =>
          deps.logger.warn({ threadId }, "Move cleanup pending"),
        );
      }
    } finally {
      active.delete(moveId);
    }

    const result = db
      .select()
      .from(threadIdleMoves)
      .where(eq(threadIdleMoves.moveId, moveId))
      .get();

    if (!result) idleConflict("This chat is no longer available.");

    return outcome(result);
  });
}
