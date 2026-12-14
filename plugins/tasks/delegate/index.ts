import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  registerGuardedRpc,
  requireUnlinkChat,
  type WorkActor,
} from "../access";
import { DELEGATION_RPC_ACCESS } from "../access/rules";
import { publishTasksSignal } from "../access/audience";
import type {
  Attachment,
  Comment,
  Preset,
  Project,
  Task,
  TasksStore,
  TaskThreadLiveStatus,
} from "../db";
import {
  publishCommentsChanged,
  publishTasksChanged,
  type TasksApiStore,
} from "../api";
import {
  presetPermissionModeSchema,
  presetReasoningLevelSchema,
  presetServiceTierSchema,
  type ThreadsChangedEvent,
} from "../shared/contract";
import { errorMessage } from "../shared/errors";
import { truncateToWidth } from "../shared/text-measure";
import { delegationRpcContract } from "./contract";

const MAX_DELEGATED_THREAD_TITLE_WIDTH = 120;

const SYSTEM_AUTHOR_NAME = "Tasks";

const MANUAL_PRESET_NAME = "Attached";

const presetExecutionSchema = z
  .object({
    providerId: z.string().trim().min(1),
    model: z.string().trim().min(1),
    reasoningLevel: presetReasoningLevelSchema,
    serviceTier: presetServiceTierSchema.nullable(),
    permissionMode: presetPermissionModeSchema,
  })
  .strict();

type DelegationErrorCode = "project_not_linked" | "spawn_target_invalid";

class DelegationError extends Error {
  constructor(
    readonly code: DelegationErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "DelegationError";
  }
}

interface SeedPromptInput {
  task: Task;
  project: Project;
  subtasks: readonly Task[];
  attachments: readonly Pick<Attachment, "id" | "fileName">[];
  recentComments: readonly Comment[];
  presetInstructions: string;
  extraInstructions?: string;
}

function markdownSection(title: string, body: string): string {
  return `## ${title}\n\n${body}`;
}

function formatSubtasks(subtasks: readonly Task[]): string {
  if (subtasks.length === 0) return "None.";

  return subtasks
    .map((subtask) => `- ${subtask.key} · ${subtask.title} (${subtask.status})`)
    .join("\n");
}

function formatAttachments(
  attachments: readonly Pick<Attachment, "id" | "fileName">[],
): string {
  if (attachments.length === 0) return "None.";

  return attachments
    .map(
      (attachment) =>
        `- ${attachment.fileName} · ${attachment.id}\n` +
        `  Fetch with: omnyo tasks attachment get ${attachment.id} --out <path>`,
    )
    .join("\n");
}

function formatComments(comments: readonly Comment[]): string {
  if (comments.length === 0) return "None.";

  return comments
    .map(
      (comment) =>
        `### ${comment.authorName} · ${comment.kind} · ${comment.createdAt}\n\n${comment.body}`,
    )
    .join("\n\n");
}

export function buildSeedPrompt(input: SeedPromptInput): string {
  const sections = [
    `# ${input.task.key} · ${input.task.title}`,
    markdownSection(
      "Description",
      input.task.description.trim() || "No description provided.",
    ),
    markdownSection(
      "Project context",
      `- Name: ${input.project.name}\n- Linked Omnyo project: ${input.project.linkedAppProjectId ?? "Not linked"}`,
    ),
    markdownSection("Sub-tasks", formatSubtasks(input.subtasks)),
    markdownSection("Attachments", formatAttachments(input.attachments)),
    markdownSection("Recent comments", formatComments(input.recentComments)),
    markdownSection(
      "Report-back contract",
      `You are working on task ${input.task.key}. Use the omnyo tasks CLI: comment substantive updates (omnyo tasks comment ${input.task.key} --body ...), attach result artifacts, set status when done (omnyo tasks update ${input.task.key} --status in_review) or explain blockage in a comment. Your thread is already attached to the task.`,
    ),
  ];

  if (input.presetInstructions.trim()) {
    sections.push(
      markdownSection("Preset instructions", input.presetInstructions.trim()),
    );
  }

  if (input.extraInstructions?.trim()) {
    sections.push(
      markdownSection(
        "Additional instructions",
        input.extraInstructions.trim(),
      ),
    );
  }

  return `${sections.join("\n\n")}\n`;
}

function delegatedThreadTitle(task: Task): string {
  return truncateToWidth(
    `${task.key} · ${task.title}`,
    MAX_DELEGATED_THREAD_TITLE_WIDTH,
  );
}

function requireTask(store: TasksStore, taskId: string): Task {
  const task = store.getTask(taskId);

  if (!task) throw new Error(`Task not found: ${taskId}`);

  return task;
}

function requireProject(store: TasksStore, projectId: string): Project {
  const project = store.getProject(projectId);

  if (!project) throw new Error(`Project not found: ${projectId}`);

  return project;
}

