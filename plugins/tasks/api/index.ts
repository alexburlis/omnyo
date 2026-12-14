import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  registerGuardedRpc,
  requireDeleteTask,
  requireTeamMember,
  type GuardedHandlers,
  type WorkActor,
} from "../access";
import { publishTasksSignal } from "../access/audience";
import { TASKS_RPC_ACCESS } from "../access/rules";
import {
  createTasksStore,
  type Attachment as StoredAttachment,
  type Comment as StoredComment,
  type Milestone,
  type Task as StoredTask,
  type TasksStore,
} from "../db";
import { createWorkStore, type WorkStore } from "../db/work-store";
import {
  AttachmentReferencedError,
  deleteAttachmentById,
  removeAttachmentBlobs,
} from "../attachments";
import { deliverCommentToLatestAgent } from "../steer";
import { mapWithConcurrency } from "../shared/concurrency";
import { displayName } from "../shared/display-name";
import { errorMessage } from "../shared/errors";
import { isSideChatShapedThread } from "../shared/side-chat";
import {
  tasksRpcContract,
  type workRpcMethods,
  type Attachment as AttachmentMetadata,
  type ProjectsChangedEvent,
  type SidebarProjectSummary,
  type Task,
  type TaskPullRequest,
  type TasksChangedEvent,
  type TasksDomainError,
  type CommentsChangedEvent,
  type CommentProvider,
} from "../shared/contract";

import type { WorkPullRequest } from "../shared/work-contract";
import { persistChatPullRequest, workPullRequestView } from "../work/evidence";
import { createWorkServer, type WorkServer } from "../work/server";

type LegacyTasksRpcContract = Omit<
  typeof tasksRpcContract,
  keyof typeof workRpcMethods
>;

interface TaskLabelIdRow {
  task_id: string;
  label_id: string;
}

interface CountRow {
  count: number;
}

interface PrefixRow {
  found: number;
}

interface SummaryRow {
  project_id: string;
  task_count: number;
  active_agent_count: number;
}

const MAX_THREAD_SEARCH_RESULTS = 10;

export interface TasksApiStore {
  readonly database: ReturnType<PluginApi["storage"]["database"]>;
  readonly tasks: TasksStore;
  readonly work: WorkStore;
  transaction<T>(operation: () => T): T;
  taskLabelIds(taskIds: readonly string[]): Map<string, string[]>;
  projectTaskCount(projectId: string): number;
  projectPrefixExists(prefix: string, excludingProjectId: string): boolean;
  openTaskCount(): number;
  sidebarSummary(): SidebarProjectSummary[];
}

export function createStore(
  api: PluginApi,
  options: Parameters<typeof createTasksStore>[1] = {},
): TasksApiStore {
  const database = api.storage.database();

  const tasks = createTasksStore(database, {
    ...options,
    visible(id) {
      const team = api.experimental_team;

      return (
        team != null &&
        team.getThreadOwnerUserId(id) !== null &&
        team.workAssignments?.canShareThread(id) !== false
      );
    },
  });

  return {
    database,
    tasks,
    work: createWorkStore(database),
    transaction<T>(operation: () => T): T {
      return database.transaction(operation)();
    },
    taskLabelIds(taskIds: readonly string[]): Map<string, string[]> {
      const labelsByTask = new Map<string, string[]>();

      for (const taskId of taskIds) labelsByTask.set(taskId, []);

      for (let offset = 0; offset < taskIds.length; offset += 500) {
        const ids = taskIds.slice(offset, offset + 500);

        if (ids.length === 0) continue;
        const placeholders = ids.map(() => "?").join(", ");

        const rows = database
          .prepare<string[], TaskLabelIdRow>(
            `
              SELECT task_id, label_id
              FROM task_labels
              WHERE task_id IN (${placeholders})
              ORDER BY task_id, label_id
            `,
          )
          .all(...ids);

        for (const row of rows)
          labelsByTask.get(row.task_id)?.push(row.label_id);
      }

      return labelsByTask;
    },
    projectTaskCount(projectId: string): number {
      return (
        database
          .prepare<[string], CountRow>(
            "SELECT COUNT(*) AS count FROM tasks WHERE project_id = ?",
          )
          .get(projectId)?.count ?? 0
      );
    },
    projectPrefixExists(prefix: string, excludingProjectId: string): boolean {
      return Boolean(
        database
          .prepare<[string, string], PrefixRow>(
            `
              SELECT 1 AS found FROM projects
              WHERE prefix = ? COLLATE NOCASE AND id <> ?
              LIMIT 1
            `,
          )
          .get(prefix, excludingProjectId),
      );
    },
    openTaskCount(): number {
      return (
        database
          .prepare<[], CountRow>(
            `
              SELECT COUNT(*) AS count
              FROM tasks
              WHERE status NOT IN ('done', 'canceled')
            `,
          )
          .get()?.count ?? 0
      );
    },
    sidebarSummary(): SidebarProjectSummary[] {
      return database
        .prepare<[], SummaryRow>(
          `
            SELECT
              p.id AS project_id,
              COUNT(DISTINCT t.id) AS task_count,
              COUNT(DISTINCT CASE
                WHEN tt.live_status IN ('starting', 'working') THEN tt.thread_id
              END) AS active_agent_count
            FROM projects p
            LEFT JOIN tasks t
              ON t.project_id = p.id
              AND t.parent_task_id IS NULL
            LEFT JOIN shared_work_threads tt ON tt.task_id = t.id
            GROUP BY p.id
            ORDER BY p.name COLLATE NOCASE, p.id
          `,
        )
        .all()
        .map((row) => ({
          projectId: row.project_id,
          taskCount: row.task_count,
          activeAgentCount: row.active_agent_count,
        }));
    },
  };
}

