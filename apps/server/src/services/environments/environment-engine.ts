import { sameEnvironmentAttempt } from "./environment-attempt.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { getReturnedStart } from "../threads/overflow-recovery.js";
import { verifyProjectCheckout } from "../projects/project-source-setup.js";
import { emitPluginEnvironmentRemoved } from "../plugins/plugin-thread-events.js";
import {
  audienceForEnvironment,
  audienceForThread,
} from "../../ws/audience.js";
import { withHostCleanup } from "../hosts/cleanup-context.js";
import { findHostDataDir } from "../lib/entity-lookup.js";
import {
  getProjectSourceByHost,
  projectSourceOwnsPath,
  getLatestThreadSequence,
  updateThread,
} from "@omnyo/db";
import {
  assertEnvironmentPathAvailable,
  findBlockingEnvironmentPathClaim,
} from "./path-admission.js";
import { saveThreadProvisionContext } from "../threads/thread-startup-store.js";
import {
  refreshAttachedEnvironmentBranch,
  resolveProviderOperationContext,
} from "../threads/thread-environment-placement.js";
import { withEnvironmentCleanupSlot } from "./cleanup-concurrency.js";
import { ensureHostSessionReadyForWork } from "../hosts/host-lifecycle.js";
import { foreignProjectOwnedPathRefusal } from "../threads/workspace-path-claims.js";
import {
  abandonHostEnvironmentHooks,
  abandonUnknownEnvironmentHook,
  hasUnfinishedEnvironmentHook,
  runEnvironmentHook,
  ENVIRONMENT_HOOK_TIMEOUT_MS,
  UnknownEnvironmentHookOutcomeError,
} from "./environment-hooks.js";
import { eq, and, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  releaseFinishedEnvironmentPreparationOwners,
  environmentHasLiveThreads,
  environments,
  getEnvironment,
  getHost,
  getThread,
  findProjectEnvironmentByHostPath,
  getPreparingEnvironment,
  isPrivateEnvironment,
  claimEnvironmentPath,
  bindEnvironmentPath,
  listEnvironments,
  listProviderLifecycleEnvironments,
  markHostEnvironmentsLeftOnMachine,
  updatePreparingEnvironment,
  type DbConnection,
  type DbTransaction,
  type EnvironmentRow,
  events,
  type DbNotifier,
  type DbQueryConnection,
  threads,
} from "@omnyo/db";
import {
  FAILURE_ERROR_CODES,
  areHostPathsEqual,
  canonicalizeHostPath,
  evaluateEnvironmentLifecycleEvent,
  isAbsoluteHostPath,
  jsonValueSchema,
  type Environment,
  type EnvironmentLifecycleEvent,
  type EnvironmentMachineSelection,
  type EnvironmentStatus,
  type Host,
  type JsonValue,
  type Project,
  type ProvisioningTranscriptEntry,
  type SystemThreadProvisioningStatus,
  type ThreadStatus,
  threadScope,
} from "@omnyo/domain";
import { type ThreadResponse } from "@omnyo/server-contract";
import {
  type PluginEnvironmentProviderCreateContext,
  type PluginEnvironmentProviderCreateResult,
  type PluginEnvironmentProviderProgress,
  type PluginEnvironmentProviderRestoreContext,
} from "@omnyo/plugin-sdk/environment-provider";
import {
  type ThreadProvisioningDeps,
  ensureWorkspaceReadyEventInTransaction,
  queueChildSetupFailureNotification,
  resumeReturnedOverflow,
} from "../threads/thread-provisioning-environment.js";
import { requeueFailedOverflow } from "../threads/overflow-return.js";
import { toEnvironmentResponse } from "./environment-response.js";
import {
  getEnvironmentProvider,
  invokeEnvironmentProvider,
  listEnvironmentProviders,
  requestEnvironmentProvisioningRecheck,
  type PluginEnvironmentProviderRecord,
} from "../plugins/plugin-extension-bridge.js";
import {
  applyLoggedEnvironmentLifecycleEvent,
  applyLoggedEnvironmentLifecycleEventInTransaction,
} from "./lifecycle-outcome.js";
import { buildEnvironmentProvisionCommand } from "../threads/thread-create-helpers.js";
import { recordProvisionedEnvironmentWorkspace } from "@omnyo/db/internal-environment-lifecycle";
import { type AppDeps } from "../../types.js";
import {
  appendThreadProvisioningEvent,
  appendSystemErrorEventInTransaction,
  appendThreadProvisioningEventInTransaction,
  buildCwdBranchEntries,
} from "../threads/thread-events.js";
import { type EnvironmentProvisionRequest } from "./environment-provision-request.js";
import {
  createLiveHostCommandExecution,
  expectedLiveHostCommandErrorLogFields,
  LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  runLiveHostCommand,
} from "../hosts/live-command.js";
import { applyLoggedThreadLifecycleEventInTransaction } from "../threads/lifecycle-outcome.js";
import {
  clearThreadProvisionSchedule,
  getThreadProvisionContext,
} from "../threads/thread-startup-store.js";
import { advanceThreadProvisioning } from "../threads/thread-provisioning.js";
import {
  finalizeStoppedThreadInTransaction,
  requestThreadStopForCurrentState,
} from "../threads/thread-lifecycle.js";
import {
  emptyCommandResultSideEffects,
  type CommandResultPostCommitAction,
  type CommandResultSideEffectsDeps,
  type CommandResultReportForType,
  type CommandResultSideEffectsResult,
  type HostDaemonCommandExecutionRecord,
  type HostDaemonCommandForType,
} from "../../internal/command-result-side-effects.js";
import { errorMessage } from "../lib/error-log-fields.js";
import { perDbRegistry } from "../lib/per-db-registry.js";
import { isHostUnavailableApiError } from "../hosts/online-rpc.js";

import {
  TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID,
  verifyCopySource,
} from "../threads/automatic-overflow.js";

type Deps = ThreadProvisioningDeps;

export interface ProviderOperationContext {
  thread: ThreadResponse;
  project: Project;
  host: Host;
  machine: EnvironmentMachineSelection;
  projectCheckout: { path: string; experimental_ownsPath: boolean } | null;
  gitRemote: string | null;
  inputs: JsonValue | null;
  suggestedBranchName: string;
  environment: Environment | null;
}

interface ActiveOperation {
  kind: "create" | "attach" | "remove";
  controller: AbortController;
  done: Promise<void>;
  cancellation: Promise<void> | null;
  removal?: Promise<void>;
  staleAt?: number;
}

const resourceSchema = jsonValueSchema.refine(
  (value) => Buffer.byteLength(JSON.stringify(value)) <= 16_384,
  "Resource exceeds 16 KiB",
);

const createResultSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("created"),
    path: z.string().min(1),
    ownsPath: z.boolean().default(false),
    mergeBaseBranch: z.string().min(1).nullable().optional(),
    resource: resourceSchema.optional(),
  }),
  z.object({
    status: z.literal("failed"),
    message: z.string().min(1),
  }),
]);

const removeResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("removed") }),
  z.object({ status: z.literal("failed"), message: z.string().min(1) }),
]);

const environmentOperations = new WeakMap<
  object,
  Map<string, ActiveOperation>
>();

function resolveEnvironmentStatusTransition(
  row: Pick<EnvironmentRow, "path" | "status">,
  event: EnvironmentLifecycleEvent,
): EnvironmentStatus {
  const evaluation = evaluateEnvironmentLifecycleEvent({
    environment: row,
    event,
  });

  return "to" in evaluation ? evaluation.to : row.status;
}

function writeEnvironment(
  deps: Pick<Deps, "db" | "hub">,
  environmentId: string,
  change: Omit<Partial<EnvironmentRow>, "status">,
): void {
  deps.db
    .update(environments)
    .set({ ...change, updatedAt: Date.now() })
    .where(eq(environments.id, environmentId))
    .run();
  deps.hub.notifyEnvironment(
    environmentId,
    ["metadata-changed"],
    audienceForEnvironment(deps.db, environmentId),
  );
}

function mutateProvisioning(
  deps: Deps,
  provisioning: EnvironmentRow,
  phases: EnvironmentRow["status"][],
  change: (row: EnvironmentRow) => void,
): boolean {
  const row = getEnvironment(deps.db, provisioning.id);

  if (
    row === null ||
    row.attempt !== provisioning.attempt ||
    row.ownerThreadId !== provisioning.ownerThreadId ||
    !phases.includes(row.status)
  )
    return false;
  const before = JSON.stringify(row);
  change(row);

  if (JSON.stringify(row) === before) return false;
  const updated = updatePreparingEnvironment(deps.db, row);

  if (updated)
    deps.hub.notifyEnvironment(
      row.id,
      ["metadata-changed"],
      audienceForEnvironment(deps.db, row.id),
    );

  return updated;
}

