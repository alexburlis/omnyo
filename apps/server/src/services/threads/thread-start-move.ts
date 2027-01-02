import {
  findProjectEnvironmentByHostPath,
  getProjectSourceByHost,
  getQueuedThreadStartMessage,
  getThread,
  getThreadStartupContext,
  listPublicHosts,
  listQueuedThreadMessages,
  queuedThreadMessages,
  threads,
  type QueuedThreadMessageRow,
} from "@omnyo/db";
import {
  QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX,
  clampPermissionModeToCeiling,
  modelSessionOptionConflict,
  type ClaudeProfileBinding,
  type SessionOptionSelections,
  type JsonValue,
  type PermissionMode,
  type Thread,
} from "@omnyo/domain";
import type {
  ThreadStartMachineResponse,
  ThreadStartMachinesResponse,
  ThreadStartMoveInitiator,
  ThreadStartMoveRefusalCode,
} from "@omnyo/server-contract";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import {
  existingCandidate,
  existingOrigin,
  offerExistingMove,
  placementCheck,
  sourceReady,
  historyForMove,
  type ExistingCandidate,
} from "./existing-overflow.js";
import { patchThreadPluginMetadata } from "@omnyo/db";
import { ApiError } from "../../errors.js";
import { audienceForThread } from "../../ws/audience.js";
import type { AppDeps } from "../../types.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";
import { getEnvironmentProvider } from "../plugins/plugin-extension-bridge.js";
import { callHostRetryableOnlineRpcForWork } from "../hosts/online-rpc.js";
import {
  checkMachineReadinessForPreflight,
  getMachineReadinessService,
} from "../system/machine-readiness.js";
import { requestAutomaticProviderCliInstall } from "../system/provider-cli-startup.js";
import { resolveSystemProviderModels } from "../system/execution-options.js";
import {
  pendingThreadStartContextSchema,
  type PendingThreadStartContext,
} from "./dispatch-attempt.js";
import { machineMoveMessage } from "./machine-moves.js";
import { withEvaluationLock } from "./dispatch-hooks.js";
import { requestQueuedMessageDispatch } from "./queued-message-dispatch.js";
import { validateProviderSelection } from "./thread-environment-placement.js";
import type { ThreadProvisionEnvironmentIntent } from "./thread-startup-store.js";

import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";
import { resolvePendingThreadSessionOptions } from "./thread-session-options.js";
import { resolveNewThreadClaudeProfile } from "../providers/claude-profiles.js";
import {
  isAdoptFormWorktreeInputs,
  isDefaultCheckout,
  referencesMachineFile,
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  OVERFLOW_PLUGIN_ID,
  overflowRoute,
  overflowHookActive,
  availableStartHost,
  overflowHealth,
} from "./automatic-overflow.js";

export { TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID };

export type WaitingStartMoveRefusal = Extract<
  ThreadStartMachineResponse,
  { kind: "refused" }
>;

export interface MoveWaitingThreadStartArgs {
  threadId: string;
  hostId: string;
  expectedHostId: string;
  initiator: ThreadStartMoveInitiator;
  note?: string;
}

type ProviderIntent = Extract<
  ThreadProvisionEnvironmentIntent,
  { type: "provider" }
>;

export interface MoveRouteContext {
  inputs: JsonValue | null;
  originHostId: string;
  originSourcePath: string | null;
  targetHasCheckout: boolean;
  temporaryCopyAvailable: boolean;
  includeLocalEdits?: boolean;
  folderSourceId?: string;
  localSource?: { id: string; path: string };
  workerSourceId?: string;
}

export interface MoveRoute {
  environmentProviderId: string;
  inputs: JsonValue | null;
}

type MoveRule = (
  context: MoveRouteContext,
) => MoveRoute | WaitingStartMoveRefusal;