class TasksDomainFailure extends Error {
  constructor(readonly detail: TasksDomainError) {
    super(detail.message);
    this.name = "TasksDomainFailure";
  }
}

function fail(code: TasksDomainError["code"], message: string): never {
  throw new TasksDomainFailure({ code, message });
}

function taskFailure(error: TasksDomainFailure) {
  return { ok: false as const, error: error.detail };
}

export function publishTasksChanged(
  api: PluginApi,
  taskId: string,
  projectId: string,
): void {
  const payload: TasksChangedEvent = { taskId, projectId };
  publishTasksSignal(api, "tasks:changed", payload);
}

export function publishProjectsChanged(
  api: PluginApi,
  projectId: string | null,
): void {
  const payload: ProjectsChangedEvent = { projectId };
  publishTasksSignal(api, "projects:changed", payload);
}

export function publishCommentsChanged(api: PluginApi, taskId: string): void {
  const payload: CommentsChangedEvent = { taskId };
  publishTasksSignal(api, "comments:changed", payload);
}

function apiTask(store: TasksApiStore, task: StoredTask): Task {
  return {
    ...task,
    labelIds: store.taskLabelIds([task.id]).get(task.id) ?? [],
  };
}

function apiTasks(store: TasksApiStore, tasks: StoredTask[]): Task[] {
  const labelsByTask = store.taskLabelIds(tasks.map((task) => task.id));

  return tasks.map((task) => ({
    ...task,
    labelIds: labelsByTask.get(task.id) ?? [],
  }));
}

function validateTaskParent(
  store: TasksApiStore,
  projectId: string,
  parentTaskId: string | null,
  ownTaskId?: string,
): void {
  if (parentTaskId === null) return;

  if (parentTaskId === ownTaskId) {
    fail("task_parent_invalid", "A task cannot be its own parent");
  }

  const parent = store.tasks.getTask(parentTaskId);

  if (!parent) throw new Error(`Task not found: ${parentTaskId}`);

  if (parent.projectId !== projectId) {
    fail(
      "subtask_project_mismatch",
      "A sub-task must belong to the same project as its parent",
    );
  }

  if (parent.parentTaskId !== null) {
    fail(
      "subtask_depth_exceeded",
      "Tasks support at most one level of sub-tasks",
    );
  }

  if (ownTaskId && store.tasks.listSubtasks(ownTaskId).length > 0) {
    fail(
      "subtask_depth_exceeded",
      "A task with sub-tasks cannot itself become a sub-task",
    );
  }
}

function validateTaskLabels(
  store: TasksApiStore,
  projectId: string,
  labelIds: readonly string[],
): void {
  for (const labelId of labelIds) {
    const label = store.tasks.getLabel(labelId);

    if (!label || label.projectId !== projectId) {
      fail(
        "label_project_mismatch",
        `Task labels must belong to the task project: ${labelId}`,
      );
    }
  }
}

function validateTaskMilestone(
  store: TasksApiStore,
  projectId: string,
  milestoneId: string | null,
): void {
  if (milestoneId === null) return;
  const milestone = store.tasks.getMilestone(milestoneId);

  if (!milestone || milestone.projectId !== projectId) {
    fail(
      "milestone_project_mismatch",
      `A task milestone must belong to the task project: ${milestoneId}`,
    );
  }
}

function publishMilestoneTasksChanged(
  api: PluginApi,
  store: TasksApiStore,
  milestone: Pick<Milestone, "id" | "projectId">,
): void {
  for (const taskId of store.tasks.listTaskIdsForMilestone(milestone.id)) {
    publishTasksChanged(api, taskId, milestone.projectId);
  }
}