function requirePreset(store: TasksStore, presetId: string): Preset {
  const preset = store.getPreset(presetId);

  if (!preset) throw new Error(`Preset not found: ${presetId}`);

  return preset;
}

function requireLinkedOmnyoProject(project: Project): string {
  if (project.linkedAppProjectId) return project.linkedAppProjectId;
  throw new DelegationError(
    "project_not_linked",
    `Task project "${project.name}" is not linked to an Omnyo project`,
  );
}

function collectAttachments(
  store: TasksStore,
  taskId: string,
  comments: readonly Comment[],
): Attachment[] {
  const attachments = new Map<string, Attachment>();

  for (const attachment of store.listAttachmentsForTask(taskId)) {
    attachments.set(attachment.id, attachment);
  }

  for (const comment of comments) {
    for (const attachment of store.listAttachmentsForComment(comment.id)) {
      attachments.set(attachment.id, attachment);
    }
  }

  return [...attachments.values()];
}

type SpawnEnvironment = Parameters<
  PluginApi["sdk"]["threads"]["spawn"]
>[0]["environment"];

async function presetSpawnEnvironment(
  api: PluginApi,
  preset: Preset,
): Promise<SpawnEnvironment> {
  if (preset.environmentKind === "project-default") {
    return { type: "project-default" };
  }

  const hostId =
    preset.machineId ?? (await api.sdk.system.config()).primaryHostId;

  if (hostId === null) {
    throw new DelegationError(
      "spawn_target_invalid",
      "Could not create a worktree because Omnyo has no default machine",
    );
  }

  return {
    type: "host",
    hostId,
    workspace: {
      type: "managed-worktree",
      baseBranch:
        preset.baseBranch === null
          ? { kind: "default" }
          : { kind: "named", name: preset.baseBranch },
    },
  };
}

function isOmnyoHttpError(
  error: unknown,
): error is Error & { code: string | null; status: number } {
  return (
    error instanceof Error &&
    "code" in error &&
    (typeof error.code === "string" || error.code === null) &&
    "status" in error &&
    typeof error.status === "number"
  );
}

const SPAWN_TARGET_ERROR_CODES = new Set([
  "host_not_found",
  "host_unavailable",
  "invalid_request",
  "project_unavailable",
  "unsupported_host",
  "workspace_unavailable",
]);

function mapSpawnTargetError(error: unknown, preset: Preset): never {
  if (
    preset.environmentKind === "new-worktree" &&
    isOmnyoHttpError(error) &&
    error.code !== null &&
    SPAWN_TARGET_ERROR_CODES.has(error.code)
  ) {
    const machine = preset.machineId ?? "the default machine";
    const branch = preset.baseBranch ?? "the default branch";
    const detail = error.message.replace(/^HTTP \d+:\s*/u, "");
    throw new DelegationError(
      "spawn_target_invalid",
      `Could not create a worktree on ${machine} from ${branch}: ${detail}`,
    );
  }

  throw error;
}

export function createSystemComment(
  store: TasksStore,
  input: {
    taskId: string;
    presetName: string;
    threadId: string;
    body: string;
  },
): void {
  store.createComment({
    taskId: input.taskId,
    kind: "system",
    authorName: SYSTEM_AUTHOR_NAME,
    presetName: input.presetName,
    threadId: input.threadId,
    body: input.body,
  });
}

export function publishThreadsChanged(api: PluginApi, taskId: string): void {
  const payload: ThreadsChangedEvent = { taskId };
  publishTasksSignal(api, "threads:changed", { ...payload });
}

type SdkThread = Awaited<ReturnType<PluginApi["sdk"]["threads"]["get"]>>;

function taskThreadLiveStatus(thread: SdkThread): TaskThreadLiveStatus {
  if (thread.deletedAt != null) return "completed";

  switch (thread.status) {
    case "pending":
    case "starting":
      return "starting";
    case "active":
    case "stopping":
      return "working";
    case "idle":
      return "idle";
    case "error":
      return "failed";
  }
}