interface PreparedMove {
  existing?: ExistingCandidate;
  kind: "prepared";
  thread: Thread;
  startRow: QueuedThreadMessageRow;
  previousStartupContext: string;
  context: PendingThreadStartContext;
  intent: ProviderIntent;
  targetIntent: ProviderIntent;
  binding: ClaudeProfileBinding | null;
  selections: SessionOptionSelections;
}

function refuse(
  code: ThreadStartMoveRefusalCode,
  message: string,
): WaitingStartMoveRefusal {
  return { kind: "refused", code, message };
}

function temporaryCopy(
  context: MoveRouteContext,
  worktree: JsonValue | null,
): MoveRoute | WaitingStartMoveRefusal {
  if (!context.temporaryCopyAvailable || context.originSourcePath === null) {
    return refuse(
      "no_checkout",
      "Omnyo cannot prepare a temporary copy from the original checkout.",
    );
  }

  return {
    environmentProviderId: TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
    inputs: {
      sourceHostId: context.originHostId,
      sourcePath: context.originSourcePath,
      ...(context.localSource ? { localSource: context.localSource } : {}),
      ...(context.workerSourceId
        ? { workerSourceId: context.workerSourceId }
        : {}),
      ...(context.folderSourceId
        ? { folderSourceId: context.folderSourceId }
        : {}),
      worktree,
      ...(context.includeLocalEdits === undefined
        ? {}
        : { includeLocalEdits: context.includeLocalEdits }),
    },
  };
}

const moveRules: ReadonlyMap<string, MoveRule> = new Map<string, MoveRule>([
  [
    DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
    ({ inputs }) => ({
      environmentProviderId: DEFAULT_ENVIRONMENT_PROVIDER_ID.personalWorkspace,
      inputs,
    }),
  ],
  [
    DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout,
    (context) =>
      context.includeLocalEdits !== undefined &&
      isDefaultCheckout(context.inputs, context.originSourcePath)
        ? temporaryCopy(context, { branch: { kind: "named", name: "HEAD" } })
        : refuse(
            "not_movable",
            "This chat works in its machine's own checkout.",
          ),
  ],
  [
    DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
    (context) => {
      if (isAdoptFormWorktreeInputs(context.inputs)) {
        return refuse(
          "not_movable",
          "This chat adopts an existing folder on its machine.",
        );
      }

      if (
        context.targetHasCheckout &&
        context.includeLocalEdits === undefined
      ) {
        return {
          environmentProviderId: DEFAULT_ENVIRONMENT_PROVIDER_ID.gitWorktree,
          inputs: context.inputs,
        };
      }

      return temporaryCopy(context, context.inputs);
    },
  ],
]);

export function routeWaitingStartMove(
  originProviderId: string,
  context: MoveRouteContext,
): MoveRoute | WaitingStartMoveRefusal {
  const rule = moveRules.get(originProviderId);

  return rule === undefined
    ? refuse("not_movable", "This chat works in its machine's own checkout.")
    : rule(context);
}

function storedPromptItems(content: string): unknown[] {
  const parsed: unknown = JSON.parse(content);

  if (Array.isArray(parsed)) return parsed.flat();

  return [];
}

function permitsMode(ceiling: PermissionMode, mode: PermissionMode): boolean {
  return (
    clampPermissionModeToCeiling({ ceiling, permissionMode: mode }) === mode
  );
}

function readPendingContext(
  deps: Pick<AppDeps, "db">,
  threadId: string,
): { raw: string; context: PendingThreadStartContext } | null {
  const raw = getThreadStartupContext(deps.db, threadId);

  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);

  if (
    typeof value !== "object" ||
    value === null ||
    (value as { kind?: unknown }).kind !== "pending"
  ) {
    return null;
  }

  return { raw, context: pendingThreadStartContextSchema.parse(value) };
}

function isAutomaticMove(initiator: ThreadStartMoveInitiator) {
  return (
    initiator.kind === "plugin" && initiator.pluginId === OVERFLOW_PLUGIN_ID
  );
}

