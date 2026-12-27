import { randomUUID } from "node:crypto";
import { redactCredentialText } from "@omnyo/domain";
import { setProviderCliStartupFailure } from "./provider-cli-startup-state.js";
import { setTimeout as sleep } from "node:timers/promises";
import { getSessionById, getThread, type DbConnection } from "@omnyo/db";
import type {
  HostDaemonOnlineRpcCommand,
  ProviderCliInstallEvent,
  ProviderInstallationOperation,
} from "@omnyo/host-daemon-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps as AppDeps } from "../../types.js";
import {
  callHostOnlineRpcForWork,
  callHostRetryableOnlineRpc,
} from "../hosts/online-rpc.js";
import { listActiveThreadsForHost } from "../server-move/stop-work.js";
import { stopThreadForAppUpdate } from "../threads/thread-lifecycle.js";
import { requestQueuedMessageDispatch } from "../threads/queued-message-dispatch.js";
import { serializeProviderInstallation } from "./provider-installations.js";
import {
  isServerRestartDraining,
  reserveHostUpdateDrain,
} from "./server-update-drain.js";

const PROVIDER_CLI_START_TIMEOUT_MS = 30_000;

const PROVIDER_CLI_OPERATION_TIMEOUT_MS = 15 * 60_000;

const PROVIDER_CLI_OPERATION_RPC_TIMEOUT_MS = 5_000;

const PROVIDER_CLI_OPERATION_POLL_MS = 500;

type InstallationCommand = Extract<
  HostDaemonOnlineRpcCommand,
  { type: "provider.installation.start" }
>;

type UpdateRequest = Omit<InstallationCommand, "type" | "operationId"> & {
  hostId: string;
  confirmInterruptingThreads?: boolean;
};

type UpdateHold =
  | { kind: "host-drain"; release: () => void }
  | { kind: "provider-install-lock"; release: () => void };

type UpdateState =
  | { kind: "queued" }
  | { kind: "running"; hold: UpdateHold }
  | { kind: "reconciling"; hold: UpdateHold }
  | { kind: "uncertain"; hold: UpdateHold }
  | { kind: "finished" };

interface UpdateJob {
  request: UpdateRequest;
  operationId: string;
  events: ProviderCliInstallEvent[];
  observers: Set<ReadableStreamDefaultController<Uint8Array>>;
  state: UpdateState;
}

const jobs = new WeakMap<AppDeps["db"], Map<string, Map<string, UpdateJob>>>();

const installLocks = new WeakMap<DbConnection, Map<string, symbol>>();

function providerInstallLockKey(hostId: string, providerId: string): string {
  return `${hostId}\0${providerId}`;
}

export function reserveProviderInstallLock(
  db: DbConnection,
  hostId: string,
  providerId: string,
): () => void {
  let locks = installLocks.get(db);

  if (locks === undefined) {
    locks = new Map();
    installLocks.set(db, locks);
  }

  const key = providerInstallLockKey(hostId, providerId);

  if (locks.has(key)) {
    throw new Error(
      `A CLI installation is already in progress for ${providerId} on this machine`,
    );
  }

  const owner = Symbol(key);
  locks.set(key, owner);

  return () => {
    if (locks.get(key) === owner) locks.delete(key);
  };
}

export function isProviderInstallLocked(
  db: DbConnection,
  hostId: string,
  providerId: string,
): boolean {
  return (
    installLocks.get(db)?.has(providerInstallLockKey(hostId, providerId)) ??
    false
  );
}

export function listActiveThreadsForHostProvider(
  deps: AppDeps,
  hostId: string,
  providerId: string,
): { hostId: string | null; id: string }[] {
  return listActiveThreadsForHost(deps, hostId).filter(
    (row) => getThread(deps.db, row.id)?.providerId === providerId,
  );
}

export function assertNoBlockingThreadsForProviderAction(
  deps: AppDeps,
  hostId: string,
  providerId: string,
  action: UpdateRequest["action"],
): void {
  if (action === "install") return;

  const runningThreads = listActiveThreadsForHostProvider(
    deps,
    hostId,
    providerId,
  );

  if (runningThreads.length > 0) {
    throw new ApiError(
      409,
      "threads_running",
      `${String(runningThreads.length)} chat${runningThreads.length === 1 ? " is" : "s are"} running on this machine for ${providerId}. Use Force update to pause chats and update now.`,
      { details: { runningThreadCount: runningThreads.length } },
    );
  }
}

