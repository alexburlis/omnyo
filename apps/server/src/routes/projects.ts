import {
  projectMachineEnvironmentView,
  replaceMachineEnvironment,
} from "../services/machines/environment-settings.js";
import {
  inspectGitSourceCached,
  listBranchOptionsCached,
} from "../services/hosts/git-source-cache.js";
import {
  setMachineEnvironmentVariable,
  deleteMachineEnvironmentVariable,
} from "../services/machines/environment-storage.js";
import { createHash } from "node:crypto";
import { parseSingleByteRange } from "../services/hosts/file-byte-range.js";
import { listSharedThreadAttachments } from "../services/threads/shared-thread-attachments.js";
import { createRawFileHeaders } from "../services/hosts/raw-file-headers.js";
import {
  APP_SURFACE_HEADER_NAME,
  BOOT_COMPACT_HEADER_NAME,
  parseRequestAppSurface,
} from "@omnyo/config/app-surface";
import {
  countProjectSources,
  findOrCreateProjectByLocalPathSource,
  getPersonalProject,
  getProjectAttachment,
  getProjectExecutionDefaults,
  getPublicProjectByLocalPathSource,
  deleteProjectSource,
  getProjectSourceByHost,
  getProjectSourceForProject,
  listProjectExecutionDefaultsByProjectIds,
  listActiveProjects,
  listPublicProjects,
  listProjectSourcesByProjectIds,
  listThreadGroups,
  listThreadSections,
  listThreadsWithPendingInteractionStateForProjects,
  reorderProject,
  updateProject,
  updateProjectSource,
  userHasExecutionHost,
  setProjectGitRemoteUrlIfMissing,
  type ReorderProjectResult,
} from "@omnyo/db";
import {
  projectListIncludeOptionSchema,
  publicApiRoutes,
  typedRoutes,
  type ProjectListIncludeOption,
  type ProjectBranchesQuery,
  type ProjectListQuery,
  type ProjectResponse,
  type ProjectWithThreadsResponse,
  type PublicApiSchema,
} from "@omnyo/server-contract";
import { join } from "node:path";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { AppDeps } from "../types.js";
import {
  assertNotMachineGate,
  getRequestPrincipal,
  isWorkspaceOwner,
  type RequestPrincipal,
  LOCAL_OWNER_USER_ID,
} from "../request-context.js";
import { withMachineAccess } from "../services/hosts/machine-access.js";
import {
  assertResourceAccess,
  listGrantedResourceIds,
} from "../services/authz/index.js";
import { audienceForProject } from "../ws/audience.js";
import { COMMAND_TIMEOUT_MS } from "../constants.js";
import { workspaceContentSearch } from "../services/environments/content-search.js";
import { ApiError } from "../errors.js";
import { toPublicThreadGroup } from "./thread-groups.js";
import { toPublicThreadSection } from "./thread-sections.js";
import {
  copyProjectAttachments,
  readAttachmentMetadata,
  readAttachmentBytes,
  streamAttachmentBytes,
  retainProjectAttachments,
  storeAttachment,
} from "../services/projects/attachments.js";
import {
  requireNonDestroyedHostWithStatus,
  requireProject,
  requirePublicProject,
  requirePublicStandardProject,
} from "../services/lib/entity-lookup.js";
import {
  canonicalProjectAttachmentPath,
  PERSONAL_PROJECT_ID,
  PROMPT_HISTORY_ENTRY_LIMIT,
  PROMPT_ATTACHMENT_MAX_BYTES,
} from "@omnyo/domain";
import { toThreadListEntryResponses } from "../services/threads/thread-runtime-display.js";
import { callHostRetryableOnlineRpc } from "../services/hosts/online-rpc.js";
import {
  assertPathMatchesHostPlatform,
  ensureProjectSourceOnHost,
  inspectProjectCheckout,
  adoptProjectCheckout,
  registerProjectSourceOnHost,
  projectSourceHostConflict,
} from "../services/projects/project-source-setup.js";
import {
  deleteProjectSkill,
  listProjectSkillFiles,
  listProjectSkills,
  readProjectSkill,
  writeProjectSkill,
} from "../services/skills/skill-listing.js";
import { requestMatchesEntityTag } from "../services/hosts/daemon-file-response.js";
import {
  attachmentThumbnailEntityTag,
  prepareAttachmentThumbnail,
} from "../services/lib/lossless-thumbnails.js";
import { parseBoundedPositiveOptionalInteger } from "../services/lib/validation.js";
import {
  beginProjectDeletion,
  requestProjectDeletionAdvance,
} from "../services/projects/project-deletion.js";
import { resolveDefaultWorktreeBaseBranch } from "../services/projects/worktree-base-branch.js";
import { listReadableProjectPromptHistory } from "../services/threads/shared-prompt-history.js";
import {
  DEFAULT_PATH_LIST_EXCLUDE_NAMES,
  WORKSPACE_PATH_LIST_INCLUDE_HIDDEN,
  normalizeBranchQuery,
  parseBranchListLimit,
  parseFileListLimit,
  parsePathKindInclusion,
  readMultipartFormData,
} from "./route-helpers.js";
import { assertUsableHostId } from "../services/hosts/primary-host.js";
import {
  resolveProjectCommandWorkspace,
  resolveProjectWorkspaceTarget,
} from "../services/projects/project-workspace.js";

type ProjectResponseProjectFields = Omit<ProjectResponse, "sources">;

const ATTACHMENT_CONTENT_CACHE_CONTROL = "private, immutable, max-age=31536000";

const CUSTOM_ICON_DATA_URL_PREFIX = "data:image/png;base64,";