function canRequestFollowUp(initiator: ThreadStartMoveInitiator) {
  return (
    initiator.kind === "person" || initiator.pluginId === OVERFLOW_PLUGIN_ID
  );
}

function checkMovableThread(
  deps: AppDeps,
  args: MoveWaitingThreadStartArgs,
):
  | WaitingStartMoveRefusal
  | Omit<PreparedMove, "targetIntent" | "binding" | "selections"> {
  const thread = getThread(deps.db, args.threadId);

  if (thread === null) {
    return refuse("thread_not_found", "This chat no longer exists.");
  }

  const check = isAutomaticMove(args.initiator)
    ? placementCheck.getStore()
    : undefined;

  if (
    check &&
    (check.db !== deps.db || check.threadId !== thread.id || !check.isCurrent())
  )
    return refuse(
      "machine_changed",
      "The placement request is no longer current.",
    );

  if (
    (thread.status === "idle" || thread.status === "error") &&
    canRequestFollowUp(args.initiator)
  ) {
    const existing = existingCandidate(
      deps,
      thread,
      args.hostId,
      check ? { placing: check.rowId } : "held",
    );

    if (
      !existing ||
      existing.origin !== args.expectedHostId ||
      (isAutomaticMove(args.initiator) && existing.hasOriginBrowser)
    )
      return refuse(
        "not_movable",
        "This follow-up needs its original machine.",
      );

    const intent: ProviderIntent = {
      type: "provider",
      environmentProviderId: existing.provider,
      machine: { type: "existing", hostId: existing.origin },
      inputs: null,
      selectionResolved: false,
    };

    return {
      kind: "prepared",
      existing,
      thread,
      startRow: existing.row,
      previousStartupContext: "",
      intent,
      context: {
        environmentIntent: intent,
        fork: null,
        startedOnBehalfOf: null,
        titleProvided: true,
        machinePinned: false,
        moveNote: null,
      },
    };
  }

  if (
    thread.status !== "pending" ||
    thread.archivedAt !== null ||
    thread.deletedAt !== null
  ) {
    return refuse("not_waiting", "Only a waiting new chat can move.");
  }

  const pending = readPendingContext(deps, thread.id);

  if (pending === null) {
    return refuse("not_waiting", "Only a waiting new chat can move.");
  }

  const intent = pending.context.environmentIntent;

  if (intent.type !== "provider" || intent.machine.type !== "existing") {
    return refuse(
      "not_movable",
      "This chat shares an environment or starts a new machine.",
    );
  }

  if (intent.machine.hostId !== args.expectedHostId) {
    return refuse("machine_changed", "This chat already changed machines.");
  }

  if (args.hostId === intent.machine.hostId) {
    return refuse("same_machine", "This chat is already on that machine.");
  }

  if (
    pending.context.fork !== null ||
    pending.context.providerInput !== undefined
  ) {
    return refuse("not_movable", "A forked chat stays with its source.");
  }

  if (
    args.initiator.kind === "plugin" &&
    (pending.context.machinePinned ||
      pending.context.overflowReturn ||
      intent.automaticOrigin !== undefined ||
      intent.machine.clonePath !== undefined)
  ) {
    return refuse("pinned", "This chat is pinned to its machine.");
  }

  const startRow = getQueuedThreadStartMessage(deps.db, thread.id);

  if (startRow === null) {
    return refuse(
      "no_waiting_start",
      "This chat has no waiting first message.",
    );
  }

  if (check && check.rowId !== startRow.id)
    return refuse(
      "machine_changed",
      "The first message changed during placement.",
    );

  if (args.initiator.kind === "plugin" && (startRow.sendAt ?? 0) > Date.now()) {
    return refuse("not_waiting", "This chat is scheduled to start later.");
  }

  if (
    args.initiator.kind === "plugin" &&
    (startRow.editHeldUntil ?? 0) > Date.now()
  ) {
    return refuse("not_waiting", "The first message is being edited.");
  }

  if (startRow.claimedAt !== null) {
    return refuse("start_claimed", "This chat is starting right now.");
  }

  const rows = listQueuedThreadMessages(deps.db, thread.id);

  if (
    rows.some((row) =>
      storedPromptItems(row.content).some(referencesMachineFile),
    )
  ) {
    return refuse(
      "local_attachment",
      "This chat attaches a file from its machine.",
    );
  }

  return {
    kind: "prepared",
    thread,
    startRow,
    previousStartupContext: pending.raw,
    context: pending.context,
    intent,
  };
}

