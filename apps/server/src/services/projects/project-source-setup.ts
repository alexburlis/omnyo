import { checkoutRemoteIdentity } from "@omnyo/host-daemon-contract";
import type { CheckoutDecision } from "@omnyo/server-contract";
import { NotificationBuffer } from "../lib/notification-buffer.js";
import {
  assertCurrent,
  changed,
  checkoutScope,
  checkoutTarget,
  decideCheckout,
  hasChanges,
  inspectTarget,
  pathConflict,
  previewCheckout,
  rejectSelection,
  takePreview,
  type CheckoutKey,
  type Target,
  type Ready,
  type InputCheck,
} from "./checkout-decision.js";
import { createCloneProgressReporter } from "./clone-progress.js";
import type { PluginEnvironmentProviderProgress } from "@omnyo/plugin-sdk/environment-provider";
import { registerEnvironmentProgressReport } from "../environments/environment-hooks.js";
import { resolveHostEnvironment } from "../hosts/host-environment.js";
import {
  createProjectSource,
  LOCAL_OWNER_USER_ID,
  type DbTransaction,
  type DbNotifier,
  type DbQueryConnection,
  getProjectSourceByHost,
  isSqliteUniqueConstraintOnColumns,
  setProjectGitRemoteUrlIfMissing,
} from "@omnyo/db";
import type { CommandResultSideEffectsDeps } from "../../internal/command-result-side-effects.js";
import { ApiError } from "../../errors.js";
import { COMMAND_TIMEOUT_MS } from "../../constants.js";
import { callHostOnlineRpcForWork } from "../hosts/online-rpc.js";
import { runLiveHostCommand } from "../hosts/live-command.js";
import { randomUUID } from "node:crypto";

import {
  areHostPathsEqual,
  type ProjectSource,
  isWindowsHostPath,
} from "@omnyo/domain";
import type { AppDeps } from "../../types.js";

export function assertPathMatchesHostPlatform(
  deps: Pick<AppDeps, "hub">,
  args: { hostId: string; path: string },
): void {
  const platform = deps.hub.getDaemonPlatformForHost(args.hostId);

  if (platform === null || platform === "unknown") {
    return;
  }

  const isWindowsPath = isWindowsHostPath(args.path);

  if (platform === "win32" && !isWindowsPath) {
    throw new ApiError(
      400,
      "invalid_request",
      "This machine uses Windows paths. Use an absolute path like C:\\Users\\me\\repo.",
    );
  }

  if (platform !== "win32" && isWindowsPath) {
    throw new ApiError(
      400,
      "invalid_request",
      "This machine uses POSIX paths. Use an absolute path like /home/me/repo.",
    );
  }
}

export function projectSourceHostConflict(): ApiError {
  return new ApiError(
    409,
    "project_source_host_conflict",
    "Project already has a source on this host",
  );
}

export function registerProjectSourceOnHost(
  deps: { db: DbQueryConnection; hub: DbNotifier },
  args: {
    projectId: string;
    hostId: string;
    path: string;
    gitRemoteUrl: string | null;
    ownsPath?: boolean;
  },
) {
  let source;

  try {
    source = createProjectSource(deps.db, deps.hub, {
      projectId: args.projectId,
      type: "local_path",
      hostId: args.hostId,
      path: args.path,
      ownsPath: args.ownsPath ?? false,
    });
  } catch (error) {
    if (
      error instanceof Error &&
      isSqliteUniqueConstraintOnColumns(error, {
        columnNames: ["project_id", "host_id"],
        indexName: "project_sources_project_host_idx",
        tableName: "project_sources",
      })
    ) {
      throw projectSourceHostConflict();
    }

    throw error;
  }

  if (args.gitRemoteUrl !== null) {
    setProjectGitRemoteUrlIfMissing(
      deps.db,
      deps.hub,
      args.projectId,
      args.gitRemoteUrl,
    );
  }

  return source;
}

type Deps = CommandResultSideEffectsDeps;

type Commit = (
  tx: DbTransaction,
  source: ProjectSource,
  fingerprint: string,
  directoryIdentity: string,
  branch: string,
) => void;

interface EnsureProjectSourceArgs {
  mode?: "explicit" | "resume";
  targetPath?: string;
  decisionId?: string;
  ownerUserId?: string;
  report?: PluginEnvironmentProviderProgress;
  projectId: string;
  projectName: string;
  hostId: string;
  remoteUrl: string | null;
}