function provisioningReporter(
  deps: Deps,
  provisioning: EnvironmentRow,
): PluginEnvironmentProviderProgress {
  const report = (
    change: (row: EnvironmentRow) => void,
    step: string | null,
  ) => {
    const before = getEnvironment(deps.db, provisioning.id);

    if (!mutateProvisioning(deps, provisioning, ["creating"], change)) return;
    const owner = provisioning.ownerThreadId;

    if (owner === null) return;
    const context = getThreadProvisionContext(deps.db, owner);

    if (context !== null)
      deps.db.transaction((tx) => {
        const row = getEnvironment(tx, provisioning.id);

        if (row === null) return;
        const entries: ProvisioningTranscriptEntry[] = [];
        const key = (text: string) => `provider-step-${row.attempt}-${text}`;

        if (step !== null) {
          if (before?.statusMessage)
            entries.push({
              type: "step",
              key: key(before.statusMessage),
              text: before.statusMessage,
              status: "completed",
            });
          entries.push({
            type: "step",
            key: key(step),
            text: step,
            status: "started",
          });
        }

        if (row.pendingLog !== "")
          entries.push({
            type: "output",
            key: `provider-output-${row.attempt}-${Date.now()}`,
            text: row.pendingLog,
          });

        if (entries.length > 0)
          appendThreadProvisioningEventInTransaction(tx, {
            threadId: owner,
            environmentId: row.id,
            provisioningId: context.state.provisioningId,
            status: "active",
            entries,
          });
        tx.update(environments)
          .set({ pendingLog: "" })
          .where(eq(environments.id, row.id))
          .run();
        deps.hub.notifyThread(
          owner,
          ["events-appended"],
          audienceForThread(deps.db, owner),
          {
            timelineSequence: getLatestThreadSequence(deps.db, {
              threadId: owner,
            }),
            eventTypes: ["system/thread-provisioning"],
          },
        );
      });
    requestEnvironmentProvisioningRecheck(owner);
  };

  return {
    step: (text) =>
      report(
        (row) => {
          row.statusMessage = text.slice(0, 200);
        },
        text.slice(0, 200),
      ),
    log: (text) =>
      report((row) => {
        row.pendingLog = (row.pendingLog + text).slice(-16_384);
      }, null),
  };
}

function emptyReporter(): PluginEnvironmentProviderProgress {
  return { step: () => undefined, log: () => undefined };
}

function runTrackedOperation(args: {
  kind: ActiveOperation["kind"];
  map: Map<string, ActiveOperation>;
  key: string;
  run: (signal: AbortSignal) => Promise<void>;
}): ActiveOperation {
  const existing = args.map.get(args.key);

  if (existing !== undefined) return existing;
  const controller = new AbortController();

  const operation: ActiveOperation = {
    kind: args.kind,
    controller,
    done: Promise.resolve(),
    cancellation: null,
  };

  operation.done = args.run(controller.signal).finally(async () => {
    await operation.cancellation;

    if (args.map.get(args.key) === operation) args.map.delete(args.key);
  });
  args.map.set(args.key, operation);

  return operation;
}

const REMOVE_RETRY_MS = 60_000;

const MAX_REMOVE_ATTEMPTS = 5;

function teardownHookId(row: {
  id: string;
  environmentProviderInstanceKey: string | null;
}): string {
  return `environment:${row.id}:${row.environmentProviderInstanceKey}:teardown`;
}

function unknownHookFailure(environmentId: string): {
  teardownStatus: "failed";
  teardownMessage: string;
  retireAt: null;
} {
  return {
    teardownStatus: "failed",
    teardownMessage: `Environment hook outcome is unknown after interruption, so automatic cleanup stopped. Inspect the workspace and confirm no environment hook is still running, then run omnyo environment cleanup ${environmentId} --hook-stopped.`,
    retireAt: null,
  };
}

function teardownFailure(
  environmentId: string,
  attempt: number,
  message: string,
): {
  teardownStatus: "failed";
  teardownMessage: string;
  retireAt: number | null;
} {
  if (attempt >= MAX_REMOVE_ATTEMPTS)
    return {
      teardownStatus: "failed",
      teardownMessage: `Needs recovery: ${message} Fix the cause, then run omnyo environment cleanup ${environmentId} to retry.`,
      retireAt: null,
    };

  return {
    teardownStatus: "failed",
    teardownMessage: message,
    retireAt: Date.now() + REMOVE_RETRY_MS * 2 ** Math.max(0, attempt - 1),
  };
}

const PROVIDER_OWNER_MISMATCH_MESSAGE =
  "The environment provider belongs to a different plugin or has no recorded owner. Automatic removal is blocked.";

const PROVIDER_LIFECYCLE_SWEEP_YIELD_INTERVAL = 25;

const RETIRED_CREATE_CONTEXT_FIELDS = { rebuild: false, previous: null };

async function invokeCreate(
  record: PluginEnvironmentProviderRecord,
  context: PluginEnvironmentProviderCreateContext,
): Promise<PluginEnvironmentProviderCreateResult> {
  const invocation = await invokeEnvironmentProvider(
    record,
    "environment create",
    () =>
      record.provider.create({ ...RETIRED_CREATE_CONTEXT_FIELDS, ...context }),
  );

  if (!invocation.ok) throw new Error(invocation.error);

  if (invocation.value === null)
    throw new Error("The environment provider became unavailable.");

  return createResultSchema.parse(invocation.value);
}

async function invokeRestore(
  record: PluginEnvironmentProviderRecord,
  context: PluginEnvironmentProviderRestoreContext,
): Promise<PluginEnvironmentProviderCreateResult> {
  const restore = record.provider.restore;

  if (restore === null) {
    return {
      status: "failed",
      message: `The "${record.provider.displayName}" environment provider cannot restore a removed environment.`,
    };
  }

  const invocation = await invokeEnvironmentProvider(
    record,
    "environment restore",
    () => restore(context),
  );

  if (!invocation.ok) throw new Error(invocation.error);

  if (invocation.value === null)
    throw new Error("The environment provider became unavailable.");

  return createResultSchema.parse(invocation.value);
}

/** Prepare an idle destination without attaching it to a live thread or waking dispatch. */
export async function prepareDetachedWorkspace(
  deps: Deps,
  record: PluginEnvironmentProviderRecord,
  reserved: EnvironmentRow,
  context: ProviderOperationContext,
  signal: AbortSignal,
  recheck: () => void,
  filesReady: Promise<unknown>,
): Promise<EnvironmentRow> {
  const map = perDbRegistry(environmentOperations, deps.db);

  if (map.has(reserved.id))
    throw new Error("Workspace setup is already in progress");
  recheck();
  await runTrackedOperation({
    kind: "create",
    map,
    key: reserved.id,
    run: (inner) =>
      runCreate(
        deps,
        record,
        reserved,
        context,
        AbortSignal.any([signal, inner]),
        recheck,
      ),
  }).done;
  recheck();
  const row = getPreparingEnvironment(deps.db, context.thread.id);

  if (
    !row ||
    row.hostId !== context.host.id ||
    !row.path ||
    row.teardownStatus !== null
  )
    throw new Error("Workspace creation failed");

  if (row.status === "provisioning") {
    await filesReady;
    signal.throwIfAborted();
    recheck();
    const pending = getPreparingEnvironment(deps.db, context.thread.id);

    if (
      pending?.id !== row.id ||
      pending.attempt !== row.attempt ||
      pending.hostId !== row.hostId ||
      pending.path !== row.path ||
      pending.status !== "provisioning" ||
      pending.teardownStatus !== null
    )
      throw new Error("Workspace changed while staging attachments");

    await runTrackedEnvironmentAttach(deps, {
      hostId: row.hostId,
      command: buildEnvironmentProvisionCommand({
        environmentId: row.id,
        hostId: row.hostId,
        path: row.path,
        initiator: null,
        setupScriptTimeoutMs: row.providerOwnsPath
          ? ENVIRONMENT_HOOK_TIMEOUT_MS
          : null,
      }),
      timeoutMs: ENVIRONMENT_HOOK_TIMEOUT_MS + LIVE_DAEMON_COMMAND_TIMEOUT_MS,
    });
  }

  const current = getEnvironment(deps.db, row.id);

  if (!current || current.status !== "ready")
    throw new Error("Workspace did not finish setup");

  return current;
}

