import { isPooledCodexRunToken } from "omnyo-plugin-account-pool/history";
import { beginAntigravityLaunch } from "../antigravity-session-removal.js";
import { removeNativeSessions } from "../native-session-removal.js";
import { removeThreadStorage } from "../thread-storage-removal.js";
import fs from "node:fs/promises";
import type { AgentRuntimeBridgeLaunch } from "@omnyo/agent-runtime";
import { flattenPromptInputGroups } from "@omnyo/domain";
import {
  COMPETING_TURN_ERROR_CODE,
  STEER_UNCONFIRMED_ERROR_CODE,
  TURN_START_UNCONFIRMED_ERROR_CODE,
  type HostDaemonCommandResult,
} from "@omnyo/host-daemon-contract";
import type { RuntimeEntry } from "../runtime-manager.js";
import {
  CommandDispatchError,
  ExpectedCommandDispatchError,
  resolveRuntimeBridgeLaunch,
  type CommandDispatchOptions,
  type CommandOf,
} from "../command-dispatch-support.js";
import {
  requireContainedPath,
  type StagedPromptImage,
  stagePromptAttachmentGroups,
  stagePromptAttachments,
} from "./prompt-attachments.js";
import { providerInstallationGateKey } from "../provider-installation-gate.js";
import { requireResolvedWorkspaceForCommand } from "../workspace-resolution.js";
import {
  currentTurnSubmitTrace,
  markTurnSubmitTraceSpan,
} from "../turn-submit-trace.js";

type TurnSubmitCommand = CommandOf<"turn.submit">;

type ExistingThreadRuntimeCommand =
  | TurnSubmitCommand
  | CommandOf<"thread.goal.clear">;

const TURN_SUBMIT_ACTIVE_TURN_WAIT_MS = 5_000;

const TURN_SUBMIT_STEER_ATTEMPTS = 2;

interface ResumeThreadRuntimeIfMissingArgs {
  command: ExistingThreadRuntimeCommand;
  entry: RuntimeEntry;
  options: CommandDispatchOptions;
}

interface StageThreadCommandInputArgs {
  command: Pick<
    TurnSubmitCommand,
    "input" | "inputGroups" | "requestId" | "threadId"
  >;
  onImageStaged?: (image: StagedPromptImage) => void;
  fetchProjectAttachment: CommandDispatchOptions["fetchProjectAttachment"];
  projectId: string;
  threadStorageRootPath: string;
}

interface StagedThreadCommandInput {
  cleanup: () => Promise<void>;
  input: TurnSubmitCommand["input"];
}

export async function deleteThreadStorage(
  command: CommandOf<"thread.storage.delete">,
  options: CommandDispatchOptions,
) {
  await removeThreadStorage({
    rootPath: options.threadStorageRootPath,
    threadId: command.threadId,
    missingDirectory: "ignore",
  });

  if (command.nativeSessions) {
    try {
      return await removeNativeSessions(
        command.nativeSessions,
        options.dataDir,
        undefined,
        { ...process.env, ...options.runtimeManager.getShellEnv() },
        command.threadId,
      );
    } catch (error) {
      throw new ExpectedCommandDispatchError(
        "native_cleanup_pending",
        error instanceof Error
          ? error.message
          : "Native session cleanup failed",
      );
    }
  }
}

type ThreadStartRuntimeCommand =
  | CommandOf<"thread.start">
  | CommandOf<"thread.rewind.prepare">;

interface RequireSupportedProviderCliArgs {
  command: ThreadStartRuntimeCommand;
  options: CommandDispatchOptions;
}

interface ThreadStartRuntime {
  bridgeReadyAt: number;
  bridgeLaunch: AgentRuntimeBridgeLaunch;
  entry: RuntimeEntry;
}

async function cleanupAfterPostStagingFailure(
  cleanup: () => Promise<void>,
): Promise<void> {
  try {
    await cleanup();
  } catch {}
}

function isUnconfirmedSubmitError(error: unknown): boolean {
  return (
    error instanceof CommandDispatchError &&
    (error.code === STEER_UNCONFIRMED_ERROR_CODE ||
      error.code === TURN_START_UNCONFIRMED_ERROR_CODE)
  );
}

