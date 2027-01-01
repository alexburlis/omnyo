import { isDeepStrictEqual } from "node:util";
import { getEnvironment, getProject } from "@omnyo/db";
import { PERSONAL_PROJECT_ID } from "@omnyo/domain";
import type { Context } from "hono";
import {
  assertHostAllowedForCaller,
  getCallerHostScope,
  getRequestPrincipal,
  getVerifiedCallerThreadId,
} from "../../request-context.js";
import type { AppDeps } from "../../types.js";
import { runWithCallerHostScope } from "../hosts/caller-host-scope.js";
import { approveChildLaunch } from "../hosts/machine-access.js";
import { createThreadFromRequest } from "./thread-create.js";
import type { ThreadCreateServiceRequestInput } from "./thread-create-request.js";

/** Resolve only destinations the owner can review before provisioning. */
function destination(
  deps: AppDeps,
  ownerId: string,
  request: ThreadCreateServiceRequestInput,
) {
  const project = getProject(deps.db, request.projectId);

  if (project?.ownerUserId !== ownerId || project.deletedAt !== null) return;
  const environment = request.environment;

  if (
    environment.type === "host" &&
    environment.workspace.type === "personal" &&
    environment.hostId &&
    environment.machineChoice !== "default" &&
    project.id === PERSONAL_PROJECT_ID
  ) {
    return {
      hostId: environment.hostId,
      project: project.name,
      workspace: "New personal workspace",
    };
  }

  if (environment.type !== "reuse") return;
  const target = getEnvironment(deps.db, environment.environmentId);

  if (target?.status !== "ready" || target.projectId !== project.id) return;

  return {
    hostId: target.hostId,
    project: project.name,
    workspace: target.path,
    environmentId: target.id,
  };
}

/** Bound to one request. Submissions check for an existing receipt first. */
export function threadCreatorForCaller(
  context: Pick<Context<{}>, "get" | "req">,
  deps: AppDeps,
): typeof createThreadFromRequest {
  return async (services, request, options) => {
    const create = () => createThreadFromRequest(services, request, options);
    const scope = getCallerHostScope(context);

    if (scope?.source !== "machine") return create();

    const { userId } = getRequestPrincipal(context);
    const target = destination(deps, userId, request);

    if (!target || scope.allowedHostIds.has(target.hostId)) return create();

    // SAFETY: Reject unreviewable input before plugin mentions can expand.
    const enforceOriginalScope = () => {
      assertHostAllowedForCaller(context, target.hostId, "start threads");

      return create();
    };

    const parent = getVerifiedCallerThreadId(context)?.trim();

    if (
      !parent ||
      request.parentThreadId !== parent ||
      request.launchedByThreadId !== parent ||
      request.actor?.kind !== "thread" ||
      request.actor.threadId !== parent ||
      request.origin !== "cli" ||
      request.originKind != null ||
      request.sourceThreadId ||
      request.callerPluginId ||
      request.pluginHome ||
      request.pluginSubmission ||
      request.startedOnBehalfOf ||
      request.lifecycleOwnerThreadId ||
      request.visibility === "hidden" ||
      request.sendAt != null ||
      request.idle ||
      request.quiet ||
      request.input.length !== 1 ||
      request.input[0]?.type !== "text" ||
      request.input[0].mentions.length !== 0 ||
      request.input[0].visibility === "agent-only"
    )
      return enforceOriginalScope();

    const detail = JSON.stringify(
      {
        ...target,
        projectId: request.projectId,
        parent,
        provider: request.providerId ?? "Project default at launch",
        model: request.model ?? "Default at launch",
        permissions:
          request.permissionMode === "accept-edits"
            ? "Workspace. Inherit Approve for me if active in the parent and allowed here. Otherwise use Accept Edits."
            : `Requested: ${request.permissionMode ?? "inherited or default"}. The parent chat and machine limits still apply.`,
        title: request.title,
        prompt: request.input[0].text,
        profile: request.claudeProfile,
        reasoning: request.reasoningLevel,
        serviceTier: request.serviceTier,
        options: request.sessionOptions,
        section: request.sectionId,
        pinned: request.pinned,
      },
      null,
      2,
    );

    const approved = await approveChildLaunch(
      context,
      deps,
      target.hostId,
      detail,
      () => isDeepStrictEqual(destination(deps, userId, request), target),
    );

    if (!approved) return enforceOriginalScope();

    // SAFETY: Keep both placement checks and scope only this creation to the approved host.
    return runWithCallerHostScope(
      { source: "machine", allowedHostIds: new Set([target.hostId]) },
      create,
    );
  };
}