export function handlers(api: PluginApi, store: TasksApiStore) {
  return {
    async delegate(
      input: z.output<typeof delegationRpcContract.delegate.input>,
      _actor: WorkActor,
    ) {
      const task = requireTask(store.tasks, input.taskId);
      const project = requireProject(store.tasks, task.projectId);
      const linkedAppProjectId = requireLinkedOmnyoProject(project);
      const preset = requirePreset(store.tasks, input.presetId);
      const comments = store.tasks.listComments(task.id);
      const recentComments = comments.slice(-5);
      const title = delegatedThreadTitle(task);

      const execution = presetExecutionSchema.parse({
        providerId: preset.providerId,
        model: preset.modelId,
        reasoningLevel: preset.reasoningLevel,
        serviceTier: preset.serviceTier,
        permissionMode: preset.permissionMode,
      });

      const prompt = buildSeedPrompt({
        task,
        project,
        subtasks: store.tasks.listSubtasks(task.id),
        attachments: collectAttachments(store.tasks, task.id, comments),
        recentComments,
        presetInstructions: preset.instructions,
        extraInstructions: input.extraInstructions,
      });

      const environment = await presetSpawnEnvironment(api, preset);

      store.tasks.requireOrdinary(task.id);

      const thread = await api.sdk.threads
        .spawn({
          projectId: linkedAppProjectId,
          environment,
          providerId: execution.providerId,
          model: execution.model,
          reasoningLevel: execution.reasoningLevel,
          ...(execution.serviceTier === null
            ? {}
            : { serviceTier: execution.serviceTier }),
          permissionMode: execution.permissionMode,
          title,
          prompt,
        })
        .catch((error: unknown) => mapSpawnTargetError(error, preset));

      const taskThread = store.transaction(() => {
        const attached = store.tasks.upsertTaskThread({
          taskId: task.id,
          threadId: thread.id,
          presetName: preset.name,
          ownerUserId: "local-owner",
          providerId: preset.providerId,
          title,
          liveStatus: "starting",
        });

        if (task.status === "backlog" || task.status === "todo") {
          store.tasks.updateTask(task.id, { status: "in_progress" });
          createSystemComment(store.tasks, {
            taskId: task.id,
            presetName: preset.name,
            threadId: thread.id,
            body: `Status changed to In Progress · dispatched to ${preset.name}`,
          });
        }

        createSystemComment(store.tasks, {
          taskId: task.id,
          presetName: preset.name,
          threadId: thread.id,
          body: `Dispatched to ${preset.name}`,
        });

        return attached;
      });

      try {
        const currentThread = await api.sdk.threads.get({
          threadId: thread.id,
        });

        const currentLiveStatus = taskThreadLiveStatus(currentThread);

        if (currentLiveStatus !== taskThread.liveStatus) {
          store.tasks.updateTaskThreadStatus(taskThread.id, currentLiveStatus);
        }
      } catch (error) {
        api.log.warn(
          `Could not read delegated thread ${thread.id} after attach: ${errorMessage(
            error,
          )}`,
        );
      }

      publishThreadsChanged(api, task.id);
      publishTasksChanged(api, task.id, task.projectId);
      publishCommentsChanged(api, task.id);

      return { threadId: thread.id };
    },

    async taskThreadsAttach(
      input: z.output<typeof delegationRpcContract.taskThreadsAttach.input>,
      _actor: WorkActor,
    ) {
      const task = requireTask(store.tasks, input.taskId);
      store.tasks.requireOrdinary(task.id);

      if (!store.tasks.canShare(input.threadId))
        throw new Error("This chat is unavailable to Work.");
      const thread = await api.sdk.threads.get({ threadId: input.threadId });

      if (thread.id !== input.threadId || thread.deletedAt != null)
        throw new Error("This chat is unavailable to Work.");
      store.tasks.requireOrdinary(task.id);

      const title = truncateToWidth(
        thread.title ?? thread.titleFallback ?? delegatedThreadTitle(task),
        MAX_DELEGATED_THREAD_TITLE_WIDTH,
      );

      store.tasks.upsertTaskThread({
        taskId: task.id,
        threadId: thread.id,
        presetName: MANUAL_PRESET_NAME,
        ownerUserId: "local-owner",
        providerId: thread.providerId,
        title,
        liveStatus: taskThreadLiveStatus(thread),
      });

      publishThreadsChanged(api, task.id);
      publishTasksChanged(api, task.id, task.projectId);

      return { threadId: thread.id };
    },

    async taskThreadsDetach(
      input: z.output<typeof delegationRpcContract.taskThreadsDetach.input>,
      actor: WorkActor,
    ) {
      const task = requireTask(store.tasks, input.taskId);

      if (!store.tasks.canShare(input.threadId))
        throw new Error("This chat is unavailable to Work.");

      const taskThread = store.tasks.getTaskThreadByThreadId(
        task.id,
        input.threadId,
      );

      if (!taskThread) {
        throw new Error(
          `Thread ${input.threadId} is not attached to ${task.key}`,
        );
      }

      requireUnlinkChat(actor, taskThread);
      store.tasks.deleteTaskThread(taskThread.id);
      store.tasks.createComment({
        taskId: task.id,
        kind: "system",
        authorName: SYSTEM_AUTHOR_NAME,
        body: `${actor.displayName} unlinked a chat`,
      });
      publishCommentsChanged(api, task.id);

      publishThreadsChanged(api, task.id);
      publishTasksChanged(api, task.id, task.projectId);

      return { threadId: taskThread.threadId };
    },
  };
}

export function registerDelegation(api: PluginApi, store: TasksApiStore): void {
  registerGuardedRpc(
    api,
    delegationRpcContract,
    DELEGATION_RPC_ACCESS,
    handlers(api, store),
  );
}