async function runCreate(
  deps: Deps,
  record: PluginEnvironmentProviderRecord,
  provisioning: EnvironmentRow,
  context: ProviderOperationContext,
  outerSignal: AbortSignal,
  idleCopyCheck?: () => void,
): Promise<void> {
  const signal = outerSignal;
  let changed = false;
  mutateProvisioning(deps, provisioning, ["creating"], (row) => {
    row.hostId = context.host.id;
  });

  try {
    const previous =
      context.environment === null
        ? null
        : getEnvironment(deps.db, context.environment.id);

    function assertCopyAllowed() {
      signal.throwIfAborted();

      if (idleCopyCheck && record.pluginId === "environment-temporary-copy")
        return idleCopyCheck();
      const thread = getThread(deps.db, context.thread.id);

      const intent = getThreadProvisionContext(deps.db, context.thread.id)
        ?.request.environmentIntent;

      if (
        !thread ||
        thread.projectId !== context.project.id ||
        record.pluginId !== "environment-temporary-copy" ||
        intent?.type !== "provider" ||
        intent.environmentProviderId !== record.provider.id ||
        intent.machine.type !== "existing" ||
        intent.machine.hostId !== context.host.id
      ) {
        throw new Error(
          "The temporary copy no longer matches this chat's placement.",
        );
      }

      verifyCopySource(deps, {
        projectId: thread.projectId,
        ownerUserId: thread.ownerUserId,
        hostId: context.host.id,
        inputs: context.inputs,
        ...(intent.automaticOrigin
          ? { automaticOrigin: intent.automaticOrigin }
          : {}),
      });
    }

    const isCopy =
      record.provider.id === TEMPORARY_COPY_ENVIRONMENT_PROVIDER_ID &&
      !provisioning.providerOwnsPath;

    if (isCopy) assertCopyAllowed();

    const operation = {
      ...(isCopy ? { experimental_assertCopyAllowed: assertCopyAllowed } : {}),
      thread: context.thread,
      project: context.project,
      host: context.host,
      projectCheckout: context.projectCheckout,
      gitRemote: context.gitRemote,
      inputs: context.inputs,
      pathKey: provisioning.environmentProviderInstanceKey ?? provisioning.id,
      attempt: provisioning.attempt,
      experimental_claimPath: async (value: string) => {
        const path = z
          .string()
          .min(1)
          .refine(isAbsoluteHostPath)
          .refine((path) => !path.includes("\0"))
          .parse(value);

        if (signal.aborted) return false;
        const normalizedPath = canonicalizeHostPath(path);

        if (
          findBlockingEnvironmentPathClaim(deps, {
            hostId: context.host.id,
            path: normalizedPath,
            owner: provisioning,
          }) !== null
        )
          return false;

        return claimEnvironmentPath(deps.db, provisioning, normalizedPath);
      },
      report: provisioningReporter(deps, provisioning),
      signal: signal,
    };

    let result =
      provisioning.providerOwnsPath && provisioning.path !== null
        ? {
            status: "created" as const,
            path: provisioning.path,
            ownsPath: true,
            mergeBaseBranch: provisioning.mergeBaseBranch ?? undefined,
            resource: provisioning.resource ?? undefined,
          }
        : previous?.status === "destroyed"
          ? await invokeRestore(record, {
              ...operation,
              previous: {
                environment: toEnvironmentResponse(deps.db, previous),
                resource:
                  previous.teardownStatus === "removed"
                    ? null
                    : previous.resource,
              },
            })
          : await invokeCreate(record, {
              ...operation,
              suggestedBranchName: context.suggestedBranchName,
            });

    if (result.status === "created") {
      let adoptedExistingEnvironment = false;
      let existingProviderOwnsLifecycle = false;

      try {
        const producedPath = canonicalizeHostPath(result.path);
        const producedOwnsPath = result.ownsPath;

        const checkout = getThreadProvisionContext(deps.db, context.thread.id)
          ?.request.checkout;

        if (
          checkout?.placement.kind === "verified" &&
          checkout.environmentProviderId === "project-checkout" &&
          (!areHostPathsEqual(checkout.path, producedPath) ||
            checkout.hostId !== context.host.id)
        )
          throw new Error(
            "The checkout destination changed. Check the folder again.",
          );
        await ensureHostSessionReadyForWork(deps, {
          hostId: context.host.id,
        });
        findBlockingEnvironmentPathClaim(deps, {
          hostId: context.host.id,
          path: producedPath,
          owner: provisioning,
        });
        deps.db.transaction(
          () => {
            if (
              checkout?.placement.kind === "verified" &&
              checkout.environmentProviderId === "project-checkout"
            ) {
              const source = getProjectSourceByHost(
                deps.db,
                context.project.id,
                context.host.id,
              );

              if (
                !source ||
                source.id !== checkout.placement.sourceId ||
                !areHostPathsEqual(source.path, producedPath) ||
                producedOwnsPath !==
                  projectSourceOwnsPath(
                    deps.db,
                    context.project.id,
                    context.host.id,
                    producedPath,
                  )
              )
                throw new Error(
                  "Checkout ownership changed. Check the folder again.",
                );
            }

            const refusal = foreignProjectOwnedPathRefusal(deps.db, {
              hostId: context.host.id,
              path: producedPath,
              projectId: context.project.id,
            });

            if (refusal !== null) throw new Error(refusal);

            const claimed = claimEnvironmentPath(
              deps.db,
              provisioning,
              producedPath,
              true,
            );

            if (!claimed)
              throw new Error(
                "Workspace path is already claimed by another provisioning.",
              );

            const existing = findProjectEnvironmentByHostPath(
              deps.db,
              context.project.id,
              context.host.id,
              producedPath,
            );

            if (
              existing !== null &&
              existing.environmentProviderId !== null &&
              (existing.environmentProviderId !== record.provider.id ||
                existing.environmentProviderPluginId !== record.pluginId)
            ) {
              throw new Error(
                `Workspace ${producedPath} is owned by the "${existing.environmentProviderId}" environment provider (plugin "${existing.environmentProviderPluginId ?? "unknown"}").`,
              );
            }

            if (existing && existing.teardownStatus !== "removed") {
              if (existing.teardownStatus !== null)
                throw new Error("Workspace cleanup is still pending");

              if (existing.providerOwnsPath !== producedOwnsPath)
                throw new Error(
                  "This workspace has different cleanup rights. Choose another checkout.",
                );
            }

            existingProviderOwnsLifecycle =
              existing?.environmentProviderId != null;
            const reservedId = provisioning.id;
            provisioning = bindEnvironmentPath(
              deps.db,
              provisioning,
              producedPath,
            );
            adoptedExistingEnvironment = provisioning.id !== reservedId;
          },
          { behavior: "immediate" },
        );
        result = { ...result, path: producedPath };
      } catch (error) {
        mutateProvisioning(
          deps,
          provisioning,
          ["creating", "ready", "error"],
          (row) => {
            row.teardownStatus = "removed";
            row.claimPath = null;
            row.path = null;
            row.resource = null;
          },
        );
        throw error;
      }

      const produced = result;
      mutateProvisioning(
        deps,
        provisioning,
        ["creating", "ready", "error"],
        (row) => {
          row.hostId = context.host.id;
          row.path = produced.path;

          if (!adoptedExistingEnvironment) {
            row.providerOwnsPath = produced.ownsPath;
          }

          if (!adoptedExistingEnvironment || !existingProviderOwnsLifecycle) {
            row.mergeBaseBranch = produced.mergeBaseBranch ?? null;
            row.resource = produced.resource ?? null;
          } else if (produced.mergeBaseBranch !== undefined) {
            row.mergeBaseBranch = produced.mergeBaseBranch;
          }
        },
      );
      signal.throwIfAborted();
    }

    changed = mutateProvisioning(
      deps,
      provisioning,
      ["creating", "ready"],
      (row) => {
        if (result.status === "created") {
          if (row.status !== "ready") {
            row.status = resolveEnvironmentStatusTransition(row, {
              type: "provision.requested",
            });
          }
        } else {
          row.status = resolveEnvironmentStatusTransition(row, {
            type:
              row.status === "ready" ? "teardown.started" : "provision.failed",
          });
          row.statusMessage = result.message;
        }
      },
    );
  } catch (error) {
    const current = getEnvironment(deps.db, provisioning.id);

    if (
      signal.aborted &&
      current?.attempt === provisioning.attempt &&
      current.teardownStatus === "running"
    )
      return;
    changed = mutateProvisioning(deps, provisioning, ["creating"], (row) => {
      row.status = resolveEnvironmentStatusTransition(row, {
        type: "provision.failed",
      });
      row.statusMessage = `The "${record.provider.id}" environment provider (plugin "${record.pluginId}") failed: ${errorMessage(error)}`;
    });
  } finally {
    if (
      !idleCopyCheck &&
      (changed ||
        getPreparingEnvironment(deps.db, context.thread.id)?.status === "ready")
    ) {
      const row = getPreparingEnvironment(deps.db, context.thread.id);
      const startup = getThreadProvisionContext(deps.db, context.thread.id);

      if (
        row !== null &&
        startup !== null &&
        (row.status === "ready" || row.status === "provisioning")
      ) {
        appendThreadProvisioningEvent(deps, {
          threadId: context.thread.id,
          environmentId: row.id,
          provisioningId: startup.state.provisioningId,
          status: "active",
          entries: [
            {
              type: "step",
              key: `provider-step-${row.attempt}-${row.statusMessage}`,
              text: row.statusMessage ?? "Creating environment",
              status: "completed",
            },
          ],
        });
        deps.hub.notifyThread(
          context.thread.id,
          ["events-appended"],
          audienceForThread(deps.db, context.thread.id),
          {
            timelineSequence: getLatestThreadSequence(deps.db, {
              threadId: context.thread.id,
            }),
            eventTypes: ["system/thread-provisioning"],
          },
        );
      }

      requestEnvironmentProvisioningRecheck(context.thread.id);
    }
  }
}

export function markProviderEnvironmentAttached(
  db: DbConnection | DbTransaction,
  threadId: string,
  environmentId: string,
): void {
  const row = getPreparingEnvironment(db, threadId);

  if (row === null || (row.status !== "provisioning" && row.status !== "ready"))
    return;

  if (row.id !== environmentId)
    throw new Error("Provisioning must attach its reserved environment");
  db.update(environments)
    .set({
      ownerThreadId: null,
      claimPath: null,
      retireAt: null,
    })
    .where(eq(environments.id, row.id))
    .run();
}

export async function cancelProviderEnvironmentCreation(
  deps: Deps,
  threadId: string,
): Promise<void> {
  const row = getPreparingEnvironment(deps.db, threadId);

  if (row === null) return;

  if (row.teardownStatus === "removed") {
    if (row.status !== "destroyed") {
      applyLoggedEnvironmentLifecycleEvent(deps, {
        environmentId: row.id,
        event: { type: "destroy.recorded" },
      });
    }

    return;
  }

  if (row.teardownStatus === null) {
    updatePreparingEnvironment(deps.db, {
      ...row,
      teardownStatus: "running",
      retireAt: Date.now(),
    });
  }

  await sweepProviderEnvironment(deps, row.id);
  const current = getEnvironment(deps.db, row.id);

  if (
    current?.ownerThreadId === threadId &&
    current.attempt === row.attempt &&
    current.teardownStatus !== "removed"
  )
    throw new Error(
      current.teardownMessage ?? "Environment cleanup could not complete",
    );
}