async function requireSupportedProviderCliForThreadStart({
  command,
  options,
}: RequireSupportedProviderCliArgs): Promise<void> {
  if (!command.bridgeLaunch.capabilities.providerInstallation) {
    return;
  }

  const requirement =
    command.type === "thread.rewind.prepare"
      ? ("thread_rewind" as const)
      : undefined;

  await options.refreshShellEnv({ allowStale: true });

  const status = await options.runtimeManager.providerInstallationGate.run(
    providerInstallationGateKey({
      providerId: command.providerId,
      bridgeLaunch: command.bridgeLaunch,
      requirement,
    }),
    async () => {
      const bridgeLaunch = await resolveRuntimeBridgeLaunch(
        command.bridgeLaunch,
        options,
      );

      return options.providerInstallationStatus({
        providerId: command.providerId,
        bridgeLaunch,
        checkUpdates: false,
        ...(requirement !== undefined ? { requirement } : {}),
      });
    },
  );

  if (!status.versionUnsupported) {
    return;
  }

  const currentVersion = status.currentVersion
    ? ` ${status.currentVersion}`
    : "";

  const requiredVersion = status.minimumSupportedVersion ?? "a newer version";
  throw new ExpectedCommandDispatchError(
    "provider_cli_unsupported_version",
    `Provider "${command.providerId}"${currentVersion} is too old for this operation. Update it to ${requiredVersion} or newer.`,
  );
}

function imageObserver(
  options: CommandDispatchOptions,
  env: TurnSubmitCommand["resumeContext"]["contributedEnv"],
) {
  const pending = options.pendingImages;

  if (!pending || options.sharedRun) return undefined;

  const entry = env
    .slice()
    .reverse()
    .find((e) => e.name === "CODEX_POOL_AUTH_TOKEN");

  if (
    !entry ||
    !("plugin" in entry.source) ||
    entry.source.plugin !== "account-pool"
  )
    return undefined;
  const token = entry.value;

  return typeof token === "string" && token && !isPooledCodexRunToken(token)
    ? (image: StagedPromptImage) => pending.staged(token, image)
    : undefined;
}

async function stageThreadCommandInput(
  args: StageThreadCommandInputArgs,
): Promise<StagedThreadCommandInput> {
  if (args.command.inputGroups !== undefined) {
    const stagedGroups = await stagePromptAttachmentGroups({
      fetchProjectAttachment: args.fetchProjectAttachment,
      onImageStaged: args.onImageStaged,
      inputGroups: args.command.inputGroups,
      projectId: args.projectId,
      requestId: args.command.requestId,
      threadStorageRootPath: args.threadStorageRootPath,
      threadId: args.command.threadId,
    });

    return {
      cleanup: stagedGroups.cleanup,
      input: flattenPromptInputGroups(stagedGroups.inputGroups),
    };
  }

  return stagePromptAttachments({
    fetchProjectAttachment: args.fetchProjectAttachment,
    onImageStaged: args.onImageStaged,
    input: args.command.input,
    projectId: args.projectId,
    requestId: args.command.requestId,
    threadStorageRootPath: args.threadStorageRootPath,
    threadId: args.command.threadId,
  });
}

async function resolveThreadStartRuntime(
  command: ThreadStartRuntimeCommand,
  options: CommandDispatchOptions,
): Promise<ThreadStartRuntime> {
  const bridgeLaunch = await resolveRuntimeBridgeLaunch(
    command.bridgeLaunch,
    options,
  );

  const bridgeReadyAt = performance.now();

  const entry = await requireResolvedWorkspaceForCommand({
    environmentId: command.environmentId,
    injectedSkillSources: command.injectedSkillSources,
    runtimeManager: options.runtimeManager,
    targetThreadId: command.threadId,
    workspaceContext: command.workspaceContext,
  });

  return { bridgeLaunch, bridgeReadyAt, entry };
}