interface Confirmation extends CheckoutKey {
  targetPath: string;
  decisionId: string;
  choice: "adopt" | "adopt-dirty" | "registered" | "clone";
  commit?: Commit;
}

type Setup = {
  target: Target;
  listeners: Set<PluginEnvironmentProviderProgress>;
  promise: Promise<ProjectSource>;
};

const pendingSetups = new WeakMap<Deps["db"], Map<string, Setup>>();

const defaultPaths = new WeakMap<Deps["db"], Map<string, Promise<string>>>();

export function hasPendingProjectSourceSetupOnHost(
  db: Deps["db"],
  hostId: string,
) {
  return [...(pendingSetups.get(db)?.values() ?? [])].some(
    (s) => s.target.hostId === hostId,
  );
}

async function defaultPath(deps: Deps, key: CheckoutKey, projectSlug: string) {
  const { session } = checkoutScope(deps, key);

  const id = JSON.stringify([
    session.id,
    key.ownerUserId,
    key.projectId,
    projectSlug,
  ]);

  let paths = defaultPaths.get(deps.db);

  if (!paths) {
    paths = new Map();
    defaultPaths.set(deps.db, paths);
  }

  const active = paths.get(id);

  if (active) return active;

  const task = callHostOnlineRpcForWork(deps, {
    hostId: key.hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: { type: "project.clone_default_path", projectSlug },
  }).then((value) => value.path);

  paths.set(id, task);

  try {
    return await task;
  } finally {
    paths.delete(id);
  }
}

export async function resolveCheckoutTarget(
  deps: Deps,
  args: CheckoutKey & {
    projectName: string;
    targetPath?: string;
    mode?: "explicit" | "resume";
  },
): Promise<string> {
  return (
    args.targetPath ??
    defaultPath(
      deps,
      args,
      args.mode === "explicit" ? args.projectName : "project-" + args.projectId,
    )
  );
}

export async function inspectProjectCheckout(
  deps: Deps,
  args: CheckoutKey & { targetPath?: string },
): Promise<CheckoutDecision> {
  let path = args.targetPath ?? "";

  try {
    const { project } = checkoutScope(deps, args);
    path = args.targetPath ?? (await defaultPath(deps, args, project.name));
    assertPathMatchesHostPlatform(deps, { hostId: args.hostId, path });
    const target = checkoutTarget(deps, args, path);
    const facts = await inspectTarget(deps, target);

    const decision = previewCheckout(
      deps,
      target,
      decideCheckout(deps, target, facts),
    );

    if (
      decision.state === "blocked" &&
      !target.source &&
      [
        "incomplete",
        "locked",
        "occupied",
        "wrong_remote",
        "unknown_writer",
        "unsupported_layout",
      ].includes(decision.reason)
    ) {
      const sibling = checkoutTarget(deps, args, path + "-recovered");
      const alternate = await inspectTarget(deps, sibling);

      if (decideCheckout(deps, sibling, alternate).state === "can-clone")
        return { ...decision, suggestedPath: sibling.path };
    }

    return decision;
  } catch (error) {
    if (
      !(error instanceof ApiError) ||
      error.status === 403 ||
      error.status === 404
    )
      throw error;
    const offline = error.body.code === "host_unavailable";

    return {
      state: offline ? "offline" : "blocked",
      path,
      hostId: args.hostId,
      reason: error.body.code,
      message: offline
        ? "Reconnect this machine and check again."
        : error.body.code === "checkout_update_required"
          ? error.message
          : "Could not verify this checkout. Check access or choose another folder.",
    };
  }
}

export async function verifyProjectCheckout(
  deps: Deps,
  args: CheckoutKey & { path?: string; inputs?: InputCheck[] },
) {
  const source = getProjectSourceByHost(deps.db, args.projectId, args.hostId);

  if (
    !source ||
    (args.path !== undefined && !areHostPathsEqual(args.path, source.path))
  )
    throw projectSourceHostConflict();
  const target = checkoutTarget(deps, args, source.path);

  const found = decideCheckout(
    deps,
    target,
    await inspectTarget(deps, target, args.inputs),
  );

  if (found.state !== "registered") return rejectSelection(found);

  return {
    source,
    fingerprint: found.facts.fingerprint,
    branch: found.facts.branch,
    head: found.facts.head,
    directoryIdentity: found.facts.directoryIdentity,
    inputs: found.facts.inputs,
  };
}

