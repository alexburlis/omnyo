import type { TaskSort } from "../shared/pagination.js";
import type {
  PRESET_ENVIRONMENT_KINDS,
  PresetPermissionMode,
  PresetReasoningLevel,
  PresetServiceTier,
  TASK_THREAD_LIVE_STATUSES,
  TaskPriority,
  TaskStatus,
} from "../shared/contract.js";

export type { TaskPriority, TaskStatus };

export type TaskStatusSource = "manual" | "derived";

type CommentKind = "user" | "agent" | "system";

export type TaskThreadLiveStatus = (typeof TASK_THREAD_LIVE_STATUSES)[number];

export type PresetEnvironmentKind = (typeof PRESET_ENVIRONMENT_KINDS)[number];

export interface Folder {
  id: string;
  name: string;
  parentFolderId: string | null;
  createdAt: string;
}

export interface Project {
  id: string;
  name: string;
  prefix: string;
  nextTaskNumber: number;
  color: string;
  folderId: string | null;
  linkedAppProjectId: string | null;
  createdAt: string;
}

export interface Task {
  id: string;
  projectId: string;
  number: number;
  key: string;
  title: string;
  description: string;
  status: TaskStatus;
  ownerUserId: string | null;
  creatorUserId: string;
  statusSource: TaskStatusSource;
  statusChangedAt: string | null;
  priority: TaskPriority;
  dueDate: string | null;
  parentTaskId: string | null;
  milestone: TaskMilestone | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskMilestone {
  id: string;
  name: string;
}

export interface Milestone {
  id: string;
  projectId: string;
  name: string;
  description: string;
  targetDate: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface Label {
  id: string;
  projectId: string;
  name: string;
  color: string;
}

export interface TaskLabel {
  taskId: string;
  labelId: string;
}

export interface Comment {
  id: string;
  taskId: string;
  kind: CommentKind;
  authorName: string;
  authorUserId: string | null;
  presetName: string | null;
  threadId: string | null;
  body: string;
  notifiedCount: number;
  createdAt: string;
}

export interface Attachment {
  id: string;
  taskId: string | null;
  commentId: string | null;
  fileName: string;
  mime: string;
  sizeBytes: number;
  blobPath: string;
  isImage: boolean;
  createdAt: string;
}

export interface TaskThread {
  id: string;
  taskId: string;
  threadId: string;
  presetName: string;
  title: string;
  liveStatus: TaskThreadLiveStatus;
  ownerUserId: string | null;
  providerId: string | null;
  branchName: string | null;
  branchSeenAt: string | null;
  statusReportedAt: string | null;
  attachedAt: string;
  updatedAt: string;
}

export interface Preset {
  id: string;
  name: string;
  providerId: string;
  modelId: string;
  reasoningLevel: PresetReasoningLevel;
  serviceTier: PresetServiceTier | null;
  permissionMode: PresetPermissionMode;
  environmentKind: PresetEnvironmentKind;
  baseBranch: string | null;
  machineId: string | null;
  instructions: string;
  builtin: boolean;
  createdAt: string;
}

export interface CreateFolderInput {
  name: string;
  parentFolderId?: string | null;
}

export interface UpdateFolderInput {
  name?: string;
  parentFolderId?: string | null;
}

export interface DeleteFolderResult {
  deleted: boolean;
  movedProjectIds: string[];
  movedFolderIds: string[];
}

export interface CreateProjectInput {
  name: string;
  prefix: string;
  color: string;
  folderId?: string | null;
  linkedAppProjectId?: string | null;
}

export interface UpdateProjectInput {
  name?: string;
  prefix?: string;
  color?: string;
  folderId?: string | null;
  linkedAppProjectId?: string | null;
}

export interface CreateTaskInput {
  ownerUserId?: string | null;
  creatorUserId?: string;
  statusSource?: TaskStatusSource;
  projectId: string;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  parentTaskId?: string | null;
  milestoneId?: string | null;
}

export interface UpdateTaskInput {
  ownerUserId?: string | null;
  statusSource?: TaskStatusSource;
  title?: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueDate?: string | null;
  parentTaskId?: string | null;
  milestoneId?: string | null;
}

export interface MoveTaskToProjectResult {
  task: Task;
  moved: Array<{ previousKey: string; task: Task }>;
}

export interface ListTasksFilters {
  projectId?: string;
  statuses?: readonly TaskStatus[];
  priorities?: readonly TaskPriority[];
  labelIds?: readonly string[];
  activeOnly?: boolean;
  parentTaskId?: string | null;
  search?: string;
  sort?: TaskSort;
  limit?: number;
  cursor?: string;
}

export interface ListTasksPage {
  tasks: Task[];
  nextCursor: string | null;
}

export interface UpdateTaskPositionInput {
  statusSource?: TaskStatusSource;
  status: TaskStatus;
  beforeTaskId?: string | null;
  afterTaskId?: string | null;
}

export interface CreateLabelInput {
  projectId: string;
  name: string;
  color: string;
}

export interface UpdateLabelInput {
  name?: string;
  color?: string;
}

export interface CreateMilestoneInput {
  projectId: string;
  name: string;
  description?: string;
  targetDate?: string | null;
}

export interface UpdateMilestoneInput {
  name?: string;
  description?: string;
  targetDate?: string | null;
}

export interface ReorderMilestoneInput {
  beforeMilestoneId?: string | null;
  afterMilestoneId?: string | null;
}

export interface CreateCommentInput {
  authorUserId?: string | null;
  taskId: string;
  kind: CommentKind;
  authorName: string;
  presetName?: string | null;
  threadId?: string | null;
  body: string;
}

export interface UpdateCommentInput {
  notifiedCount: number;
}

export interface CreateAttachmentInput {
  taskId?: string | null;
  commentId?: string | null;
  fileName: string;
  mime: string;
  sizeBytes: number;
  blobPath: string;
  isImage: boolean;
}

export interface UpdateAttachmentInput {
  blobPath: string;
}

export interface UpsertTaskThreadInput {
  ownerUserId?: string | null;
  providerId?: string | null;
  taskId: string;
  threadId: string;
  presetName: string;
  title: string;
  liveStatus: TaskThreadLiveStatus;
}

export interface CreatePresetInput {
  name: string;
  providerId: string;
  modelId: string;
  reasoningLevel: PresetReasoningLevel;
  serviceTier: PresetServiceTier | null;
  permissionMode: PresetPermissionMode;
  environmentKind: PresetEnvironmentKind;
  baseBranch: string | null;
  machineId: string | null;
  instructions: string;
  builtin?: boolean;
}

export interface UpdatePresetInput {
  name?: string;
  providerId?: string;
  modelId?: string;
  reasoningLevel?: PresetReasoningLevel;
  serviceTier?: PresetServiceTier | null;
  permissionMode?: PresetPermissionMode;
  environmentKind?: PresetEnvironmentKind;
  baseBranch?: string | null;
  machineId?: string | null;
  instructions?: string;
  builtin?: boolean;
}

export type ReviewClosure = (
  taskId: string,
  reviewId: string,
) => "settled" | "unsettled" | "unavailable";

export interface WorkPullRequestRecord {
  repositoryId: number | null;
  prNodeId: string | null;
  reviewSummary: string | null;
  id: string;
  repo: string;
  number: number;
  url: string;
  title: string | null;
  state: "open" | "draft" | "merged" | "closed" | null;
  headRef: string | null;
  baseRef: string | null;
  mergeCommitSha: string | null;
  mergedAt: string | null;
  checksState: "passing" | "failing" | "pending" | "none" | null;
  checksFailed: number | null;
  checksTotal: number | null;
  reviewDecision: string | null;
  ghUpdatedAt: string | null;
  firstSeenAt: string;
  fetchedAt: string | null;
  fetchError: string | null;
}

export interface TaskPullRequestLink {
  taskId: string;
  prId: string;
  source: "chat" | "agent" | "manual";
  threadId: string | null;
  linkedByUserId: string;
  linkedAt: string;
}

export interface WorkReviewRequestRecord {
  prId: string;
  kind: "user" | "team";
  login: string;
  requestedAt: string | null;
  firstSeenAt: string;
}

export interface WorkDeploySourceRecord {
  sourceId: string;
  revision: number;
  repositoryId: number | null;
  projectId: string;
  provider: "github-deployments";
  repo: string;
  environment: string;
  setByUserId: string;
  setAt: string;
  lastCheckedAt: string | null;
  lastError: string | null;
}

export interface WorkPrDeployRecord {
  prId: string;
  environment: string;
  state: "pending" | "live";
  deploymentId: number | null;
  deploySha: string | null;
  environmentUrl: string | null;
  liveAt: string | null;
  checkedAt: string;
  error: string | null;
}

export interface WorkRepositoryRecord {
  repo: string;
  reason: "owner_link" | "deploy_source" | "owner_approved";
  approvedByUserId: string;
  approvedAt: string;
}