function replaceTaskLabels(
  store: TasksApiStore,
  taskId: string,
  labelIds: readonly string[],
): void {
  const current = new Set(
    store.tasks.listTaskLabels(taskId).map((link) => link.labelId),
  );

  const next = new Set(labelIds);

  for (const labelId of current) {
    if (!next.has(labelId)) store.tasks.removeTaskLabel(taskId, labelId);
  }

  for (const labelId of next) {
    if (!current.has(labelId)) store.tasks.addTaskLabel(taskId, labelId);
  }
}

function labelsChanged(
  before: readonly string[],
  after: readonly string[],
): boolean {
  if (before.length !== after.length) return true;
  const afterSet = new Set(after);

  return before.some((labelId) => !afterSet.has(labelId));
}

function labelChangeBody(
  store: TasksApiStore,
  taskId: string,
  authorName: string,
): string {
  const names = store.tasks
    .listLabelsForTask(taskId)
    .map((label) => label.name)
    .sort((left, right) => left.localeCompare(right));

  return names.length === 0
    ? `Labels cleared by ${authorName}`
    : `Labels changed to ${names.join(", ")} by ${authorName}`;
}

export function writeSystemComments(
  store: TasksApiStore,
  taskId: string,
  actor: WorkActor,
  bodies: readonly string[],
): void {
  for (const body of bodies) {
    store.tasks.createComment({
      taskId,
      kind: "system",
      authorName: actor.displayName,
      authorUserId: actor.userId,
      body,
    });
  }
}

function attachmentMetadata(attachment: StoredAttachment): AttachmentMetadata {
  return {
    id: attachment.id,
    taskId: attachment.taskId,
    commentId: attachment.commentId,
    fileName: attachment.fileName,
    mime: attachment.mime,
    sizeBytes: attachment.sizeBytes,
    isImage: attachment.isImage,
    createdAt: attachment.createdAt,
  };
}

function attachmentsForTasks(
  store: TasksStore,
  taskIds: readonly string[],
): StoredAttachment[] {
  return taskIds.flatMap((taskId) => [
    ...store.listAttachmentsForTask(taskId),
    ...store
      .listComments(taskId)
      .flatMap((comment) => store.listAttachmentsForComment(comment.id)),
  ]);
}

interface AgentThreadInfo {
  title: string | null;
  providerId: string;
}

async function resolveAgentThreadInfo(
  api: PluginApi,
  comments: readonly StoredComment[],
): Promise<Map<string, AgentThreadInfo>> {
  const threadIds = new Set<string>();

  for (const comment of comments) {
    if (comment.kind === "agent" && comment.threadId !== null) {
      threadIds.add(comment.threadId);
    }
  }

  const infos = new Map<string, AgentThreadInfo>();
  await Promise.all(
    [...threadIds].map(async (threadId) => {
      try {
        const thread = await api.sdk.threads.get({ threadId });
        const isSideChat = isSideChatShapedThread(thread);

        const title = isSideChat
          ? undefined
          : [thread.title, thread.titleFallback].find(
              (candidate) => candidate !== null && candidate.trim() !== "",
            );

        infos.set(threadId, {
          title: title ?? null,
          providerId: thread.providerId,
        });
      } catch {}
    }),
  );

  return infos;
}

async function resolveProviderBadges(
  api: PluginApi,
  threadInfo: ReadonlyMap<string, AgentThreadInfo>,
): Promise<Map<string, CommentProvider>> {
  const providerIds = new Set(
    [...threadInfo.values()].map((info) => info.providerId),
  );

  const badges = new Map<string, CommentProvider>();

  if (providerIds.size === 0) return badges;
  let providers: Awaited<ReturnType<typeof api.sdk.providers.list>>;

  try {
    providers = await api.sdk.providers.list();
  } catch {
    return badges;
  }

  for (const provider of providers) {
    if (providerIds.has(provider.id)) {
      badges.set(provider.id, {
        id: provider.id,
        name: provider.displayName,
        logoUrl: provider.logoUrl,
        icon: provider.icon ?? null,
        strings: { iconTint: provider.strings?.iconTint ?? null },
      });
    }
  }

  return badges;
}

interface CreateCommentInput {
  taskId: string;
  kind: StoredComment["kind"];
  authorName: string;
  presetName: string | null;
  threadId: string | null;
  body: string;
  notify: boolean;
  awaitDelivery: boolean;
}