async function claim(
  deps: Deps,
  target: Target,
  action: "reserve" | "release" | "consume",
  facts: { fingerprint: string; generation: string },
  operationId: string,
) {
  const { hostId, path, projectId, ownerUserId, expectedRemote } = target;

  const { ok } = await callHostOnlineRpcForWork(deps, {
    hostId,
    timeoutMs: COMMAND_TIMEOUT_MS,
    command: {
      type: "project.checkout_claim",
      action,
      path,
      projectId,
      ownerUserId,
      expectedRemote,
      operationId,
      generation: facts.generation,
      fingerprint: facts.fingerprint,
    },
  });

  if (!ok) changed();
}

async function clone(
  deps: Deps,
  target: Target,
  empty: { fingerprint: string; generation: string },
  report: PluginEnvironmentProviderProgress,
) {
  const { hostId, path, remoteUrl, projectId, ownerUserId, expectedRemote } =
    target;

  const operationId = "project-clone-" + randomUUID();
  await claim(deps, target, "reserve", empty, operationId);
  const progress = createCloneProgressReporter(report);

  const unregister = registerEnvironmentProgressReport(deps, {
    hostId,
    operationId,
    report: progress.report,
  });

  let sent = false;

  try {
    assertCurrent(deps, target);

    const contributedEnv = await resolveHostEnvironment(deps, {
      hostId,
      projectId,
      run: { actorUserId: ownerUserId, cloneRemote: remoteUrl },
    });

    assertCurrent(deps, target);

    if (pathConflict(deps, target)) changed();
    const project = checkoutScope(deps, target).project;
    sent = true;

    const result = await runLiveHostCommand(deps, {
      hostId,
      timeoutMs: 20 * 60 * 1000,
      command: {
        type: "project.clone",
        operationId,
        contributedEnv,
        projectSlug: project.name,
        remoteUrl,
        targetPath: path,
        checkout: {
          projectId,
          ownerUserId,
          expectedRemote,
          generation: empty.generation,
          fingerprint: empty.fingerprint,
        },
      },
    });

    if (
      !areHostPathsEqual(result.path, path) ||
      checkoutRemoteIdentity(result.gitRemoteUrl) !== expectedRemote
    )
      changed();
  } catch (error) {
    if (!sent) {
      await claim(deps, target, "release", empty, operationId);
      throw error;
    }

    const reconciled = await reconcileSetup(deps, target, operationId);

    if (
      reconciled.state === "receipt" &&
      reconciled.facts.receipt === operationId
    )
      return reconciled.facts;

    if (error instanceof ApiError && error.body.code === "target_not_empty")
      return rejectSelection(reconciled);
    throw error;
  } finally {
    unregister();
    progress.dispose();
  }

  const complete = decideCheckout(
    deps,
    target,
    await inspectTarget(deps, target),
  );

  if (complete.state !== "receipt" || complete.facts.receipt !== operationId)
    return rejectSelection(complete);

  return complete.facts;
}

async function reconcileSetup(deps: Deps, target: Target, expectedId?: string) {
  const facts = await inspectTarget(deps, target);

  if (
    facts.state !== "running" ||
    (expectedId && facts.operationId !== expectedId)
  )
    return decideCheckout(deps, target, facts);

  return decideCheckout(
    deps,
    target,
    await inspectTarget(deps, target, undefined, facts.operationId),
  );
}

async function resolveSetup(
  deps: Deps,
  target: Target,
  request: {
    action: "first" | "resume" | Confirmation["choice"];
    preview?: ReturnType<typeof takePreview>;
    commit?: Commit;
  },
  report: PluginEnvironmentProviderProgress,
) {
  const selection = await reconcileSetup(deps, target);

  if ("reason" in selection) return rejectSelection(selection);
  const { action, preview } = request;

  if (
    preview &&
    (preview.fingerprint !== selection.facts.fingerprint ||
      preview.state !==
        (selection.state === "receipt" ? "registered" : selection.state))
  )
    changed();
  let facts: Ready;
  let ownsPath = false;

  switch (selection.state) {
    case "can-clone":
      if (action !== "first" && action !== "clone")
        return rejectSelection(selection);
      facts = await clone(deps, target, selection.facts, report);
      ownsPath = true;
      break;
    case "receipt":
      if (action !== "registered" && action !== "first" && action !== "resume")
        changed();
      facts = selection.facts;
      ownsPath = true;
      break;
    case "registered":
      if (action !== "registered" && action !== "resume" && action !== "first")
        changed();
      facts = selection.facts;
      break;
    case "adopt":
      if (
        !preview ||
        action !== (hasChanges(selection.facts) ? "adopt-dirty" : "adopt")
      )
        return rejectSelection(selection);
      facts = selection.facts;
      break;
  }

  if (ownsPath) {
    if (!facts.receipt) changed();
    await claim(deps, target, "consume", facts, facts.receipt);
  }

  const notifications = new NotificationBuffer();

  const source = deps.db.transaction(
    (tx) => {
      assertCurrent(deps, target);

      if (pathConflict(deps, target)) changed();

      const source =
        target.source ??
        registerProjectSourceOnHost(
          { db: tx, hub: notifications },
          {
            projectId: target.projectId,
            hostId: target.hostId,
            path: facts.path,
            gitRemoteUrl: target.remoteUrl,
            ownsPath,
          },
        );

      request.commit?.(
        tx,
        source,
        facts.fingerprint,
        facts.directoryIdentity,
        facts.branch,
      );

      return source;
    },
    { behavior: "immediate" },
  );

  notifications.flushInto(deps.hub);

  return source;
}

