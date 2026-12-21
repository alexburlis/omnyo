import type { ProjectExecutionDefaults, ProjectSource } from "@omnyo/domain";
import {
  binaryResponse,
  defineRoute,
  deleteRoute,
  formRequest,
  getRoute,
  jsonRequest,
  jsonResponse,
  optionalQueryRequest,
  patchRoute,
  postRoute,
  queryRequest,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  machineEnvironmentDeleteSchema,
  machineEnvironmentSetSchema,
  type ProjectMachineEnvironmentList,
} from "../api/machine-environment.js";
import { machineEnvironmentReplaceSchema } from "../api/system.js";
import {
  copyProjectAttachmentsRequestSchema,
  createFilePreviewRequestSchema,
  createProjectRequestSchema,
  createProjectSourceRequestSchema,
  inspectCheckoutRequestSchema,
  adoptCheckoutRequestSchema,
  type CheckoutDecision,
  deleteSkillRequestSchema,
  fileThumbnailQuerySchema,
  hostFileListRequestSchema,
  hostFileReadRequestSchema,
  hostFileWriteRequestSchema,
  hostMkdirRequestSchema,
  hostMovePathRequestSchema,
  hostPathListRequestSchema,
  hostRemovePathRequestSchema,
  projectAttachmentContentQuerySchema,
  projectBranchesQuerySchema,
  projectCommandsQuerySchema,
  projectDefaultExecutionOptionsQuerySchema,
  projectFilesQuerySchema,
  projectListQuerySchema,
  projectPathsQuerySchema,
  projectSkillContentQuerySchema,
  projectSkillFilesQuerySchema,
  projectSkillsQuerySchema,
  promptHistoryListQuerySchema,
  promptHistoryQuerySchema,
  reorderProjectRequestSchema,
  retainProjectAttachmentsRequestSchema,
  updateProjectRequestSchema,
  updateProjectSourceRequestSchema,
  updateSkillRequestSchema,
  type CommandCatalogResponse,
  type CommandListResponse,
  type CreateFilePreviewResponse,
  type HostFileListResponse,
  type HostFileReadContextQuery,
  type HostFileReadContextResponse,
  type HostFileReadRequest,
  type HostFileWriteResponse,
  type HostMkdirResponse,
  type HostMovePathResponse,
  type HostPathListResponse,
  type HostRemovePathResponse,
  type ProjectAttachmentUploadForm,
  type ProjectBranchesResponse,
  type ProjectResponse,
  type ProjectWithThreadsResponse,
  type PromptHistoryListResponse,
  type PromptHistoryResponse,
  type SidebarBootstrapResponse,
  type SkillContentResponse,
  type SkillFilesResponse,
  type SkillListResponse,
  type UploadedPromptAttachment,
  type WorkspaceFileListResponse,
  type WorkspacePathListResponse,
  projectContentSearchRequestSchema,
  type ContentSearchResponse,
} from "../api-types.js";

export const promptHistoryRoutes = {
  list: getRoute(
    "/prompt-history",
    queryRequest(promptHistoryListQuerySchema),
    jsonResponse<PromptHistoryListResponse>(),
  ),
};