export async function createComment(
  api: PluginApi,
  store: TasksApiStore,
  input: CreateCommentInput,
  actor: WorkActor,
): Promise<StoredComment> {
  const comment = store.transaction(() =>
    store.tasks.createComment({
      taskId: input.taskId,
      kind: input.kind,
      authorName: input.kind === "user" ? actor.displayName : input.authorName,
      authorUserId: input.kind === "user" ? actor.userId : null,
      presetName: input.presetName,
      threadId: input.threadId,
      body: input.body,
    }),
  );

  publishCommentsChanged(api, input.taskId);

  if (!input.notify || actor.role !== "owner") return comment;

  const deliver = async (): Promise<StoredComment> => {
    const notifiedCount = await deliverCommentToLatestAgent(api, store.tasks, {
      taskId: comment.taskId,
      commentId: comment.id,
      body: comment.body,
      authorName: comment.authorName,
    });

    const updated = store.transaction(() =>
      store.tasks.updateComment(comment.id, { notifiedCount }),
    );

    publishCommentsChanged(api, input.taskId);

    return updated;
  };

  if (input.awaitDelivery) return deliver();
  void deliver().catch((error) => {
    api.log.warn(
      `failed to update comment notification ${comment.id}: ${errorMessage(error)}`,
    );
  });

  return comment;
}

interface TaskPullRequestsResult {
  pullRequests: TaskPullRequest[];
  stored: WorkPullRequest[];
  unavailableThreadIds: string[];
}

const PULL_REQUEST_LOOKUP_CONCURRENCY = 4;

async function listTaskPullRequests(
  api: PluginApi,
  store: TasksApiStore,
  taskId: string,
): Promise<TaskPullRequestsResult> {
  const taskThreads = store.tasks.listTaskThreads(taskId);

  const unavailable = new Set<string>();
  const threadIdsByEnvironment = new Map<string, string[]>();
  await mapWithConcurrency(
    taskThreads,
    PULL_REQUEST_LOOKUP_CONCURRENCY,
    async (taskThread) => {
      if (taskThread.ownerUserId !== "local-owner") {
        unavailable.add(taskThread.threadId);

        return;
      }

      try {
        const thread = await api.sdk.threads.get({
          threadId: taskThread.threadId,
        });

        if (!thread.environmentId) return;
        const group = threadIdsByEnvironment.get(thread.environmentId) ?? [];
        group.push(taskThread.threadId);
        threadIdsByEnvironment.set(thread.environmentId, group);
      } catch {
        unavailable.add(taskThread.threadId);
      }
    },
  );

  const byUrl = new Map<string, TaskPullRequest>();
  await mapWithConcurrency(
    [...threadIdsByEnvironment.entries()],
    PULL_REQUEST_LOOKUP_CONCURRENCY,
    async ([environmentId, threadIds]) => {
      let result: Awaited<
        ReturnType<PluginApi["sdk"]["environments"]["pullRequest"]>
      >;

      try {
        result = await api.sdk.environments.pullRequest({ environmentId });
      } catch {
        for (const threadId of threadIds) unavailable.add(threadId);

        return;
      }

      if (result.outcome === "unavailable") {
        for (const threadId of threadIds) unavailable.add(threadId);

        return;
      }

      if (result.outcome === "absent") return;
      const { pullRequest } = result;

      for (const threadId of threadIds) {
        persistChatPullRequest(store, {
          taskId,
          threadId,
          url: pullRequest.url,
          at: new Date().toISOString(),
        });
      }

      const existing = byUrl.get(pullRequest.url);

      if (!existing) {
        byUrl.set(pullRequest.url, {
          url: pullRequest.url,
          number: pullRequest.number,
          title: pullRequest.title,
          state: pullRequest.state,
          updatedAt: pullRequest.updatedAt,
          threadIds: [...threadIds],
        });

        return;
      }

      const threadIdUnion = [...existing.threadIds, ...threadIds];

      if (pullRequest.updatedAt.localeCompare(existing.updatedAt) > 0) {
        byUrl.set(pullRequest.url, {
          url: pullRequest.url,
          number: pullRequest.number,
          title: pullRequest.title,
          state: pullRequest.state,
          updatedAt: pullRequest.updatedAt,
          threadIds: threadIdUnion,
        });
      } else {
        existing.threadIds = threadIdUnion;
      }
    },
  );

  const threadOrder = new Map(
    taskThreads.map((taskThread, index) => [taskThread.threadId, index]),
  );

  const orderByThread = (threadId: string) =>
    threadOrder.get(threadId) ?? Number.MAX_SAFE_INTEGER;

  const pullRequests = [...byUrl.values()].map((pullRequest) => ({
    ...pullRequest,
    threadIds: [...pullRequest.threadIds]
      .filter(store.tasks.canShare)
      .sort((left, right) => orderByThread(left) - orderByThread(right)),
  }));

  return {
    pullRequests: pullRequests
      .filter((pr) => pr.threadIds.length > 0)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
    stored: store.work
      .listPullRequestsForTasks([taskId])
      .map(({ pr }) => workPullRequestView(store, pr)),
    unavailableThreadIds: [...unavailable]
      .filter(store.tasks.canShare)
      .sort((left, right) => orderByThread(left) - orderByThread(right)),
  };
}