async function startSetup(
  deps: Deps,
  target: Target,
  request: Parameters<typeof resolveSetup>[2],
  report?: PluginEnvironmentProviderProgress,
) {
  let pending = pendingSetups.get(deps.db);

  if (!pending) {
    pending = new Map();
    pendingSetups.set(deps.db, pending);
  }

  const id = JSON.stringify([target.projectId, target.hostId]);
  let setup = pending.get(id);

  if (setup) {
    if (
      request.commit ||
      !areHostPathsEqual(setup.target.path, target.path) ||
      setup.target.expectedRemote !== target.expectedRemote ||
      setup.target.ownerUserId !== target.ownerUserId ||
      setup.target.sessionId !== target.sessionId
    )
      throw projectSourceHostConflict();
  } else {
    const listeners = new Set<PluginEnvironmentProviderProgress>();

    const promise = resolveSetup(deps, target, request, {
      step: (s) => {
        for (const listener of listeners) listener.step(s);
      },
      log: (s) => {
        for (const listener of listeners) listener.log(s);
      },
    });

    setup = { target, listeners, promise };
    pending.set(id, setup);
  }

  if (report) setup.listeners.add(report);

  try {
    return await setup.promise;
  } finally {
    if (report) setup.listeners.delete(report);

    if (pending.get(id) === setup) pending.delete(id);
  }
}

export async function confirmProjectCheckout(deps: Deps, args: Confirmation) {
  const preview = takePreview(deps, args);

  return startSetup(deps, preview.target, {
    action: args.choice,
    preview,
    commit: args.commit,
  });
}

export async function adoptProjectCheckout(
  deps: Deps,
  args: Omit<Confirmation, "choice"> & { allowChanges?: boolean },
) {
  const preview = takePreview(deps, args);

  if (preview.state === "can-clone") changed();

  return startSetup(deps, preview.target, {
    action:
      preview.state === "registered"
        ? "registered"
        : args.allowChanges
          ? "adopt-dirty"
          : "adopt",
    preview,
  });
}

export async function ensureProjectSourceOnHost(
  deps: Deps,
  args: EnsureProjectSourceArgs,
) {
  const scope = {
    ownerUserId: args.ownerUserId ?? LOCAL_OWNER_USER_ID,
    projectId: args.projectId,
    hostId: args.hostId,
  };

  const current = getProjectSourceByHost(deps.db, args.projectId, args.hostId);

  if (current) {
    if (args.targetPath && !areHostPathsEqual(current.path, args.targetPath))
      throw projectSourceHostConflict();

    return (await verifyProjectCheckout(deps, { ...scope, path: current.path }))
      .source;
  }

  if (!args.remoteUrl)
    throw new ApiError(
      400,
      "missing_git_remote",
      "Add a Git remote to set up a checkout.",
    );
  const path = await resolveCheckoutTarget(deps, { ...args, ...scope });
  assertPathMatchesHostPlatform(deps, { hostId: args.hostId, path });
  const target = checkoutTarget(deps, scope, path, args.remoteUrl);

  if (args.decisionId) {
    const preview = takePreview(deps, {
      ...scope,
      decisionId: args.decisionId,
      targetPath: path,
    });

    if (
      preview.target.expectedRemote !== target.expectedRemote ||
      preview.state !== "can-clone"
    )
      changed();

    return startSetup(deps, target, { action: "clone", preview }, args.report);
  }

  return startSetup(
    deps,
    target,
    { action: args.mode === "resume" ? "resume" : "first" },
    args.report,
  );
}