function customProjectIconHash(customIcon: string): string {
  return createHash("sha256").update(customIcon).digest("hex").slice(0, 12);
}

function customProjectIconUrl(projectId: string, customIcon: string): string {
  return `/api/v1/projects/${encodeURIComponent(projectId)}/custom-icon?v=${customProjectIconHash(customIcon)}`;
}

function compactProjectCustomIcon<
  T extends { id: string; customIcon?: string | null },
>(project: T): T {
  const customIcon = project.customIcon ?? null;

  if (customIcon === null) {
    return project;
  }

  return {
    ...project,
    customIcon: null,
    customIconUrl: customProjectIconUrl(project.id, customIcon),
  };
}

function toProjectResponseProjectFields(
  project: ProjectResponseProjectFields,
): ProjectResponseProjectFields {
  return {
    id: project.id,
    kind: project.kind,
    name: project.name,
    gitRemoteUrl: project.gitRemoteUrl,
    customIcon: project.customIcon ?? null,
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  };
}

function buildProjectResponsesFromRows(
  deps: AppDeps,
  projects: ProjectResponseProjectFields[],
): ProjectResponse[] {
  if (projects.length === 0) {
    return [];
  }

  const sourcesByProjectId = new Map<string, ProjectResponse["sources"]>();

  for (const source of listProjectSourcesByProjectIds(
    deps.db,
    projects.map((project) => project.id),
  )) {
    const projectSources = sourcesByProjectId.get(source.projectId);

    if (projectSources) {
      projectSources.push(source);
      continue;
    }

    sourcesByProjectId.set(source.projectId, [source]);
  }

  return projects.map((project) => ({
    ...toProjectResponseProjectFields(project),
    sources: sourcesByProjectId.get(project.id) ?? [],
  }));
}

function visibleProjectSources(
  project: ProjectResponse,
  isOwned: boolean,
): ProjectResponse {
  return isOwned ? project : { ...project, sources: [] };
}

function buildProjectResponses(
  deps: AppDeps,
  projectId?: string,
  ownerUserId?: string,
): ProjectResponse[] {
  const projects = projectId
    ? [requirePublicStandardProject(deps.db, projectId, ownerUserId)]
    : listPublicProjects(deps.db, { ownerUserId });

  return buildProjectResponsesFromRows(deps, projects);
}

interface ProjectListOptions {
  includePersonal: boolean;
  ownerUserId?: string;
  sharedProjectIds?: readonly string[];
}

function listDiscoverableProjects(
  deps: AppDeps,
  options: ProjectListOptions,
): ReturnType<typeof listPublicProjects> {
  if (!options.includePersonal) {
    return listPublicProjects(deps.db, {
      ownerUserId: options.ownerUserId,
      sharedProjectIds: options.sharedProjectIds,
    });
  }

  const personalProject = getPersonalProject(deps.db);

  if (!personalProject) {
    throw new ApiError(
      500,
      "internal_error",
      "Personal project is not initialized",
    );
  }

  return listActiveProjects(deps.db, {
    ownerUserId: options.ownerUserId,
    sharedProjectIds: options.sharedProjectIds,
  });
}

function toProjectOrderResponse(
  deps: AppDeps,
  result: ReorderProjectResult,
): ProjectResponse[] {
  switch (result.kind) {
    case "reordered":
    case "unchanged":
      return buildProjectResponsesFromRows(deps, result.projects);
    case "not_found":
      throw new ApiError(404, "project_not_found", "Project not found");
    case "stale_neighbor":
      throw new ApiError(409, "invalid_request", "Project order changed");
    case "invalid_neighbor_order":
      throw new ApiError(409, "invalid_request", "Project order is invalid");
  }
}

function parseProjectListIncludes(
  query: ProjectListQuery,
): Set<ProjectListIncludeOption> {
  const includes = new Set<ProjectListIncludeOption>();

  if (!query.include) {
    return includes;
  }

  for (const value of query.include.split(",")) {
    includes.add(projectListIncludeOptionSchema.parse(value));
  }

  return includes;
}

function buildProjectsWithThreadsResponseFromRows(
  deps: AppDeps,
  projectRows: ProjectResponseProjectFields[],
  ownerUserId?: string,
): ProjectWithThreadsResponse[] {
  const projects = buildProjectResponsesFromRows(deps, projectRows);
  const projectIds = projects.map((project) => project.id);

  const threadRows = listThreadsWithPendingInteractionStateForProjects(
    deps.db,
    { archived: false, shelved: false, ownerUserId, projectIds },
  );

  const threadResponses = toThreadListEntryResponses(deps, {
    threads: threadRows,
  });

  const threadsByProjectId = new Map<
    string,
    ProjectWithThreadsResponse["threads"]
  >();

  for (const thread of threadResponses) {
    const projectThreads = threadsByProjectId.get(thread.projectId);

    if (projectThreads) {
      projectThreads.push(thread);
      continue;
    }

    threadsByProjectId.set(thread.projectId, [thread]);
  }

  const defaultsByProjectId = listProjectExecutionDefaultsByProjectIds(
    deps.db,
    { projectIds },
  );

  return projects.map((project) => ({
    ...project,
    threads: threadsByProjectId.get(project.id) ?? [],
    defaultExecutionOptions:
      project.kind === "personal" &&
      ownerUserId !== undefined &&
      ownerUserId !== LOCAL_OWNER_USER_ID
        ? null
        : (defaultsByProjectId.get(project.id) ?? null),
  }));
}

