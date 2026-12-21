import {
  areHostPathsEqual,
  isAbsoluteHostPath,
  type ProjectSource,
} from "@omnyo/domain";
import {
  checkoutRemoteIdentity,
  type CheckoutInspection,
} from "@omnyo/host-daemon-contract";
import type { CheckoutDecision } from "@omnyo/server-contract";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  environments,
  getProjectSourceByHost,
  listProjectSourcesByHost,
  projectSourceOwnsPath,
} from "@omnyo/db";
import type { CommandResultSideEffectsDeps as Deps } from "../../internal/command-result-side-effects.js";
import { ApiError } from "../../errors.js";
import { assertHostAllowedForActiveCaller } from "../hosts/caller-host-scope.js";
import { assertHostAllowsExecutionForUser } from "../threads/thread-host-admission.js";
import {
  requirePublicStandardProject,
  requireConnectedHostSession,
} from "../lib/entity-lookup.js";
import { callHostOnlineRpcForWork } from "../hosts/online-rpc.js";

export interface CheckoutKey {
  ownerUserId: string;
  hostId: string;
  projectId: string;
}

export interface Target extends CheckoutKey {
  path: string;
  sessionId: string;
  projectOwner: string;
  anchor: string | null;
  projectRevision: number;
  source: ProjectSource | null;
  remoteUrl: string;
  expectedRemote: string;
}

export type Ready = Extract<CheckoutInspection, { state: "ready" }>;

export type InputCheck = {
  path: string;
  entryKind: "file" | "directory";
  sizeBytes?: number;
  sha256?: string;
};

export function changed(): never {
  throw new ApiError(
    409,
    "checkout_changed",
    "Checkout or setup changed. Check the folder again.",
  );
}

export function checkoutScope(deps: Deps, key: CheckoutKey) {
  assertHostAllowedForActiveCaller(key.hostId, "check this checkout");

  const project = requirePublicStandardProject(
    deps.db,
    key.projectId,
    key.ownerUserId,
  );

  assertHostAllowsExecutionForUser(deps, { ...key, ownerOnly: true });

  const session = requireConnectedHostSession(
    deps,
    key.hostId,
    key.ownerUserId,
  );

  if (session.protocolVersion < 275)
    throw new ApiError(
      409,
      "checkout_update_required",
      "Update Omnyo on this machine and check again.",
    );

  return { project, session };
}

export function checkoutTarget(
  deps: Deps,
  key: CheckoutKey,
  path: string,
  override?: string | null,
): Target {
  const { project, session } = checkoutScope(deps, key);
  const remoteUrl = override ?? project.gitRemoteUrl;

  if (!remoteUrl)
    throw new ApiError(
      400,
      "missing_git_remote",
      "Add a Git remote to set up a checkout.",
    );
  const expectedRemote = checkoutRemoteIdentity(remoteUrl);

  if (
    !expectedRemote ||
    (project.gitRemoteUrl !== null &&
      checkoutRemoteIdentity(project.gitRemoteUrl) !== expectedRemote)
  )
    throw new ApiError(
      409,
      "checkout_remote_mismatch",
      "Select the Git repository configured for this project.",
    );

  if (!isAbsoluteHostPath(path) || path.includes("\0"))
    throw new ApiError(400, "invalid_path", "Select an absolute folder path.");

  return {
    ownerUserId: key.ownerUserId,
    projectId: key.projectId,
    hostId: key.hostId,
    sessionId: session.id,
    path,
    projectOwner: project.ownerUserId,
    anchor: project.gitRemoteUrl,
    projectRevision: project.updatedAt,
    source: getProjectSourceByHost(deps.db, key.projectId, key.hostId),
    remoteUrl,
    expectedRemote,
  };
}

export function assertCurrent(deps: Deps, target: Target) {
  const current = checkoutTarget(deps, target, target.path, target.remoteUrl);

  if (JSON.stringify(target) !== JSON.stringify(current)) changed();
}

export function pathConflict(deps: Deps, target: Target) {
  const { path, hostId, projectId, source } = target;

  if (source && !areHostPathsEqual(source.path, path)) return true;

  if (
    listProjectSourcesByHost(deps.db, hostId).some(
      (s) => s.projectId !== projectId && areHostPathsEqual(s.path, path),
    )
  )
    return true;

  const owned =
    source !== null && projectSourceOwnsPath(deps.db, projectId, hostId, path);

  return deps.db
    .select({
      projectId: environments.projectId,
      path: environments.path,
      claim: environments.claimPath,
      owns: environments.providerOwnsPath,
      teardown: environments.teardownStatus,
      provider: environments.environmentProviderId,
    })
    .from(environments)
    .where(eq(environments.hostId, hostId))
    .all()
    .some((row) => {
      if (row.teardown === "removed") return false;

      if (row.claim && !source && areHostPathsEqual(row.claim, path))
        return true;

      if (!row.path || !areHostPathsEqual(row.path, path)) return false;

      return (
        row.projectId !== projectId ||
        row.teardown !== null ||
        (!owned && row.owns) ||
        (!source &&
          row.provider !== null &&
          row.provider !== "project-checkout")
      );
    });
}

