import { createHash } from "node:crypto";
import {
  getEnvironment,
  getProject,
  getProjectSourceByHost,
  getQueuedThreadContinuation,
  getStoredProviderSession,
  getThread,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
  type DbQueryConnection,
  type EnvironmentRow,
} from "@omnyo/db";
import {
  isLocalPathProjectSource,
  type JsonValue,
  type Thread,
} from "@omnyo/domain";
import type {
  ThreadCheckoutRecoveryRequest,
  ThreadCheckoutSetup,
} from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { LoggedPendingInteractionWorkSessionDeps } from "../../types.js";
import { DEFAULT_ENVIRONMENT_PROVIDER_ID } from "../environments/environment-provider-ids.js";
import { assertHostAllowedForActiveCaller } from "../hosts/caller-host-scope.js";
import {
  confirmProjectCheckout,
  ensureProjectSourceOnHost,
  verifyProjectCheckout,
} from "../projects/project-source-setup.js";
import { checkoutInputChecks } from "./checkout-inputs.js";
import { assertHostAllowsExecutionForUser } from "./thread-host-admission.js";
import {
  persistedThreadProvisionContextSchema,
  readThreadProvisionContext,
  readThreadStartupContextOfKind,
  replaceFailedCheckout,
  saveThreadProvisionContext,
  type CheckoutSetup,
  type ThreadProvisionContext,
} from "./thread-startup-store.js";
import { loadFailedTurn } from "./turn-failed.js";

type Deps = LoggedPendingInteractionWorkSessionDeps;

type Request = ThreadProvisionContext["request"];

type Verified = Awaited<ReturnType<typeof verifyProjectCheckout>>;

const checkoutProvider = DEFAULT_ENVIRONMENT_PROVIDER_ID.projectCheckout;

export function staleCheckout(): ApiError {
  return new ApiError(
    409,
    "checkout_changed",
    "The saved checkout or first message changed. Check setup again.",
  );
}

export function remoteHash(remote: string) {
  return createHash("sha256").update(remote).digest("hex");
}

export function checkoutForRequest(request: Request): CheckoutSetup | null {
  if (request.checkout) return request.checkout;
  const intent = request.environmentIntent;

  if (
    intent.type !== "provider" ||
    intent.machine.type !== "existing" ||
    !intent.machine.clonePath
  )
    return null;

  return {
    path: intent.machine.clonePath,
    hostId: intent.machine.hostId,
    environmentProviderId: intent.environmentProviderId,
    placement: { kind: "resume" },
    requestIds: [request.clientRequestId],
  };
}

export function checkoutSummary(
  thread: Thread,
  context: ThreadProvisionContext,
): ThreadCheckoutSetup | undefined {
  const checkout = checkoutForRequest(context.request);

  if (!checkout) return undefined;
  const { missing } = checkoutInputChecks(context.request, checkout);

  for (const path of checkout.missingInputs ?? []) missing.add(path);

  return {
    hostId: checkout.hostId,
    projectId: thread.projectId,
    path: checkout.path,
    provisioningId: context.state.provisioningId,
    ...(missing.size ? { missingInputs: [...missing] } : {}),
  };
}

export function checkoutDispatchBlocker(
  db: DbQueryConnection,
  threadId: string,
  context: ThreadProvisionContext | null,
): string | null {
  const dispatched = context === null;

  const saved =
    context ??
    readThreadStartupContextOfKind(
      db,
      threadId,
      "dispatched",
      persistedThreadProvisionContextSchema,
    );

  if (!saved) return null;
  const checkout = checkoutForRequest(saved.request);

  if (!checkout) return null;
  const latest = loadFailedTurn(db, threadId)?.request;

  if (latest && latest.requestId !== saved.request.clientRequestId)
    return dispatched ? null : staleCheckout().message;
  const ids = new Set(checkout.requestIds);

  if (latest?.retryOfRequestId) ids.add(latest.retryOfRequestId);
  const receipts = { threadId, clientRequestIds: [...ids], afterSequence: 0 };

  if (listStoredTurnInputAcceptedRowsByClientRequestIds(db, receipts).length)
    return "The provider already accepted this first message.";

  if (dispatched) {
    const rejected = listStoredTurnRejectedRowsByClientRequestIds(db, {
      ...receipts,
      clientRequestIds: [saved.request.clientRequestId],
    });

    if (
      rejected.length &&
      getStoredProviderSession(db, threadId).kind === "none"
    )
      return null;

    return "The provider has not confirmed whether it accepted this first message. Check the original session before retrying.";
  }

  if (getStoredProviderSession(db, threadId).kind !== "none")
    return "A provider session exists for this setup. Check that session before retrying the first message.";

  return null;
}

function assertCheckoutBranch(inputs: JsonValue | null, name: string) {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs))
    throw staleCheckout();
  const branch = inputs.branch;

  if (
    branch !== undefined &&
    (!branch ||
      typeof branch !== "object" ||
      Array.isArray(branch) ||
      branch.kind !== "existing" ||
      branch.name !== name)
  )
    throw new ApiError(
      409,
      "checkout_branch_conflict",
      "Choose a checkout already on the requested branch.",
    );
}

