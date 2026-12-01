import {
  createThreadGroup,
  deleteThreadGroup,
  listThreadGroups,
  normalizeThreadGroupName,
  renameThreadGroup,
} from "@omnyo/db";
import {
  publicApiRoutes,
  typedRoutes,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import type { Hono } from "hono";
import type { AppDeps } from "../types.js";
import { ApiError } from "../errors.js";
import { getRequestPrincipal } from "../request-context.js";

function requireGroupName(name: string): string {
  const normalized = normalizeThreadGroupName(name);

  if (!normalized) {
    throw new ApiError(400, "invalid_request", "Group name cannot be empty");
  }

  return normalized;
}

function throwGroupNotFound(): never {
  throw new ApiError(404, "group_not_found", "Group not found");
}

export function toPublicThreadGroup(group: {
  id: string;
  projectId: string;
  name: string;
  createdAt: number;
  updatedAt: number;
}) {
  return {
    id: group.id,
    projectId: group.projectId,
    name: group.name,
    createdAt: group.createdAt,
    updatedAt: group.updatedAt,
  };
}

export function registerThreadGroupRoutes(app: Hono, deps: AppDeps): void {
  const { del, get, patch, post } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.threadGroups;

  get(routes.list, (context, query) =>
    context.json(
      listThreadGroups(deps.db, {
        ...(query.projectId ? { projectId: query.projectId } : {}),
        ownerUserId: getRequestPrincipal(context).userId,
      }).map(toPublicThreadGroup),
    ),
  );

  post(routes.create, (context, payload) => {
    const result = createThreadGroup(deps.db, deps.hub, {
      name: requireGroupName(payload.name),
      ownerUserId: getRequestPrincipal(context).userId,
      threadIds: payload.threadIds,
    });

    if (result.status === "thread_not_found") {
      throw new ApiError(
        404,
        "thread_not_found",
        `Thread ${result.threadId} not found`,
      );
    }

    if (result.status === "project_mismatch") {
      throw new ApiError(
        400,
        "group_project_mismatch",
        "A group can only hold chats from one project",
      );
    }

    return context.json(
      { group: toPublicThreadGroup(result.group), threadIds: result.threadIds },
      201,
    );
  });

  patch(routes.update, (context, payload) => {
    const result = renameThreadGroup(deps.db, deps.hub, {
      id: payload.id,
      name: requireGroupName(payload.name),
      ownerUserId: getRequestPrincipal(context).userId,
    });

    if (!result) throwGroupNotFound();

    return context.json(result);
  });

  del(routes.delete, (context, payload) => {
    const result = deleteThreadGroup(deps.db, deps.hub, {
      id: payload.id,
      ownerUserId: getRequestPrincipal(context).userId,
    });

    if (!result) throwGroupNotFound();

    return context.json(result);
  });
}