function buildSidebarBootstrapResponse(
  deps: AppDeps,
  principal: RequestPrincipal,
  compactIcons = false,
) {
  const ownerUserId = principal.userId;
  const personalProject = getPersonalProject(deps.db);

  if (!personalProject) {
    throw new ApiError(
      500,
      "internal_error",
      "Personal project is not initialized",
    );
  }

  const [personalProjectResponse, ...projects] =
    buildProjectsWithThreadsResponseFromRows(
      deps,
      [personalProject, ...listPublicProjects(deps.db, { ownerUserId })],
      ownerUserId,
    );

  if (!personalProjectResponse) {
    throw new ApiError(
      500,
      "internal_error",
      "Personal project response was not built",
    );
  }

  return {
    readPrincipal: {
      userId: principal.userId,
      role: principal.role,
      hasExecutionHost:
        isWorkspaceOwner(principal) ||
        userHasExecutionHost(deps.db, principal.userId),
    },
    sections: listThreadSections(deps.db, ownerUserId).map(
      toPublicThreadSection,
    ),
    groups: listThreadGroups(deps.db, { ownerUserId }).map(toPublicThreadGroup),
    orderedProjectIds: listActiveProjects(deps.db, { ownerUserId }).map(
      (project) => project.id,
    ),
    projects: compactIcons ? projects.map(compactProjectCustomIcon) : projects,
    personalProject: compactIcons
      ? compactProjectCustomIcon(personalProjectResponse)
      : personalProjectResponse,
  };
}

interface RequireProjectSourceArgs {
  projectId: string;
  sourceId: string;
}

function requireProjectSource(
  deps: Pick<AppDeps, "db">,
  args: RequireProjectSourceArgs,
) {
  const source = getProjectSourceForProject(deps.db, args);

  if (!source) {
    throw new ApiError(404, "invalid_request", "Project source not found");
  }

  return source;
}

async function inspectProjectGitRemoteBestEffort(
  deps: AppDeps,
  args: { hostId: string; path: string },
): Promise<string | null> {
  try {
    const inspection = await callHostRetryableOnlineRpc(deps, {
      hostId: args.hostId,
      timeoutMs: COMMAND_TIMEOUT_MS,
      command: { type: "project.inspect", path: args.path },
    });

    return inspection.gitRemoteUrl;
  } catch (error) {
    deps.logger.warn(
      { err: error, hostId: args.hostId, path: args.path },
      "Unable to inspect project source; continuing without a Git remote anchor",
    );

    return null;
  }
}