export interface StartMoveTargetProbe {
  agentReady(args: {
    hostId: string;
    providerId: string;
    ownerUserId?: string;
    probeOnUnknown?: boolean;
  }): Promise<boolean>;
  modelOffered(args: {
    hostId: string;
    providerId: string;
    model: string;
    selections: SessionOptionSelections;
    claudeProfileId?: string;
    ownerUserId?: string;
  }): Promise<boolean>;
}

export function hostRpcTargetProbe(
  deps: Pick<
    AppDeps,
    | "config"
    | "db"
    | "hub"
    | "logger"
    | "lifecycleDedupers"
    | "machineAuth"
    | "providerRegistry"
    | "pluginHostArtifacts"
    | "aiServices"
    | "skillTreeRegistry"
    | "telemetry"
    | "vault"
    | "getRunningCoordinatorCommit"
    | "getLiveWebCommit"
    | "checkCommitAncestor"
  >,
): StartMoveTargetProbe {
  return {
    async agentReady({
      hostId,
      providerId,
      ownerUserId,
      probeOnUnknown = true,
    }) {
      const readiness = getMachineReadinessService(deps.db);

      const readinessKey = {
        hostId,
        providerId,
        ...(ownerUserId === undefined ? {} : { actorUserId: ownerUserId }),
      };

      const verifyLogin = providerId === "acp-antigravity" && probeOnUnknown;

      if (!verifyLogin && readiness.isFreshReady(readinessKey)) {
        return true;
      }

      const preflight = await checkMachineReadinessForPreflight(deps, {
        ...readinessKey,
        probeOnUnknown,
        forceRefresh: verifyLogin,
      });

      if (
        !probeOnUnknown &&
        preflight.kind === "skipped" &&
        preflight.reason === "health_unsupported" &&
        readiness.get(readinessKey).phase === "unknown"
      ) {
        return true;
      }

      return preflight.kind === "ready";
    },
    async modelOffered({
      hostId,
      providerId,
      model,
      ownerUserId,
      claudeProfileId,
      selections,
    }) {
      const catalog = await resolveSystemProviderModels(deps, {
        hostId,
        providerId,
        ...(claudeProfileId === undefined ? {} : { claudeProfileId }),
        ...(ownerUserId === undefined ? {} : { ownerUserId }),
      });

      return (
        catalog.modelLoadError === null &&
        [...catalog.models, ...catalog.selectedOnlyModels].some(
          (entry) =>
            (entry.id === model || entry.model === model) &&
            modelSessionOptionConflict(entry, selections) === null,
        )
      );
    },
  };
}