function checkoutInputs(
  inputs: JsonValue | null,
  path: string,
  selected: string,
  verified?: Verified,
): JsonValue {
  if (inputs === null || typeof inputs !== "object" || Array.isArray(inputs))
    throw staleCheckout();

  if (inputs.path !== undefined && inputs.path !== path)
    throw new ApiError(
      409,
      "checkout_override_conflict",
      "Another workspace path overrides this checkout. Resolve the override before continuing.",
    );
  const { verifiedCheckout: _old, ...rest } = inputs;

  if (verified) assertCheckoutBranch(inputs, verified.branch);

  return {
    ...rest,
    ...(inputs.path !== undefined ? { path: selected } : {}),
    ...(verified
      ? {
          verifiedCheckout: {
            path: selected,
            directoryIdentity: verified.directoryIdentity,
            branch: verified.branch,
            head: verified.head,
          },
        }
      : {}),
  };
}

export function checkoutProviderInputsForPlacement(
  inputs: JsonValue | null,
  checkout: CheckoutSetup,
  verified?: Verified,
) {
  return checkout.environmentProviderId === checkoutProvider
    ? checkoutInputs(inputs, checkout.path, checkout.path, verified)
    : inputs;
}

export function assertCheckoutEnvironment(
  checkout: CheckoutSetup,
  environment: EnvironmentRow,
) {
  if (
    checkout.hostId !== environment.hostId ||
    (checkout.environmentProviderId === checkoutProvider &&
      environment.path !== checkout.path)
  )
    throw staleCheckout();
}

function authorizeCheckout(
  deps: Deps,
  thread: Thread,
  checkout: CheckoutSetup,
) {
  const current = getThread(deps.db, thread.id);

  if (
    !current ||
    current.projectId !== thread.projectId ||
    current.providerId !== thread.providerId ||
    current.status !== thread.status ||
    current.deletedAt !== null ||
    current.archivedAt !== null
  )
    throw staleCheckout();
  const { hostId } = checkout;
  const { ownerUserId, projectId } = current;
  assertHostAllowedForActiveCaller(hostId, "recover a checkout");
  assertHostAllowsExecutionForUser(deps, { hostId, ownerUserId });

  return { projectId, hostId, ownerUserId };
}

export async function confirmThreadCheckout(
  deps: Deps,
  thread: Thread,
  request: ThreadCheckoutRecoveryRequest,
) {
  const saved = readThreadProvisionContext(deps.db, thread.id);
  const checkout = saved && checkoutForRequest(saved.request);

  if (
    !saved ||
    !checkout ||
    thread.status !== "error" ||
    !saved.request.execution ||
    !saved.request.input.length ||
    saved.state.provisioningId !== request.provisioningId ||
    checkoutDispatchBlocker(deps.db, thread.id, saved)
  )
    throw staleCheckout();
  const { targetPath, decisionId, choice, inputMappings } = request;
  const access = authorizeCheckout(deps, thread, checkout);
  const intent = saved.request.environmentIntent;

  if (thread.environmentId !== null && targetPath !== checkout.path)
    throw staleCheckout();

  const next = {
    ...checkout,
    path: targetPath,
    inputMappings: inputMappings ?? checkout.inputMappings,
    missingInputs: undefined,
  };

  checkoutInputChecks(saved.request, next);

  const nextIntent =
    intent.type === "provider"
      ? {
          ...intent,
          machine: {
            type: "existing" as const,
            hostId: checkout.hostId,
            clonePath: targetPath,
          },
          inputs:
            intent.environmentProviderId === checkoutProvider
              ? checkoutInputs(intent.inputs, checkout.path, targetPath)
              : intent.inputs,
        }
      : intent;

  const queued = getQueuedThreadContinuation(deps.db, thread.id);

  if (queued?.claimedAt != null || queued?.claimToken != null)
    throw staleCheckout();
  await confirmProjectCheckout(deps, {
    ...access,
    targetPath,
    choice,
    decisionId,
    commit(tx, source, fingerprint, directoryIdentity, branch) {
      if (
        nextIntent.type === "provider" &&
        checkout.environmentProviderId === checkoutProvider
      )
        assertCheckoutBranch(nextIntent.inputs, branch);
      const current = getThread(tx, thread.id);
      const pending = getQueuedThreadContinuation(tx, thread.id);

      if (
        !current ||
        current.environmentId !== thread.environmentId ||
        current.projectId !== thread.projectId ||
        current.providerId !== thread.providerId ||
        pending?.id !== queued?.id ||
        pending?.claimedAt != null ||
        pending?.claimToken != null ||
        !isLocalPathProjectSource(source) ||
        source.path !== targetPath ||
        source.hostId !== checkout.hostId ||
        checkoutDispatchBlocker(tx, thread.id, saved)
      )
        throw staleCheckout();
      assertHostAllowsExecutionForUser(
        { ...deps, db: tx },
        { hostId: access.hostId, ownerUserId: access.ownerUserId },
      );

      if (
        !replaceFailedCheckout(tx, thread.id, access.ownerUserId, saved, {
          ...saved.request,
          checkout: {
            ...next,
            placement: {
              kind: "verified",
              sourceId: source.id,
              fingerprint,
              directoryIdentity,
            },
          },
          environmentIntent: nextIntent,
        })
      )
        throw staleCheckout();
    },
  });
}