function hostJobs(deps: AppDeps): Map<string, Map<string, UpdateJob>> {
  let hosts = jobs.get(deps.db);

  if (hosts === undefined) {
    hosts = new Map();
    jobs.set(deps.db, hosts);
  }

  return hosts;
}

function hostProviderJobs(
  deps: AppDeps,
  hostId: string,
): Map<string, UpdateJob> {
  const hosts = hostJobs(deps);
  let providers = hosts.get(hostId);

  if (providers === undefined) {
    providers = new Map();
    hosts.set(hostId, providers);
  }

  return providers;
}

function emit(job: UpdateJob, event: ProviderCliInstallEvent): void {
  job.events.push(event);
  const bytes = new TextEncoder().encode(`${JSON.stringify(event)}\n`);

  for (const observer of job.observers) {
    try {
      observer.enqueue(bytes);
    } catch {
      job.observers.delete(observer);
    }
  }
}

function progress(
  job: UpdateJob,
  phase: Extract<ProviderCliInstallEvent, { type: "progress" }>["phase"],
  message: string,
): void {
  const previous = job.events.at(-1);

  if (previous?.type === "progress" && previous.phase === phase) return;
  emit(job, {
    type: "progress",
    provider: job.request.providerId,
    phase,
    message,
  });
}

function closeObservers(job: UpdateJob): void {
  for (const observer of job.observers) {
    try {
      observer.close();
    } catch {
      job.observers.delete(observer);
    }
  }

  job.observers.clear();
}

function resumeChats(deps: AppDeps, job: UpdateJob): void {
  if (
    job.state.kind !== "running" &&
    job.state.kind !== "reconciling" &&
    job.state.kind !== "uncertain"
  )
    return;

  const { hold } = job.state;
  job.state = { kind: "finished" };

  if (hold.kind === "host-drain") {
    progress(job, "resuming", "Resuming chats on this machine.");
    hold.release();
    requestQueuedMessageDispatch(deps, {
      kind: "idle-recovery",
      now: Date.now(),
    });

    return;
  }

  hold.release();
}

function finishInstallation(
  deps: AppDeps,
  job: UpdateJob,
  operation: ProviderInstallationOperation,
): void {
  resumeChats(deps, job);

  const success = operation.events.some(
    (event) => event.type === "completed" && event.success,
  );

  if (success) {
    setProviderCliStartupFailure(
      deps.db,
      job.request.hostId,
      job.request.providerId,
      null,
    );
    setProviderCliStartupFailure(deps.db, job.request.hostId, "*", null);
    deps.providerRegistry.forgetInstalledKey({
      hostId: job.request.hostId,
      providerId: job.request.providerId,
    });
    deps.lifecycleDedupers.providerModelCatalogs.clearFailure(
      job.request.hostId,
      job.request.providerId,
    );
  }

  for (const event of operation.events) emit(job, event);

  if (!success)
    deps.logger.warn(
      {
        hostId: job.request.hostId,
        providerId: job.request.providerId,
        operationId: job.operationId,
        code: "provider_cli_install_failed",
      },
      "Provider CLI installation failed",
    );

  if (!success && !operation.events.some((event) => event.type === "error")) {
    const result = operation.events.find((event) => event.type === "completed");

    const reason = result?.signal
      ? `The installer stopped with signal ${result.signal}.`
      : result && result.exitCode !== null
        ? `The installer exited with code ${result.exitCode}.`
        : "The installer returned no result.";

    emit(job, {
      type: "error",
      provider: job.request.providerId,
      code: "provider_cli_install_failed",
      message: reason,
    });
  }
}

function assertCurrentWorker(deps: AppDeps, hostId: string): void {
  const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);

  const session =
    sessionId === null ? null : getSessionById(deps.db, { sessionId });

  if (session === null) {
    throw new ApiError(
      502,
      "host_unavailable",
      "The machine is not connected.",
    );
  }
}