function checkTarget(
  deps: AppDeps,
  args: MoveWaitingThreadStartArgs,
  startRow: QueuedThreadMessageRow,
  followUp: boolean,
) {
  const ownerUserId = getThread(deps.db, args.threadId)?.ownerUserId;

  if (!ownerUserId)
    return refuse("thread_not_found", "This chat no longer exists.");

  try {
    for (const hostId of [args.expectedHostId, args.hostId])
      assertHostAllowsExecutionForUser(deps, {
        hostId,
        ownerUserId,
        ownerOnly: true,
      });
  } catch (error) {
    if (error instanceof ApiError)
      return refuse(
        "target_unavailable",
        "The chat owner needs execution access to both machines.",
      );
    throw error;
  }

  const automatic = isAutomaticMove(args.initiator);

  const route =
    followUp || automatic
      ? overflowRoute(deps.db, args.expectedHostId, args.hostId)
      : { kind: "legacy" as const };

  if (
    route.kind === "disabled" ||
    (route.kind === "explicit" && !overflowHookActive()) ||
    ((automatic || followUp) &&
      overflowHealth(deps, args.hostId).status !== "healthy")
  ) {
    return refuse(
      "target_unavailable",
      "That machine needs permission and recent healthy readings to take this chat.",
    );
  }

  const host = availableStartHost(deps, args.hostId);

  if (!host) {
    return refuse(
      "target_unavailable",
      "That machine can't take new chats now.",
    );
  }

  if (!permitsMode(host.maxPermissionMode, startRow.permissionMode)) {
    return refuse(
      "permission_ceiling",
      `That machine allows up to ${host.maxPermissionMode} mode.`,
    );
  }

  return { kind: "allowed" as const, ownerUserId, route };
}

async function folderSourceId(
  deps: AppDeps,
  movable: Pick<PreparedMove, "thread" | "intent" | "existing">,
  origin: string,
  source: ReturnType<typeof getProjectSourceByHost>,
) {
  if (
    !source?.path ||
    movable.intent.environmentProviderId !==
      DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout ||
    !isDefaultCheckout(movable.intent.inputs, source.path)
  )
    return undefined;

  const environment =
    movable.existing?.environment ??
    findProjectEnvironmentByHostPath(
      deps.db,
      movable.thread.projectId,
      origin,
      source.path,
    );

  if (
    environment?.status === "ready" &&
    environment.environmentProviderId ===
      DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout
  )
    return environment.isGitRepo ? undefined : source.id;

  const path = source.path.replace(/[\\/]+$/u, "");
  const sep = path.includes("\\") ? "\\" : "/";
  const folder = path + sep + ".";
  const git = path + sep + ".git";

  const { existence } = await callHostRetryableOnlineRpcForWork(deps, {
    hostId: origin,
    timeoutMs: 5000,
    command: { type: "host.paths_exist", paths: [folder, git] },
  });

  return existence[folder] === true && existence[git] === false
    ? source.id
    : undefined;
}

