import type { Environment } from "@omnyo/domain";
import {
  binaryResponse,
  deleteRoute,
  getRoute,
  jsonRequest,
  jsonResponse,
  optionalQueryRequest,
  patchRoute,
  postRoute,
  queryRequest,
} from "@omnyo/host-daemon-contract/hono-typed-routes";
import {
  previewListQuerySchema,
  previewRegisterRequestSchema,
  previewRestartRequestSchema,
  type PreviewBinding,
  type PreviewListResponse,
  type PreviewStatus,
} from "../api/previews.js";
import {
  repositoryActionSchema,
  type RepositoryReport,
  cleanupEnvironmentQuerySchema,
  closeTerminalRequestSchema,
  createTerminalRequestSchema,
  environmentActionRequestSchema,
  environmentDiffBranchesQuerySchema,
  environmentDiffFileQuerySchema,
  environmentDiffPatchRequestSchema,
  environmentDiffQuerySchema,
  environmentPathsQuerySchema,
  environmentStatusQuerySchema,
  fileThumbnailQuerySchema,
  listEnvironmentsQuerySchema,
  restartTerminalRequestSchema,
  terminalInputRequestSchema,
  terminalListQuerySchema,
  terminalOutputQuerySchema,
  terminalResizeRequestSchema,
  updateEnvironmentRequestSchema,
  updateTerminalRequestSchema,
  type EnvironmentCapabilities,
  type EnvironmentActionApiError,
  type EnvironmentActionResponse,
  type EnvironmentArchiveThreadsResponse,
  type EnvironmentDiffBranchesResponse,
  type EnvironmentDiffFileResponse,
  type EnvironmentDiffFilesResponse,
  type EnvironmentDiffPatchResponse,
  type EnvironmentDiffResponse,
  type EnvironmentPullRequestResponse,
  type EnvironmentStatusResponse,
  type TerminalForegroundResponse,
  type TerminalListResponse,
  type TerminalOutputResponse,
  type TerminalSession,
  type WorkspacePathListResponse,
  contentSearchRequestSchema,
  type ContentSearchResponse,
} from "../api-types.js";
import type { ApiError } from "../errors.js";

export const previewsRoutes = {
  register: postRoute(
    "/previews",
    jsonRequest(previewRegisterRequestSchema),
    jsonResponse<PreviewBinding>({ status: 201 }),
  ),
  list: getRoute(
    "/previews",
    queryRequest(previewListQuerySchema),
    jsonResponse<PreviewListResponse>(),
  ),
  get: getRoute("/previews/:previewId", jsonResponse<PreviewBinding>()),
  status: getRoute(
    "/previews/:previewId/status",
    jsonResponse<PreviewStatus>(),
  ),
  restart: postRoute(
    "/previews/:previewId/restart",
    jsonRequest(previewRestartRequestSchema),
    jsonResponse<PreviewStatus>(),
  ),
  remove: deleteRoute("/previews/:previewId", jsonResponse<{ ok: true }>()),
};

export const terminalsRoutes = {
  list: getRoute(
    "/terminals",
    queryRequest(terminalListQuerySchema),
    jsonResponse<TerminalListResponse>(),
  ),
  create: postRoute(
    "/terminals",
    jsonRequest(createTerminalRequestSchema),
    jsonResponse<TerminalSession>({ status: 201 }),
  ),
  get: getRoute("/terminals/:terminalId", jsonResponse<TerminalSession>()),
  update: patchRoute(
    "/terminals/:terminalId",
    jsonRequest(updateTerminalRequestSchema),
    jsonResponse<TerminalSession>(),
  ),
  restart: postRoute(
    "/terminals/:terminalId/restart",
    jsonRequest(restartTerminalRequestSchema),
    jsonResponse<TerminalSession>({ status: 201 }),
  ),
  close: postRoute(
    "/terminals/:terminalId/close",
    jsonRequest(closeTerminalRequestSchema),
    jsonResponse<TerminalSession>(),
  ),
  input: postRoute(
    "/terminals/:terminalId/input",
    jsonRequest(terminalInputRequestSchema),
    jsonResponse<TerminalSession>(),
  ),
  resize: postRoute(
    "/terminals/:terminalId/resize",
    jsonRequest(terminalResizeRequestSchema),
    jsonResponse<TerminalSession>(),
  ),
  foreground: getRoute(
    "/terminals/:terminalId/foreground",
    jsonResponse<TerminalForegroundResponse>(),
  ),
  output: getRoute(
    "/terminals/:terminalId/output",
    optionalQueryRequest(terminalOutputQuerySchema),
    jsonResponse<TerminalOutputResponse>(),
  ),
};