export function registerHandlers(api: PluginApi, store: TasksApiStore) {
  return {
    createFolder(input) {
      const folder = store.tasks.createFolder(input);
      publishProjectsChanged(api, null);

      return { folder };
    },
    renameFolder(input) {
      const folder = store.tasks.updateFolder(input.folderId, {
        name: input.name,
      });

      publishProjectsChanged(api, null);

      return { folder };
    },
    moveFolder(input) {
      const folder = store.tasks.updateFolder(input.folderId, {
        parentFolderId: input.parentFolderId,
      });

      publishProjectsChanged(api, null);

      return { folder };
    },
    deleteFolder(input) {
      const result = store.tasks.deleteFolder(input.folderId);

      if (result.deleted) publishProjectsChanged(api, null);

      return result;
    },
    listFolders() {
      return { folders: store.tasks.listFolders() };
    },
    createProject(input) {
      const project = store.tasks.createProject(input);
      publishProjectsChanged(api, project.id);

      return { project };
    },
    updateProject(input) {
      const { projectId, ...changes } = input;
      const project = store.tasks.updateProject(projectId, changes);
      publishProjectsChanged(api, project.id);

      return { project };
    },
    renameProjectPrefix(input) {
      try {
        if (store.projectPrefixExists(input.prefix, input.projectId)) {
          fail(
            "project_prefix_conflict",
            `Project prefix is already in use: ${input.prefix}`,
          );
        }

        const project = store.tasks.updateProject(input.projectId, {
          prefix: input.prefix,
        });

        publishProjectsChanged(api, project.id);

        return { ok: true, project };
      } catch (error) {
        if (error instanceof TasksDomainFailure) return taskFailure(error);
        throw error;
      }
    },
    async deleteProject(input) {
      try {
        if (!input.force && store.projectTaskCount(input.projectId) > 0) {
          fail(
            "project_not_empty",
            "A project must be empty before it can be deleted; pass force: true to delete its tasks",
          );
        }

        const taskIds = store.tasks
          .listTasks({ projectId: input.projectId })
          .map((task) => task.id);

        const attachments = attachmentsForTasks(store.tasks, taskIds);
        const deleted = store.tasks.deleteProject(input.projectId);

        if (deleted) {
          await removeAttachmentBlobs(api, store.tasks, attachments);
          publishProjectsChanged(api, input.projectId);
        }

        return { ok: true, deleted };
      } catch (error) {
        if (error instanceof TasksDomainFailure) return taskFailure(error);
        throw error;
      }
    },
    listProjects(input) {
      return { projects: store.tasks.listProjects(input.folderId) };
    },
    createTask(input, actor) {
      try {
        validateTaskParent(store, input.projectId, input.parentTaskId);
        validateTaskLabels(store, input.projectId, input.labelIds);
        validateTaskMilestone(store, input.projectId, input.milestoneId);

        const ownerUserId =
          input.ownerUserId === undefined
            ? actor.userId
            : requireTeamMember(api, input.ownerUserId);

        const task = store.transaction(() => {
          const created = store.tasks.createTask({
            projectId: input.projectId,
            title: input.title,
            description: input.description,
            status: input.status,
            priority: input.priority,
            dueDate: input.dueDate,
            parentTaskId: input.parentTaskId,
            milestoneId: input.milestoneId,
            ownerUserId,
            creatorUserId: actor.userId,
          });

          replaceTaskLabels(store, created.id, input.labelIds);

          return apiTask(store, created);
        });

        publishTasksChanged(api, task.id, task.projectId);

        return { ok: true, task };
      } catch (error) {
        if (error instanceof TasksDomainFailure) return taskFailure(error);
        throw error;
      }
    },
    getTask(input) {
      const task = store.tasks.getTask(input.taskId);

      return { task: task ? apiTask(store, task) : null };
    },
    getTaskByKey(input) {
      const task = store.tasks.getTaskByKey(input.taskKey);

      return { task: task ? apiTask(store, task) : null };
    },
    updateTask(input, actor) {
      try {
        const current = store.tasks.getTask(input.taskId);

        if (!current) throw new Error(`Task not found: ${input.taskId}`);

        const parentTaskId =
          input.parentTaskId === undefined
            ? current.parentTaskId
            : input.parentTaskId;

        validateTaskParent(store, current.projectId, parentTaskId, current.id);

        if (input.labelIds) {
          validateTaskLabels(store, current.projectId, input.labelIds);
        }

        if (input.milestoneId !== undefined) {
          validateTaskMilestone(store, current.projectId, input.milestoneId);
        }

        const ownerUserId =
          input.ownerUserId === undefined
            ? undefined
            : requireTeamMember(api, input.ownerUserId);

        const result = store.transaction(() => {
          const beforeLabelIds = store.tasks
            .listTaskLabels(current.id)
            .map((link) => link.labelId);

          const updated = store.tasks.updateTask(current.id, {
            title: input.title,
            description: input.description,
            status: input.status,
            priority: input.priority,
            dueDate: input.dueDate,
            parentTaskId: input.parentTaskId,
            milestoneId: input.milestoneId,
            ownerUserId,
            statusSource:
              input.status !== undefined && actor.via === "app"
                ? "manual"
                : undefined,
          });

          if (input.labelIds) {
            replaceTaskLabels(store, current.id, input.labelIds);
          }

          const bodies: string[] = [];

          if (updated.status !== current.status) {
            bodies.push(
              `Status changed to ${displayName(updated.status)} by ${actor.displayName}`,
            );
          }

          if (updated.priority !== current.priority) {
            bodies.push(
              `Priority changed to ${displayName(updated.priority)} by ${actor.displayName}`,
            );
          }

          if (updated.dueDate !== current.dueDate) {
            bodies.push(
              updated.dueDate === null
                ? `Due date removed by ${actor.displayName}`
                : `Due date changed to ${updated.dueDate} by ${actor.displayName}`,
            );
          }

          if (input.labelIds && labelsChanged(beforeLabelIds, input.labelIds)) {
            bodies.push(labelChangeBody(store, current.id, actor.displayName));
          }

          if (updated.milestone?.id !== current.milestone?.id) {
            bodies.push(
              updated.milestone === null
                ? `Milestone removed by ${actor.displayName}`
                : `Milestone changed to ${updated.milestone.name} by ${actor.displayName}`,
            );
          }

          if (updated.ownerUserId !== current.ownerUserId) {
            const ownerName = api.experimental_team
              ?.listMembers()
              .find(
                (member) => member.userId === updated.ownerUserId,
              )?.displayName;

            bodies.push(
              updated.ownerUserId === null
                ? `Owner removed by ${actor.displayName}`
                : `Owner changed to ${ownerName ?? (updated.ownerUserId === "local-owner" ? "Owner" : updated.ownerUserId)} by ${actor.displayName}`,
            );
          }

          if (updated.title !== current.title)
            bodies.push(`Title changed by ${actor.displayName}`);

          if (updated.description !== current.description)
            bodies.push(`Description edited by ${actor.displayName}`);

          if (updated.parentTaskId !== current.parentTaskId)
            bodies.push(`Parent item changed by ${actor.displayName}`);

          writeSystemComments(store, current.id, actor, bodies);

          return {
            task: apiTask(store, updated),
            systemCommentsWritten: bodies.length,
          };
        });

        publishTasksChanged(api, result.task.id, result.task.projectId);

        if (result.systemCommentsWritten > 0) {
          publishCommentsChanged(api, result.task.id);
        }

        return { ok: true, task: result.task };
      } catch (error) {
        if (error instanceof TasksDomainFailure) return taskFailure(error);
        throw error;
      }
    },
    async deleteTask(input, actor) {
      const task = store.tasks.getTask(input.taskId);

      if (task) requireDeleteTask(actor, task);
      const subtasks = task ? store.tasks.listSubtasks(task.id) : [];
      const attachments = attachmentsForTasks(store.tasks, [input.taskId]);
      const deleted = store.tasks.deleteTask(input.taskId);

      if (deleted && task) {
        await removeAttachmentBlobs(api, store.tasks, attachments);
        publishTasksChanged(api, task.id, task.projectId);

        for (const subtask of subtasks) {
          publishTasksChanged(api, subtask.id, subtask.projectId);
        }
      }

      return { deleted };
    },
    listTasks(input) {
      const page = store.tasks.listTasksPage({
        projectId: input.projectId,
        statuses: input.statuses,
        priorities: input.priorities,
        labelIds: input.labelIds,
        activeOnly: input.activeOnly,
        parentTaskId: input.parentTaskId,
        search: input.search,
        sort: input.sort,
        limit: input.limit,
        cursor: input.cursor,
      });

      return {
        tasks: apiTasks(store, page.tasks),
        nextCursor: page.nextCursor,
      };
    },
    boardMove(input, actor) {
      const current = store.tasks.getTask(input.taskId);

      if (!current) throw new Error(`Task not found: ${input.taskId}`);

      const result = store.transaction(() => {
        const moved = store.tasks.updatePosition(current.id, {
          status: input.status,
          beforeTaskId: input.beforeTaskId,
          afterTaskId: input.afterTaskId,
          statusSource: actor.via === "app" ? "manual" : undefined,
        });

        const activity =
          moved.status !== current.status
            ? `Status changed to ${displayName(moved.status)} by ${actor.displayName}`
            : moved.position !== current.position
              ? `Moved within ${displayName(moved.status)} by ${actor.displayName}`
              : null;

        if (activity) writeSystemComments(store, current.id, actor, [activity]);

        return { task: apiTask(store, moved), activity };
      });

      publishTasksChanged(api, result.task.id, result.task.projectId);

      if (result.activity) publishCommentsChanged(api, result.task.id);

      return { ok: true, task: result.task };
    },
    moveTaskToProject(input, actor) {
      const current = store.tasks.getTask(input.taskId);

      if (!current) throw new Error(`Task not found: ${input.taskId}`);

      const result = store.transaction(() => {
        const outcome = store.tasks.moveTaskToProject(
          current.id,
          input.projectId,
        );

        for (const { previousKey, task } of outcome.moved) {
          writeSystemComments(store, task.id, actor, [
            `Moved from ${previousKey} to ${task.key} by ${actor.displayName}`,
          ]);
        }

        return { task: apiTask(store, outcome.task), moved: outcome.moved };
      });

      if (result.moved.length > 0) {
        publishTasksChanged(api, current.id, current.projectId);
        publishTasksChanged(api, result.task.id, result.task.projectId);
        publishProjectsChanged(api, result.task.projectId);

        for (const { task } of result.moved) {
          publishCommentsChanged(api, task.id);
        }
      }

      return { ok: true, task: result.task };
    },
    createLabel(input) {
      const label = store.tasks.createLabel(input);
      publishProjectsChanged(api, label.projectId);

      return { label };
    },
    updateLabel(input) {
      const label = store.tasks.updateLabel(input.labelId, {
        name: input.name,
        color: input.color,
      });

      publishProjectsChanged(api, label.projectId);

      return { label };
    },
    deleteLabel(input) {
      const label = store.tasks.getLabel(input.labelId);
      const deleted = store.tasks.deleteLabel(input.labelId);

      if (deleted && label) publishProjectsChanged(api, label.projectId);

      return { deleted };
    },
    listLabels(input) {
      return { labels: store.tasks.listLabels(input.projectId) };
    },
    createMilestone(input) {
      const milestone = store.tasks.createMilestone(input);
      publishProjectsChanged(api, milestone.projectId);

      return { milestone };
    },
    updateMilestone(input) {
      const { milestoneId, ...changes } = input;
      const before = store.tasks.getMilestone(milestoneId);
      const milestone = store.tasks.updateMilestone(milestoneId, changes);

      if (before && before.name !== milestone.name) {
        publishMilestoneTasksChanged(api, store, milestone);
      }

      publishProjectsChanged(api, milestone.projectId);

      return { milestone };
    },
    reorderMilestone(input) {
      const { milestoneId, ...neighbors } = input;
      const milestone = store.tasks.reorderMilestone(milestoneId, neighbors);
      publishProjectsChanged(api, milestone.projectId);

      return { milestone };
    },
    deleteMilestone(input) {
      const milestone = store.tasks.getMilestone(input.milestoneId);

      if (!milestone) return { deleted: false };
      const taskIds = store.tasks.listTaskIdsForMilestone(milestone.id);
      const deleted = store.tasks.deleteMilestone(milestone.id);

      if (deleted) {
        for (const taskId of taskIds) {
          publishTasksChanged(api, taskId, milestone.projectId);
        }

        publishProjectsChanged(api, milestone.projectId);
      }

      return { deleted };
    },
    listMilestones(input) {
      return { milestones: store.tasks.listMilestones(input.projectId) };
    },
    async createComment(input, actor) {
      const comment = await createComment(
        api,
        store,
        {
          taskId: input.taskId,
          kind: "user",
          authorName: "You",
          presetName: null,
          threadId: null,
          body: input.body,
          notify: input.notify,
          awaitDelivery: false,
        },
        actor,
      );

      return { comment };
    },
    async listComments(input) {
      const comments = store.tasks.listComments(input.taskId);
      const threadInfo = await resolveAgentThreadInfo(api, comments);
      const providerBadges = await resolveProviderBadges(api, threadInfo);

      return {
        comments: comments
          .filter(
            (c) => c.threadId === null || store.tasks.canShare(c.threadId),
          )
          .map((comment) => {
            const info =
              comment.kind === "agent" && comment.threadId !== null
                ? threadInfo.get(comment.threadId)
                : undefined;

            return {
              ...comment,
              threadTitle: info?.title ?? null,
              provider:
                info === undefined
                  ? null
                  : (providerBadges.get(info.providerId) ?? {
                      id: info.providerId,
                      name: info.providerId,
                      logoUrl: null,
                      icon: null,
                      strings: { iconTint: null },
                    }),
            };
          }),
      };
    },
    listAttachments(input) {
      const attachments =
        "taskId" in input
          ? store.tasks.listAttachmentsForTask(input.taskId)
          : "commentId" in input
            ? store.tasks.listAttachmentsForComment(input.commentId)
            : store.tasks.listAttachmentsForTaskComments(
                input.commentsOfTaskId,
              );

      return {
        attachments: attachments.map(attachmentMetadata),
      };
    },
    async deleteAttachment(input, actor) {
      try {
        const attachment = await deleteAttachmentById(
          api,
          store.tasks,
          input.attachmentId,
          {
            removeDescriptionReferences: input.removeDescriptionReferences,
            actor,
          },
        );

        return attachment
          ? {
              ok: true,
              deleted: true,
              attachment: attachmentMetadata(attachment),
            }
          : { ok: true, deleted: false, attachment: null };
      } catch (error) {
        if (error instanceof AttachmentReferencedError) {
          return {
            ok: false,
            error: {
              code: "attachment_referenced",
              message: error.message,
            },
          };
        }

        throw error;
      }
    },
    listTaskThreads(input) {
      return { taskThreads: store.tasks.listTaskThreads(input.taskId) };
    },
    async listTaskPullRequests(input) {
      return listTaskPullRequests(api, store, input.taskId);
    },
    createPreset(input) {
      const preset = store.tasks.createPreset({ ...input, builtin: false });
      publishProjectsChanged(api, null);

      return { preset };
    },
    updatePreset(input) {
      const { presetId, ...changes } = input;

      const preset = store.tasks.updatePreset(
        presetId,
        changes.environmentKind === "project-default"
          ? { ...changes, baseBranch: null, machineId: null }
          : changes,
      );

      publishProjectsChanged(api, null);

      return { preset };
    },
    deletePreset(input) {
      const deleted = store.tasks.deletePreset(input.presetId);

      if (deleted) publishProjectsChanged(api, null);

      return { deleted };
    },
    listPresets() {
      return { presets: store.tasks.listPresets() };
    },
    async listMachines() {
      const machines = await api.sdk.hosts.list();

      return {
        machines: machines.map((machine) => ({
          id: machine.id,
          name: machine.name,
        })),
      };
    },
    async searchThreads(input) {
      const query = input.query.trim();
      const limit = Math.min(input.limit ?? MAX_THREAD_SEARCH_RESULTS, 10);

      const candidates =
        query.length >= 2
          ? await api.sdk.threads.search({
              query,
              limitPerGroup: String(MAX_THREAD_SEARCH_RESULTS),
            })
          : null;

      const threads = candidates
        ? [...candidates.active.results, ...candidates.archived.results].map(
            (result) => result.thread,
          )
        : (
            await api.sdk.threads.list({
              limit: MAX_THREAD_SEARCH_RESULTS,
            })
          ).filter((thread) => {
            if (query.length === 0) return true;
            const title = thread.title ?? thread.titleFallback ?? "";

            return title
              .toLocaleLowerCase()
              .includes(query.toLocaleLowerCase());
          });

      return {
        threads: threads
          .filter((thread) => store.tasks.canShare(thread.id))
          .sort((left, right) => right.updatedAt - left.updatedAt)
          .slice(0, limit)
          .map((thread) => ({
            id: thread.id,
            title: thread.title ?? thread.titleFallback ?? "Untitled thread",
            status: thread.status,
          })),
      };
    },
    async listAppProjects() {
      const projects = await api.sdk.projects.list({ includePersonal: true });

      return {
        appProjects: projects.map((project) => ({
          id: project.id,
          name: project.name,
        })),
      };
    },
    sidebarOpenTaskCount() {
      return { openTaskCount: store.openTaskCount() };
    },
    sidebarSummary() {
      return { projects: store.sidebarSummary() };
    },
  } satisfies GuardedHandlers<LegacyTasksRpcContract>;
}

export function registerTasksApi(
  api: PluginApi,
  store: TasksApiStore,
  work: WorkServer = createWorkServer(api, store),
): void {
  registerGuardedRpc(api, tasksRpcContract, TASKS_RPC_ACCESS, {
    ...registerHandlers(api, store),
    ...work.handlers,
  });
}
