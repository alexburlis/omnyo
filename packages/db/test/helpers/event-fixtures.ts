import {
  LOCAL_WORKFLOW_TASK_TYPE,
  threadScope,
  turnScope,
  type PromptInput,
  type ThreadEventScope,
  type ThreadEventType,
} from "@omnyo/domain";
import { createConnection, type DbConnection } from "../../src/connection.js";
import { insertEvents, type InsertEventInput } from "../../src/data/events.js";
import { upsertHost } from "../../src/data/hosts.js";
import { createProject } from "../../src/data/projects.js";
import { createQueuedThreadMessage } from "../../src/data/queued-thread-messages.js";
import { createThread } from "../../src/data/threads.js";
import { noopNotifier } from "../../src/notifier.js";
import { createMigratedConnection } from "./migrated-connection.js";

export interface DbTestSetup {
  db: DbConnection;
  host: ReturnType<typeof upsertHost>;
  project: ReturnType<typeof createProject>["project"];
  thread: ReturnType<typeof createThread>;
}

export function createDbHostAndProject(options?: {
  hostName?: string;
  projectName?: string;
  projectPath?: string;
}): Omit<DbTestSetup, "thread"> {
  const db = createMigratedConnection();

  const host = upsertHost(db, noopNotifier, {
    name: options?.hostName ?? "test-host",
  });

  const { project } = createProject(db, noopNotifier, {
    name: options?.projectName ?? "test-project",
    source: {
      type: "local_path",
      hostId: host.id,
      path: options?.projectPath ?? "/tmp/test",
    },
  });

  return { db, host, project };
}

export function createDbTestFixture(options?: {
  hostName?: string;
  projectName?: string;
  projectPath?: string;
  providerId?: string;
  status?: Parameters<typeof createThread>[2]["status"];
}): DbTestSetup {
  const { db, host, project } = createDbHostAndProject(options);

  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: options?.providerId ?? "codex",
    ...(options?.status !== undefined ? { status: options.status } : {}),
  });

  return { db, host, project, thread };
}

export function textPrompt(text: string): PromptInput[] {
  return [{ type: "text", text, mentions: [] }];
}

export function makeEventInput(
  threadId: string,
  sequence: number,
  type: ThreadEventType,
  overrides: Omit<
    Partial<Omit<InsertEventInput, "threadId" | "sequence" | "type">>,
    "data"
  > & {
    scope?: ThreadEventScope;
    turnId?: string;
    data?: string | Record<string, unknown>;
  } = {},
): InsertEventInput {
  const { data, turnId, scope, ...rest } = overrides;

  return {
    ...rest,
    threadId,
    sequence,
    type,
    scope: scope ?? (turnId !== undefined ? turnScope(turnId) : threadScope()),
    itemId: rest.itemId ?? null,
    itemKind: rest.itemKind ?? null,
    parentToolCallId: rest.parentToolCallId ?? null,
    data:
      data === undefined
        ? "{}"
        : typeof data === "string"
          ? data
          : JSON.stringify(data),
  };
}

export function insertThreadEvents(
  db: DbConnection,
  eventsToInsert: readonly InsertEventInput[],
) {
  return insertEvents(db, noopNotifier, [...eventsToInsert]);
}

export function backgroundTaskDataJson(args: {
  itemId: string;
  taskStatus: string;
  itemStatus?: string;
  taskType?: string;
  skipTranscript?: boolean;
  description?: string;
}): string {
  return JSON.stringify({
    item: {
      id: args.itemId,
      type: "backgroundTask",
      taskType: args.taskType ?? LOCAL_WORKFLOW_TASK_TYPE,
      description: args.description ?? "fixture workflow",
      status:
        args.itemStatus ??
        (args.taskStatus === "completed" ? "completed" : "pending"),
      taskStatus: args.taskStatus,
      skipTranscript: args.skipTranscript ?? false,
    },
  });
}

export function queueTestMessage(
  db: DbConnection,
  threadId: string,
  overrides: Partial<Parameters<typeof createQueuedThreadMessage>[2]> = {},
) {
  return createQueuedThreadMessage(db, noopNotifier, {
    threadId,
    content: overrides.content ?? textPrompt("hello"),
    model: overrides.model ?? "gpt-5",
    reasoningLevel: overrides.reasoningLevel ?? "medium",
    permissionMode: overrides.permissionMode ?? "full",
    serviceTier: overrides.serviceTier ?? "default",
    waitingOn: overrides.waitingOn ?? { kind: "thread-busy" },
    sendAt: overrides.sendAt ?? null,
    payload: overrides.payload ?? { kind: "inline" },
    systemNotice: overrides.systemNotice ?? null,
    ...overrides,
  });
}

export function execSqlFile(
  db: ReturnType<typeof createConnection>,
  sqlText: string,
): void {
  for (const statement of sqlText
    .split("--> statement-breakpoint")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)) {
    db.$client.exec(statement);
  }
}