export function registerProjectRoutes(app: Hono, deps: AppDeps): void {
  const { get, post, put, patch, del } = typedRoutes<PublicApiSchema>(app, {
    onValidationError: (msg) => new ApiError(400, "invalid_request", msg),
  });

  const routes = publicApiRoutes.projects;
  del(routes.deleteMachineEnvironmentVariable, async (context, payload) => {
    assertNotMachineGate(context, "change project environment settings", {
      code: "forbidden",
    });
    const principal = getRequestPrincipal(context);
    const ownerUserId = principal.userId;

    const project = isWorkspaceOwner(principal)
      ? requirePublicProject(deps.db, context.req.param("id"), ownerUserId)
      : requirePublicStandardProject(
          deps.db,
          context.req.param("id"),
          ownerUserId,
        );

    await deleteMachineEnvironmentVariable(deps.db, payload.name, project.id);
    deps.hub.notifySystem(
      ["config-changed"],
      audienceForProject(deps.db, project.id, ownerUserId),
    );

    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  post(routes.setMachineEnvironmentVariable, async (context, payload) => {
    assertNotMachineGate(context, "change project environment settings", {
      code: "forbidden",
    });
    const principal = getRequestPrincipal(context);
    const ownerUserId = principal.userId;

    const project = isWorkspaceOwner(principal)
      ? requirePublicProject(deps.db, context.req.param("id"), ownerUserId)
      : requirePublicStandardProject(
          deps.db,
          context.req.param("id"),
          ownerUserId,
        );

    await setMachineEnvironmentVariable(
      deps.db,
      deps.vault,
      payload,
      project.id,
    );
    deps.hub.notifySystem(
      ["config-changed"],
      audienceForProject(deps.db, project.id, ownerUserId),
    );

    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  put(routes.replaceMachineEnvironment, async (context, payload) => {
    assertNotMachineGate(context, "change project environment settings", {
      code: "forbidden",
    });
    const principal = getRequestPrincipal(context);
    const ownerUserId = principal.userId;

    const project = isWorkspaceOwner(principal)
      ? requirePublicProject(deps.db, context.req.param("id"), ownerUserId)
      : requirePublicStandardProject(
          deps.db,
          context.req.param("id"),
          ownerUserId,
        );

    await replaceMachineEnvironment(deps.db, deps.vault, payload, project.id);
    deps.hub.notifySystem(
      ["config-changed"],
      audienceForProject(deps.db, project.id, ownerUserId),
    );

    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  get(routes.machineEnvironment, async (context) => {
    const principal = getRequestPrincipal(context);

    const project = requirePublicProject(
      deps.db,
      context.req.param("id"),
      principal.userId,
    );

    if (project.kind === "personal" && !isWorkspaceOwner(principal)) {
      return context.json({
        builtInGit: {
          status: "disabled" as const,
          statusMessage:
            "GitHub credentials are managed by the workspace owner.",
        },
        variables: [],
        inheritedVariables: [],
      });
    }

    return context.json(
      await projectMachineEnvironmentView(deps.db, project.id),
    );
  });

  get(routes.list, (context, query) => {
    const includes = parseProjectListIncludes(query);

    const principal = getRequestPrincipal(context);

    const options: ProjectListOptions = {
      includePersonal: query.includePersonal === "true",
      ownerUserId: principal.userId,
      sharedProjectIds: listGrantedResourceIds(deps.db, {
        principal,
        kind: "project",
        action: "view",
      }),
    };

    const rows = listDiscoverableProjects(deps, options);

    const ownedIds = new Set(
      rows
        .filter(
          (project) =>
            project.ownerUserId === principal.userId ||
            project.id === PERSONAL_PROJECT_ID,
        )
        .map((project) => project.id),
    );

    if (includes.has("threads")) {
      return context.json(
        buildProjectsWithThreadsResponseFromRows(
          deps,
          rows,
          principal.userId,
        ).map((project) => ({
          ...project,
          ...visibleProjectSources(project, ownedIds.has(project.id)),
          defaultExecutionOptions: ownedIds.has(project.id)
            ? project.defaultExecutionOptions
            : null,
        })),
      );
    }

    return context.json(
      buildProjectResponsesFromRows(deps, rows).map((project) =>
        visibleProjectSources(project, ownedIds.has(project.id)),
      ),
    );
  });

  get(routes.sidebarBootstrap, (context) =>
    context.json(
      buildSidebarBootstrapResponse(
        deps,
        getRequestPrincipal(context),
        context.req.header(BOOT_COMPACT_HEADER_NAME) === "1",
      ),
    ),
  );

  post(routes.create, async (context, payload) => {
    const { source } = payload;
    const ownerUserId = getRequestPrincipal(context).userId;

    const createProject = async () => {
      if (source.type === "local_path") {
        requireNonDestroyedHostWithStatus(deps, source.hostId, ownerUserId);
        assertUsableHostId(deps, { hostId: source.hostId, ownerUserId });
        assertPathMatchesHostPlatform(deps, source);
      }

      const existingProject = getPublicProjectByLocalPathSource(
        deps.db,
        source,
        ownerUserId,
      );

      if (existingProject) {
        return context.json(
          buildProjectResponses(deps, existingProject.id, ownerUserId)[0],
          201,
        );
      }

      const gitRemoteUrl = await inspectProjectGitRemoteBestEffort(
        deps,
        source,
      );

      const { project } = findOrCreateProjectByLocalPathSource(
        deps.db,
        deps.hub,
        {
          name: payload.name,
          ownerUserId,
          source,
        },
      );

      if (gitRemoteUrl !== null) {
        setProjectGitRemoteUrlIfMissing(
          deps.db,
          deps.hub,
          project.id,
          gitRemoteUrl,
        );
      }

      return context.json(
        buildProjectResponses(deps, project.id, ownerUserId)[0],
        201,
      );
    };

    if (source.type === "local_path") {
      return withMachineAccess(
        context,
        deps,
        source.hostId,
        "write",
        "create projects",
        `create project ${payload.name}`,
        createProject,
      );
    }

    return createProject();
  });

  get(routes.get, (context) => {
    const principal = getRequestPrincipal(context);

    const row = requirePublicProject(deps.db, context.req.param("id"), {
      principal,
      action: "view",
    });

    const project = buildProjectResponsesFromRows(deps, [row])[0]!;

    return context.json(
      visibleProjectSources(project, row.ownerUserId === principal.userId),
    );
  });

  get(routes.defaultExecutionOptions, (context) => {
    const projectId = context.req.param("id");
    const principal = getRequestPrincipal(context);
    requirePublicProject(deps.db, projectId, principal.userId);

    if (projectId === PERSONAL_PROJECT_ID && !isWorkspaceOwner(principal)) {
      return context.json(null);
    }

    return context.json(getProjectExecutionDefaults(deps.db, { projectId }));
  });

  get(routes.promptHistory, (context, query) => {
    const projectId = context.req.param("id");
    const principal = getRequestPrincipal(context);
    requirePublicProject(deps.db, projectId, { principal, action: "view" });

    const limit = parseBoundedPositiveOptionalInteger({
      defaultValue: PROMPT_HISTORY_ENTRY_LIMIT,
      max: PROMPT_HISTORY_ENTRY_LIMIT,
      name: "limit",
      value: query.limit,
    });

    return context.json(
      listReadableProjectPromptHistory(deps, {
        projectId,
        limit,
        principal,
      }),
    );
  });

  patch(routes.update, async (context, payload) => {
    const principal = getRequestPrincipal(context);
    const id = context.req.param("id");

    requirePublicStandardProject(deps.db, id, { principal, action: "view" });
    assertResourceAccess(deps.db, {
      principal,
      kind: "project",
      id,
      action: "edit",
    });

    const project = updateProject(
      deps.db,
      deps.hub,
      context.req.param("id"),
      payload,
    );

    if (!project) {
      throw new ApiError(404, "project_not_found", "Project not found");
    }

    return context.json(
      visibleProjectSources(
        buildProjectResponsesFromRows(deps, [project])[0]!,
        project.ownerUserId === principal.userId,
      ),
    );
  });

  patch(routes.reorder, async (context, payload) => {
    const principal = getRequestPrincipal(context);
    const ownerUserId = principal.userId;
    const projectId = context.req.param("id");

    if (isWorkspaceOwner(principal)) {
      requirePublicProject(deps.db, projectId, ownerUserId);
    } else {
      requirePublicStandardProject(deps.db, projectId, ownerUserId);
    }

    return context.json(
      toProjectOrderResponse(
        deps,
        reorderProject({
          db: deps.db,
          notifier: deps.hub,
          ownerUserId,
          projectId,
          previousProjectId: payload.previousProjectId,
          nextProjectId: payload.nextProjectId,
        }),
      ),
    );
  });

  del(routes.delete, async (context) => {
    const id = context.req.param("id");

    const project = requireProject(
      deps.db,
      id,
      getRequestPrincipal(context).userId,
    );

    if (project.kind === "personal") {
      throw new ApiError(
        409,
        "invalid_request",
        "The personal project cannot be deleted",
      );
    }

    beginProjectDeletion(deps, { projectId: id });
    requestProjectDeletionAdvance(deps, { projectId: id });

    return context.json({ ok: true });
  });

  post(routes.inspectCheckout, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");

    return withMachineAccess(
      context,
      deps,
      payload.hostId,
      "read",
      "inspect a checkout",
      `inspect checkout ${payload.targetPath}`,
      async () =>
        context.json(
          await inspectProjectCheckout(deps, {
            ...payload,
            projectId,
            ownerUserId,
          }),
        ),
    );
  });
  post(routes.adoptCheckout, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");

    return withMachineAccess(
      context,
      deps,
      payload.hostId,
      "write",
      "use a checkout",
      `use checkout ${payload.targetPath}`,
      async () =>
        context.json(
          await adoptProjectCheckout(deps, {
            ...payload,
            projectId,
            ownerUserId,
          }),
          201,
        ),
    );
  });

  post(routes.createSource, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");

    const project = requirePublicStandardProject(
      deps.db,
      projectId,
      ownerUserId,
    );

    return withMachineAccess(
      context,
      deps,
      payload.hostId,
      "write",
      "add project sources",
      `add source for project ${project.name}`,
      async () => {
        requireNonDestroyedHostWithStatus(deps, payload.hostId, ownerUserId);
        assertUsableHostId(deps, { hostId: payload.hostId, ownerUserId });

        if (getProjectSourceByHost(deps.db, projectId, payload.hostId)) {
          throw projectSourceHostConflict();
        }

        if (payload.type === "local_path" && project.gitRemoteUrl !== null)
          throw new ApiError(
            409,
            "checkout_requires_choice",
            "Check this Git folder and confirm that you want to use it.",
          );

        const requestedPath =
          payload.type === "clone" ? payload.targetPath : payload.path;

        if (requestedPath !== undefined) {
          assertPathMatchesHostPlatform(deps, {
            hostId: payload.hostId,
            path: requestedPath,
          });
        }

        const source =
          payload.type === "clone"
            ? await ensureProjectSourceOnHost(deps, {
                mode: "explicit",
                decisionId: payload.decisionId,
                ownerUserId,
                projectId,
                projectName: project.name,
                hostId: payload.hostId,
                remoteUrl: payload.remoteUrl ?? project.gitRemoteUrl,
                ...(payload.targetPath !== undefined
                  ? { targetPath: payload.targetPath }
                  : {}),
              })
            : registerProjectSourceOnHost(deps, {
                projectId,
                hostId: payload.hostId,
                path: payload.path,
                gitRemoteUrl: await inspectProjectGitRemoteBestEffort(
                  deps,
                  payload,
                ),
              });

        return context.json(source, 201);
      },
    );
  });

  patch(routes.updateSource, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");

    const project = requirePublicStandardProject(
      deps.db,
      projectId,
      ownerUserId,
    );

    const existing = requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });

    const finishUpdate = async () => {
      if (existing.type === "local_path") {
        assertUsableHostId(deps, { hostId: existing.hostId, ownerUserId });

        if (payload.path) {
          if (project.gitRemoteUrl !== null && payload.path !== existing.path)
            throw new ApiError(
              409,
              "checkout_requires_choice",
              "Remove the old registration in Checkouts before confirming another folder.",
            );
          assertPathMatchesHostPlatform(deps, {
            hostId: existing.hostId,
            path: payload.path,
          });
        }
      }

      if (payload.type !== existing.type) {
        throw new ApiError(
          400,
          "invalid_request",
          `Source type mismatch: source is ${existing.type} but request specifies ${payload.type}`,
        );
      }

      const source = updateProjectSource(
        deps.db,
        deps.hub,
        context.req.param("sourceId"),
        {
          ...(payload.path ? { path: payload.path } : {}),
          ...(payload.isDefault ? { isDefault: payload.isDefault } : {}),
        },
      );

      if (!source) {
        throw new ApiError(404, "invalid_request", "Project source not found");
      }

      if (project.gitRemoteUrl === null && source.type === "local_path") {
        const gitRemoteUrl = await inspectProjectGitRemoteBestEffort(
          deps,
          source,
        );

        if (gitRemoteUrl !== null) {
          setProjectGitRemoteUrlIfMissing(
            deps.db,
            deps.hub,
            projectId,
            gitRemoteUrl,
          );
        }
      }

      return context.json(source);
    };

    if (existing.type === "local_path" && payload.path) {
      return withMachineAccess(
        context,
        deps,
        existing.hostId,
        "write",
        "change a checkout",
        `change checkout to ${payload.path}`,
        finishUpdate,
      );
    }

    return finishUpdate();
  });

  del(routes.deleteSource, (context) => {
    const projectId = context.req.param("id");

    const project = requireProject(
      deps.db,
      projectId,
      getRequestPrincipal(context).userId,
    );

    if (project.kind !== "standard") {
      throw new ApiError(404, "project_not_found", "Project not found");
    }

    requireProjectSource(deps, {
      projectId,
      sourceId: context.req.param("sourceId"),
    });
    const sourceCount = countProjectSources(deps.db, { projectId });

    if (sourceCount <= 1 && project.deletedAt === null) {
      throw new ApiError(
        409,
        "invalid_request",
        "Cannot delete the last source of a project",
      );
    }

    const deleted = deleteProjectSource(
      deps.db,
      deps.hub,
      context.req.param("sourceId"),
    );

    if (!deleted) {
      throw new ApiError(404, "invalid_request", "Project source not found");
    }

    return context.json({ ok: true });
  });

  get(routes.files, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId, ownerUserId);

    const limit = parseFileListLimit(query.limit);

    const target = resolveProjectWorkspaceTarget(deps, {
      projectId,
      environmentId: query.environmentId,
      hostId: query.hostId,
      ownerUserId,
    });

    return withMachineAccess(
      context,
      deps,
      target.hostId,
      "read",
      "list project files",
      `list files in ${target.path}`,
      async () => {
        const result = await callHostRetryableOnlineRpc(deps, {
          hostId: target.hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "host.list_files",
            followRootSymlink: false,
            path: target.path,
            ...(query.query ? { query: query.query } : {}),
            limit,
            includeHidden: WORKSPACE_PATH_LIST_INCLUDE_HIDDEN,
            respectGitIgnore: true,
            excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
          },
        });

        return context.json({
          files: result.files,
          truncated: result.truncated,
        });
      },
    );
  });

  post(routes.contentSearch, async (context, payload) => {
    const projectId = context.req.param("id");
    const userId = getRequestPrincipal(context).userId;
    requirePublicProject(deps.db, projectId, userId);

    const target = resolveProjectWorkspaceTarget(deps, {
      projectId,
      hostId: payload.hostId,
      ownerUserId: userId,
    });

    return withMachineAccess(
      context,
      deps,
      target.hostId,
      "read",
      "search project files",
      `search files in ${target.path}`,
      async () =>
        context.json(
          await workspaceContentSearch(deps, {
            scope: "projects:" + projectId,
            userId,
            request: payload,
            signal: context.req.raw.signal,
            resolve: () => {
              requirePublicProject(deps.db, projectId, userId);

              const resolved = resolveProjectWorkspaceTarget(deps, {
                projectId,
                hostId: payload.hostId,
                ownerUserId: userId,
              });

              if (resolved.hostId !== target.hostId) {
                throw new ApiError(
                  409,
                  "project_changed",
                  "Project workspace host changed during search.",
                );
              }

              return resolved;
            },
          }),
        ),
    );
  });

  get(routes.paths, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId, ownerUserId);

    const limit = parseFileListLimit(query.limit);

    const target = resolveProjectWorkspaceTarget(deps, {
      projectId,
      environmentId: query.environmentId,
      hostId: query.hostId,
      ownerUserId,
    });

    const inclusion = parsePathKindInclusion({
      includeFiles: query.includeFiles,
      includeDirectories: query.includeDirectories,
    });

    return withMachineAccess(
      context,
      deps,
      target.hostId,
      "read",
      "list project paths",
      `list paths in ${target.path}`,
      async () => {
        const result = await callHostRetryableOnlineRpc(deps, {
          hostId: target.hostId,
          timeoutMs: COMMAND_TIMEOUT_MS,
          command: {
            type: "host.list_paths",
            path: target.path,
            ...(query.query ? { query: query.query } : {}),
            limit,
            includeFiles: inclusion.includeFiles,
            includeDirectories: inclusion.includeDirectories,
            includeHidden: WORKSPACE_PATH_LIST_INCLUDE_HIDDEN,
            respectGitIgnore: true,
            excludeNames: [...DEFAULT_PATH_LIST_EXCLUDE_NAMES],
          },
        });

        return context.json({
          paths: result.paths,
          truncated: result.truncated,
        });
      },
    );
  });

  get(routes.commands, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId, ownerUserId);

    if (query.environmentId !== undefined) {
      requireProjectSkillWorkspace(
        projectId,
        query.environmentId,
        query.hostId,
        ownerUserId,
      );
    } else if (query.hostId !== undefined) {
      assertUsableHostId(deps, { hostId: query.hostId, ownerUserId });
    }

    return context.json(
      await deps.commandCatalogs.complete({
        ...query,
        ownerUserId,
        projectId,
      }),
    );
  });
  get(routes.commandCatalog, async (context, query) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const projectId = context.req.param("id");
    requirePublicProject(deps.db, projectId, ownerUserId);

    if (query.hostId !== undefined) {
      assertUsableHostId(deps, { hostId: query.hostId, ownerUserId });
    }

    if (query.verifySkill)
      return context.json(
        await deps.commandCatalogs.verify(
          { ...query, ownerUserId, projectId },
          query.verifySkill,
        ),
      );

    return context.json(
      deps.commandCatalogs.snapshot({
        ...query,
        ownerUserId,
        projectId,
      }),
    );
  });

  const requireProjectSkillWorkspace = (
    projectId: string,
    environmentId: string | null,
    hostId?: string,
    ownerUserId?: string,
  ) => {
    requirePublicProject(deps.db, projectId, ownerUserId);

    const workspace = resolveProjectCommandWorkspace(deps, {
      projectId,
      environmentId: environmentId ?? undefined,
      hostId,
      ownerUserId,
    });

    return { ...workspace, ownerUserId };
  };

  get(routes.skills, async (context, query) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      query.environmentId,
      query.hostId,
      getRequestPrincipal(context).userId,
    );

    const skills = await listProjectSkills(deps, { workspace });

    return context.json({ skills });
  });

  del(routes.deleteSkill, async (context, payload) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      payload.environmentId,
      undefined,
      getRequestPrincipal(context).userId,
    );

    const deletedPath = await deleteProjectSkill(deps, {
      skillId: payload.skillId,
      workspace,
    });

    deps.commandCatalogs.invalidateProject(context.req.param("id"));

    return context.json({ deletedPath });
  });

  get(routes.skillContent, async (context, query) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      query.environmentId,
      undefined,
      getRequestPrincipal(context).userId,
    );

    const content = await readProjectSkill(deps, {
      skillId: query.skillId,
      path: query.path,
      workspace,
    });

    return context.json(content);
  });

  get(routes.skillFiles, async (context, query) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      query.environmentId,
      undefined,
      getRequestPrincipal(context).userId,
    );

    return context.json(
      await listProjectSkillFiles(deps, {
        skillId: query.skillId,
        workspace,
      }),
    );
  });

  patch(routes.updateSkill, async (context, payload) => {
    const workspace = requireProjectSkillWorkspace(
      context.req.param("id"),
      payload.environmentId,
      undefined,
      getRequestPrincipal(context).userId,
    );

    const result = await writeProjectSkill(deps, {
      skillId: payload.skillId,
      content: payload.content,
      revision: payload.revision,
      workspace,
    });

    deps.commandCatalogs.invalidateProject(context.req.param("id"));

    return context.json(result);
  });

  const readProjectBranches = async (
    projectId: string,
    query: ProjectBranchesQuery,
    remoteRefresh: "background" | "blocking",
    ownerUserId?: string,
  ) => {
    requirePublicStandardProject(deps.db, projectId, ownerUserId);

    const source = resolveProjectWorkspaceTarget(deps, {
      projectId,
      hostId: query.hostId,
      ownerUserId,
    });

    const branchQuery = normalizeBranchQuery(query.query);
    const selectedBranch = normalizeBranchQuery(query.selectedBranch);

    const inspectionPromise = inspectGitSourceCached(deps, {
      hostId: source.hostId,
      path: source.path,
      remoteRefresh,
    });

    const readBranchOptions = () =>
      listBranchOptionsCached(deps, {
        hostId: source.hostId,
        path: source.path,
        ...(branchQuery ? { query: branchQuery } : {}),
        ...(selectedBranch ? { selectedBranch } : {}),
        limit: parseBranchListLimit(query.limit),
        refresh: remoteRefresh === "blocking",
      });

    const branchOptionsPromise =
      remoteRefresh === "background"
        ? readBranchOptions()
        : inspectionPromise.then(readBranchOptions);

    const [inspection, branchOptions] = await Promise.all([
      inspectionPromise,
      branchOptionsPromise,
    ]);

    const result = { ...inspection, ...branchOptions };

    return {
      ...result,
      defaultWorktreeBaseBranch: resolveDefaultWorktreeBaseBranch(result),
    };
  };

  get(routes.branches, async (context, query) =>
    context.json(
      await readProjectBranches(
        context.req.param("id"),
        query,
        "blocking",
        getRequestPrincipal(context).userId,
      ),
    ),
  );
  get(routes.branchOptions, async (context, query) =>
    context.json(
      await readProjectBranches(
        context.req.param("id"),
        query,
        "background",
        getRequestPrincipal(context).userId,
      ),
    ),
  );

  app.post(
    routes.uploadAttachment.path,
    bodyLimit({
      maxSize: PROMPT_ATTACHMENT_MAX_BYTES + 2 * 1024 * 1024,
      onError: () => {
        throw new ApiError(
          413,
          "invalid_request",
          "Attachment upload exceeds the 35MB attachment limit",
        );
      },
    }),
  );
  post(routes.uploadAttachment, async (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    requirePublicProject(deps.db, context.req.param("id"), ownerUserId);
    const formData = await readMultipartFormData(context.req);
    const fields = [...formData.keys()];

    if (fields.length === 0) {
      throw new ApiError(400, "invalid_request", "Attachment file is required");
    }

    if (fields.length !== 1 || fields[0] !== "file") {
      throw new ApiError(
        400,
        "invalid_request",
        'Attachment upload accepts exactly one multipart field named "file"',
      );
    }

    const file = formData.get("file");

    if (!(file instanceof File)) {
      throw new ApiError(400, "invalid_request", "Attachment file is required");
    }

    if (file.name.trim().length === 0) {
      throw new ApiError(
        400,
        "invalid_request",
        "Attachment filename is required",
      );
    }

    if (file.size === 0) {
      deps.logger.warn(
        {
          projectId: context.req.param("id"),
          mimeType: file.type || null,
          extension:
            /\.([a-z0-9]{1,16})$/iu.exec(file.name)?.[1]?.toLowerCase() ?? null,
          appSurface:
            parseRequestAppSurface(
              context.req.header(APP_SURFACE_HEADER_NAME),
            ) ?? "api",
          serverVersion: deps.config.appVersion,
        },
        "Rejected empty attachment upload",
      );

      throw new ApiError(
        400,
        "attachment_empty",
        "The attachment arrived empty. Copy it again and paste.",
      );
    }

    return context.json(
      await storeAttachment(
        deps.db,
        deps.config.dataDir,
        context.req.param("id"),
        file,
        ownerUserId,
      ),
      201,
    );
  });

  post(routes.copyAttachments, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    const targetProjectId = context.req.param("id");
    requirePublicProject(deps.db, targetProjectId, ownerUserId);
    requirePublicProject(deps.db, payload.sourceProjectId, ownerUserId);
    await copyProjectAttachments(
      deps.db,
      deps.config.dataDir,
      payload.sourceProjectId,
      targetProjectId,
      payload.paths,
      ownerUserId,
    );

    return context.json({ ok: true as const });
  });

  post(routes.retainAttachments, async (context, payload) => {
    const ownerUserId = getRequestPrincipal(context).userId;
    await retainProjectAttachments(
      deps.db,
      deps.config.dataDir,
      context.req.param("id"),
      payload.threadId,
      payload.paths,
      ownerUserId,
    );

    return context.json({ ok: true as const });
  });

  get(routes.attachmentContent, async (context, query) => {
    const principal = getRequestPrincipal(context);
    const projectId = context.req.param("id");

    const authorize = () => {
      let normalizedPath: string;

      try {
        normalizedPath = canonicalProjectAttachmentPath(query.path);
      } catch {
        throw new ApiError(404, "not_found", "Attachment not found");
      }

      const record = getProjectAttachment(deps.db, projectId, normalizedPath);

      if (query.threadId === undefined) {
        const project = requirePublicProject(
          deps.db,
          projectId,
          principal.userId,
        );

        if (
          record === undefined
            ? project.ownerUserId !== principal.userId
            : record.ownerUserId !== principal.userId
        )
          throw new ApiError(404, "not_found", "Attachment not found");

        return normalizedPath;
      }

      const attachment = listSharedThreadAttachments(
        deps.db,
        principal,
        query.threadId,
      ).find(
        (candidate) =>
          candidate.projectId === projectId &&
          candidate.path === normalizedPath,
      );

      if (attachment === undefined)
        throw new ApiError(404, "not_found", "Attachment not found");

      return attachment.path;
    };

    const storedPath = authorize();

    const cacheControl =
      query.threadId === undefined
        ? ATTACHMENT_CONTENT_CACHE_CONTROL
        : "private, no-store";

    const metadata = await readAttachmentMetadata(
      deps.config.dataDir,
      projectId,
      storedPath,
    );

    const thumbnailWidth =
      query.thumbnailWidth === undefined ? null : Number(query.thumbnailWidth);

    const thumbnailMode = query.thumbnailMode ?? "lossless";

    const thumbnailEtag =
      thumbnailWidth === null
        ? null
        : attachmentThumbnailEntityTag(
            metadata.etag,
            thumbnailWidth,
            thumbnailMode,
          );

    const ifNoneMatch = context.req.header("if-none-match");

    if (
      thumbnailEtag !== null &&
      requestMatchesEntityTag(ifNoneMatch, thumbnailEtag)
    ) {
      return new Response(null, {
        status: 304,
        headers: {
          "cache-control": cacheControl,
          etag: thumbnailEtag,
        },
      });
    }

    if (requestMatchesEntityTag(ifNoneMatch, metadata.etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          "cache-control": cacheControl,
          etag: metadata.etag,
        },
      });
    }

    const thumbnail =
      thumbnailWidth === null
        ? null
        : await prepareAttachmentThumbnail(
            metadata,
            thumbnailWidth,
            deps.logger,
            {
              mode: thumbnailMode,
              cacheDir: join(deps.config.dataDir, "cache", "thumbnails"),
            },
          );

    const responseEtag =
      thumbnail !== null && thumbnailEtag !== null
        ? thumbnailEtag
        : metadata.etag;

    const responseMimeType =
      thumbnail !== null
        ? thumbnail.mimeType
        : (metadata.mimeType ?? "application/octet-stream");

    const headers = new Headers({
      "cache-control": cacheControl,
      "content-type": responseMimeType,
      etag: responseEtag,
    });

    if (query.threadId !== undefined) {
      createRawFileHeaders({ mimeType: responseMimeType }).forEach(
        (value, key) => headers.set(key, value),
      );
    }

    if (thumbnail === null && responseMimeType === "application/pdf") {
      const size = metadata.sizeBytes;
      headers.set("accept-ranges", "bytes");
      const ifRange = context.req.header("if-range");

      const range =
        context.req.method === "GET" && (!ifRange || ifRange === metadata.etag)
          ? parseSingleByteRange(context.req.header("range") ?? "", size)
          : undefined;

      if (range === "unsatisfiable") {
        headers.set("content-range", `bytes */${size}`);
        headers.set("content-length", "0");

        return new Response(null, { status: 416, headers });
      }

      if (range) {
        headers.set(
          "content-range",
          `bytes ${range.start}-${range.end}/${size}`,
        );
      }

      headers.set(
        "content-length",
        String(range ? range.end - range.start + 1 : size),
      );

      const body =
        context.req.method === "HEAD" || !size
          ? null
          : await streamAttachmentBytes(
              metadata,
              range,
              context.req.raw.signal,
            );

      return new Response(body, { status: range ? 206 : 200, headers });
    }

    const content = thumbnail?.content ?? (await readAttachmentBytes(metadata));
    headers.set("content-length", String(content.byteLength));

    return new Response(new Uint8Array(content), {
      status: 200,
      headers,
    });
  });

  get(routes.customIcon, (context) => {
    const ownerUserId = getRequestPrincipal(context).userId;

    const project = requirePublicProject(
      deps.db,
      context.req.param("id"),
      ownerUserId,
    );

    const customIcon = project.customIcon ?? null;

    if (
      customIcon === null ||
      !customIcon.startsWith(CUSTOM_ICON_DATA_URL_PREFIX)
    ) {
      throw new ApiError(404, "not_found", "Project custom icon not found");
    }

    const etag = `"${customProjectIconHash(customIcon)}"`;

    const headers = new Headers({
      "cache-control": ATTACHMENT_CONTENT_CACHE_CONTROL,
      "content-type": "image/png",
      etag,
    });

    if (requestMatchesEntityTag(context.req.header("if-none-match"), etag)) {
      return new Response(null, { status: 304, headers });
    }

    const bytes = Buffer.from(
      customIcon.slice(CUSTOM_ICON_DATA_URL_PREFIX.length),
      "base64",
    );

    headers.set("content-length", String(bytes.byteLength));

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers,
    });
  });
}
