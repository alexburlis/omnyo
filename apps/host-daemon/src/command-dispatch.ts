import { stageManagedFileCommand } from "./command-handlers/managed-file.js";
import { attachDeviceSkill } from "./device-skills.js";
import { inspectCapabilities } from "./command-handlers/capability-inventory.js";
import {
  manageClaudeProfiles,
  forgetClaudeProfileThread,
  withClaudeProfileEnvironment,
  withClaudeProfileUse,
} from "./claude-profiles.js";
import { prepareWorkspaceIdentityV1 } from "./command-handlers/prepare-workspace-identity-v1.js";
import { installGlobalSkills } from "./command-handlers/install-global-skills.js";
import { inspectRtkStatus, installRtkTool } from "./rtk-tool.js";
import {
  resolveExecutable,
  withVcsProcessPriority,
} from "@omnyo/process-utils";
import { operationEnvironment } from "./operation-environment.js";
import {
  runEnvironmentHook,
  cancelEnvironmentHook,
} from "./command-handlers/environment-hook.js";
import {
  parseHostDaemonOnlineRpcResultForCommand,
  onboardingProviderExecutables,
  type HostDaemonOnlineRpcResultForCommand,
  type DesktopBrowserBrokerCommand,
  type DesktopBrowserBrokerResult,
  type HostDaemonCommand,
  type HostDaemonCommandResult,
  type HostDaemonOnlineRpcCommand,
  type HostDaemonOnlineRpcCommandType,
  type HostDaemonOnlineRpcResult,
  type HostDaemonSettledCommandType,
} from "@omnyo/host-daemon-contract";
import { homedir } from "node:os";
import { stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type {
  AgentRuntime,
  AgentRuntimeBridgeLaunch,
} from "@omnyo/agent-runtime";
import {
  ExpectedCommandDispatchError,
  getErrorCode,
  requireServerMove,
  resolveRuntimeBridgeLaunch,
  runtimeUpdateBusyMessage,
  type CommandOf,
  type CommandDispatchOptions,
} from "./command-dispatch-support.js";
import {
  cancelEnvironmentProvision,
  provisionEnvironment,
} from "./command-handlers/environment.js";
import { searchContents } from "./command-handlers/content-search-client.js";
import { resolveInteractiveRequest } from "./command-handlers/interactive.js";
import { pickHostFolder } from "./command-handlers/native-folder-picker.js";
import {
  getProviderInstallationOnHost,
  runProviderInstallationOnHost,
  startProviderInstallationOnHost,
} from "./provider-installation.js";
import {
  discardThreadRewind,
  deleteThreadStorage,
  ensureThreadRuntime,
  prepareThreadRewind,
  startThread,
  submitTurn,
} from "./command-handlers/thread.js";
import { WorkspaceError } from "./workspace/index.js";
import {
  cloneProject,
  inspectCheckout,
  checkoutClaim,
  resolveProjectCloneDefaultPath,
} from "./command-handlers/project.js";
import {
  requireResolvedWorkspaceForCommand,
  resolveWorkspaceForCommand,
  workspaceResolutionFailureFromError,
} from "./workspace-resolution.js";
import { userExecutableProcessOptions } from "./user-executable-env.js";
import {
  readIsolatedFilesystemCommand,
  readIsolatedReadonlyGitCommand,
  readIsolatedWorkspaceAgentContext,
} from "./workspace-read-client.js";
import type { FilesystemMutationCommand } from "./workspace-read-protocol.js";
import type { ReadonlyFilesystemCommand } from "./workspace-read-protocol.js";
import { workspaceReadKey } from "./workspace-read-coalescer.js";
import { inspectMacosPermissions } from "./macos-permissions.js";
import {
  openMacosPrivacySettings,
  repairMacosLaunchAgent,
} from "./macos-launch-agent-repair.js";
import {
  applyMacosSpotlightExclusions,
  inspectMacosSpotlight,
  openMacosSpotlightSettings,
  restoreMacosSpotlightBackup,
} from "./macos-spotlight.js";

const THREAD_STOP_ACTIVE_TURN_WAIT_MS = 5_000;

const READONLY_FILESYSTEM_MUTATION_TYPES: ReadonlySet<
  FilesystemMutationCommand["type"]
> = new Set(["host.inspect_git_source", "host.list_branch_options"]);

type RuntimeStopCommand =
  | CommandOf<"thread.stop">
  | CommandOf<"thread.storage.delete">;

async function stopThreadRuntime(
  command: RuntimeStopCommand,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<"thread.stop">> {
  const deferred = command.type === "thread.storage.delete";

  const update: { forceForUpdate?: true } =
    command.type === "thread.stop" && command.forceForUpdate
      ? { forceForUpdate: command.forceForUpdate }
      : {};

  const released =
    await options.runtimeManager.releaseThreadFromOtherEnvironments({
      activeTurn: deferred ? "keep" : "interrupt",
      ...update,
      environmentId: command.environmentId,
      threadId: command.threadId,
    });

  if (deferred && released.activeTurnEnvironmentIds.length)
    throw new ExpectedCommandDispatchError(
      "command_failed",
      "Thread storage has an active turn",
    );
  const entry = await options.runtimeManager.getOrAwait(command.environmentId);

  if (!entry) {
    await options.eventSink.flush();

    return { providerCheckpointId: released.providerCheckpointId };
  }

  let providerCheckpointId = released.providerCheckpointId;

  if (entry.runtime.hasThread(command.threadId)) {
    if (
      command.type === "thread.stop" &&
      command.intent === "release" &&
      entry.runtime.getActiveTurnId(command.threadId) !== null
    ) {
      await options.eventSink.flush();

      return { providerCheckpointId, activeTurnRetained: true };
    }

    if (deferred && entry.runtime.getActiveTurnId(command.threadId) !== null)
      throw new ExpectedCommandDispatchError(
        "command_failed",
        "Thread storage has an active turn",
      );

    if (
      !deferred &&
      (command.type !== "thread.stop" || command.intent !== "release")
    ) {
      await entry.runtime.waitForActiveTurn(command.threadId, {
        timeoutMs: THREAD_STOP_ACTIVE_TURN_WAIT_MS,
      });
    }

    const result = await entry.runtime.stopThread({
      threadId: command.threadId,
      ...update,
    });

    providerCheckpointId = result.providerCheckpointId ?? providerCheckpointId;
  }

  await options.eventSink.flush();

  return { providerCheckpointId };
}

export {
  getErrorCode,
  type CommandDispatchOptions,
} from "./command-dispatch-support.js";

type CommandHandlerMap = {
  [TType in HostDaemonSettledCommandType]: (
    command: Extract<HostDaemonCommand, { type: TType }>,
    options: CommandDispatchOptions,
  ) => Promise<HostDaemonCommandResult<TType>>;
};

type OnlineRpcHandlerMap = {
  [TType in HostDaemonOnlineRpcCommandType]: (
    command: Extract<HostDaemonOnlineRpcCommand, { type: TType }>,
    options: CommandDispatchOptions,
  ) => Promise<HostDaemonOnlineRpcResult<TType>>;
};

function throwExpectedWorkspacePathNotFoundOrRethrow(error: unknown): never {
  if (error instanceof WorkspaceError && error.code === "path_not_found") {
    throw new ExpectedCommandDispatchError(error.code, error.message);
  }

  throw error;
}

async function isMissingWorkspaceError(
  error: unknown,
  workspacePath: string,
): Promise<boolean> {
  const code = getErrorCode(error);

  if (code !== "missing_executable" && code !== "path_not_found") {
    return false;
  }

  try {
    return !(await stat(workspacePath)).isDirectory();
  } catch (error) {
    return (
      error instanceof Error &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    );
  }
}

async function withRetainedThreadEnvironment<TResult>(
  command: CommandOf<
    | "thread.rewind.discard"
    | "thread.rewind.prepare"
    | "thread.start"
    | "turn.submit"
  >,
  options: CommandDispatchOptions,
  work: () => Promise<TResult>,
): Promise<TResult> {
  const release =
    await options.runtimeManager.retainEnvironmentForThreadCommand(
      command.environmentId,
      command.threadId,
    );

  try {
    return await work();
  } finally {
    release();
  }
}

function requirePreviewTransport(options: CommandDispatchOptions) {
  if (options.previewTransport === undefined) {
    throw new Error("Preview transport is unavailable");
  }

  return options.previewTransport;
}

function requireManagedPreviews(options: CommandDispatchOptions) {
  if (options.managedPreviews === undefined) {
    throw new ExpectedCommandDispatchError(
      "preview_unavailable",
      "Managed previews are unavailable",
    );
  }

  return options.managedPreviews;
}

async function forwardDesktopBrowserCommand<
  TCommand extends DesktopBrowserBrokerCommand,
>(
  command: TCommand,
  options: CommandDispatchOptions,
): Promise<DesktopBrowserBrokerResult<TCommand["type"]>> {
  if (!options.desktopBrowserBroker)
    throw new Error("Desktop browser broker unavailable");

  return options.desktopBrowserBroker.request(command);
}

async function withResolvedBridgeLaunch<TResult>(
  command: CommandOf<"provider.list_models">,
  options: CommandDispatchOptions,
  call: (args: {
    providerId: string;
    bridgeLaunch: AgentRuntimeBridgeLaunch;
    cwd?: string;
  }) => Promise<TResult>,
): Promise<TResult> {
  const bridgeLaunch = await resolveRuntimeBridgeLaunch(
    command.bridgeLaunch,
    options,
  );

  return call({
    providerId: command.providerId,
    ...(command.cwd !== undefined ? { cwd: command.cwd } : {}),
    bridgeLaunch,
  });
}

function readIsolatedHostCommand<TCommand extends ReadonlyFilesystemCommand>(
  command: TCommand,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
  return readIsolatedFilesystemCommand(
    command,
    userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
  );
}

function readIsolatedGitHostCommand<
  TCommand extends Extract<
    FilesystemMutationCommand,
    { type: "host.inspect_git_source" | "host.list_branch_options" }
  >,
>(
  command: TCommand,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
  return readIsolatedReadonlyGitCommand(command, {
    dataDir: options.dataDir,
    ...userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
  });
}

async function mutateIsolatedHostCommand<
  TCommand extends Exclude<
    FilesystemMutationCommand,
    { type: "skill.replace_directory" }
  >,
>(
  command: TCommand,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
  if (options.filesystemMutator === undefined)
    throw new Error("Filesystem mutator is unavailable");

  try {
    return await options.filesystemMutator.execute(
      command,
      userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
    );
  } finally {
    if (!READONLY_FILESYSTEM_MUTATION_TYPES.has(command.type))
      options.workspaceReads.invalidateAll();
  }
}

function readWorkspaceCommand<
  TCommand extends CommandOf<
    | "workspace.status"
    | "workspace.diff"
    | "workspace.diffFiles"
    | "workspace.diffPatch"
    | "workspace.gitActivity"
  >,
>(
  command: TCommand,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
  if (
    command.type === "workspace.diffPatch" ||
    command.type === "workspace.gitActivity"
  ) {
    return readIsolatedHostCommand(command, options);
  }

  const processOptions = userExecutableProcessOptions(
    options.runtimeManager.getShellEnv(),
  );

  const { environmentId, workspaceContext, ...request } = command;

  return options.workspaceReads.read({
    environmentId,
    workspacePath: workspaceContext.workspacePath,
    key: workspaceReadKey({ request, processOptions }),
    load: () => readIsolatedFilesystemCommand(command, processOptions),
    parse: (value) => parseHostDaemonOnlineRpcResultForCommand(command, value),
  });
}

async function readAvailableWorkspace<
  TCommand extends CommandOf<
    | "workspace.status"
    | "workspace.diff"
    | "workspace.diffFiles"
    | "workspace.diffPatch"
    | "workspace.gitActivity"
  >,
>(
  command: TCommand,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResultForCommand<TCommand>> {
  const resolution = await resolveWorkspaceForCommand({
    environmentId: command.environmentId,
    requireGit: true,
    runtimeManager: options.runtimeManager,
    workspaceContext: command.workspaceContext,
  });

  if (!resolution.ok) {
    return parseHostDaemonOnlineRpcResultForCommand(command, {
      outcome: "unavailable",
      failure: resolution.failure,
    });
  }

  try {
    const result = await readWorkspaceCommand(command, options);

    if (
      command.type === "workspace.status" &&
      result.outcome === "available" &&
      "workspaceStatus" in result &&
      !options.sharedRun
    ) {
      return {
        ...result,
        workspaceStatus: options.runtimeManager.edits.review(
          command.environmentId,
          command.workspaceContext.workspacePath,
          result.workspaceStatus,
        ),
      };
    }

    return result;
  } catch (error) {
    return parseHostDaemonOnlineRpcResultForCommand(command, {
      outcome: "unavailable",
      failure: workspaceResolutionFailureFromError({
        error,
        workspacePath: command.workspaceContext.workspacePath,
      }),
    });
  }
}

async function submitTurnCommand(
  command: CommandOf<"turn.submit">,
  options: CommandDispatchOptions,
) {
  const entry = await ensureThreadRuntime(command, options);

  return submitTurn(command, entry, options);
}

const commandHandlers: CommandHandlerMap = {
  "thread.rewind.discard": (command, options) =>
    withRetainedThreadEnvironment(command, options, () =>
      discardThreadRewind(command, options),
    ),
  "thread.rewind.prepare": (command, options) =>
    withRetainedThreadEnvironment(command, options, () =>
      withClaudeProfileUse({
        options,
        threadId: command.threadId,
        context: command,
        work: async () =>
          prepareThreadRewind(
            {
              ...command,
              contributedEnv: await withClaudeProfileEnvironment({
                context: command,
                options,
                allowRemoved: true,
              }),
            },
            options,
          ),
      }),
    ),
  "thread.start": (command, options) =>
    withRetainedThreadEnvironment(command, options, () =>
      withClaudeProfileUse({
        options,
        threadId: command.threadId,
        context: command,
        work: async () =>
          startThread(
            {
              ...command,
              contributedEnv: await withClaudeProfileEnvironment({
                context: command,
                options,
                allowRemoved: true,
              }),
            },
            options,
          ),
      }),
    ),
  "turn.submit": (command, options) =>
    withRetainedThreadEnvironment(command, options, () =>
      withClaudeProfileUse({
        options,
        threadId: command.threadId,
        context: command.resumeContext,
        work: async () => {
          const resolved = {
            ...command,
            resumeContext: {
              ...command.resumeContext,
              contributedEnv: await withClaudeProfileEnvironment({
                context: command.resumeContext,
                options,
                allowRemoved: true,
              }),
            },
          };

          return submitTurnCommand(resolved, options);
        },
      }),
    ),
  "thread.stop": stopThreadRuntime,
  "thread.storage.delete": async (command, options) => {
    const result = await stopThreadRuntime(command, options);
    const nativeSessionCleanup = await deleteThreadStorage(command, options);
    forgetClaudeProfileThread({ options, threadId: command.threadId });

    return nativeSessionCleanup ? { ...result, nativeSessionCleanup } : result;
  },
  "thread.speed.set": async (command, options) => {
    const owners = options.runtimeManager.listThreadOwnerEntries(
      command.threadId,
    );

    const entry = owners[0];

    if (!entry || owners.length !== 1)
      throw new ExpectedCommandDispatchError(
        "unknown_thread_runtime",
        "No unique live session is available for this speed change",
      );
    await entry.runtime.setThreadSpeed({
      threadId: command.threadId,
      serviceTier: command.serviceTier,
    });

    return { ok: true };
  },
  "thread.goal.clear": (command, options) =>
    withClaudeProfileUse({
      options,
      threadId: command.threadId,
      context: command.resumeContext,
      work: async () => {
        const entry = await ensureThreadRuntime(
          {
            ...command,
            resumeContext: {
              ...command.resumeContext,
              contributedEnv: await withClaudeProfileEnvironment({
                context: command.resumeContext,
                options,
                allowRemoved: true,
              }),
            },
          },
          options,
        );

        const result = await entry.runtime.clearThreadGoal({
          threadId: command.threadId,
        });

        await options.eventSink.flush();

        return result;
      },
    }),
  "thread.plan.cancel": async (command, options) => {
    const owners = options.runtimeManager.listThreadOwnerEntries(
      command.threadId,
    );

    if (owners.length === 0) {
      throw new ExpectedCommandDispatchError(
        "unknown_thread_runtime",
        `No provider runtime available for thread ${command.threadId}`,
      );
    }

    const owner = owners.find(
      (entry) =>
        entry.runtime.getActiveTurnId(command.threadId) ===
        command.expectedTurnId,
    );

    if (!owner) {
      return { cancelled: false };
    }

    await owner.runtime.stopThread({ threadId: command.threadId });
    await options.eventSink.flush();

    return { cancelled: true };
  },
  "thread.rename": async (command, options) => {
    const entry = await options.runtimeManager.getOrAwait(
      command.environmentId,
    );

    if (!entry) {
      return {};
    }

    await entry.runtime.renameThread({
      threadId: command.threadId,
      title: command.title,
    });

    return {};
  },
  "thread.archive": async (command, options) => {
    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );

    const archiveThread = (runtime: AgentRuntime) =>
      runtime.archiveThread({
        threadId: command.threadId,
        providerId: command.providerId,
        providerThreadId: command.providerThreadId,
        bridgeLaunch,
      });

    try {
      const entry = await requireResolvedWorkspaceForCommand({
        environmentId: command.environmentId,
        runtimeManager: options.runtimeManager,
        workspaceContext: command.workspaceContext,
      });

      await archiveThread(entry.runtime);
    } catch (error) {
      if (
        !(await isMissingWorkspaceError(
          error,
          command.workspaceContext.workspacePath,
        ))
      ) {
        throw error;
      }

      await options.runtimeManager.withProviderMaintenanceRuntime(
        { dataDir: options.dataDir },
        archiveThread,
      );
    }

    return {};
  },
  "thread.unarchive": async (command, options) => {
    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );

    await options.runtimeManager.withProviderMaintenanceRuntime(
      { dataDir: options.dataDir },
      (runtime) =>
        runtime.unarchiveThread({
          threadId: command.threadId,
          providerId: command.providerId,
          providerThreadId: command.providerThreadId,
          bridgeLaunch,
        }),
    );

    return {};
  },
  "interactive.resolve": resolveInteractiveRequest,
  "environment.attach": provisionEnvironment,
  "project.clone": async (command, options) => {
    const targetPath =
      command.targetPath ??
      resolveProjectCloneDefaultPath(options.dataDir, command.projectSlug);

    await options.sharedExecution?.assertUnscopedPath(targetPath);

    return cloneProject({
      targetPath,
      operationId: command.operationId,
      ...(command.checkout ? { checkout: command.checkout } : {}),
      readCheckout: (request) => readIsolatedHostCommand(request, options),
      dataDir: options.dataDir,
      projectSlug: command.projectSlug,
      env: operationEnvironment(
        command.contributedEnv,
        {
          ...process.env,
          ...options.runtimeManager.getShellEnv(),
        },
        true,
      ),
      remoteUrl: command.remoteUrl,
      onProgress: (text) =>
        options.emitEnvironmentHookProgress?.({
          type: "environment.hook.progress",
          operationId: command.operationId,
          entry: { type: "output", text, status: null },
        }),
      ...userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
    });
  },
  "environment.attach.cancel": cancelEnvironmentProvision,
  "workspace.commit": async (command, options) => {
    const entry = await requireResolvedWorkspaceForCommand({
      environmentId: command.environmentId,
      requireGit: true,
      runtimeManager: options.runtimeManager,
      workspaceContext: command.workspaceContext,
    });

    return entry.workspace.commit({
      message: command.message,
      noVerify: true,
    });
  },
  "workspace.pull_request_action": async (command, options) => {
    const entry = await requireResolvedWorkspaceForCommand({
      environmentId: command.environmentId,
      requireGit: true,
      runtimeManager: options.runtimeManager,
      workspaceContext: command.workspaceContext,
    });

    await entry.workspace.runPullRequestAction(
      command.operation === "merge"
        ? { operation: "merge", method: command.method }
        : { operation: command.operation },
      userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
    );

    return {};
  },
};

const onlineRpcHandlers: OnlineRpcHandlerMap = {
  "shared.run.prepare": (command, options) => {
    if (options.sharedExecution === undefined)
      throw new ExpectedCommandDispatchError(
        "shared_execution_unavailable",
        "Shared execution is not enabled on this daemon",
      );

    return options.sharedExecution.prepare(
      command.executionContext,
      command.sourceWorkspacePath,
    );
  },
  "terminal.foreground": async (command, options) => {
    if (options.terminals === undefined) {
      throw new ExpectedCommandDispatchError(
        "terminal_not_found",
        "Terminals are unavailable on this computer",
      );
    }

    return options.terminals.foreground(command.terminalId);
  },
  "host.preview.status": async (command, options) =>
    requireManagedPreviews(options).status(command.preview),
  "host.preview.ensure": async (command, options) => {
    const previews = requireManagedPreviews(options);

    await requireResolvedWorkspaceForCommand({
      environmentId: command.preview.environmentId,
      workspaceContext: command.workspaceContext,
      runtimeManager: options.runtimeManager,
    });

    return previews.ensure(command.preview, command.contributedEnv, {
      force: command.force === true,
    });
  },
  "preview.http": (command, options) =>
    requirePreviewTransport(options).http(command),
  "preview.socket.open": (command, options) =>
    requirePreviewTransport(options).open(command),
  "preview.socket.read": (command, options) =>
    requirePreviewTransport(options).read(command),
  "preview.socket.write": (command, options) =>
    requirePreviewTransport(options).write(command),
  "preview.socket.close": async (command, options) =>
    requirePreviewTransport(options).close(command),
  "runtime_update.acquire": async (command, options) => {
    const admission = requireServerMove(options);
    const ownCommands = options.runtimeUpdateOwnCommands ?? 0;

    if (command.closePluginLeases.length > 0)
      await options.closeRuntimeUpdatePluginLeases?.(command.closePluginLeases);

    if (!admission.tryAcquireRuntimeUpdateHold(ownCommands, command.ownerId))
      throw new ExpectedCommandDispatchError(
        "runtime_update_busy",
        runtimeUpdateBusyMessage(
          admission,
          ownCommands,
          command.ownerId,
          options.runtimeUpdatePluginBlockers?.() ?? [],
        ),
      );

    return { held: true };
  },
  "runtime_update.release": async (command, options) => {
    requireServerMove(options).releaseRuntimeUpdateHold(command.ownerId);

    return { released: true };
  },
  "environment.hook.run": runEnvironmentHook,
  "environment.hook.cancel": cancelEnvironmentHook,
  "desktop.browser.list_instances": forwardDesktopBrowserCommand,
  "desktop.browser.profile_renderer": forwardDesktopBrowserCommand,
  "desktop.browser.list_tabs": forwardDesktopBrowserCommand,
  "desktop.browser.create_tab": forwardDesktopBrowserCommand,
  "desktop.browser.reveal_tab": forwardDesktopBrowserCommand,
  "desktop.browser.close_tab": forwardDesktopBrowserCommand,
  "desktop.browser.capture_tab": forwardDesktopBrowserCommand,
  "desktop.browser.acquire_control": forwardDesktopBrowserCommand,
  "desktop.browser.open_connection": forwardDesktopBrowserCommand,
  "desktop.browser.release_control": forwardDesktopBrowserCommand,
  "desktop.browser.list_import_sources": forwardDesktopBrowserCommand,
  "desktop.browser.import_cookies": forwardDesktopBrowserCommand,
  "desktop.browser.cookie_sync_status": forwardDesktopBrowserCommand,
  "desktop.browser.cookie_sync_configure": forwardDesktopBrowserCommand,
  "desktop.browser.cookie_sync_run": forwardDesktopBrowserCommand,
  "connect-tunnel.ensure-identity": async (_command, options) => {
    if (!options.ensureConnectTunnelIdentity) {
      throw new Error("Omnyo connect tunnel identity is unavailable");
    }

    return options.ensureConnectTunnelIdentity();
  },
  "host.content_search_v1": searchContents,
  "host.list_files": readIsolatedHostCommand,
  "host.list_paths": readIsolatedHostCommand,
  "host.mkdir": mutateIsolatedHostCommand,
  "host.move_path": mutateIsolatedHostCommand,
  "host.delete_thread_storage": mutateIsolatedHostCommand,
  "host.remove_path": mutateIsolatedHostCommand,
  "host.browse_directory": readIsolatedHostCommand,
  "host.paths_exist": readIsolatedHostCommand,
  "host.rtk_status": async (_command, options) =>
    inspectRtkStatus({
      env: options.runtimeManager.getShellEnv(),
    }),
  "host.rtk_install": async (command, options) =>
    installRtkTool(
      { configureHooks: command.configureHooks },
      {
        env: options.runtimeManager.getShellEnv(),
        refreshEnv: async () => {
          await options.refreshShellEnv({
            allowStale: false,
            force: true,
          });

          return options.runtimeManager.getShellEnv();
        },
      },
    ),
  "host.macos_permissions": async (_command, options) => ({
    ...(await inspectMacosPermissions({
      dataDir: options.dataDir,
      env: options.runtimeManager.getShellEnv(),
    })),
    ...(options.macosWorkerSetup && {
      workerSetup: options.macosWorkerSetup.phase(),
    }),
  }),
  "host.macos_permissions.repair_launch_agent": async (command, options) => {
    if (options.macosWorkerSetup)
      throw new ExpectedCommandDispatchError(
        "macos_worker_setup_required",
        "Choose Finish setup on the paired Mac to switch its service when idle.",
      );

    return repairMacosLaunchAgent({
      dataDir: options.dataDir,
      restart: command.restart,
      env: options.runtimeManager.getShellEnv(),
    });
  },
  "host.macos_permissions.open_settings": async (command, options) =>
    command.permission === "workerSetup"
      ? { opened: options.macosWorkerSetup?.request() ?? false }
      : openMacosPrivacySettings({
          permission: command.permission,
          env: options.runtimeManager.getShellEnv(),
        }),
  "host.macos_spotlight": async (command, options) =>
    inspectMacosSpotlight({
      onboarding: command.onboarding === true,
      dataDir: options.dataDir,
      env: options.runtimeManager.getShellEnv(),
    }),
  "host.macos_spotlight.apply": async (command, options) =>
    applyMacosSpotlightExclusions({
      dataDir: options.dataDir,
      ...(command.paths === null ? {} : { paths: command.paths }),
      enableIndexing: command.enableIndexing,
      rebuildIndex: command.rebuildIndex,
      env: options.runtimeManager.getShellEnv(),
    }),
  "host.macos_spotlight.restore": async (command, options) =>
    restoreMacosSpotlightBackup({
      dataDir: options.dataDir,
      ...(command.backupPath === null
        ? {}
        : { backupPath: command.backupPath }),
      env: options.runtimeManager.getShellEnv(),
    }),
  "host.macos_spotlight.open_settings": async (_command, options) =>
    openMacosSpotlightSettings({
      env: options.runtimeManager.getShellEnv(),
    }),
  "host.capabilities_v1": inspectCapabilities,
  "host.detect_provider_clis": async (command, options) => {
    const env = options.runtimeManager.getShellEnv();

    const candidates = new Map<
      string,
      { id: string; displayName: string; command: string; cwd: string }
    >(
      onboardingProviderExecutables.map((candidate) => [
        candidate.id,
        {
          ...candidate,
          command:
            candidate.id === "claude-code"
              ? env.OMNYO_CLAUDE_CODE_EXECUTABLE?.trim() || candidate.command
              : candidate.command,
          cwd: process.cwd(),
        },
      ]),
    );

    for (const candidate of command.customAgents) {
      candidates.set(candidate.id, {
        ...candidate,
        cwd: candidate.cwd ?? process.cwd(),
      });
    }

    return {
      providers: [...candidates.values()].map(
        ({ id, displayName, command, cwd }) => {
          const homeDir =
            env.HOME?.trim() ||
            (process.platform === "win32"
              ? env.USERPROFILE?.trim() || homedir()
              : homedir());

          const fallbackPaths: string[] = [];

          if (id === "claude-code" && command === "claude") {
            if (process.platform === "win32") {
              fallbackPaths.push(join(homeDir, ".local", "bin", "claude.exe"));
            } else {
              fallbackPaths.push(
                join(homeDir, ".local", "bin", "claude"),
                "/opt/homebrew/bin/claude",
                "/usr/local/bin/claude",
              );
            }
          } else if (id === "acp-antigravity" && command === "agy") {
            fallbackPaths.push(
              join(
                homeDir,
                ".local",
                "bin",
                process.platform === "win32" ? "agy.exe" : "agy",
              ),
            );
          } else if (id === "acp-cursor" && command === "cursor-agent") {
            fallbackPaths.push(
              join(
                homeDir,
                ".local",
                "bin",
                process.platform === "win32"
                  ? "cursor-agent.exe"
                  : "cursor-agent",
              ),
            );
          }

          return {
            id,
            displayName,
            installed:
              resolveExecutable(command, { cwd, env }) !== undefined ||
              fallbackPaths.some(
                (candidate) =>
                  resolveExecutable(candidate, { cwd, env }) !== undefined,
              ),
          };
        },
      ),
    };
  },
  "host.agent_processes.terminate": async (_command, options) => {
    const containment = options.agentProcessContainment;

    if (containment === undefined) {
      return { contained: false, terminatedProcessCount: 0 };
    }

    return {
      contained: true,
      terminatedProcessCount: await containment.terminate(),
    };
  },
  "host.prepare_workspace_identity_v1": (command, options) =>
    prepareWorkspaceIdentityV1({
      rootPath: command.rootPath,
      dataDir: options.dataDir,
      admission: options.runtimeManager,
    }),
  "project.inspect": readIsolatedHostCommand,
  "project.inspect_checkout": (command, options) =>
    inspectCheckout(command, options.dataDir, (request) =>
      readIsolatedHostCommand(request, options),
    ),
  "project.checkout_claim": (command, options) =>
    checkoutClaim(command, options.dataDir, (request) =>
      readIsolatedHostCommand(request, options),
    ),
  "project.clone_default_path": async (command, options) => {
    const path = resolveProjectCloneDefaultPath(
      options.dataDir,
      command.projectSlug,
    );

    await options.sharedExecution?.assertUnscopedPath(path);

    return { path };
  },
  "host.pick_folder": pickHostFolder,
  "plugin.host.call": async () => {
    throw new Error("plugin.host.call must be routed by CommandRouter");
  },
  "plugin.host.cancel": async () => {
    throw new Error("plugin.host.cancel must be routed by CommandRouter");
  },
  "plugin.host.dispose": async () => {
    throw new Error("plugin.host.dispose must be routed by CommandRouter");
  },
  "host.list_commands": readIsolatedHostCommand,
  "host.list_command_metadata": (command, options) => {
    if (!options.commandMetadata)
      throw new Error("Command metadata catalog is unavailable");

    return options.commandMetadata.list(command);
  },
  "host.device_skills": readIsolatedHostCommand,
  "host.export_device_skill": readIsolatedHostCommand,
  "host.stage_managed_file": stageManagedFileCommand,
  "host.attach_device_skill": (command, options) =>
    attachDeviceSkill(command, options),
  "host.list_skills": readIsolatedHostCommand,
  "host.read_workspace_agent_context": readIsolatedWorkspaceAgentContext,
  "host.delete_skill": mutateIsolatedHostCommand,
  "host.write_skill": mutateIsolatedHostCommand,
  "host.install_global_skills": (command, options) => {
    const mutator = options.filesystemMutator;

    if (mutator === undefined)
      throw new Error("Filesystem mutator is unavailable");

    return installGlobalSkills(command, {
      ...options,
      replaceDirectory: (args) => mutator.replaceDirectory(args),
    });
  },
  "host.housekeeping.status": async (_command, options) =>
    options.runtimeManager.getHousekeepingStatus(),
  "host.global_skills_status": readIsolatedHostCommand,
  "host.inspect_git_source": readIsolatedGitHostCommand,
  "host.list_branch_options": readIsolatedGitHostCommand,
  "host.read_file": readIsolatedHostCommand,
  "host.read_file_chunk": readIsolatedHostCommand,
  "host.read_image_thumbnail": readIsolatedHostCommand,
  "host.read_file_relative": readIsolatedHostCommand,
  "host.write_file": mutateIsolatedHostCommand,
  "claude-profile/manage": (command, options) =>
    manageClaudeProfiles(command.request, options),
  "provider.antigravity_login": async (command, options) =>
    options.antigravityLogin?.handle(
      command.request,
      options.runtimeManager.getShellEnv().PATH,
    ) ?? { status: "unavailable" },
  "provider.list_models": (command, options) =>
    withResolvedBridgeLaunch(command, options, async (args) =>
      options.listModels({
        ...args,
        ...(command.selectedModel === undefined
          ? {}
          : { selectedModel: command.selectedModel }),
        contributedEnv: await withClaudeProfileEnvironment({
          options,
          context: {
            ...command,
            ...(command.cwd === undefined
              ? {}
              : { workspaceContext: { workspacePath: command.cwd } }),
          },
        }),
      }),
    ),
  "provider.health": async (command, options) => {
    const [bridgeLaunch, contributedEnv] = await Promise.all([
      resolveRuntimeBridgeLaunch(command.bridgeLaunch, options),
      withClaudeProfileEnvironment({
        options,
        context: {
          ...command,
          contributedEnv: [],
          ...(command.cwd === undefined
            ? {}
            : { workspaceContext: { workspacePath: command.cwd } }),
        },
      }),
    ]);

    return options.providerHealth({
      providerId: command.providerId,
      bridgeLaunch,
      ...(command.cwd === undefined ? {} : { cwd: command.cwd }),
      ...(contributedEnv.length === 0 ? {} : { contributedEnv }),
    });
  },
  "provider.usage": async (command, options) => {
    const [bridgeLaunch, contributedEnv] = await Promise.all([
      resolveRuntimeBridgeLaunch(command.bridgeLaunch, options),
      withClaudeProfileEnvironment({
        options,
        context: { ...command, contributedEnv: [] },
      }),
    ]);

    return options.providerUsage({
      providerId: command.providerId,
      bridgeLaunch,
      ...(contributedEnv.length === 0 ? {} : { contributedEnv }),
    });
  },
  "host.discover_repos": readIsolatedHostCommand,
  "provider.installation.status": async (command, options) => {
    const bridgeLaunch = await resolveRuntimeBridgeLaunch(
      command.bridgeLaunch,
      options,
    );

    return options.providerInstallationStatus({
      providerId: command.providerId,
      bridgeLaunch,
    });
  },
  "provider.installation.run": runProviderInstallationOnHost,
  "provider.installation.start": startProviderInstallationOnHost,
  "provider.installation.get": getProviderInstallationOnHost,
  "workspace.status": readAvailableWorkspace,
  "workspace.diff": readAvailableWorkspace,
  "workspace.diffFiles": readAvailableWorkspace,
  "workspace.diffPatch": readAvailableWorkspace,
  "workspace.gitActivity": readAvailableWorkspace,
  "workspace.pull_request": async (command, options) => {
    const resolution = await resolveWorkspaceForCommand({
      environmentId: command.environmentId,
      requireGit: true,
      runtimeManager: options.runtimeManager,
      workspaceContext: command.workspaceContext,
    });

    if (!resolution.ok) {
      return resolution.failure.code === "not_git_repo"
        ? { outcome: "absent" }
        : { outcome: "unavailable", message: resolution.failure.message };
    }

    const lookup = await resolution.entry.workspace.getPullRequest(
      userExecutableProcessOptions(options.runtimeManager.getShellEnv()),
    );

    switch (lookup.outcome) {
      case "found":
        return { outcome: "available", pullRequest: lookup.pullRequest };
      case "none":
        return { outcome: "absent" };
      case "unavailable":
        return { outcome: "unavailable", message: lookup.message };
    }
  },
  "server_access.inspect_direct_probe": (_command, options) =>
    requireServerMove(options).inspectDirectProbe(),
  "server_access.probe_direct": (command, options) =>
    requireServerMove(options).probeDirect(command),
  "server_access.prove_current_primary": (command, options) =>
    requireServerMove(options).proveCurrentPrimary(command),
  "server_access.release_direct_probe": (command, options) =>
    requireServerMove(options).releaseDirectProbe(command),
  "server_move.inspect": (command, options) =>
    requireServerMove(options).inspect(command),
  "server_move.probe": (command, options) =>
    requireServerMove(options).probe(command),
  "server_move.prepare": (command, options) =>
    requireServerMove(options).prepare(command),
  "server_move.activate": (command, options) =>
    requireServerMove(options).activate(command),
  "server_move.abort": (command, options) =>
    requireServerMove(options).abort(command),
  "server_move.delete_old_copy": (_command, options) =>
    requireServerMove(options).deleteOldCopy(),
};

async function dispatchSharedCommand(
  command: HostDaemonCommand,
  options: CommandDispatchOptions,
): Promise<{ handled: false } | { handled: true; result: unknown }> {
  const sharedExecution = options.sharedExecution;

  const executionContext =
    "executionContext" in command
      ? command.executionContext
      : "resumeContext" in command
        ? command.resumeContext.executionContext
        : undefined;

  const knownShared =
    "threadId" in command
      ? sharedExecution?.forThread(command.threadId)
      : undefined;

  if (executionContext !== undefined || knownShared !== undefined) {
    if (sharedExecution === undefined)
      throw new ExpectedCommandDispatchError(
        "shared_execution_unavailable",
        "This daemon has no verified shared execution boundary",
      );

    const workspacePath =
      "workspaceContext" in command
        ? command.workspaceContext.workspacePath
        : "resumeContext" in command
          ? command.resumeContext.workspaceContext.workspacePath
          : knownShared?.workspacePath;

    const run =
      executionContext !== undefined &&
      "threadId" in command &&
      workspacePath !== undefined
        ? sharedExecution.require(
            executionContext,
            command.threadId,
            workspacePath,
          )
        : knownShared;

    if (run === undefined)
      throw new ExpectedCommandDispatchError(
        "shared_execution_unavailable",
        "The shared run has not been prepared",
      );

    const scoped: CommandDispatchOptions = {
      ...options,
      sharedRun: run,
      runtimeManager: run.manager,
      threadStorageRootPath: run.sandbox.sandbox.homePath,
      refreshShellEnv: async () => undefined,
      providerInstallationStatus: (args) =>
        run.manager.withProviderMaintenanceRuntime(
          { dataDir: run.sandbox.sandbox.homePath },
          (runtime) => runtime.providerInstallationStatus(args),
        ),
    };

    if (command.type === "thread.stop") {
      const result = await commandHandlers["thread.stop"](command, scoped);

      if (result.activeTurnRetained !== true)
        await sharedExecution.closeRun(run);

      return { handled: true, result };
    }

    if (executionContext === undefined)
      throw new ExpectedCommandDispatchError(
        "shared_execution_unavailable",
        "Shared runtime commands require their current execution context",
      );

    if (command.type === "thread.start")
      return {
        handled: true,
        result: await startThread(
          {
            ...command,
            injectedSkillSources: [],
            contributedEnv: sharedExecution.environment(
              run,
              command.contributedEnv,
            ),
          },
          scoped,
        ),
      };

    if (command.type === "turn.submit") {
      const resolved = {
        ...command,
        resumeContext: {
          ...command.resumeContext,
          injectedSkillSources: [],
          contributedEnv: sharedExecution.environment(
            run,
            command.resumeContext.contributedEnv,
          ),
        },
      };

      return {
        handled: true,
        result: await submitTurnCommand(resolved, scoped),
      };
    }

    throw new ExpectedCommandDispatchError(
      "shared_execution_unavailable",
      "This operation is not supported by the shared execution boundary",
    );
  }

  return { handled: false };
}

export async function dispatchCommand<
  TType extends HostDaemonSettledCommandType,
>(
  command: Extract<HostDaemonCommand, { type: TType }>,
  options: CommandDispatchOptions,
): Promise<HostDaemonCommandResult<TType>> {
  const hasExecutionContext =
    ("executionContext" in command && command.executionContext !== undefined) ||
    ("resumeContext" in command &&
      command.resumeContext.executionContext !== undefined);

  if (
    options.sharedExecution?.hasProtectedWorkspaces === true ||
    hasExecutionContext
  ) {
    const shared = await dispatchSharedCommand(command, options);

    if (shared.handled) return shared.result as HostDaemonCommandResult<TType>;
    await assertNoUnscopedSharedPath(command, options);
  }

  try {
    return await withVcsProcessPriority("interactive", () =>
      commandHandlers[command.type](command, options),
    );
  } catch (error) {
    const workspaceContext =
      "workspaceContext" in command
        ? command.workspaceContext
        : "resumeContext" in command
          ? command.resumeContext.workspaceContext
          : null;

    if (
      command.type !== "thread.archive" &&
      workspaceContext !== null &&
      (await isMissingWorkspaceError(error, workspaceContext.workspacePath))
    ) {
      throw new ExpectedCommandDispatchError(
        "path_not_found",
        `Workspace directory does not exist: ${workspaceContext.workspacePath}`,
      );
    }

    throwExpectedWorkspacePathNotFoundOrRethrow(error);
  } finally {
    invalidateWorkspaceReadsAfterCommand(command, options);
  }
}

function invalidateWorkspaceReadsAfterCommand(
  command: Extract<HostDaemonCommand, { type: HostDaemonSettledCommandType }>,
  options: CommandDispatchOptions,
): void {
  if (command.type === "project.clone") return;
  options.workspaceReads.invalidateEnvironment(command.environmentId);
}

export async function dispatchOnlineRpcCommand<
  TType extends HostDaemonOnlineRpcCommandType,
>(
  command: Extract<HostDaemonOnlineRpcCommand, { type: TType }>,
  options: CommandDispatchOptions,
): Promise<HostDaemonOnlineRpcResult<TType>> {
  if (
    command.type !== "shared.run.prepare" &&
    options.sharedExecution?.hasProtectedWorkspaces === true
  )
    await assertNoUnscopedSharedPath(command, options);

  try {
    return await withVcsProcessPriority(
      command.type === "workspace.pull_request"
        ? "background"
        : command.type === "workspace.status"
          ? "status"
          : "interactive",
      () => onlineRpcHandlers[command.type](command, options),
    );
  } catch (error) {
    throwExpectedWorkspacePathNotFoundOrRethrow(error);
  }
}

async function assertNoUnscopedSharedPath(
  command: unknown,
  options: CommandDispatchOptions,
): Promise<void> {
  if (options.sharedExecution === undefined) return;

  const visit = async (value: unknown, name: string): Promise<void> => {
    if (
      typeof value === "string" &&
      (name.toLowerCase().endsWith("path") ||
        name.toLowerCase().endsWith("paths") ||
        ["cwd", "directory", "root", "roots"].includes(name)) &&
      isAbsolute(value)
    ) {
      await options.sharedExecution?.assertUnscopedPath(value);
    } else if (Array.isArray(value)) {
      await Promise.all(value.map((entry) => visit(entry, name)));
    } else if (value !== null && typeof value === "object") {
      await Promise.all(
        Object.entries(value).map(([key, entry]) => visit(entry, key)),
      );
    }
  };

  await visit(command, "");
}