async function prepareMove(
  deps: AppDeps,
  probe: StartMoveTargetProbe,
  args: MoveWaitingThreadStartArgs,
  purpose: "list" | "move",
): Promise<PreparedMove | WaitingStartMoveRefusal> {
  const movable = checkMovableThread(deps, args);

  if (movable.kind === "refused") return movable;

  if (!moveRules.has(movable.intent.environmentProviderId)) {
    return refuse(
      "not_movable",
      "This chat works in its machine's own checkout.",
    );
  }

  const target = checkTarget(deps, args, movable.startRow, !!movable.existing);

  if (target.kind === "refused") return target;
  const { ownerUserId } = target;
  const { providerId, projectId } = movable.thread;
  const { hostId } = args;
  const selections = resolvePendingThreadSessionOptions(deps.db, args.threadId);
  let binding: ClaudeProfileBinding | null;

  const source = getProjectSourceByHost(
    deps.db,
    projectId,
    args.expectedHostId,
  );

  const folderPromise =
    target.route.kind === "explicit"
      ? folderSourceId(deps, movable, args.expectedHostId, source)
      : Promise.resolve(undefined);

  folderPromise.catch(() => undefined);

  const agentReadyPromise = probe.agentReady({
    hostId,
    providerId,
    ownerUserId,
    probeOnUnknown: purpose === "move",
  });

  const resolvedProfilePromise = resolveNewThreadClaudeProfile(deps, {
    hostId,
    providerId,
    projectId,
    callerUserId: ownerUserId,
    selection: movable.context.unprofiled ? { kind: "unprofiled" } : undefined,
  });

  const modelOfferedPromise = resolvedProfilePromise.then((resolved) => {
    if (movable.thread.claudeProfileBinding && !resolved) return false;

    return probe.modelOffered({
      hostId,
      providerId,
      ownerUserId,
      model: movable.startRow.model,
      selections,
      ...(resolved ? { claudeProfileId: resolved.profileId } : {}),
    });
  });

  modelOfferedPromise.catch(() => undefined);

  try {
    const [agentReady, resolved] = await Promise.all([
      agentReadyPromise,
      resolvedProfilePromise,
    ]);

    if (!agentReady) {
      if (purpose === "move")
        requestAutomaticProviderCliInstall(deps, hostId, providerId);

      return refuse(
        "agent_not_ready",
        "This chat's agent isn't ready on that machine.",
      );
    }

    binding = resolved;

    if (movable.thread.claudeProfileBinding && !binding)
      return refuse(
        "agent_not_ready",
        "That machine needs an available Claude profile.",
      );

    if (!(await modelOfferedPromise)) {
      return refuse(
        "model_unavailable",
        "That machine doesn't offer this chat's model and settings.",
      );
    }
  } catch (error) {
    if (error instanceof ApiError)
      return refuse("agent_not_ready", error.message);
    throw error;
  }

  const folder = await folderPromise;

  if (
    movable.existing?.provider ===
      DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout &&
    !movable.existing.environment.isGitRepo &&
    !folder
  )
    return refuse("no_checkout", "The original project folder changed.");

  const destinationSource = getProjectSourceByHost(
    deps.db,
    projectId,
    args.hostId,
  );

  const preferred =
    target.route.kind === "explicit" &&
    target.route.preferProjectSources?.includes(projectId) &&
    destinationSource?.path
      ? destinationSource
      : null;

  const route = routeWaitingStartMove(movable.intent.environmentProviderId, {
    inputs: movable.intent.inputs,
    ...(target.route.kind === "explicit"
      ? { includeLocalEdits: target.route.includeLocalEdits }
      : {}),
    originHostId: args.expectedHostId,
    originSourcePath: source?.path ?? null,
    ...(folder ? { folderSourceId: folder } : {}),
    targetHasCheckout: destinationSource !== null,
    ...(folder && preferred ? { workerSourceId: preferred.id } : {}),
    ...(!folder &&
    preferred?.path &&
    target.route.kind === "explicit" &&
    !target.route.includeLocalEdits
      ? { localSource: { id: preferred.id, path: preferred.path } }
      : {}),
    temporaryCopyAvailable:
      getEnvironmentProvider(TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID) !==
      undefined,
  });

  if ("kind" in route) return route;

  const record = getEnvironmentProvider(route.environmentProviderId);

  if (record === undefined) {
    return refuse("no_checkout", "That machine can't host this chat's code.");
  }

  try {
    await validateProviderSelection(deps, record, {
      hostId: args.hostId,
      inputs: route.inputs,
      projectId: movable.thread.projectId,
    });
  } catch (error) {
    if (error instanceof ApiError) {
      return refuse("placement_refused", error.message);
    }

    throw error;
  }

  return {
    ...movable,
    binding,
    selections,
    targetIntent: {
      ...(target.route.kind === "explicit"
        ? { automaticOrigin: args.expectedHostId }
        : {}),
      type: "provider",
      environmentProviderId: route.environmentProviderId,
      machine: { type: "existing", hostId: args.hostId },
      inputs: route.inputs,
      selectionResolved: false,
    },
  };
}