export function requestEnvironmentRemoval(
  deps: Deps,
  environmentId: string,
): boolean {
  const row = getEnvironment(deps.db, environmentId);

  if (row === null || isPrivateEnvironment(environmentId)) return false;
  const removingMachine = getHost(deps.db, row.hostId)?.phase === "removing";

  if (!removingMachine && environmentHasLiveThreads(deps.db, environmentId))
    return false;

  if (row.ownerThreadId !== null && row.teardownStatus === null) {
    const owner = getThread(deps.db, row.ownerThreadId);

    if (
      !removingMachine &&
      owner !== null &&
      owner.status === "starting" &&
      owner.archivedAt === null &&
      owner.deletedAt === null
    )
      return false;
    updatePreparingEnvironment(deps.db, {
      ...row,
      teardownStatus: "running",
      retireAt: Date.now(),
    });
  }

  if (row.status === "destroyed") return true;

  if (row.environmentProviderId === null) {
    return applyLoggedEnvironmentLifecycleEvent(deps, {
      environmentId,
      event: { type: "destroy.recorded" },
    }).applied;
  }

  if (row.teardownStatus === null) {
    deps.db
      .update(environments)
      .set({
        retireAt: Date.now(),
        teardownStatus: "running",
      })
      .where(eq(environments.id, environmentId))
      .run();
    deps.hub.notifyEnvironment(
      environmentId,
      ["metadata-changed"],
      audienceForEnvironment(deps.db, environmentId),
    );
  }

  return true;
}

export async function leaveEnvironmentsOnOfflineMachine(
  deps: Deps,
  args: { hostId: string; machineName: string },
): Promise<void> {
  const operations = perDbRegistry(environmentOperations, deps.db);

  for (;;) {
    const active = listEnvironments(deps.db, { hostId: args.hostId }).flatMap(
      (environment) => {
        const operation = operations.get(environment.id);

        return operation === undefined ? [] : [operation];
      },
    );

    if (active.length === 0) break;

    for (const operation of active) operation.controller.abort();
    await Promise.all(
      active.map((operation) => operation.done.catch(() => {})),
    );
  }

  abandonHostEnvironmentHooks(deps, {
    hostId: args.hostId,
    reason: `${args.machineName} was offline when it was removed`,
  });
  markHostEnvironmentsLeftOnMachine(deps.db, deps.hub, {
    hostId: args.hostId,
    describe: (path) =>
      `${args.machineName} was offline when it was removed, so Omnyo did not clean up ${path}.`,
  });
}

async function runRemove(
  deps: Deps,
  environmentId: string,
  attempt: number,
  resumeOnly: boolean,
  signal: AbortSignal,
): Promise<void> {
  const row = getEnvironment(deps.db, environmentId);

  if (
    row === null ||
    row.environmentProviderId === null ||
    row.teardownStatus !== "running"
  )
    return;
  const record = getEnvironmentProvider(row.environmentProviderId);

  if (
    record === undefined ||
    record.pluginId !== row.environmentProviderPluginId
  )
    throw new Error(
      `Environment provider "${row.environmentProviderId}" is unavailable or belongs to another plugin`,
    );

  const currentRemoval = () => {
    const current = getEnvironment(deps.db, environmentId);

    return (
      current?.teardownStatus === "running" &&
      sameEnvironmentAttempt(current, row) &&
      current.teardownAttempt === attempt &&
      current.ownerThreadId === row.ownerThreadId &&
      getEnvironmentProvider(row.environmentProviderId!)?.pluginId ===
        record.pluginId
    );
  };

  await withHostCleanup(deps, row.hostId, async () => {
    if (!currentRemoval()) return;

    try {
      if (row.providerOwnsPath && row.hostId !== null && row.path !== null) {
        await runEnvironmentHook(deps, {
          projectId: row.projectId,
          id: teardownHookId(row),
          hostId: row.hostId,
          path: row.path,
          kind: "teardown",
          resumeOnly,
          report: {
            step: () => undefined,
            log: (text) =>
              deps.logger.warn(
                { environmentId, text },
                "Environment teardown hook",
              ),
          },
          signal,
        });
      }

      if (!currentRemoval()) return;

      const invocation = await invokeEnvironmentProvider(
        record,
        "environment remove",
        () =>
          record.provider.remove({
            environment:
              row.ownerThreadId !== null
                ? null
                : toEnvironmentResponse(deps.db, row),
            hostId: row.hostId,
            path: row.path,
            pathKey: row.environmentProviderInstanceKey ?? row.id,
            resource: row.resource,
            attempt,
            report: emptyReporter(),
            signal,
          }),
      );

      if (!currentRemoval()) return;

      if (!invocation.ok) throw new Error(invocation.error);

      if (invocation.value === null)
        throw new Error("The environment provider became unavailable.");
      const result = removeResultSchema.parse(invocation.value);

      if (result.status === "failed") {
        writeEnvironment(
          deps,
          environmentId,
          teardownFailure(environmentId, attempt, result.message),
        );

        return;
      }

      deps.db.transaction(() => {
        writeEnvironment(deps, environmentId, {
          teardownStatus: "removed",
          teardownMessage: null,
          claimPath: null,
          resource: null,
          retireAt: null,
        });
        applyLoggedEnvironmentLifecycleEvent(deps, {
          environmentId,
          event: { type: "destroy.recorded" },
        });
      });
      emitPluginEnvironmentRemoved({
        environmentId,
        removedAt: Date.now(),
        hostId: row.hostId,
        path: row.path,
        providerOwnedPath: row.providerOwnsPath,
      });
    } catch (error) {
      if (!currentRemoval()) return;
      writeEnvironment(
        deps,
        environmentId,
        error instanceof UnknownEnvironmentHookOutcomeError
          ? unknownHookFailure(environmentId)
          : teardownFailure(environmentId, attempt, errorMessage(error)),
      );
    }
  });
}

function publishCleanup(deps: Deps, row: EnvironmentRow) {
  const threadId = row.ownerThreadId;

  if (!threadId) return;
  const returned = getReturnedStart(deps.db, threadId);

  if (
    returned?.workspace?.id !== row.id ||
    returned.workspace.attempt !== row.attempt
  )
    return;

  deps.hub.notifyThread(
    threadId,
    ["work-changed", "queue-changed"],
    audienceForThread(deps.db, threadId),
  );

  if (!returned.cleanup)
    requestQueuedMessageDispatch(deps, { kind: "thread-ready", threadId });
}

async function removeEnvironment(
  deps: Deps,
  environmentId: string,
): Promise<void> {
  const map = perDbRegistry(environmentOperations, deps.db);
  const active = map.get(environmentId);

  if (active?.kind === "remove") return active.done;

  if (active?.removal) return active.removal;
  const captured = getEnvironment(deps.db, environmentId);

  if (!captured || captured.teardownStatus === "removed") return;

  const sameAttempt = () => {
    const row = getEnvironment(deps.db, environmentId);

    return (
      row !== null &&
      sameEnvironmentAttempt(row, captured) &&
      row.ownerThreadId === captured.ownerThreadId &&
      row.teardownAttempt === captured.teardownAttempt
    );
  };

  const start = () => {
    if (!sameAttempt()) return;

    return runTrackedOperation({
      kind: "remove",
      map,
      key: environmentId,
      run: (signal) =>
        withEnvironmentCleanupSlot(deps.db, captured.hostId, async () => {
          if (sameAttempt())
            await sweepProviderEnvironmentInSlot(deps, environmentId, signal);
        }),
    }).done;
  };

  try {
    if (!active) return await start();

    active.removal = active.done.then(start);

    if (active.kind === "create" && captured.teardownStatus === "running")
      active.controller.abort();

    await active.removal;
  } finally {
    if (captured.ownerThreadId) {
      const latest = getEnvironment(deps.db, environmentId);

      if (
        latest?.teardownAttempt !== captured.teardownAttempt ||
        latest?.updatedAt !== captured.updatedAt ||
        latest?.teardownStatus !== captured.teardownStatus ||
        latest?.ownerThreadId !== captured.ownerThreadId
      )
        publishCleanup(deps, captured);
    }
  }
}

async function sweepProviderEnvironmentInSlot(
  deps: Deps,
  environmentId: string,
  signal: AbortSignal,
): Promise<void> {
  let row = getEnvironment(deps.db, environmentId);

  if (
    isPrivateEnvironment(environmentId) ||
    row === null ||
    row.environmentProviderId === null ||
    row.teardownStatus === "removed"
  )
    return;
  const environmentProviderId = row.environmentProviderId;
  const machineRemoving = getHost(deps.db, row.hostId)?.phase === "removing";

  const shared =
    !machineRemoving && environmentHasLiveThreads(deps.db, environmentId);

  if (
    !machineRemoving &&
    row.ownerThreadId !== null &&
    row.teardownStatus !== null &&
    (shared ||
      (row.status === "ready" &&
        row.path !== null &&
        getReturnedStart(deps.db, row.ownerThreadId)?.workspace?.id !== row.id))
  ) {
    const released = {
      ownerThreadId: null,
      claimPath: null,
      retireAt: null,
      teardownStatus: null,
    };

    writeEnvironment(deps, environmentId, released);
    row = { ...row, ...released };
  }

  const cancelled = row.ownerThreadId !== null && row.teardownStatus !== null;

  if (!cancelled && row.ownerThreadId !== null) return;
  const record = getEnvironmentProvider(environmentProviderId);

  if (record === undefined) return;
  const now = Date.now();

  if (shared) {
    if (row.teardownStatus === "running" && row.status === "ready")
      writeEnvironment(deps, environmentId, {
        teardownStatus: null,
        retireAt: null,
      });
    else if (row.retireAt !== null && row.teardownStatus === null)
      writeEnvironment(deps, environmentId, { retireAt: null });

    return;
  }

  if (record.pluginId !== row.environmentProviderPluginId) {
    if (row.teardownMessage !== PROVIDER_OWNER_MISMATCH_MESSAGE)
      writeEnvironment(deps, environmentId, {
        teardownStatus: "failed",
        teardownMessage: PROVIDER_OWNER_MISMATCH_MESSAGE,
      });

    return;
  }

  if (
    row.teardownStatus === "failed" &&
    row.retireAt === null &&
    (row.teardownAttempt >= MAX_REMOVE_ATTEMPTS ||
      hasUnfinishedEnvironmentHook(deps, teardownHookId(row)))
  )
    return;

  if (row.retireAt === null) {
    if (
      !cancelled &&
      record.provider.policy.retireGraceMs === null &&
      row.status !== "destroyed"
    )
      return;

    const retireAt =
      row.status === "destroyed" || cancelled
        ? now
        : now + (record.provider.policy.retireGraceMs ?? 0);

    writeEnvironment(deps, environmentId, { retireAt });
    row = { ...row, retireAt };
  }

  if (row.retireAt !== null && row.retireAt > now) return;

  if (!requestEnvironmentRemoval(deps, environmentId)) return;

  row = getEnvironment(deps.db, environmentId);

  if (row === null || row.teardownStatus === "removed") return;

  if (
    row.teardownStatus === "failed" &&
    row.retireAt !== null &&
    row.retireAt > now
  )
    return;

  const attempt =
    row.teardownStatus === "running" && row.teardownAttempt > 0
      ? row.teardownAttempt
      : row.teardownAttempt + 1;

  applyLoggedEnvironmentLifecycleEvent(deps, {
    environmentId,
    event: { type: "teardown.started" },
  });
  writeEnvironment(deps, environmentId, {
    teardownStatus: "running",
    teardownAttempt: attempt,
    teardownMessage: null,
  });
  publishCleanup(deps, row);
  await runRemove(
    deps,
    environmentId,
    attempt,
    row.teardownAttempt > 0,
    signal,
  );
}