export async function inspectTarget(
  deps: Deps,
  target: Target,
  inputs?: InputCheck[],
  joinOperationId?: string,
): Promise<CheckoutInspection> {
  const { path, projectId, hostId, ownerUserId, expectedRemote } = target;
  const generation = randomUUID();

  const result = await callHostOnlineRpcForWork(deps, {
    hostId,
    timeoutMs: 30000,
    command: {
      type: "project.inspect_checkout",
      path,
      projectId,
      ownerUserId,
      expectedRemote,
      generation,
      ...(inputs ? { inputs } : {}),
      ...(joinOperationId ? { joinOperationId } : {}),
    },
  });

  if (!areHostPathsEqual(result.path, path) || result.generation !== generation)
    changed();
  assertCurrent(deps, target);

  return result;
}

const messages = {
  invalid_path: "Choose an absolute folder path.",
  unsafe_path: "This path is protected or redirected. Choose another folder.",
  access_denied:
    "Omnyo cannot read or write this folder. Check access and try again.",
  occupied: "This folder contains other files. Choose a separate folder.",
  wrong_remote:
    "This checkout belongs to another repository. Choose a different folder.",
  incomplete:
    "Git did not finish this checkout. Choose a separate folder or check again later.",
  unsupported_layout:
    "This checkout uses a Git layout that needs manual review. Choose another folder.",
  locked:
    "Git has an operation in progress. Wait for it to finish or choose another folder.",
  unknown_writer:
    "Omnyo cannot verify that Git stopped. Leave this folder intact and choose another.",
  conflict:
    "Another project or operation has claimed this folder. Choose a different folder.",
  timeout: "The folder check timed out. Check again.",
  io_error: "Omnyo could not inspect the folder. Check access and try again.",
};

type Blocker =
  | { state: "blocked" | "conflict"; message: string; reason: string }
  | { state: "busy"; message: string; reason: "running"; operationId: string };

type Selection =
  | { state: "registered" | "adopt" | "receipt"; facts: Ready }
  | {
      state: "can-clone";
      facts: Extract<CheckoutInspection, { state: "missing" | "empty" }>;
    }
  | Blocker;

export function decideCheckout(
  deps: Deps,
  target: Target,
  facts: CheckoutInspection,
): Selection {
  const { source } = target;

  if (pathConflict(deps, target))
    return {
      state: "conflict",
      reason: "conflict",
      message: source
        ? "The registered checkout differs or has a conflicting owner. Review Checkouts."
        : messages.conflict,
    };

  switch (facts.state) {
    case "running":
      return {
        state: "busy",
        reason: "running",
        operationId: facts.operationId,
        message: "Setup is running. Check again when Git finishes.",
      };
    case "blocked":
      return {
        state: "blocked",
        reason: facts.reason,
        message: messages[facts.reason],
      };
    case "missing":
    case "empty":
      return source
        ? {
            state: "blocked",
            reason: "missing_source",
            message:
              "The registered checkout is missing. Repair it in Checkouts.",
          }
        : { state: "can-clone", facts };
    case "ready":
      if (source) return { state: "registered", facts };

      if (facts.receipt && !hasChanges(facts))
        return { state: "receipt", facts };

      if (target.anchor === null)
        return {
          state: "blocked",
          reason: "missing_git_remote",
          message: "Set the project remote before using an existing checkout.",
        };

      return { state: "adopt", facts };
  }
}

export function hasChanges(facts: Ready) {
  return facts.staged + facts.unstaged + facts.untracked > 0;
}

export function rejectSelection(selection: Selection): never {
  if ("reason" in selection)
    throw new ApiError(409, "checkout_" + selection.reason, selection.message);
  throw new ApiError(
    409,
    "checkout_requires_choice",
    "Review this checkout and confirm how to continue.",
  );
}

type Preview = {
  target: Target;
  state: "can-clone" | "registered" | "adopt";
  fingerprint: string;
  expires: number;
};

const previews = new WeakMap<Deps["db"], Map<string, Preview>>();

export function takePreview(
  deps: Deps,
  args: CheckoutKey & { targetPath: string; decisionId: string },
) {
  const map = previews.get(deps.db);
  const preview = map?.get(args.decisionId);

  if (
    !preview ||
    preview.expires <= Date.now() ||
    preview.target.hostId !== args.hostId ||
    preview.target.projectId !== args.projectId ||
    preview.target.ownerUserId !== args.ownerUserId ||
    preview.target.path !== args.targetPath
  )
    changed();
  map?.delete(args.decisionId);
  assertCurrent(deps, preview.target);

  return preview;
}

export function previewCheckout(
  deps: Deps,
  target: Target,
  selection: Selection,
): CheckoutDecision {
  const { path, hostId } = target;

  if ("reason" in selection)
    return {
      path,
      hostId,
      ...selection,
      ...(target.source ? { registeredPath: target.source.path } : {}),
    };
  const map = previews.get(deps.db) ?? new Map<string, Preview>();
  previews.set(deps.db, map);
  const decisionId = randomUUID();
  const state = selection.state === "receipt" ? "registered" : selection.state;
  const now = Date.now();

  for (const [id, value] of map) {
    if (map.size < 512 && value.expires > now) break;
    map.delete(id);
  }

  map.set(decisionId, {
    target,
    state,
    fingerprint: selection.facts.fingerprint,
    expires: now + 60000,
  });

  if (selection.state === "adopt") {
    const { branch, head, staged, unstaged, untracked } = selection.facts;

    return {
      path,
      hostId,
      decisionId,
      state: "adopt",
      branch,
      commit: head.slice(0, 12),
      staged,
      unstaged,
      untracked,
    };
  }

  return {
    path,
    hostId,
    decisionId,
    state: selection.state === "can-clone" ? "can-clone" : "registered",
  };
}