async function resumeThreadRuntimeIfMissing(
  args: ResumeThreadRuntimeIfMissingArgs,
): Promise<void> {
  const { command, entry, options } = args;
  const { resumeContext } = command;

  if (entry.runtime.hasThread(command.threadId)) {
    return;
  }

  if (!resumeContext.providerThreadId) {
    throw new CommandDispatchError(
      "unknown_thread_runtime",
      `No provider thread id available for thread ${command.threadId}`,
    );
  }

  const bridgeLaunch = await resolveRuntimeBridgeLaunch(
    command.resumeContext.bridgeLaunch ?? command.bridgeLaunch,
    options,
  );

  const catalogRevision =
    command.resumeContext.catalogRevision ??
    ("catalogRevision" in command ? command.catalogRevision : undefined);

  await entry.runtime.resumeThread({
    bridgeLaunch,
    skillRoots: entry.skillRoots,
    environmentId: command.environmentId,
    threadId: command.threadId,
    projectId: resumeContext.projectId,
    providerThreadId: resumeContext.providerThreadId,
    providerId: resumeContext.providerId,
    contributedEnv: resumeContext.contributedEnv,
    options: command.options,
    instructions: resumeContext.instructions,
    dynamicTools: resumeContext.dynamicTools,
    instructionMode: resumeContext.instructionMode,
    ...(catalogRevision !== undefined ? { catalogRevision } : {}),
  });
}

export async function startThread(
  command: CommandOf<"thread.start">,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.start">> {
  const startedAt = performance.now();
  await requireSupportedProviderCliForThreadStart({ command, options });
  const checkedAt = performance.now();

  if (command.threadStoragePath) {
    const confined = requireContainedPath(
      options.threadStorageRootPath,
      command.threadStoragePath,
      "Thread storage path escapes the storage root",
    );

    await fs.mkdir(confined, { recursive: true });
  }

  const staged = await stageThreadCommandInput({
    command,
    fetchProjectAttachment: options.fetchProjectAttachment,
    onImageStaged: imageObserver(options, command.contributedEnv),
    projectId: command.projectId,
    threadStorageRootPath: options.threadStorageRootPath,
  });

  try {
    markTurnSubmitTraceSpan("input.staged");

    const stagedAt = performance.now();

    const { bridgeLaunch, bridgeReadyAt, entry } =
      await resolveThreadStartRuntime(command, options);

    const workspaceReadyAt = performance.now();

    const ownershipUnavailable = () => {
      options.logger.warn(
        { threadId: command.threadId },
        "Antigravity launch ownership unavailable. Native cleanup will be held.",
      );
    };

    const record =
      command.providerId === "acp-antigravity" &&
      !command.fork &&
      !command.executionContext &&
      !options.sharedRun &&
      !entry.runtime.hasThread(command.threadId)
        ? await beginAntigravityLaunch({
            dataDir: options.dataDir,
            threadId: command.threadId,
            bridgeLaunch: {
              pluginId: bridgeLaunch.pluginId,
              providerOptions: {
                ...bridgeLaunch.providerOptions,
                ...command.options.providerOptions,
              },
            },
            env: { ...process.env, ...options.runtimeManager.getShellEnv() },
            contributedEnv: command.contributedEnv,
          }).catch(ownershipUnavailable)
        : undefined;

    markTurnSubmitTraceSpan("runtime.ready");

    if (!options.sharedRun && !command.executionContext)
      options.runtimeManager.edits.register(
        command.threadId,
        command.projectId,
        command.environmentId,
        entry.path,
      );

    options.runtimeManager.setThreadCatalogRevision(
      command.threadId,
      command.catalogRevision,
    );

    const result = await entry.runtime.startThread({
      onBridgePhase: markTurnSubmitTraceSpan,
      bridgeLaunch,
      skillRoots: entry.skillRoots,
      environmentId: command.environmentId,
      threadId: command.threadId,
      projectId: command.projectId,
      providerId: command.providerId,
      contributedEnv: command.contributedEnv,
      clientRequestId: command.requestId,
      input: staged.input,
      options: command.options,
      instructions: command.instructions,
      dynamicTools: command.dynamicTools,
      instructionMode: command.instructionMode,
      ...(command.catalogRevision !== undefined
        ? { catalogRevision: command.catalogRevision }
        : {}),
      ...(command.fork ? { fork: command.fork } : {}),
    });

    markTurnSubmitTraceSpan("bridge.turnStarted");

    if (record)
      await record(result.providerThreadId).catch(ownershipUnavailable);

    const trace = currentTurnSubmitTrace();

    return {
      providerThreadId: result.providerThreadId,
      ...(trace.spans.length && { trace }),
      ...(result.startupMs && {
        startupMs: {
          providerCheck: Math.round(checkedAt - startedAt),
          stageInput: Math.round(stagedAt - checkedAt),
          resolveBridge: Math.round(bridgeReadyAt - stagedAt),
          resolveWorkspace: Math.round(workspaceReadyAt - bridgeReadyAt),
          ...result.startupMs,
        },
      }),
    };
  } catch (error) {
    await cleanupAfterPostStagingFailure(staged.cleanup);
    throw error;
  }
}