export function cleanupEnvironment(
  deps: Deps,
  environmentId: string,
  options: { hookStopped: boolean },
): boolean {
  const row = getEnvironment(deps.db, environmentId);

  if (
    row === null ||
    row.environmentProviderId === null ||
    !row.providerOwnsPath ||
    environmentHasLiveThreads(deps.db, environmentId)
  )
    return false;

  if (row.teardownStatus === "removed") return true;

  if (options.hookStopped && row.teardownStatus === "failed")
    abandonUnknownEnvironmentHook(deps, teardownHookId(row));
  writeEnvironment(deps, environmentId, { retireAt: Date.now() });
  void sweepProviderEnvironment(deps, environmentId).catch((error) => {
    deps.logger.warn(
      { environmentId, error: errorMessage(error) },
      "Environment removal will retry",
    );
  });

  return true;
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export async function sweepProviderLifecycles(
  deps: Deps,
  options: { background?: boolean } = {},
): Promise<void> {
  const pending: Promise<void>[] = [];

  for (const record of listEnvironmentProviders()) {
    for (const row of listProviderLifecycleEnvironments(
      deps.db,
      record.provider.id,
      {
        pluginId: record.pluginId,
        teardownMessage: PROVIDER_OWNER_MISMATCH_MESSAGE,
      },
    )) {
      const active = perDbRegistry(environmentOperations, deps.db).get(row.id);

      if (
        options.background &&
        (active?.kind === "remove" || active?.removal)
      ) {
        const staleAt =
          Math.max(row.updatedAt, row.retireAt ?? 0) +
          ENVIRONMENT_HOOK_TIMEOUT_MS;

        if (
          row.ownerThreadId &&
          Date.now() >= staleAt &&
          active.staleAt !== staleAt
        ) {
          active.staleAt = staleAt;
          publishCleanup(deps, row);
        }

        continue;
      }

      if (
        options.background &&
        row.teardownStatus === "failed" &&
        row.retireAt !== null &&
        row.retireAt > Date.now() &&
        row.environmentProviderPluginId === record.pluginId
      )
        continue;

      pending.push(
        sweepProviderEnvironment(deps, row.id).catch((error) => {
          deps.logger.warn(
            { environmentId: row.id, error: errorMessage(error) },
            "Environment removal will retry",
          );
        }),
      );

      if (pending.length % PROVIDER_LIFECYCLE_SWEEP_YIELD_INTERVAL === 0)
        await yieldToEventLoop();
    }

    await yieldToEventLoop();
  }

  if (!options.background) await Promise.all(pending);
  releaseFinishedEnvironmentPreparationOwners(deps.db);
}

export function providerEnvironmentHasPendingWork(
  db: DbConnection | DbTransaction,
  threadId: string,
): boolean {
  const row = getPreparingEnvironment(db, threadId);

  if (row === null) return false;

  return row.teardownStatus !== "removed";
}

export function refreshProviderRetirement(
  deps: {
    db: DbConnection | DbTransaction;
    hub: Pick<Deps["hub"], "notifyEnvironment">;
  },
  environmentId: string,
): void {
  const row = getEnvironment(deps.db, environmentId);

  if (
    row === null ||
    row.environmentProviderId === null ||
    row.teardownStatus !== null
  )
    return;
  const provider = getEnvironmentProvider(row.environmentProviderId);

  if (provider === undefined) return;
  const grace = provider.provider.policy.retireGraceMs;

  const retireAt =
    grace === null || environmentHasLiveThreads(deps.db, environmentId)
      ? null
      : (row.retireAt ?? Date.now() + grace);

  if (row.retireAt === retireAt) return;
  deps.db
    .update(environments)
    .set({ retireAt })
    .where(eq(environments.id, environmentId))
    .run();
  deps.hub.notifyEnvironment(
    environmentId,
    ["metadata-changed"],
    audienceForEnvironment(deps.db, environmentId),
  );
}

type EnvironmentProvisionCommand =
  HostDaemonCommandForType<"environment.attach">;

type EnvironmentProvisionCommandResultReport =
  CommandResultReportForType<"environment.attach">;

type EnvironmentProvisionCancelCommand =
  HostDaemonCommandForType<"environment.attach.cancel">;

type EnvironmentProvisionCancelCommandResultReport =
  CommandResultReportForType<"environment.attach.cancel">;

interface EnvironmentProvisionReadDeps {
  db: DbQueryConnection;
}

interface EnvironmentProvisionWriteDeps extends EnvironmentProvisionReadDeps {
  db: DbConnection | DbTransaction;
  hub: DbNotifier;
}

interface EnvironmentProvisionTransactionDeps extends EnvironmentProvisionWriteDeps {
  db: DbTransaction;
  logger: AppDeps["logger"];
  pendingInteractions: AppDeps["pendingInteractions"];
}

interface AdvanceEnvironmentProvisioningArgs {
  removal?: boolean;
  threadId?: string;
  creation?: {
    record: PluginEnvironmentProviderRecord;
    context?: ProviderOperationContext;
  };
  environmentId: string | null | undefined;
  request?: EnvironmentProvisionRequest | null;
}

interface SettleEnvironmentProvisionCommandResultArgs {
  command: EnvironmentProvisionCommand;
  deps: EnvironmentProvisionTransactionDeps;
  execution: HostDaemonCommandExecutionRecord;
  report: EnvironmentProvisionCommandResultReport;
}

interface SettleEnvironmentProvisionCancelCommandResultArgs {
  command: EnvironmentProvisionCancelCommand;
  deps: EnvironmentProvisionTransactionDeps;
  execution: HostDaemonCommandExecutionRecord;
  report: EnvironmentProvisionCancelCommandResultReport;
}

interface FailEnvironmentProvisioningDurablyArgs {
  environmentId: string;
  errorCode: string;
  failureEntry: ProvisioningTranscriptEntry;
  failureReason: string;
  provisioningId: string;
}

interface StartTrackedEnvironmentProvisionCommandArgs {
  environment: EnvironmentRow;
  request: EnvironmentProvisionRequest;
}

interface SettleEnvironmentProvisionOutcomeArgs extends SettleEnvironmentProvisionCommandResultArgs {
  headSha: string | null;
  initiatorStreamed: boolean;
  mergeBaseBranch: string | null;
}

interface InterruptUnrecoverableEnvironmentProvisioningArgs {
  environmentId: string;
  reason: string;
}

interface InterruptEnvironmentProvisioningForHostArgs {
  hostId: string;
  reason: string;
}

interface LiveEnvironmentThread {
  environmentId: string | null;
  id: string;
  status: ThreadStatus;
}

interface StopRequestedEnvironmentProvisionThread {
  id: string;
  status: ThreadStatus;
}

interface AppendThreadProvisioningEventToEnvironmentThreadsArgs {
  entries: ProvisioningTranscriptEntry[];
  environmentId: string;
  fallbackProvisioningId: string;
  status: SystemThreadProvisioningStatus;
  threads?: LiveEnvironmentThread[];
}

function listLiveEnvironmentThreads(
  deps: EnvironmentProvisionReadDeps,
  environmentId: string,
): LiveEnvironmentThread[] {
  return deps.db
    .select({
      environmentId: threads.environmentId,
      id: threads.id,
      status: threads.status,
    })
    .from(threads)
    .where(
      and(eq(threads.environmentId, environmentId), isNull(threads.deletedAt)),
    )
    .all();
}

function listStopRequestedEnvironmentProvisionThreads(
  deps: EnvironmentProvisionReadDeps,
  environmentId: string,
): StopRequestedEnvironmentProvisionThread[] {
  return deps.db
    .select({
      id: threads.id,
      status: threads.status,
    })
    .from(threads)
    .where(
      and(
        eq(threads.environmentId, environmentId),
        eq(threads.status, "stopping"),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
      ),
    )
    .all();
}

function resolveLiveThreadProvisioningId(
  deps: EnvironmentProvisionReadDeps,
  thread: LiveEnvironmentThread,
  fallbackProvisioningId: string,
): string {
  const context = getThreadProvisionContext(deps.db, thread.id);

  if (context?.state.environmentId === thread.environmentId) {
    return context.state.provisioningId;
  }

  return fallbackProvisioningId;
}

function appendThreadProvisioningEventToEnvironmentThreadsInTransaction(
  deps: EnvironmentProvisionTransactionDeps,
  args: AppendThreadProvisioningEventToEnvironmentThreadsArgs,
): void {
  const liveThreads =
    args.threads ?? listLiveEnvironmentThreads(deps, args.environmentId);

  for (const thread of liveThreads) {
    const provisioningId = resolveLiveThreadProvisioningId(
      deps,
      thread,
      args.fallbackProvisioningId,
    );

    appendThreadProvisioningEventInTransaction(deps.db, {
      entries: args.entries,
      environmentId: args.environmentId,
      provisioningId,
      status: args.status,
      threadId: thread.id,
    });
    deps.hub.notifyThread(
      thread.id,
      ["events-appended"],
      audienceForThread(deps.db, thread.id),
      {
        timelineSequence: getLatestThreadSequence(deps.db, {
          threadId: thread.id,
        }),
        eventTypes: ["system/thread-provisioning"],
      },
    );
  }
}

function hasActiveThreadProvisioningContext(
  deps: EnvironmentProvisionReadDeps,
  thread: LiveEnvironmentThread,
): boolean {
  const context = getThreadProvisionContext(deps.db, thread.id);

  return context?.state.environmentId === thread.environmentId;
}

function shouldPreserveThreadProvisionCancellationOutcome(
  deps: EnvironmentProvisionReadDeps,
  args: { provisioningId: string; thread: LiveEnvironmentThread },
): boolean {
  if (args.thread.status === "stopping") return true;

  return (
    deps.db
      .select({ id: events.id })
      .from(events)
      .where(
        and(
          eq(events.threadId, args.thread.id),
          eq(events.type, "system/thread-provisioning"),
          sql`json_extract(${events.data}, '$.status') = 'cancelled'`,
          or(
            sql`json_extract(${events.data}, '$.provisioningId') = ${args.provisioningId}`,
            sql`${events.sequence} = (select max(last.sequence) from events last where last.thread_id = ${args.thread.id} and last.environment_id = ${args.thread.environmentId} and last.type = 'system/thread-provisioning')`,
          ),
        ),
      )
      .limit(1)
      .get() !== undefined
  );
}

function recordEnvironmentProvisioningFailureInTransaction(
  deps: EnvironmentProvisionTransactionDeps,
  args: FailEnvironmentProvisioningDurablyArgs,
): CommandResultPostCommitAction[] {
  const environment = getEnvironment(deps.db, args.environmentId);

  if (!environment) {
    return [];
  }

  const liveThreads = listLiveEnvironmentThreads(deps, environment.id);

  const failureThreads = liveThreads.filter(
    (thread) =>
      !shouldPreserveThreadProvisionCancellationOutcome(deps, {
        provisioningId: args.provisioningId,
        thread,
      }),
  );

  if (failureThreads.length === 0 && liveThreads.length > 0) {
    if (environment.status === "destroyed") return [];

    const outcome = applyLoggedEnvironmentLifecycleEventInTransaction(deps, {
      environmentId: environment.id,
      event: { type: "provision.cancelled" },
    });

    if (outcome.applied)
      deps.hub.notifyEnvironment(
        environment.id,
        outcome.changes,
        audienceForEnvironment(deps.db, environment.id),
      );

    return [];
  }

  const failureOutcome = applyLoggedEnvironmentLifecycleEventInTransaction(
    deps,
    {
      environmentId: environment.id,
      event: { type: "provision.failed" },
    },
  );

  if (failureOutcome.applied) {
    deps.hub.notifyEnvironment(
      environment.id,
      failureOutcome.changes,
      audienceForEnvironment(deps.db, environment.id),
    );
  }

  appendThreadProvisioningEventToEnvironmentThreadsInTransaction(deps, {
    environmentId: environment.id,
    fallbackProvisioningId: args.provisioningId,
    status: "failed",
    threads: failureThreads,
    entries: [args.failureEntry],
  });

  const actions: CommandResultPostCommitAction[] = [];

  for (const thread of failureThreads) {
    clearThreadProvisionSchedule(thread.id);

    const returned = requeueFailedOverflow(deps, thread.id, environment.id, {
      stage: "attach",
      code: args.errorCode,
      detail: args.failureReason,
    });

    if (returned) {
      actions.push({ run: (next) => resumeReturnedOverflow(next, returned) });
      continue;
    }

    appendSystemErrorEventInTransaction(deps, {
      threadId: thread.id,
      environmentId: environment.id,
      code: "thread_provisioning_failed",
      message: "Provisioning thread failed",
      detail: args.failureReason,
      scope: threadScope(),
    });

    const outcome = applyLoggedThreadLifecycleEventInTransaction(
      deps,
      {
        event: { type: "run.failed" },
        threadId: thread.id,
      },
      {
        outcome: "failed",
        reason:
          args.failureReason?.trim() || "Environment provisioning failed.",
        errorCode: FAILURE_ERROR_CODES.threadProvisioningFailed,
        summary: null,
      },
    );

    if (outcome.applied) {
      deps.hub.notifyThread(
        thread.id,
        ["status-changed"],
        audienceForThread(deps.db, thread.id),
      );
      actions.push({
        run: (next) => {
          const current = getThread(next.db, thread.id);

          if (current && current.deletedAt === null)
            queueChildSetupFailureNotification(next, current);
        },
      });
    }
  }

  return actions;
}

export function settleEnvironmentProvisionCommandResult(
  args: SettleEnvironmentProvisionCommandResultArgs,
): CommandResultSideEffectsResult {
  return settleEnvironmentProvisionOutcome({
    ...args,
    headSha: null,
    initiatorStreamed: true,
    mergeBaseBranch:
      getEnvironment(args.deps.db, args.command.environmentId)
        ?.mergeBaseBranch ?? null,
  });
}

function settleEnvironmentProvisionOutcome(
  args: SettleEnvironmentProvisionOutcomeArgs,
): CommandResultSideEffectsResult {
  const postCommitActions: CommandResultPostCommitAction[] = [];
  const initiator = args.command.initiator;

  if (
    args.report.ok &&
    args.command.directoryIdentity !== undefined &&
    initiator
  ) {
    const current = getThreadProvisionContext(args.deps.db, initiator.threadId);

    if (current?.state.provisioningId !== initiator.provisioningId)
      return emptyCommandResultSideEffects();
    const checkout = current.request.checkout;

    if (
      checkout?.placement.kind !== "verified" ||
      checkout.placement.directoryIdentity !== args.command.directoryIdentity ||
      checkout.hostId !== args.execution.hostId ||
      !areHostPathsEqual(checkout.path, args.command.path) ||
      !areHostPathsEqual(checkout.path, args.report.result.path) ||
      !args.report.result.isGitRepo
    ) {
      return settleEnvironmentProvisionOutcome({
        ...args,
        report: {
          type: "environment.attach",
          ok: false,
          executionId: args.report.executionId,
          completedAt: args.report.completedAt,
          errorCode: "checkout_changed",
          errorMessage:
            "The attached checkout differs from the confirmed folder. Check again.",
        },
      });
    }
  }

  if (!initiator && !args.report.ok) {
    const outcome = applyLoggedEnvironmentLifecycleEventInTransaction(
      args.deps,
      {
        environmentId: args.command.environmentId,
        event: { type: "provision.failed" },
      },
    );

    if (outcome.applied) {
      args.deps.hub.notifyEnvironment(
        args.command.environmentId,
        outcome.changes,
        audienceForEnvironment(args.deps.db, args.command.environmentId),
      );
    }

    return emptyCommandResultSideEffects();
  }

  const boundThreads = args.deps.db
    .select()
    .from(threads)
    .where(eq(threads.environmentId, args.command.environmentId))
    .all();

  if (args.report.ok) {
    recordProvisionedEnvironmentWorkspace(
      args.deps.db,
      args.deps.hub,
      args.command.environmentId,
      {
        path: args.report.result.path,
        isGitRepo: args.report.result.isGitRepo,
        isWorktree: args.report.result.isWorktree,
        branchName: args.report.result.branchName,
        defaultBranch: args.report.result.defaultBranch,
        ...(args.mergeBaseBranch === null
          ? {}
          : { baseBranch: null, mergeBaseBranch: args.mergeBaseBranch }),
      },
    );

    const provisionedOutcome =
      applyLoggedEnvironmentLifecycleEventInTransaction(args.deps, {
        environmentId: args.command.environmentId,
        event: { type: "provision.succeeded" },
      });

    if (provisionedOutcome.applied) {
      args.deps.hub.notifyEnvironment(
        args.command.environmentId,
        provisionedOutcome.changes,
        audienceForEnvironment(args.deps.db, args.command.environmentId),
      );
    }

    args.deps.hub.notifyEnvironment(
      args.command.environmentId,
      ["work-status-changed"],
      audienceForEnvironment(args.deps.db, args.command.environmentId),
    );

    if (!initiator) {
      return emptyCommandResultSideEffects();
    }

    const environmentProvisioningId = initiator.provisioningId;

    const cwdBranchEntries = buildCwdBranchEntries({
      path: args.report.result.path,
      branchName: args.report.result.branchName,
      headSha: args.headSha,
    });

    for (const thread of boundThreads) {
      if (thread.deletedAt !== null) {
        finalizeStoppedThreadInTransaction(args.deps, {
          threadId: thread.id,
        });
        continue;
      }

      if (
        thread.archivedAt !== null ||
        shouldPreserveThreadProvisionCancellationOutcome(args.deps, {
          provisioningId: environmentProvisioningId,
          thread,
        })
      ) {
        continue;
      }

      const entries =
        thread.id === initiator.threadId && args.initiatorStreamed
          ? []
          : cwdBranchEntries;

      if (!hasActiveThreadProvisioningContext(args.deps, thread)) {
        appendThreadProvisioningEventInTransaction(args.deps.db, {
          threadId: thread.id,
          environmentId: args.command.environmentId,
          provisioningId: environmentProvisioningId,
          status: thread.status === "starting" ? "active" : "completed",
          entries,
        });
        args.deps.hub.notifyThread(
          thread.id,
          ["events-appended"],
          audienceForThread(args.deps.db, thread.id),
          {
            timelineSequence: getLatestThreadSequence(args.deps.db, {
              threadId: thread.id,
            }),
            eventTypes: ["system/thread-provisioning"],
          },
        );
        continue;
      }

      ensureWorkspaceReadyEventInTransaction(args.deps, {
        threadId: thread.id,
        environmentId: args.command.environmentId,
        entries,
      });
      postCommitActions.push({
        run: (deps) => advanceThreadProvisioning(deps, { threadId: thread.id }),
      });
    }

    return { postCommitActions };
  }

  if (!initiator) {
    return emptyCommandResultSideEffects();
  }

  const environmentProvisioningId = initiator.provisioningId;

  const actions = recordEnvironmentProvisioningFailureInTransaction(args.deps, {
    environmentId: args.command.environmentId,
    errorCode: args.report.errorCode,
    failureReason: args.report.errorMessage,
    provisioningId: environmentProvisioningId,
    failureEntry: {
      type: "step",
      key: "workspace-failed",
      text: "Workspace setup failed",
      status: "failed",
      startedAt: args.execution.createdAt,
      metadata: { durationMs: Date.now() - args.execution.createdAt },
    },
  });

  postCommitActions.push(...actions);

  return { postCommitActions };
}

export function settleEnvironmentProvisionCancelCommandResult(
  args: SettleEnvironmentProvisionCancelCommandResultArgs,
): CommandResultSideEffectsResult {
  const stoppedThreads = listStopRequestedEnvironmentProvisionThreads(
    args.deps,
    args.command.environmentId,
  );

  if (!args.report.ok) {
    const environment = getEnvironment(
      args.deps.db,
      args.command.environmentId,
    );

    args.deps.logger.warn(
      {
        activeProvisionState:
          environment?.status === "provisioning" ? "provisioning" : null,
        executionId: args.execution.id,
        environmentId: args.command.environmentId,
        errorCode: args.report.errorCode,
        errorMessage: args.report.errorMessage,
        stoppedThreadCount: stoppedThreads.length,
        stoppedThreadIds: stoppedThreads.map((thread) => thread.id),
      },
      "Environment provision cancel command failed",
    );

    if (!environment || stoppedThreads.length === 0) {
      return emptyCommandResultSideEffects();
    }

    return {
      postCommitActions: [
        {
          run: (deps) => {
            for (const thread of stoppedThreads) {
              requestThreadStopForCurrentState(
                deps,
                {
                  environmentId: args.command.environmentId,
                  id: thread.id,
                  status: thread.status,
                },
                {
                  hostId: environment.hostId,
                  id: environment.id,
                },
              );
            }
          },
        },
      ],
    };
  }

  const postCommitActions: CommandResultPostCommitAction[] = [];

  const cancelledOutcome = applyLoggedEnvironmentLifecycleEventInTransaction(
    args.deps,
    {
      environmentId: args.command.environmentId,
      event: { type: "provision.cancelled" },
    },
  );

  if (cancelledOutcome.applied) {
    args.deps.hub.notifyEnvironment(
      args.command.environmentId,
      cancelledOutcome.changes,
      audienceForEnvironment(args.deps.db, args.command.environmentId),
    );
  }

  for (const thread of stoppedThreads) {
    finalizeStoppedThreadInTransaction(args.deps, {
      threadId: thread.id,
    });
  }

  return { postCommitActions };
}

function interruptUnrecoverableEnvironmentProvisioning(
  deps: CommandResultSideEffectsDeps,
  args: InterruptUnrecoverableEnvironmentProvisioningArgs,
): void {
  const environment = getEnvironment(deps.db, args.environmentId);

  if (!environment || environment.status !== "provisioning") {
    return;
  }

  const now = Date.now();

  const actions = deps.db.transaction(
    (tx) => {
      return recordEnvironmentProvisioningFailureInTransaction(
        {
          ...deps,
          db: tx,
        },
        {
          environmentId: environment.id,
          errorCode: "provisioning_interrupted",
          failureReason: args.reason,
          provisioningId: `env-${environment.id}-interrupted`,
          failureEntry: {
            type: "step",
            key: "workspace-failed",
            text: "Workspace setup interrupted",
            status: "failed",
            startedAt: now,
            metadata: { durationMs: 0 },
          },
        },
      );
    },
    { behavior: "immediate" },
  );

  for (const action of actions) void action.run(deps);
}

export function interruptEnvironmentProvisioningForHost(
  deps: CommandResultSideEffectsDeps,
  args: InterruptEnvironmentProvisioningForHostArgs,
): void {
  const environmentIds = deps.db
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.hostId, args.hostId),
        eq(environments.status, "provisioning"),
      ),
    )
    .all();

  for (const environment of environmentIds) {
    interruptUnrecoverableEnvironmentProvisioning(deps, {
      environmentId: environment.id,
      reason: args.reason,
    });
  }
}