function uncertainOutcome(job: UpdateJob): void {
  if (job.state.kind !== "running" && job.state.kind !== "reconciling") return;
  job.state = { kind: "uncertain", hold: job.state.hold };
  emit(job, {
    type: "error",
    provider: job.request.providerId,
    code: "provider_cli_update_outcome_unknown",
    message:
      job.state.hold.kind === "host-drain"
        ? "The machine has not confirmed the update result. Chats are still paused. Reconnect the machine, then retry to check the same update."
        : "The machine has not confirmed the installation result. Reconnect the machine, then retry to check the same installation.",
  });
}

async function observeInstallation(
  deps: AppDeps,
  job: UpdateJob,
  initial: ProviderInstallationOperation | null,
): Promise<void> {
  const deadline = Date.now() + PROVIDER_CLI_OPERATION_TIMEOUT_MS;
  let operation = initial;
  let holdReleased = false;

  while (true) {
    if (operation !== null) {
      if (
        holdReleased &&
        (operation.state === "completed" || operation.state === "failed")
      ) {
        finishInstallation(deps, job, operation);

        return;
      }

      if (operation.state === "installing" || operation.state === "verifying") {
        progress(
          job,
          operation.state,
          operation.state === "verifying"
            ? "Checking the installed CLI version."
            : "Updating the CLI on this machine.",
        );
      } else if (!holdReleased) {
        progress(
          job,
          "waiting-for-host",
          "Waiting for the machine to release the update hold.",
        );
      }
    }

    if (Date.now() >= deadline) {
      uncertainOutcome(job);

      return;
    }

    try {
      const result = await callHostRetryableOnlineRpc(deps, {
        hostId: job.request.hostId,
        timeoutMs: PROVIDER_CLI_OPERATION_RPC_TIMEOUT_MS,
        command: {
          type: "provider.installation.get",
          operationId: job.operationId,
        },
      });

      operation = result.operation;
      holdReleased = !result.held;

      if (operation === null && !result.held) {
        resumeChats(deps, job);
        emit(job, {
          type: "error",
          provider: job.request.providerId,
          code: "provider_cli_update_result_unavailable",
          message:
            "The machine no longer has this update result. Chats have resumed. Check the installed CLI version before trying another update.",
        });

        return;
      }
    } catch (error) {
      operation = null;
      holdReleased = false;
      progress(
        job,
        "waiting-for-host",
        "Waiting for the machine to confirm the update result.",
      );
      deps.logger.debug(
        {
          err: error,
          hostId: job.request.hostId,
          operationId: job.operationId,
        },
        "Waiting for provider CLI installation result",
      );
    }

    if (
      operation === null ||
      !holdReleased ||
      (operation.state !== "completed" && operation.state !== "failed")
    ) {
      await sleep(PROVIDER_CLI_OPERATION_POLL_MS);
    }
  }
}

function assertServerNotRestarting(deps: AppDeps): void {
  if (isServerRestartDraining(deps.db)) {
    throw new ApiError(
      409,
      "runtime_update_busy",
      "An Omnyo update is already in progress. Wait for it to finish, then retry the CLI update.",
    );
  }
}

async function stopActiveThreadsForProvider(
  deps: AppDeps,
  args: {
    hostId: string;
    providerId: string;
    shouldContinue: () => boolean;
    timeoutMs: number;
  },
): Promise<void> {
  const deadline = Date.now() + args.timeoutMs;
  const inflight = new Map<string, Promise<void>>();
  const failures: unknown[] = [];

  while (true) {
    const failure = failures[0];

    if (failure !== undefined) throw failure;

    const running =
      args.shouldContinue() === false
        ? []
        : listActiveThreadsForHostProvider(deps, args.hostId, args.providerId);

    if (running.length === 0 && inflight.size === 0) return;

    if (Date.now() >= deadline) {
      const count = Math.max(running.length, inflight.size);

      throw new Error(
        `${count === 1 ? "1 turn" : `${count} turns`} did not stop. Stop them, then try again.`,
      );
    }

    for (const row of running) {
      if (inflight.has(row.id)) continue;

      const thread = getThread(deps.db, row.id);

      if (thread === null) continue;

      const environment =
        thread.environmentId === null || row.hostId === null
          ? null
          : { id: thread.environmentId, hostId: row.hostId };

      inflight.set(
        row.id,
        stopThreadForAppUpdate(deps, thread, environment).then(
          () => {
            inflight.delete(row.id);
          },
          (error: unknown) => {
            inflight.delete(row.id);
            failures.push(error);
          },
        ),
      );
    }

    await Promise.race([
      sleep(Math.min(250, Math.max(0, deadline - Date.now()))),
      ...inflight.values(),
    ]);
  }
}