export const environmentsRoutes = {
  capabilities: getRoute(
    "/environments/:id/capabilities",
    jsonResponse<EnvironmentCapabilities>(),
  ),
  cleanup: postRoute(
    "/environments/:id/cleanup",
    optionalQueryRequest(cleanupEnvironmentQuerySchema),
    jsonResponse<{ ok: true }>(),
  ),
  list: getRoute(
    "/environments",
    optionalQueryRequest(listEnvironmentsQuerySchema),
    jsonResponse<Environment[]>(),
  ),
  delete: deleteRoute("/environments/:id", [
    jsonResponse<{ ok: true }>(),
    jsonResponse<ApiError>({ status: 404 }),
    jsonResponse<ApiError>({ status: 409 }),
  ]),
  get: getRoute("/environments/:id", [
    jsonResponse<Environment>(),
    jsonResponse<ApiError>({ status: 404 }),
  ]),
  update: patchRoute(
    "/environments/:id",
    jsonRequest(updateEnvironmentRequestSchema),
    jsonResponse<Environment>(),
  ),
  repositories: postRoute(
    "/environments/:id/repositories",
    jsonRequest(repositoryActionSchema),
    jsonResponse<RepositoryReport>(),
  ),
  status: getRoute(
    "/environments/:id/status",
    queryRequest(environmentStatusQuerySchema),
    jsonResponse<EnvironmentStatusResponse>(),
  ),
  pullRequest: getRoute(
    "/environments/:id/pull-request",
    jsonResponse<EnvironmentPullRequestResponse>(),
  ),
  diff: getRoute(
    "/environments/:id/diff",
    queryRequest(environmentDiffQuerySchema),
    jsonResponse<EnvironmentDiffResponse>(),
  ),
  diffFiles: getRoute(
    "/environments/:id/diff/files",
    queryRequest(environmentDiffQuerySchema),
    jsonResponse<EnvironmentDiffFilesResponse>(),
  ),
  diffPatch: postRoute(
    "/environments/:id/diff/patch",
    jsonRequest(environmentDiffPatchRequestSchema),
    jsonResponse<EnvironmentDiffPatchResponse>(),
  ),
  diffFile: getRoute(
    "/environments/:id/diff/file",
    queryRequest(environmentDiffFileQuerySchema),
    jsonResponse<EnvironmentDiffFileResponse>(),
  ),
  diffBranches: getRoute(
    "/environments/:id/diff/branches",
    queryRequest(environmentDiffBranchesQuerySchema),
    jsonResponse<EnvironmentDiffBranchesResponse>(),
  ),
  contentSearch: postRoute(
    "/environments/:id/content-search",
    jsonRequest(contentSearchRequestSchema),
    jsonResponse<ContentSearchResponse>(),
  ),
  paths: getRoute(
    "/environments/:id/paths",
    queryRequest(environmentPathsQuerySchema),
    jsonResponse<WorkspacePathListResponse>(),
  ),
  file: getRoute(
    "/environments/:id/files/:filePath{.+}",
    optionalQueryRequest(fileThumbnailQuerySchema),
    binaryResponse<Uint8Array>(),
  ),
  revisionFile: getRoute(
    "/environments/:id/revisions/:ref/files/:filePath{.+}",
    binaryResponse<Uint8Array>(),
  ),
  actions: postRoute(
    "/environments/:id/actions",
    jsonRequest(environmentActionRequestSchema),
    [
      jsonResponse<EnvironmentActionResponse>(),
      jsonResponse<EnvironmentActionApiError>({ status: 409 }),
      jsonResponse<ApiError>({ status: 404 }),
    ],
  ),
  archiveThreads: postRoute(
    "/environments/:id/archive-threads",
    jsonResponse<EnvironmentArchiveThreadsResponse>(),
  ),
};
