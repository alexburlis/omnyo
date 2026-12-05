import {
  type LocalPathProjectSource,
  PERSONAL_PROJECT_ID,
} from "@omnyo/domain";
import { getEnvironment, getHost, type EnvironmentRow } from "@omnyo/db";
import type { EnvironmentArgs } from "@omnyo/server-contract";
import { ApiError } from "../../errors.js";
import type { AppDeps } from "../../types.js";
import { assertEnvironmentPathAvailable } from "../environments/path-admission.js";
import { requireEnvironment } from "../lib/entity-lookup.js";
import {
  assertUsableHostId,
  requireConnectedPrimaryHostId,
} from "../hosts/primary-host.js";
import { requireSourceForHost } from "./thread-create-helpers.js";
import {
  assertHostAllowsExecutionForUser,
  assertSharedSourceUse,
} from "./thread-host-admission.js";

type ThreadRequestEnvironment = EnvironmentArgs;

type ThreadRequestEnvironmentDeps = Pick<AppDeps, "config" | "db" | "hub">;

type HostThreadRequestEnvironment = Extract<
  ThreadRequestEnvironment,
  { type: "host" }
>;

type WorkspaceBackedHostWorkspace = Exclude<
  HostThreadRequestEnvironment["workspace"],
  { type: "personal" }
>;

type ReuseThreadRequestEnvironment = Extract<
  ThreadRequestEnvironment,
  { type: "reuse" }
>;

interface ResolveStableThreadRequestEnvironmentArgs {
  environment: ThreadRequestEnvironment;
  ownerUserId?: string;
  projectId: string;
}

interface ResolvedHostThreadRequestEnvironment {
  hostId: string;
  localSource: LocalPathProjectSource | null;
  type: "host";
  unmanagedPath: string | null;
  workspace: WorkspaceBackedHostWorkspace;
}

interface ResolvedReuseThreadRequestEnvironment {
  environment: EnvironmentRow;
  type: "reuse";
}

interface ResolvedPersonalThreadRequestEnvironment {
  hostId: string;
  type: "personal";
}

export type ResolvedStableThreadRequestEnvironment =
  | ResolvedHostThreadRequestEnvironment
  | ResolvedPersonalThreadRequestEnvironment
  | ResolvedReuseThreadRequestEnvironment;

function requireHostEnvironmentId(
  environment: HostThreadRequestEnvironment,
): string {
  if (environment.hostId !== undefined) {
    return environment.hostId;
  }

  throw new ApiError(
    400,
    "invalid_request",
    "hostId is required for workspace-backed thread creation",
  );
}

function assertPersonalWorkspaceProjectCompatibility(projectId: string): void {
  if (projectId !== PERSONAL_PROJECT_ID) {
    throw new ApiError(
      400,
      "invalid_request",
      "Personal workspaces are only supported for the personal project",
    );
  }
}

function resolveHostThreadRequestEnvironment(
  deps: ThreadRequestEnvironmentDeps,
  environment: HostThreadRequestEnvironment,
  projectId: string,
  ownerUserId?: string,
):
  | ResolvedHostThreadRequestEnvironment
  | ResolvedPersonalThreadRequestEnvironment {
  if (environment.workspace.type === "personal") {
    assertPersonalWorkspaceProjectCompatibility(projectId);
    const hostId = environment.hostId ?? requireConnectedPrimaryHostId(deps);
    assertUsableHostId(deps, { hostId, ownerUserId });

    return {
      hostId,
      type: "personal",
    };
  }

  const hostId = requireHostEnvironmentId(environment);
  assertUsableHostId(deps, { hostId, ownerUserId });

  if (
    environment.workspace.type === "unmanaged" &&
    environment.workspace.path !== null
  ) {
    return {
      hostId,
      localSource: null,
      type: "host",
      unmanagedPath: environment.workspace.path,
      workspace: environment.workspace,
    };
  }

  const localSource = requireSourceForHost(deps, projectId, hostId);

  return {
    hostId,
    localSource,
    type: "host",
    unmanagedPath:
      environment.workspace.type === "unmanaged" ? localSource.path : null,
    workspace: environment.workspace,
  };
}

export function resolveReuseThreadRequestEnvironment(
  deps: ThreadRequestEnvironmentDeps,
  environment: ReuseThreadRequestEnvironment,
  projectId: string,
  ownerUserId?: string,
): ResolvedReuseThreadRequestEnvironment {
  const source = getEnvironment(deps.db, environment.environmentId);

  if (
    source &&
    ownerUserId &&
    getHost(deps.db, source.hostId)?.ownerUserId !== ownerUserId
  ) {
    assertHostAllowsExecutionForUser(deps, {
      hostId: source.hostId,
      ownerUserId,
    });
    assertSharedSourceUse(deps.db, source.id, ownerUserId);

    if (
      source.projectId !== projectId ||
      source.status !== "ready" ||
      source.teardownStatus !== null ||
      !source.path
    )
      throw new ApiError(
        409,
        "invalid_request",
        "Shared execution requires a ready source environment in this project",
      );

    return { type: "reuse", environment: source };
  }

  let reusedEnvironment = requireEnvironment(
    deps.db,
    environment.environmentId,
    ownerUserId,
  );

  if (reusedEnvironment.projectId !== projectId) {
    throw new ApiError(
      409,
      "invalid_request",
      "Environment belongs to a different project",
    );
  }

  assertUsableHostId(deps, { hostId: reusedEnvironment.hostId, ownerUserId });
  assertEnvironmentPathAvailable(deps, {
    hostId: reusedEnvironment.hostId,
    path: reusedEnvironment.path ?? reusedEnvironment.claimPath,
    threadId: null,
  });
  reusedEnvironment = requireEnvironment(
    deps.db,
    environment.environmentId,
    ownerUserId,
  );

  if (reusedEnvironment.ownerThreadId !== null) {
    throw new ApiError(
      409,
      "workspace_busy",
      reusedEnvironment.path === null
        ? "Environment is still being prepared"
        : "Cannot checkout branch while another thread is using this workspace",
    );
  }

  return {
    environment: reusedEnvironment,
    type: "reuse",
  };
}

export function resolveStableThreadRequestEnvironment(
  deps: ThreadRequestEnvironmentDeps,
  args: ResolveStableThreadRequestEnvironmentArgs,
): ResolvedStableThreadRequestEnvironment {
  switch (args.environment.type) {
    case "host":
      return resolveHostThreadRequestEnvironment(
        deps,
        args.environment,
        args.projectId,
        args.ownerUserId,
      );
    case "reuse":
      return resolveReuseThreadRequestEnvironment(
        deps,
        args.environment,
        args.projectId,
        args.ownerUserId,
      );
    default: {
      const exhaustiveCheck: never = args.environment;
      throw new Error(
        `Unsupported thread request environment: ${exhaustiveCheck}`,
      );
    }
  }
}