export const projectsRoutes = {
  machineEnvironment: getRoute(
    "/projects/:id/machine-environment",
    jsonResponse<ProjectMachineEnvironmentList>(),
  ),
  replaceMachineEnvironment: defineRoute({
    path: "/projects/:id/machine-environment",
    method: "put",
    request: jsonRequest(machineEnvironmentReplaceSchema),
    response: jsonResponse<ProjectMachineEnvironmentList>(),
  }),
  setMachineEnvironmentVariable: postRoute(
    "/projects/:id/machine-environment",
    jsonRequest(machineEnvironmentSetSchema),
    jsonResponse<ProjectMachineEnvironmentList>(),
  ),
  deleteMachineEnvironmentVariable: deleteRoute(
    "/projects/:id/machine-environment",
    jsonRequest(machineEnvironmentDeleteSchema),
    jsonResponse<ProjectMachineEnvironmentList>(),
  ),
  list: getRoute(
    "/projects",
    optionalQueryRequest(projectListQuerySchema),
    jsonResponse<ProjectResponse[] | ProjectWithThreadsResponse[]>(),
  ),
  create: postRoute(
    "/projects",
    jsonRequest(createProjectRequestSchema),
    jsonResponse<ProjectResponse>({ status: 201 }),
  ),
  sidebarBootstrap: getRoute(
    "/sidebar-bootstrap",
    jsonResponse<SidebarBootstrapResponse>(),
  ),
  get: getRoute("/projects/:id", jsonResponse<ProjectResponse>()),
  update: patchRoute(
    "/projects/:id",
    jsonRequest(updateProjectRequestSchema),
    jsonResponse<ProjectResponse>(),
  ),
  delete: deleteRoute("/projects/:id", jsonResponse<{ ok: true }>()),
  reorder: patchRoute(
    "/projects/:id/order",
    jsonRequest(reorderProjectRequestSchema),
    jsonResponse<ProjectResponse[]>(),
  ),
  defaultExecutionOptions: getRoute(
    "/projects/:id/default-execution-options",
    queryRequest(projectDefaultExecutionOptionsQuerySchema),
    jsonResponse<ProjectExecutionDefaults | null>(),
  ),
  promptHistory: getRoute(
    "/projects/:id/prompt-history",
    optionalQueryRequest(promptHistoryQuerySchema),
    jsonResponse<PromptHistoryResponse>(),
  ),
  inspectCheckout: postRoute(
    "/projects/:id/sources/inspect-checkout",
    jsonRequest(inspectCheckoutRequestSchema),
    jsonResponse<CheckoutDecision>(),
  ),
  adoptCheckout: postRoute(
    "/projects/:id/sources/adopt-checkout",
    jsonRequest(adoptCheckoutRequestSchema),
    jsonResponse<ProjectSource>({ status: 201 }),
  ),
  createSource: postRoute(
    "/projects/:id/sources",
    jsonRequest(createProjectSourceRequestSchema),
    jsonResponse<ProjectSource>({ status: 201 }),
  ),
  updateSource: patchRoute(
    "/projects/:id/sources/:sourceId",
    jsonRequest(updateProjectSourceRequestSchema),
    jsonResponse<ProjectSource>(),
  ),
  deleteSource: deleteRoute(
    "/projects/:id/sources/:sourceId",
    jsonResponse<{ ok: true }>(),
  ),
  files: getRoute(
    "/projects/:id/files",
    queryRequest(projectFilesQuerySchema),
    jsonResponse<WorkspaceFileListResponse>(),
  ),
  file: getRoute(
    "/projects/:id/files/:filePath{.+}",
    optionalQueryRequest(fileThumbnailQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
  hostFile: getRoute(
    "/projects/:id/hosts/:hostId/files/:filePath{.+}",
    optionalQueryRequest(fileThumbnailQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
  contentSearch: postRoute(
    "/projects/:id/content-search",
    jsonRequest(projectContentSearchRequestSchema),
    jsonResponse<ContentSearchResponse>(),
  ),
  paths: getRoute(
    "/projects/:id/paths",
    queryRequest(projectPathsQuerySchema),
    jsonResponse<WorkspacePathListResponse>(),
  ),
  commands: getRoute(
    "/projects/:id/commands",
    queryRequest(projectCommandsQuerySchema),
    jsonResponse<CommandListResponse>(),
  ),
  commandCatalog: getRoute(
    "/projects/:id/command-catalog",
    queryRequest(projectCommandsQuerySchema),
    jsonResponse<CommandCatalogResponse>(),
  ),
  skills: getRoute(
    "/projects/:id/skills",
    queryRequest(projectSkillsQuerySchema),
    jsonResponse<SkillListResponse>(),
  ),
  deleteSkill: deleteRoute(
    "/projects/:id/skills",
    jsonRequest(deleteSkillRequestSchema),
    jsonResponse<{ deletedPath: string }>(),
  ),
  skillContent: getRoute(
    "/projects/:id/skills/content",
    queryRequest(projectSkillContentQuerySchema),
    jsonResponse<SkillContentResponse>(),
  ),
  skillFiles: getRoute(
    "/projects/:id/skills/files",
    queryRequest(projectSkillFilesQuerySchema),
    jsonResponse<SkillFilesResponse>(),
  ),
  updateSkill: patchRoute(
    "/projects/:id/skills/content",
    jsonRequest(updateSkillRequestSchema),
    jsonResponse<{ filePath: string; revision: string }>(),
  ),
  branches: getRoute(
    "/projects/:id/branches",
    queryRequest(projectBranchesQuerySchema),
    jsonResponse<ProjectBranchesResponse>(),
  ),
  branchOptions: getRoute(
    "/projects/:id/branch-options",
    queryRequest(projectBranchesQuerySchema),
    jsonResponse<ProjectBranchesResponse>(),
  ),
  uploadAttachment: postRoute(
    "/projects/:id/attachments",
    formRequest<ProjectAttachmentUploadForm>(),
    jsonResponse<UploadedPromptAttachment>({ status: 201 }),
  ),
  copyAttachments: postRoute(
    "/projects/:id/attachments/copy",
    jsonRequest(copyProjectAttachmentsRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  retainAttachments: postRoute(
    "/projects/:id/attachments/retain",
    jsonRequest(retainProjectAttachmentsRequestSchema),
    jsonResponse<{ ok: true }>(),
  ),
  attachmentContent: getRoute(
    "/projects/:id/attachments/content",
    queryRequest(projectAttachmentContentQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
  customIcon: getRoute(
    "/projects/:id/custom-icon",
    binaryResponse<Uint8Array>(),
  ),
};

export const filesRoutes = {
  read: postRoute(
    "/files/read",
    jsonRequest<{ query?: HostFileReadContextQuery }, HostFileReadRequest>(
      hostFileReadRequestSchema,
    ),
    jsonResponse<HostFileReadContextResponse>(),
  ),
  write: postRoute(
    "/files/write",
    jsonRequest(hostFileWriteRequestSchema),
    jsonResponse<HostFileWriteResponse>(),
  ),
  list: postRoute(
    "/files/list",
    jsonRequest(hostFileListRequestSchema),
    jsonResponse<HostFileListResponse>(),
  ),
  listPaths: postRoute(
    "/files/paths",
    jsonRequest(hostPathListRequestSchema),
    jsonResponse<HostPathListResponse>(),
  ),
  mkdir: postRoute(
    "/files/mkdir",
    jsonRequest(hostMkdirRequestSchema),
    jsonResponse<HostMkdirResponse>(),
  ),
  move: postRoute(
    "/files/move",
    jsonRequest(hostMovePathRequestSchema),
    jsonResponse<HostMovePathResponse>(),
  ),
  remove: postRoute(
    "/files/remove",
    jsonRequest(hostRemovePathRequestSchema),
    jsonResponse<HostRemovePathResponse>(),
  ),
  createPreview: postRoute(
    "/files/previews",
    jsonRequest(createFilePreviewRequestSchema),
    jsonResponse<CreateFilePreviewResponse>(),
  ),
};

export const filePreviewsRoutes = {
  content: getRoute(
    "/file-previews/:id/:filePath{.+}",
    optionalQueryRequest(fileThumbnailQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
};