export async function prepareThreadRewind(
  command: CommandOf<"thread.rewind.prepare">,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.rewind.prepare">> {
  await requireSupportedProviderCliForThreadStart({ command, options });

  const { bridgeLaunch, entry } = await resolveThreadStartRuntime(
    command,
    options,
  );

  return entry.runtime.prepareThreadRewind({
    bridgeLaunch,
    skillRoots: entry.skillRoots,
    environmentId: command.environmentId,
    threadId: command.threadId,
    leaseId: command.leaseId,
    projectId: command.projectId,
    providerId: command.providerId,
    contributedEnv: command.contributedEnv,
    sourceProviderThreadId: command.sourceProviderThreadId,
    retainThroughProviderCheckpoint: command.retainThroughProviderCheckpoint,
    options: command.options,
    instructions: command.instructions,
    dynamicTools: command.dynamicTools,
    instructionMode: command.instructionMode,
  });
}

export async function discardThreadRewind(
  command: CommandOf<"thread.rewind.discard">,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.rewind.discard">> {
  const entry = await options.runtimeManager.getOrAwait(command.environmentId);

  if (!entry) {
    return {};
  }

  await entry.runtime.discardThreadRewind({ leaseId: command.leaseId });

  return {};
}

export async function ensureThreadRuntime(
  command: ExistingThreadRuntimeCommand,
  options: CommandDispatchOptions,
): Promise<RuntimeEntry> {
  const { resumeContext } = command;

  const entry = await requireResolvedWorkspaceForCommand({
    environmentId: command.environmentId,
    injectedSkillSources: resumeContext.injectedSkillSources,
    runtimeManager: options.runtimeManager,
    targetThreadId: command.threadId,
    workspaceContext: resumeContext.workspaceContext,
  });

  markTurnSubmitTraceSpan("skills.staged");

  const released =
    await options.runtimeManager.releaseThreadFromOtherEnvironments({
      activeTurn: command.type === "turn.submit" ? "interrupt" : "keep",
      environmentId: command.environmentId,
      threadId: command.threadId,
    });

  const [busyEnvironmentId] = released.activeTurnEnvironmentIds;

  if (busyEnvironmentId !== undefined) {
    throw new ExpectedCommandDispatchError(
      "thread_busy_in_other_environment",
      `Thread ${command.threadId} still runs a turn in environment ${busyEnvironmentId}`,
    );
  }

  await resumeThreadRuntimeIfMissing({ command, entry, options });
  markTurnSubmitTraceSpan("runtime.ready");

  return entry;
}

async function runSubmittedTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
): Promise<void> {
  const catalogRevision =
    command.resumeContext.catalogRevision ??
    ("catalogRevision" in command ? command.catalogRevision : undefined);

  const result = await entry.runtime.runTurn({
    onBridgePhase: markTurnSubmitTraceSpan,
    threadId: command.threadId,
    input: command.input,
    clientRequestId: command.requestId,
    options: command.options,
    contributedEnv: command.resumeContext.contributedEnv,
    instructions: command.resumeContext.instructions,
    ...(catalogRevision !== undefined ? { catalogRevision } : {}),
  });

  if (result.status === "unconfirmed") {
    throw new CommandDispatchError(
      TURN_START_UNCONFIRMED_ERROR_CODE,
      `The agent did not confirm the turn start for thread ${command.threadId} before the request timed out`,
    );
  }
}