export async function resumeEnvironmentProvisioningForHost(
  deps: CommandResultSideEffectsDeps,
  args: { hostId: string },
): Promise<void> {
  const environmentIds = deps.db
    .select({ id: environments.id })
    .from(environments)
    .where(
      and(
        eq(environments.hostId, args.hostId),
        eq(environments.status, "provisioning"),
      ),
    )
    .all();

  for (const environment of environmentIds) {
    await advanceEnvironmentProvisioning(deps, {
      environmentId: environment.id,
    });
  }
}

async function verifiedAttachCommand(
  deps: CommandResultSideEffectsDeps,
  hostId: string,
  command: EnvironmentProvisionCommand,
) {
  const { initiator } = command;

  if (!initiator) return command;
  const context = getThreadProvisionContext(deps.db, initiator.threadId);
  const checkout = context?.request.checkout;

  if (!checkout || checkout.environmentProviderId !== "project-checkout")
    return command;
  const thread = getThread(deps.db, initiator.threadId);

  if (
    !thread ||
    thread.deletedAt !== null ||
    thread.status !== "starting" ||
    context?.state.provisioningId !== initiator.provisioningId ||
    checkout.placement.kind !== "verified" ||
    hostId !== checkout.hostId ||
    !areHostPathsEqual(command.path, checkout.path)
  )
    throw new Error("Checkout setup is no longer current.");

  const verified = await verifyProjectCheckout(deps, {
    hostId,
    projectId: thread.projectId,
    ownerUserId: thread.ownerUserId,
    path: checkout.path,
  });

  if (
    verified.source.id !== checkout.placement.sourceId ||
    verified.fingerprint !== checkout.placement.fingerprint ||
    verified.directoryIdentity !== checkout.placement.directoryIdentity ||
    getThreadProvisionContext(deps.db, initiator.threadId)?.state
      .provisioningId !== initiator.provisioningId ||
    getThread(deps.db, initiator.threadId)?.status !== "starting"
  )
    throw new Error(
      "The checkout changed before attachment. Check the folder again.",
    );

  return { ...command, directoryIdentity: verified.directoryIdentity };
}