export async function verifyStartupCheckout(
  deps: Deps,
  thread: Thread,
  context: ThreadProvisionContext,
  checkout: CheckoutSetup,
) {
  const access = authorizeCheckout(deps, thread, checkout);
  const { targets, missing } = checkoutInputChecks(context.request, checkout);

  const verified = await verifyProjectCheckout(deps, {
    ...access,
    path: checkout.path,
    ...(targets.length
      ? { inputs: targets.map((target) => target.check) }
      : {}),
  });

  const current = readThreadProvisionContext(deps.db, thread.id);

  if (
    !current ||
    current.state.provisioningId !== context.state.provisioningId ||
    checkoutDispatchBlocker(deps.db, thread.id, current) ||
    !isLocalPathProjectSource(verified.source) ||
    verified.source.path !== checkout.path ||
    (checkout.placement.kind === "verified" &&
      (checkout.placement.sourceId !== verified.source.id ||
        checkout.placement.directoryIdentity !== verified.directoryIdentity ||
        checkout.placement.fingerprint !== verified.fingerprint))
  )
    throw staleCheckout();
  targets.forEach(({ from }, index) => {
    if (verified.inputs?.[index] !== true) missing.add(from);
  });

  const binding: CheckoutSetup = {
    ...checkout,
    placement: {
      kind: "verified",
      sourceId: verified.source.id,
      fingerprint: verified.fingerprint,
      directoryIdentity: verified.directoryIdentity,
    },
    missingInputs: missing.size ? [...missing] : undefined,
  };

  if (missing.size) {
    const request = { ...current.request, checkout: binding };

    if (thread.status === "starting")
      saveThreadProvisionContext({
        db: deps.db,
        threadId: thread.id,
        context: { ...current, request },
        replace: false,
      });
    else if (
      JSON.stringify(request.checkout) !==
      JSON.stringify(current.request.checkout)
    )
      deps.db.transaction(
        (tx) =>
          replaceFailedCheckout(
            tx,
            thread.id,
            access.ownerUserId,
            current,
            request,
          ),
        { behavior: "immediate" },
      );
    throw new ApiError(
      409,
      "checkout_input_missing",
      "Choose the missing input files on this machine before continuing.",
    );
  }

  return { binding, verified };
}

export async function resumeCheckout(
  deps: Deps,
  thread: Thread,
  context: ThreadProvisionContext,
  checkout: CheckoutSetup,
) {
  const blocker = checkoutDispatchBlocker(deps.db, thread.id, context);

  if (blocker) throw new ApiError(409, "checkout_dispatch_blocked", blocker);
  const access = authorizeCheckout(deps, thread, checkout);
  const project = getProject(deps.db, thread.projectId);

  if (!project?.gitRemoteUrl || project.deletedAt !== null)
    throw staleCheckout();

  if (
    checkout.placement.kind !== "verified" &&
    checkout.placement.remoteHash &&
    checkout.placement.remoteHash !== remoteHash(project.gitRemoteUrl)
  )
    throw staleCheckout();

  if (thread.environmentId !== null) {
    const environment = getEnvironment(deps.db, thread.environmentId);

    if (!environment || context.state.environmentId !== environment.id)
      throw staleCheckout();
    assertCheckoutEnvironment(checkout, environment);
  }

  if (!getProjectSourceByHost(deps.db, thread.projectId, checkout.hostId))
    await ensureProjectSourceOnHost(deps, {
      ...access,
      projectName: project.name,
      remoteUrl: project.gitRemoteUrl,
      mode: "resume",
      targetPath: checkout.path,
    });

  if (!context.request.checkout)
    throw new ApiError(
      409,
      "checkout_needs_confirmation",
      "Review the project checkout and confirm the saved destination.",
    );

  const { binding } = await verifyStartupCheckout(
    deps,
    thread,
    context,
    checkout,
  );

  return { checkout: binding, ownerUserId: access.ownerUserId, context };
}

export function assertCheckoutResumeCurrent(
  db: DbQueryConnection,
  thread: Thread,
  recovery: Awaited<ReturnType<typeof resumeCheckout>>,
) {
  const current = getThread(db, thread.id);
  const context = readThreadProvisionContext(db, thread.id);

  if (
    !current ||
    current.ownerUserId !== recovery.ownerUserId ||
    current.status !== thread.status ||
    current.environmentId !== thread.environmentId ||
    current.projectId !== thread.projectId ||
    current.providerId !== thread.providerId ||
    current.archivedAt !== null ||
    current.deletedAt !== null ||
    !context ||
    context.state.provisioningId !== recovery.context.state.provisioningId ||
    checkoutDispatchBlocker(db, thread.id, context)
  )
    throw staleCheckout();
}