function commitMove(
  deps: AppDeps,
  prepared: PreparedMove,
  args: MoveWaitingThreadStartArgs,
): WaitingStartMoveRefusal | null {
  const current = checkMovableThread(deps, args);

  if (current.kind === "refused") return current;
  const target = checkTarget(deps, args, current.startRow, !!current.existing);

  if (target.kind === "refused") return target;
  const inputs = prepared.targetIntent.inputs;

  if (
    (target.route.kind === "explicit") !==
      (prepared.targetIntent.automaticOrigin !== undefined) ||
    (target.route.kind === "explicit" &&
      prepared.targetIntent.environmentProviderId ===
        TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID &&
      (!inputs ||
        typeof inputs !== "object" ||
        Array.isArray(inputs) ||
        inputs.includeLocalEdits !== target.route.includeLocalEdits)) ||
    JSON.stringify(
      resolvePendingThreadSessionOptions(deps.db, args.threadId),
    ) !== JSON.stringify(prepared.selections)
  ) {
    return refuse("machine_changed", "The chat settings changed while moving.");
  }

  const automatic = isAutomaticMove(args.initiator);

  const moveNote =
    args.note ?? machineMoveMessage(deps.db, args.expectedHostId, args.hostId);

  if (prepared.existing || current.existing) {
    if (
      !current.existing ||
      current.existing.key !== prepared.existing?.key ||
      target.route.kind !== "explicit" ||
      prepared.binding !== null
    )
      return refuse(
        "machine_changed",
        "The waiting follow-up changed while checking machines.",
      );
    offerExistingMove(deps.db, current.existing, {
      ...prepared.context,
      overflowReturn: automatic ? { kind: "follow-up" } : undefined,
      environmentIntent: prepared.targetIntent,
      moveNote,
    });

    return null;
  }

  return deps.db.transaction(
    (tx) => {
      const claimed = tx
        .select({ id: queuedThreadMessages.id })
        .from(queuedThreadMessages)
        .where(
          and(
            eq(queuedThreadMessages.threadId, prepared.thread.id),
            isNotNull(queuedThreadMessages.claimedAt),
          ),
        )
        .limit(1)
        .get();

      if (claimed !== undefined) {
        return refuse("start_claimed", "This chat is starting right now.");
      }

      const startRow = getQueuedThreadStartMessage(tx, prepared.thread.id);

      if (
        startRow?.id !== prepared.startRow.id ||
        startRow.model !== prepared.startRow.model ||
        startRow.content !== prepared.startRow.content ||
        startRow.permissionMode !== prepared.startRow.permissionMode
      ) {
        return refuse("machine_changed", "This chat changed while moving.");
      }

      const nextContext: PendingThreadStartContext = {
        ...prepared.context,
        overflowReturn: automatic
          ? {
              kind: "start",
              intent: current.intent,
              binding: current.thread.claudeProfileBinding,
              origin: startRow.origin,
              originPluginId: startRow.originPluginId,
              unprofiled: current.context.unprofiled,
            }
          : undefined,
        environmentIntent: prepared.targetIntent,
        machinePinned:
          args.initiator.kind === "person"
            ? true
            : prepared.context.machinePinned,
        moveNote,
      };

      const changes = tx
        .update(threads)
        .set({
          claudeProfileBinding: prepared.binding,
          startupContext: JSON.stringify({ kind: "pending", ...nextContext }),
        })
        .where(
          and(
            eq(threads.id, prepared.thread.id),
            eq(threads.status, "pending"),
            isNull(threads.archivedAt),
            isNull(threads.deletedAt),
            eq(threads.startupContext, prepared.previousStartupContext),
          ),
        )
        .run().changes;

      if (
        changes === 1 &&
        startRow.waitHolder ===
          `${QUEUED_MESSAGE_PLUGIN_WAIT_HOLDER_PREFIX}${OVERFLOW_PLUGIN_ID}`
      ) {
        const scheduled = (startRow.sendAt ?? 0) > Date.now();

        tx.update(queuedThreadMessages)
          .set({
            waitingOn: scheduled ? JSON.stringify({ kind: "time" }) : null,
            waitHolder: null,
            sendAt: scheduled ? startRow.sendAt : null,
          })
          .where(eq(queuedThreadMessages.id, startRow.id))
          .run();
      }

      if (changes === 1 && args.initiator.kind === "person")
        patchThreadPluginMetadata(deps.db, {
          threadId: args.threadId,
          pluginId: OVERFLOW_PLUGIN_ID,
          set: { machinePinned: true },
          remove: [],
        });

      return changes === 1
        ? null
        : refuse("machine_changed", "This chat changed while moving.");
    },
    { behavior: "immediate" },
  );
}