export async function runTrackedEnvironmentAttach(
  deps: CommandResultSideEffectsDeps,
  args: {
    hostId: string;
    command: EnvironmentProvisionRequest["command"];
    timeoutMs: number;
  },
): Promise<void> {
  const operation = runTrackedOperation({
    kind: "attach",
    map: perDbRegistry(environmentOperations, deps.db),
    key: args.command.environmentId,
    run: async () => {
      const command = await verifiedAttachCommand(
        deps,
        args.hostId,
        args.command,
      );

      await runLiveHostCommand(deps, { ...args, command });
    },
  });

  await operation.done;
}

async function runEnvironmentProvisionCommand(
  deps: CommandResultSideEffectsDeps,
  args: StartTrackedEnvironmentProvisionCommandArgs,
): Promise<void> {
  let command: EnvironmentProvisionCommand;

  try {
    command = await verifiedAttachCommand(
      deps,
      args.environment.hostId,
      args.request.command,
    );
  } catch (error) {
    if (!isHostUnavailableApiError(error))
      interruptUnrecoverableEnvironmentProvisioning(deps, {
        environmentId: args.environment.id,
        reason:
          "The checkout could not be verified before attachment. Check the folder again.",
      });

    return;
  }

  const execution = createLiveHostCommandExecution(args.environment.hostId);
  await runLiveHostCommand(deps, {
    command,
    execution,
    hostId: args.environment.hostId,
    preserveOnHostUnavailable: true,
    timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
  }).catch((error) => {
    if (error instanceof Error && isHostUnavailableApiError(error)) {
      deps.logger.info(
        {
          commandType: args.request.command.type,
          environmentId: args.environment.id,
          executionId: execution.id,
          hostId: args.environment.hostId,
        },
        "Environment provisioning waiting for host reconnect",
      );

      return;
    }

    const expectedErrorFields =
      error instanceof Error
        ? expectedLiveHostCommandErrorLogFields(error)
        : null;

    if (expectedErrorFields !== null) {
      deps.logger.debug(
        {
          commandType: args.request.command.type,
          environmentId: args.environment.id,
          ...expectedErrorFields,
          executionId: execution.id,
          hostId: args.environment.hostId,
          initiatorThreadId: args.request.command.initiator?.threadId ?? null,
          provisioningId:
            args.request.command.initiator?.provisioningId ?? null,
        },
        "Live environment provisioning cancelled",
      );

      return;
    }

    deps.logger.warn(
      {
        commandType: args.request.command.type,
        err: error,
        environmentId: args.environment.id,
        executionId: execution.id,
        hostId: args.environment.hostId,
      },
      "Live environment provision command failed",
    );
  });
}