async function executeJob(deps: AppDeps, job: UpdateJob): Promise<void> {
  if (job.state.kind === "reconciling") {
    job.state = { kind: "running", hold: job.state.hold };
    await observeInstallation(deps, job, null);

    return;
  }

  assertCurrentWorker(deps, job.request.hostId);

  const isInstall = job.request.action === "install";
  const force = !isInstall && job.request.confirmInterruptingThreads === true;

  if (force) assertServerNotRestarting(deps);

  let hold: UpdateHold;

  if (isInstall) {
    try {
      hold = {
        kind: "provider-install-lock",
        release: reserveProviderInstallLock(
          deps.db,
          job.request.hostId,
          job.request.providerId,
        ),
      };
    } catch {
      throw new ApiError(
        409,
        "provider_cli_update_in_progress",
        `Another CLI installation is in progress for ${job.request.providerId} on this machine. Wait for it to finish, then retry.`,
      );
    }
  } else {
    hold = {
      kind: "host-drain",
      release: reserveHostUpdateDrain(deps.db, job.request.hostId),
    };
  }

  job.state = { kind: "running", hold };
  const deadline = Date.now() + PROVIDER_CLI_START_TIMEOUT_MS;

  if (force) {
    try {
      progress(
        job,
        "pausing",
        `Pausing ${job.request.providerId} chats on this machine.`,
      );
      await stopActiveThreadsForProvider(deps, {
        hostId: job.request.hostId,
        providerId: job.request.providerId,
        shouldContinue: () => job.state.kind === "running",
        timeoutMs: Math.max(0, deadline - Date.now()),
      });
    } catch (error) {
      resumeChats(deps, job);
      throw new ApiError(
        409,
        "provider_cli_pause_failed",
        error instanceof Error
          ? error.message
          : "Chats could not pause for the CLI update.",
      );
    }
  }

  progress(
    job,
    "waiting-for-host",
    isInstall
      ? `Waiting for the machine to install ${job.request.providerId}.`
      : "Waiting for the machine to start the CLI update.",
  );
  let operation: ProviderInstallationOperation | null = null;
  let refusal: ApiError | null = null;

  try {
    while (true) {
      const remainingMs = deadline - Date.now();

      if (remainingMs <= 0)
        throw (
          refusal ??
          new ApiError(
            409,
            "runtime_update_busy",
            "The machine did not become idle in time for the CLI update.",
          )
        );

      try {
        assertServerNotRestarting(deps);

        if (!force) {
          assertNoBlockingThreadsForProviderAction(
            deps,
            job.request.hostId,
            job.request.providerId,
            job.request.action,
          );
        }

        operation = await callHostOnlineRpcForWork(deps, {
          hostId: job.request.hostId,
          timeoutMs: Math.min(
            PROVIDER_CLI_OPERATION_RPC_TIMEOUT_MS,
            remainingMs,
          ),
          command: {
            type: "provider.installation.start",
            operationId: job.operationId,
            providerId: job.request.providerId,
            action: job.request.action,
            bridgeLaunch: job.request.bridgeLaunch,
          },
        });

        break;
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          error.body.code !== "runtime_update_busy"
        )
          throw error;

        if (refusal === null)
          deps.logger.debug(
            {
              hostId: job.request.hostId,
              providerId: job.request.providerId,
              operationId: job.operationId,
              code: error.body.code,
            },
            "Waiting for worker activity before updating the provider CLI",
          );
        refusal = error;
        const remainingAfterRefusalMs = deadline - Date.now();

        if (remainingAfterRefusalMs <= 0) throw error;
        await sleep(
          Math.min(PROVIDER_CLI_OPERATION_POLL_MS, remainingAfterRefusalMs),
        );
      }
    }
  } catch (error) {
    if (
      error instanceof ApiError &&
      (error.status < 500 ||
        [
          "runtime_update_busy",
          "provider_installation_operation_conflict",
          "direct_access_held",
        ].includes(error.body.code))
    ) {
      resumeChats(deps, job);
      throw error;
    }
  }

  await observeInstallation(deps, job, operation);
}