export async function moveWaitingThreadStart(
  deps: AppDeps,
  args: MoveWaitingThreadStartArgs,
  probe: StartMoveTargetProbe = hostRpcTargetProbe(deps),
): Promise<ThreadStartMachineResponse> {
  const prepared = await prepareMove(deps, probe, args, "move");

  if (prepared.kind === "refused") return prepared;

  if (prepared.existing && !(await sourceReady(deps, prepared.existing)))
    return refuse(
      "not_movable",
      "The original checkout has local edits or could not be verified.",
    );

  if (
    prepared.existing &&
    !historyForMove(deps.db, prepared.thread, prepared.existing.seq)
  )
    return refuse(
      "not_movable",
      "This conversation has no portable history or exceeds the transfer limit.",
    );

  const conflict = await withEvaluationLock(async () =>
    commitMove(deps, prepared, args),
  );

  if (conflict !== null) return conflict;

  if (!prepared.existing)
    deps.hub.notifyThread(
      prepared.thread.id,
      ["environment-changed", "queue-changed"],
      audienceForThread(deps.db, prepared.thread.id),
    );

  // INVARIANT: An in-flight follow-up placement returns directly to the owning drain, which claims the exact proposal. A separate wake could race that claim.
  if (
    !prepared.existing ||
    !isAutomaticMove(args.initiator) ||
    placementCheck.getStore()?.rowId !== prepared.startRow.id
  )
    requestQueuedMessageDispatch(deps, {
      kind: "start-moved",
      queuedMessageId: prepared.startRow.id,
      threadId: prepared.thread.id,
    });

  return {
    kind: "moved",
    threadId: prepared.thread.id,
    fromHostId: args.expectedHostId,
    toHostId: args.hostId,
    environmentProviderId: prepared.targetIntent.environmentProviderId,
  };
}

export async function listWaitingStartMachines(
  deps: AppDeps,
  args: { threadId: string; initiator: ThreadStartMoveInitiator },
  probe: StartMoveTargetProbe = hostRpcTargetProbe(deps),
): Promise<ThreadStartMachinesResponse> {
  const pending = readPendingContext(deps, args.threadId);

  const intent = pending?.context.environmentIntent;
  const thread = getThread(deps.db, args.threadId);

  const existing =
    thread && canRequestFollowUp(args.initiator)
      ? existingOrigin(deps, thread)
      : null;

  const originHostId =
    intent?.type === "provider" && intent.machine.type === "existing"
      ? intent.machine.hostId
      : (existing?.origin ?? null);

  const ownerUserId = thread?.ownerUserId;
  const hosts = ownerUserId ? listPublicHosts(deps.db, { ownerUserId }) : [];

  const machines = await Promise.all(
    hosts
      .filter((host) => host.id !== originHostId)
      .map(async (host) => {
        if (originHostId === null) {
          return {
            hostId: host.id,
            name: host.name,
            eligible: false,
            environmentProviderId: null,
            reason: "No eligible message is waiting to move.",
          };
        }

        const prepared = await prepareMove(
          deps,
          probe,
          {
            threadId: args.threadId,
            hostId: host.id,
            expectedHostId: originHostId,
            initiator: args.initiator,
          },
          "list",
        ).catch(() =>
          refuse("target_unavailable", "Could not verify this machine."),
        );

        return prepared.kind === "refused"
          ? {
              hostId: host.id,
              name: host.name,
              eligible: false,
              environmentProviderId: null,
              reason: prepared.message,
            }
          : {
              hostId: host.id,
              name: host.name,
              eligible: true,
              environmentProviderId:
                prepared.targetIntent.environmentProviderId,
              reason: null,
            };
      }),
  );

  return { originHostId, machines };
}