function recoverEnvironmentProvisionRequest(
  deps: CommandResultSideEffectsDeps,
  environment: EnvironmentRow,
): EnvironmentProvisionRequest | null {
  if (environment.path === null) return null;

  const owners = deps.db
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.environmentId, environment.id),
        eq(threads.status, "starting"),
        isNull(threads.archivedAt),
        isNull(threads.deletedAt),
      ),
    )
    .all();

  for (const owner of owners) {
    const context = getThreadProvisionContext(deps.db, owner.id);

    if (context?.state.environmentId !== environment.id) continue;

    return {
      command: buildEnvironmentProvisionCommand({
        environmentId: environment.id,
        hostId: environment.hostId,
        initiator: {
          threadId: owner.id,
          provisioningId: context.state.provisioningId,
        },
        path: environment.path,
        setupScriptTimeoutMs: environment.providerOwnsPath
          ? ENVIRONMENT_HOOK_TIMEOUT_MS
          : null,
      }),
    };
  }

  return null;
}

function awaitMachineReconnect(deps: Deps, row: EnvironmentRow): boolean {
  const host = getHost(deps.db, row.hostId);

  if (
    host === null ||
    host.phase !== "active" ||
    findHostDataDir(deps, host.id) !== null
  )
    return false;
  provisioningReporter(deps, row).step(`Waiting for ${host.name} to reconnect`);

  return true;
}

export async function advanceEnvironmentProvisioning(
  deps: CommandResultSideEffectsDeps,
  args: AdvanceEnvironmentProvisioningArgs,
): Promise<void> {
  if (!args.environmentId || isPrivateEnvironment(args.environmentId)) return;
  let environment = getEnvironment(deps.db, args.environmentId);

  if (environment === null) return;
  const map = perDbRegistry(environmentOperations, deps.db);

  if (
    args.threadId !== undefined &&
    environment.ownerThreadId !== null &&
    environment.ownerThreadId !== args.threadId
  ) {
    if (
      environment.status === "ready" &&
      getThread(deps.db, args.threadId)?.environmentId === environment.id
    )
      return;
    assertEnvironmentPathAvailable(deps, {
      ...environment,
      threadId: args.threadId,
    });
  }

  if (
    args.removal ||
    (environment.teardownStatus !== null &&
      environment.teardownStatus !== "removed")
  ) {
    await removeEnvironment(deps, environment.id);

    return;
  }

  if (
    environment.status === "provisioning" &&
    listStopRequestedEnvironmentProvisionThreads(deps, environment.id).length >
      0 &&
    !listLiveEnvironmentThreads(deps, environment.id).some(
      (thread) => thread.status === "starting",
    )
  ) {
    const row = environment;

    const cancel = () =>
      runLiveHostCommand(deps, {
        command: { type: "environment.attach.cancel", environmentId: row.id },
        hostId: row.hostId,
        timeoutMs: LIVE_DAEMON_COMMAND_TIMEOUT_MS,
      })
        .then(() => {})
        .catch((error) =>
          deps.logger.warn(
            { environmentId: row.id, error },
            "Environment cancellation failed",
          ),
        );

    const active = map.get(row.id);

    if (active !== undefined) active.cancellation ??= cancel();
    else runTrackedOperation({ kind: "attach", map, key: row.id, run: cancel });

    return;
  }

  if (environment.status === "destroyed") return;

  if (environment.status === "creating" && map.has(environment.id)) return;

  if (environment.status === "creating") {
    const owner =
      environment.ownerThreadId === null
        ? null
        : getThread(deps.db, environment.ownerThreadId);

    const context =
      owner === null ? null : getThreadProvisionContext(deps.db, owner.id);

    const record =
      args.creation?.record ??
      (environment.environmentProviderId === null
        ? undefined
        : getEnvironmentProvider(environment.environmentProviderId));

    if (record === undefined) return;
    const row = environment;

    if (
      context?.request.environmentIntent.type === "provider" &&
      context.request.environmentIntent.machine.type === "existing" &&
      awaitMachineReconnect(deps, row)
    )
      return;

    const operation = runTrackedOperation({
      kind: "create",
      map,
      key: row.id,
      run: async (signal) => {
        let creation: ProviderOperationContext | null;

        try {
          creation =
            args.creation?.context ??
            (owner !== null &&
            context?.request.environmentIntent.type === "provider"
              ? await resolveProviderOperationContext(
                  deps,
                  owner,
                  context.request.environmentIntent,
                  record,
                )
              : null);
        } catch (error) {
          mutateProvisioning(deps, row, ["creating"], (current) => {
            current.status = "error";
            current.statusMessage = errorMessage(error);
          });

          if (row.ownerThreadId !== null)
            requestEnvironmentProvisioningRecheck(row.ownerThreadId);

          return;
        }

        if (creation === null) return;
        await runCreate(deps, record, row, creation, signal);
      },
    });

    void operation.done
      .then(async () => {
        const current =
          row.ownerThreadId === null
            ? null
            : getPreparingEnvironment(deps.db, row.ownerThreadId);

        if (current !== null && current.status !== "creating")
          await advanceEnvironmentProvisioning(deps, {
            environmentId: current.id,
          });
      })
      .catch((error) =>
        deps.logger.warn(
          { environmentId: row.id, error },
          "Environment advancement failed",
        ),
      );

    return;
  }

  if (environment.status === "error") {
    if (
      environment.ownerThreadId !== null ||
      args.threadId === undefined ||
      getThread(deps.db, args.threadId)?.status !== "starting"
    )
      return;

    const outcome = applyLoggedEnvironmentLifecycleEvent(deps, {
      environmentId: environment.id,
      event: { type: "provision.requested" },
    });

    if (!outcome.applied) return;
    writeEnvironment(deps, environment.id, {
      attempt: environment.attempt + 1,
      statusMessage: "Retrying workspace setup",
    });
    environment = getEnvironment(deps.db, environment.id)!;
  }

  const threadId = environment.ownerThreadId ?? args.threadId;

  if (threadId !== undefined && threadId !== null) {
    const context = getThreadProvisionContext(deps.db, threadId);

    if (context === null) return;
    const target = environment;

    const preparation =
      target.ownerThreadId === null
        ? getPreparingEnvironment(deps.db, threadId)
        : target;

    const needsAttachment =
      target.ownerThreadId !== null ||
      preparation?.status === "provisioning" ||
      preparation?.status === "ready" ||
      context.state.environmentId !== target.id ||
      context.request.environmentIntent.type !== "reuse" ||
      context.request.environmentIntent.environmentId !== target.id ||
      getThread(deps.db, threadId)?.environmentId !== target.id;

    if (
      target.status === "ready" &&
      target.ownerThreadId !== null &&
      target.path !== null
    )
      await refreshAttachedEnvironmentBranch(deps, {
        environmentId: target.id,
        hostId: target.hostId,
        path: target.path,
      });
    assertEnvironmentPathAvailable(deps, { ...target, threadId });

    if (needsAttachment) {
      const checkout = context.request.checkout;

      if (
        checkout?.environmentProviderId === "project-checkout" &&
        (checkout.placement.kind !== "verified" ||
          target.hostId !== checkout.hostId ||
          !target.path ||
          !areHostPathsEqual(target.path, checkout.path))
      )
        throw new Error(
          "The workspace no longer matches the selected checkout.",
        );
      deps.db.transaction(
        (tx) => {
          if (
            getThreadProvisionContext(tx, threadId)?.state.provisioningId !==
            context.state.provisioningId
          )
            return;
          updateThread(tx, deps.hub, threadId, { environmentId: target.id });
          markProviderEnvironmentAttached(tx, threadId, target.id);
          context.request.environmentIntent = {
            type: "reuse",
            environmentId: target.id,
          };
          context.state.environmentId = target.id;
          saveThreadProvisionContext({
            replace: false,
            db: tx,
            threadId,
            context,
          });
        },
        { behavior: "immediate" },
      );
      environment = getEnvironment(deps.db, environment.id);

      if (environment === null || environment.ownerThreadId !== null) return;
    }
  }

  if (environment.status === "ready") {
    if (threadId != null && args.threadId === undefined)
      void advanceThreadProvisioning(deps, { threadId });

    return;
  }

  if (
    environment.status !== "provisioning" ||
    map.has(environment.id) ||
    findHostDataDir(deps, environment.hostId) === null
  )
    return;

  const request =
    args.request ?? recoverEnvironmentProvisionRequest(deps, environment);

  if (request === null) {
    interruptUnrecoverableEnvironmentProvisioning(deps, {
      environmentId: environment.id,
      reason:
        "Environment setup did not finish. Retry provisioning to continue.",
    });

    return;
  }

  const row = environment;
  runTrackedOperation({
    kind: "attach",
    map,
    key: row.id,
    run: () =>
      runEnvironmentProvisionCommand(deps, { environment: row, request }),
  });
}

export async function sweepProviderEnvironment(
  deps: Deps,
  environmentId: string,
): Promise<void> {
  await advanceEnvironmentProvisioning(deps, { environmentId, removal: true });
}