async function runInstallation(deps: AppDeps, job: UpdateJob): Promise<void> {
  if (job.request.action === "install") {
    await executeJob(deps, job);

    return;
  }

  await serializeProviderInstallation(deps, job.request.hostId, () =>
    executeJob(deps, job),
  );
}

function launch(deps: AppDeps, job: UpdateJob): void {
  void runInstallation(deps, job)
    .catch((error: unknown) => {
      deps.logger.warn(
        {
          hostId: job.request.hostId,
          providerId: job.request.providerId,
          operationId: job.operationId,
          code:
            error instanceof ApiError
              ? error.body.code
              : "provider_cli_update_failed",
          message: redactCredentialText(
            error instanceof Error ? error.message : String(error),
          )
            .split(/\r?\n/u, 1)[0]
            ?.trim()
            .slice(0, 300),
        },
        "Provider CLI update failed",
      );
      emit(job, {
        type: "error",
        provider: job.request.providerId,
        code:
          error instanceof ApiError
            ? error.body.code
            : "provider_cli_update_failed",
        message:
          error instanceof ApiError
            ? error.body.message
            : "The CLI update could not finish. Review the update log, then retry.",
      });

      if (job.state.kind === "running" || job.state.kind === "reconciling")
        uncertainOutcome(job);
      else if (job.state.kind === "queued") job.state = { kind: "finished" };
    })
    .finally(() => {
      closeObservers(job);
      const providers = hostJobs(deps).get(job.request.hostId);

      if (
        job.state.kind === "finished" &&
        providers?.get(job.request.providerId) === job
      ) {
        providers.delete(job.request.providerId);

        if (providers.size === 0) {
          hostJobs(deps).delete(job.request.hostId);
        }
      }
    });
}

export function pendingProviderCliUpdateRequest(
  deps: AppDeps,
  hostId: string,
): UpdateRequest | null {
  const providers = hostJobs(deps).get(hostId);

  if (providers === undefined) return null;

  for (const job of providers.values()) {
    if (job.state.kind !== "finished" && job.request.action === "update") {
      return job.request;
    }
  }

  for (const job of providers.values()) {
    if (job.state.kind !== "finished") {
      return job.request;
    }
  }

  return null;
}

export function providerCliUpdateResponse(
  deps: AppDeps,
  request: UpdateRequest,
): Response {
  assertCurrentWorker(deps, request.hostId);

  if (request.confirmInterruptingThreads !== true) {
    assertNoBlockingThreadsForProviderAction(
      deps,
      request.hostId,
      request.providerId,
      request.action,
    );
  }

  const providers = hostProviderJobs(deps, request.hostId);
  let job = providers.get(request.providerId);
  let shouldLaunch = false;

  if (job === undefined) {
    if (request.action === "update") {
      const conflictingUpdate = [...providers.values()].find(
        (candidate) =>
          candidate.state.kind !== "finished" &&
          candidate.request.action === "update" &&
          candidate.request.providerId !== request.providerId,
      );

      if (conflictingUpdate !== undefined) {
        throw new ApiError(
          409,
          "provider_cli_update_in_progress",
          "Another CLI update is in progress on this machine. Wait for it to finish, then retry.",
        );
      }
    }

    job = {
      request,
      operationId: randomUUID(),
      events: [],
      observers: new Set(),
      state: { kind: "queued" },
    };
    providers.set(request.providerId, job);
    shouldLaunch = true;
  } else if (job.request.action !== request.action) {
    throw new ApiError(
      409,
      "provider_cli_update_in_progress",
      "Another CLI update is in progress on this machine. Wait for it to finish, then retry.",
    );
  } else if (job.state.kind === "uncertain") {
    job.state = { kind: "reconciling", hold: job.state.hold };
    shouldLaunch = true;
  }

  const active = job;
  let observer: ReadableStreamDefaultController<Uint8Array> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      observer = controller;
      active.observers.add(controller);
      const encoder = new TextEncoder();

      for (const event of active.events)
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));

      if (shouldLaunch) launch(deps, active);
    },
    cancel() {
      if (observer !== null) active.observers.delete(observer);
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "application/x-ndjson; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