async function steerSubmittedTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
  expectedTurnId: string,
): Promise<void> {
  let targetTurnId = expectedTurnId;
  let activeTurnId: string | null = null;

  const catalogRevision =
    command.resumeContext.catalogRevision ??
    ("catalogRevision" in command ? command.catalogRevision : undefined);

  for (let attempt = 0; attempt < TURN_SUBMIT_STEER_ATTEMPTS; attempt += 1) {
    const result = await entry.runtime.steerTurn({
      onBridgePhase: markTurnSubmitTraceSpan,
      steerSource: command.steerSource,
      threadId: command.threadId,
      expectedTurnId: targetTurnId,
      input: command.input,
      clientRequestId: command.requestId,
      options: command.options,
      contributedEnv: command.resumeContext.contributedEnv,
      instructions: command.resumeContext.instructions,
      ...(catalogRevision !== undefined ? { catalogRevision } : {}),
    });

    if (result.status === "steered") {
      return;
    }

    if (result.status === "unconfirmed") {
      throw new CommandDispatchError(
        STEER_UNCONFIRMED_ERROR_CODE,
        `The agent did not confirm the steer for turn ${targetTurnId} before the request timed out`,
      );
    }

    activeTurnId = result.activeTurnId;

    if (attempt === TURN_SUBMIT_STEER_ATTEMPTS - 1) {
      break;
    }

    const liveTurnId = await resolveLiveSubmittedTurnTarget(command, entry);

    if (liveTurnId === null) {
      return runSubmittedTurn(command, entry);
    }

    if (liveTurnId === targetTurnId) {
      break;
    }

    targetTurnId = liveTurnId;
  }

  throw new CommandDispatchError(
    "stale_turn",
    `Expected active turn ${targetTurnId} for thread ${command.threadId}, but active turn is ${activeTurnId ?? "none"}`,
  );
}

async function resolveLiveSubmittedTurnTarget(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
): Promise<string | null> {
  const activeTurnId = entry.runtime.getActiveTurnId(command.threadId);

  if (activeTurnId !== null) {
    return activeTurnId;
  }

  if (!entry.runtime.getLiveThreadIds().includes(command.threadId)) {
    return null;
  }

  const awaitedTurnId = await entry.runtime.waitForActiveTurn(
    command.threadId,
    {
      timeoutMs: TURN_SUBMIT_ACTIVE_TURN_WAIT_MS,
    },
  );

  if (awaitedTurnId !== null) {
    return awaitedTurnId;
  }

  const refreshedTurnId = entry.runtime.getActiveTurnId(command.threadId);

  if (refreshedTurnId !== null) {
    return refreshedTurnId;
  }

  if (entry.runtime.getLiveThreadIds().includes(command.threadId)) {
    throw new CommandDispatchError(
      COMPETING_TURN_ERROR_CODE,
      `Refusing to start a competing turn while ${command.threadId} is still starting`,
    );
  }

  return null;
}

async function resolveSubmittedTurnTarget(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
): Promise<string | null> {
  if (command.target.mode === "start") {
    return null;
  }

  if (
    command.target.mode === "steer" &&
    command.target.expectedTurnId !== null
  ) {
    return command.target.expectedTurnId;
  }

  return (
    (await resolveLiveSubmittedTurnTarget(command, entry)) ??
    command.target.expectedTurnId
  );
}

async function deliverSubmittedTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
): Promise<void> {
  const resolvedTurnId = await resolveSubmittedTurnTarget(command, entry);

  if (command.target.mode === "start" || resolvedTurnId === null) {
    return runSubmittedTurn(command, entry);
  }

  return steerSubmittedTurn(command, entry, resolvedTurnId);
}

export async function submitTurn(
  command: TurnSubmitCommand,
  entry: RuntimeEntry,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"turn.submit">> {
  const staged = await stageThreadCommandInput({
    command,
    fetchProjectAttachment: options.fetchProjectAttachment,
    onImageStaged: imageObserver(options, command.resumeContext.contributedEnv),
    projectId: command.resumeContext.projectId,
    threadStorageRootPath: options.threadStorageRootPath,
  });

  markTurnSubmitTraceSpan("input.staged");

  const stagedCommand = {
    ...command,
    input: staged.input,
  };

  try {
    await resumeThreadRuntimeIfMissing({
      command: stagedCommand,
      entry,
      options,
    });

    if (!options.sharedRun && !command.resumeContext.executionContext) {
      const edits = options.runtimeManager.edits;
      edits.register(
        command.threadId,
        command.resumeContext.projectId,
        command.environmentId,
        entry.path,
      );
      stagedCommand.input = edits.input(
        command.threadId,
        command.requestId,
        staged.input,
      );
    }

    options.runtimeManager.setThreadCatalogRevision(
      command.threadId,
      command.resumeContext.catalogRevision ?? command.catalogRevision,
    );

    await deliverSubmittedTurn(stagedCommand, entry);
  } catch (error) {
    if (!isUnconfirmedSubmitError(error)) {
      await cleanupAfterPostStagingFailure(staged.cleanup);
    }

    throw error;
  }

  markTurnSubmitTraceSpan("bridge.turnStarted");

  return { trace: currentTurnSubmitTrace() };
}
