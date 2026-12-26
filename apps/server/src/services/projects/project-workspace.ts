import {
  getActiveCallerHostScope,
  assertHostAllowedForActiveCaller,
} from "../hosts/caller-host-scope.js";
import { getProjectSourceByHost, LOCAL_OWNER_USER_ID } from "@omnyo/db";
import type { ProjectWorkspaceRoutingQuery } from "@omnyo/server-contract";
import type { AppDeps } from "../../types.js";
import { ApiError } from "../../errors.js";
import {
  assertUsableHostId,
  requirePrimaryHostId,
} from "../hosts/primary-host.js";
import {
  requireEnvironment,
  requireReadyEnvironment,
} from "../lib/entity-lookup.js";

import { assertMemberPlacement } from "../environments/repository-placement.js";

interface ProjectWorkspaceTarget {
  hostId: string;
  path: string;
}

interface ResolveProjectWorkspaceArgs extends ProjectWorkspaceRoutingQuery {
  ownerUserId?: string;
  projectId: string;
}

function requireProjectEnvironment(
  deps: Pick<AppDeps, "db">,
  args: {
    environmentId: string;
    ownerUserId?: string;
    projectId: string;
    ready: boolean;
  },
) {
  const environment = args.ready
    ? requireReadyEnvironment(deps.db, args.environmentId, args.ownerUserId)
    : requireEnvironment(deps.db, args.environmentId, args.ownerUserId);

  if (environment.projectId !== args.projectId) {
    throw new ApiError(404, "environment_not_found", "Environment not found");
  }

  if (!args.ready) assertMemberPlacement(deps.db, environment);

  return environment;
}

function resolveProjectSourceOnHost(
  deps: Pick<AppDeps, "db">,
  args: { hostId: string; projectId: string },
): ProjectWorkspaceTarget | null {
  const source = getProjectSourceByHost(deps.db, args.projectId, args.hostId);

  if (!source || source.type !== "local_path") {
    return null;
  }

  return { hostId: source.hostId, path: source.path };
}

export function resolveProjectWorkspaceTarget(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  args: ResolveProjectWorkspaceArgs,
): ProjectWorkspaceTarget {
  if (args.environmentId !== undefined) {
    const environment = requireProjectEnvironment(deps, {
      environmentId: args.environmentId,
      ownerUserId: args.ownerUserId,
      projectId: args.projectId,
      ready: true,
    });

    assertUsableHostId(deps, {
      hostId: environment.hostId,
      ownerUserId: args.ownerUserId,
    });

    if (environment.path === null) {
      throw new ApiError(
        409,
        "environment_not_ready",
        "Environment workspace is not ready",
      );
    }

    return { hostId: environment.hostId, path: environment.path };
  }

  const hostId =
    args.hostId ??
    (args.ownerUserId === undefined || args.ownerUserId === LOCAL_OWNER_USER_ID
      ? requirePrimaryHostId(deps)
      : (() => {
          throw new ApiError(
            400,
            "invalid_request",
            "hostId is required for workspace lookup",
          );
        })());

  assertUsableHostId(deps, { hostId, ownerUserId: args.ownerUserId });

  const source = resolveProjectSourceOnHost(deps, {
    hostId,
    projectId: args.projectId,
  });

  if (source) {
    return source;
  }

  throw new ApiError(
    args.hostId !== undefined ? 404 : 409,
    "invalid_request",
    args.hostId !== undefined
      ? "Project has no local-path source for host"
      : "Project has no local-path source for the primary host",
  );
}

export interface ProjectCommandWorkspace {
  ownerUserId?: string;
  hostId: string;
  cwd: string | null;
}

export function resolveProjectCommandWorkspace(
  deps: Pick<AppDeps, "config" | "db" | "hub">,
  args: ResolveProjectWorkspaceArgs,
): ProjectCommandWorkspace {
  if (args.environmentId !== undefined) {
    const environment = requireProjectEnvironment(deps, {
      environmentId: args.environmentId,
      ownerUserId: args.ownerUserId,
      projectId: args.projectId,
      ready: false,
    });

    assertHostAllowedForActiveCaller(
      environment.hostId,
      "resolve a command workspace",
    );
    assertUsableHostId(deps, {
      hostId: environment.hostId,
      ownerUserId: args.ownerUserId,
    });

    if (environment.status === "ready" && environment.path !== null) {
      return { hostId: environment.hostId, cwd: environment.path };
    }

    return {
      hostId: environment.hostId,
      cwd:
        resolveProjectSourceOnHost(deps, {
          hostId: environment.hostId,
          projectId: args.projectId,
        })?.path ?? null,
    };
  }

  const scope = getActiveCallerHostScope();

  const fallback =
    scope?.allowedHostIds.size === 1 ? [...scope.allowedHostIds][0] : undefined;

  const hostId = args.hostId ?? fallback ?? requirePrimaryHostId(deps);
  assertHostAllowedForActiveCaller(hostId, "resolve a command workspace");
  assertUsableHostId(deps, { hostId, ownerUserId: args.ownerUserId });

  return {
    hostId,
    cwd:
      resolveProjectSourceOnHost(deps, {
        hostId,
        projectId: args.projectId,
      })?.path ?? null,
  };
}
