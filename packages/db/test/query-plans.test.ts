import { describe, expect, it } from "vitest";
import {
  encodeClientTurnRequestIdNumber,
  threadScope,
  turnScope,
  type ClientTurnRequestId,
} from "@omnyo/domain";
import {
  type DbConnection,
  type SlowDbQueryLogFields,
  type SlowDbQueryLogger,
} from "../src/connection.js";
import {
  createEnvironment,
  findEnvironmentPathClaim,
  listEnvironments,
  listProviderLifecycleEnvironments,
  releaseFinishedEnvironmentPreparationOwners,
} from "../src/data/environments.js";
import {
  appendDaemonEventsInTransaction,
  findLastCompletedRootStoredTurn,
  getFirstParentedTimelineBoundarySequence,
  getLastStoredProviderThreadId,
  getLastStoredTurnRequestEvent,
  getLatestStoredThreadEventOfTypes,
  getStoredConversationOutlineProjectionState,
  getTimelineGroupingContextChangesInRange,
  hasStoredSpawnAgentToolCall,
  hasStoredTerminalClientTurnRequestEvent,
  listItemEventSpansByItems,
  listLatestThreadStateEventRowsByThreadIds,
  listOpenTurnInputAcceptedRowsByThreadIds,
  listStoredBufferedTextDeltaRowsByItems,
  listStoredClientTurnRequestIdsInRange,
  listStoredConversationOutlineEventRows,
  listStoredDelegatingItemRowsByItemIds,
  listStoredEventRows,
  listStoredEventRowsByParentToolCallIds,
  listStoredEventRowsInSequenceRange,
  listStoredItemLifecycleRowsByItems,
  listStoredTurnCompletedKeys,
  listStoredTurnInputAcceptedRowsByClientRequestIds,
  listStoredTurnRejectedRowsByClientRequestIds,
  listThreadEventSuffixBackgroundSettlementRows,
  listTodoSnapshotEventRowsForThread,
  pruneContextWindowUsageEventsInTransaction,
  pruneTokenUsageEventsInTransaction,
  type ScopedItemRef,
} from "../src/data/events.js";
import {
  listActiveBackgroundTaskCountsByThreadIds,
  listLatestBackgroundTaskStateRowsByItemIds,
  listLatestOpenBackgroundTaskStateRowsForThread,
  listOpenBackgroundTaskItemRowsForHost,
  listOpenBackgroundTaskItemRowsForThread,
} from "../src/data/background-work.js";
import { upsertHost } from "../src/data/hosts.js";
import { getDatabaseMaintenanceActivity } from "../src/data/maintenance.js";
import {
  createPendingInteraction,
  getPendingInteractionByProviderRequest,
} from "../src/data/pending-interactions.js";
import { createProject } from "../src/data/projects.js";
import { replaceStoredProviderModelCatalog } from "../src/data/provider-model-catalogs.js";
import {
  listDueScheduledQueuedThreadMessages,
  listQueuedThreadMessagesByWaitHolder,
} from "../src/data/queued-thread-messages.js";
import {
  deleteArchivedRetainedEventOutputs,
  deleteExpiredRetainedEventOutputs,
  hydrateRetainedEventOutputRows,
} from "../src/data/retained-event-outputs.js";
import { openSession } from "../src/data/sessions.js";
import {
  MAX_COMPLETED_EVENT_OUTPUT_MIGRATION_EVENT_DATA_BYTES,
  migrateNextCompletedEventItemOutput,
  migrateNextLegacyImageGenerationOutput,
  pruneClosedSessions,
} from "../src/data/sweeps.js";
import {
  countTerminalSessions,
  listTerminalSessions,
} from "../src/data/terminal-sessions.js";
import { advanceThreadPruning } from "../src/data/thread-pruning.js";
import {
  createThread,
  listArchivedThreadsPendingTeardown,
  listRunningThreads,
  listRuntimeHostThreadIds,
  listThreadsWithPendingInteractionState,
} from "../src/data/threads.js";
import { noopNotifier } from "../src/notifier.js";
import { COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS } from "../src/retained-event-output.js";
import {
  insertThreadEvents,
  makeEventInput,
} from "./helpers/event-fixtures.js";
import { createMigratedConnection } from "./helpers/migrated-connection.js";

type SqliteParameter = string | number | bigint | Buffer | null;

interface LoggedDebug {
  fields: SlowDbQueryLogFields;
  message: string;
}

interface QueryPlanRow {
  detail: string;
  id: number;
  notused: number;
  parent: number;
}

interface CapturedStatement {
  params: SqliteParameter[];
  sql: string;
}

class CapturingSlowQueryLogger implements SlowDbQueryLogger {
  readonly debugLogs: LoggedDebug[] = [];

  info: SlowDbQueryLogger["info"] = (fields, message) => {
    this.debugLogs.push({ fields, message });
  };

  clear(): void {
    this.debugLogs.length = 0;
  }
}

interface TestDb {
  db: DbConnection;
  host: { id: string };
  logger: CapturingSlowQueryLogger;
  project: { id: string };
  thread: { id: string };
}

function setup(): TestDb {
  const logger = new CapturingSlowQueryLogger();

  const db = createMigratedConnection({
    slowQueryLogger: logger,
    slowQueryThresholdMs: 0,
  });

  const host = upsertHost(db, noopNotifier, { name: "query-plan-host" });

  const { project } = createProject(db, noopNotifier, {
    name: "query-plan-project",
    source: { type: "local_path", hostId: host.id, path: "/tmp/query-plan" },
  });

  const thread = createThread(db, noopNotifier, {
    projectId: project.id,
    providerId: "codex",
  });

  logger.clear();

  return { db, host, logger, project, thread };
}

function withQueryPlanDb<T>(fn: (ctx: TestDb) => T): T {
  const ctx = setup();

  try {
    return fn(ctx);
  } finally {
    ctx.db.$client.close();
  }
}

function findOnlyDebugLog(
  logger: CapturingSlowQueryLogger,
  predicate: (fields: SlowDbQueryLogFields) => boolean,
): LoggedDebug {
  const matches = logger.debugLogs.filter((debugLog) =>
    predicate(debugLog.fields),
  );

  expect(matches.map((debugLog) => debugLog.fields.sql)).toHaveLength(1);
  const debugLog = matches[0];

  if (!debugLog) throw new Error("Expected one matching SQL debug log");

  return debugLog;
}

function captureStatements(
  db: DbConnection,
  run: () => void,
): CapturedStatement[] {
  const captured: CapturedStatement[] = [];
  const raw = db.$client;
  const originalPrepare = raw.prepare.bind(raw);
  Object.defineProperty(raw, "prepare", {
    configurable: true,
    writable: true,
    value: (source: string) => {
      const statement = originalPrepare(source);

      const wrap = <TArgs extends unknown[], TRet>(
        method: (...args: TArgs) => TRet,
      ) => {
        const bound = method.bind(statement);

        return (...params: TArgs) => {
          captured.push({ params: params as SqliteParameter[], sql: source });

          return bound(...params);
        };
      };

      statement.all = wrap(statement.all);
      statement.get = wrap(statement.get);
      statement.run = wrap(statement.run);

      return statement;
    },
  });

  try {
    run();
  } finally {
    Object.defineProperty(raw, "prepare", {
      configurable: true,
      writable: true,
      value: originalPrepare,
    });
  }

  return captured;
}

function queryPlanDetails(
  db: DbConnection,
  sql: string,
  params: readonly SqliteParameter[],
): string {
  return db.$client
    .prepare<SqliteParameter[], QueryPlanRow>(`EXPLAIN QUERY PLAN ${sql}`)
    .all(...params)
    .map((row) => row.detail)
    .join("\n");
}

function assertEmittedQueryPlanUsesIndex(
  db: DbConnection,
  debugLog: LoggedDebug,
  indexName: string,
  params: readonly SqliteParameter[],
): void {
  expect(debugLog.message.length).toBeGreaterThan(0);
  expect(debugLog.fields.durationMs).toBeGreaterThanOrEqual(0);
  expect(debugLog.fields.bindingArgumentCount).toBe(params.length);
  const details = queryPlanDetails(db, debugLog.fields.sql, params);
  expect(details).toContain("SEARCH ");
  expect(
    details.includes(`USING INDEX ${indexName}`) ||
      details.includes(`USING COVERING INDEX ${indexName}`),
  ).toBe(true);
  expect(debugLog.fields.sql.length).toBeGreaterThan(0);
}

function expectNoThreadOnlyEventSeek(details: string): void {
  expect(details.length).toBeGreaterThan(0);
  expect(details).not.toMatch(
    /USING (?:COVERING )?INDEX events_\w+ \(thread_id=\?\)$/mu,
  );
  expect(details).not.toMatch(/\bSCAN events\b/u);
}

describe("slow query index plans", () => {
  it("seeks scoped lifecycle backfill without scanning unrelated chat history", () => {
    withQueryPlanDb(({ db, project, thread }) => {
      const otherThread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const fixture = (
        sequence: number,
        scope: ReturnType<typeof turnScope> | ReturnType<typeof threadScope>,
        itemId: string,
        type:
          | "item/started"
          | "item/completed"
          | "item/backgroundTask/completed",
        threadId = thread.id,
      ) =>
        makeEventInput(threadId, sequence, type, {
          scope,
          itemId,
          itemKind: "toolCall",
          data: { item: { id: itemId, result: `output-${sequence}` } },
        });

      insertThreadEvents(db, [
        fixture(1, turnScope("turn-a"), "shared", "item/started"),
        fixture(2, turnScope("turn-a"), "shared", "item/completed"),
        fixture(3, turnScope("turn-b"), "shared", "item/started"),
        fixture(4, turnScope("turn-b"), "shared", "item/completed"),
        fixture(5, threadScope(), "shared", "item/started"),
        fixture(6, threadScope(), "shared", "item/completed"),
        fixture(
          7,
          turnScope("turn-a"),
          "shared",
          "item/backgroundTask/completed",
        ),
        fixture(8, turnScope("turn-a"), "other", "item/started"),
        fixture(9, turnScope("turn-a"), "other", "item/completed"),
        fixture(
          1,
          turnScope("turn-a"),
          "shared",
          "item/started",
          otherThread.id,
        ),
        ...Array.from({ length: 1000 }, (_, index) =>
          makeEventInput(thread.id, index + 100, "item/agentMessage/delta", {
            turnId: "unrelated",
            itemId: "unrelated-message",
            data: '{"itemId":"unrelated-message","delta":"synthetic"}',
          }),
        ),
      ]);

      const shared: ScopedItemRef = {
        itemId: "shared",
        scopeKind: "turn",
        turnId: "turn-a",
      };

      const cases: { items: ScopedItemRef[]; sequences: number[] }[] = [
        {
          items: [shared, { ...shared, itemId: "other" }, shared],
          sequences: [1, 2, 8, 9],
        },
        {
          items: [
            shared,
            { itemId: "shared", scopeKind: "thread", turnId: null },
            shared,
          ],
          sequences: [1, 2, 5, 6],
        },
        { items: [{ ...shared, itemId: "missing" }], sequences: [] },
      ];

      for (const { items, sequences } of cases) {
        const captured = captureStatements(db, () => {
          expect(
            listStoredItemLifecycleRowsByItems(db, {
              threadId: thread.id,
              items,
              maxInlineOutputChars: null,
            }).map((row) => row.sequence),
          ).toEqual(sequences);
        });

        expect(captured).toHaveLength(1);

        const details = queryPlanDetails(
          db,
          captured[0]!.sql,
          captured[0]!.params,
        );

        expect(details).toContain(
          "events_item_lifecycle_thread_item_sequence_idx (thread_id=? AND item_id=?)",
        );
        expectNoThreadOnlyEventSeek(details);
      }
    });
  });

  it("seeks each buffered-delta item's turn instead of walking the thread", () => {
    withQueryPlanDb(({ db, project, thread }) => {
      const otherThread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const fixture = (
        sequence: number,
        scope: ReturnType<typeof turnScope> | ReturnType<typeof threadScope>,
        itemId: string,
        type:
          | "item/started"
          | "item/completed"
          | "item/agentMessage/delta"
          | "item/plan/delta"
          | "item/reasoning/textDelta",
        threadId = thread.id,
      ) =>
        makeEventInput(threadId, sequence, type, {
          scope,
          itemId,
          data: { itemId, delta: `delta-${sequence}` },
        });

      insertThreadEvents(db, [
        fixture(1, turnScope("turn-1"), "item-1", "item/started"),
        fixture(2, turnScope("turn-1"), "item-1", "item/agentMessage/delta"),
        fixture(3, turnScope("turn-2"), "item-1", "item/agentMessage/delta"),
        fixture(4, turnScope("turn-2"), "item-2", "item/reasoning/textDelta"),
        fixture(5, threadScope(), "item-3", "item/plan/delta"),
        fixture(6, turnScope("turn-1"), "item-1", "item/completed"),
        fixture(11, turnScope("turn-1"), "item-1", "item/agentMessage/delta"),
        fixture(
          2,
          turnScope("turn-1"),
          "item-1",
          "item/agentMessage/delta",
          otherThread.id,
        ),
      ]);

      const items: ScopedItemRef[] = [
        { itemId: "item-1", scopeKind: "turn", turnId: "turn-1" },
        { itemId: "item-2", scopeKind: "turn", turnId: "turn-2" },
        { itemId: "item-3", scopeKind: "thread", turnId: null },
      ];

      for (const { items: scopedItems, sequences } of [
        { items: items.slice(0, 1), sequences: [2] },
        { items, sequences: [2, 4, 5] },
      ]) {
        const captured = captureStatements(db, () => {
          expect(
            listStoredBufferedTextDeltaRowsByItems(db, {
              beforeSequence: 10,
              items: scopedItems,
              threadId: thread.id,
            }).map((row) => row.sequence),
          ).toEqual(sequences);
        });

        expect(captured).toHaveLength(1);

        const searches = queryPlanDetails(
          db,
          captured[0]!.sql,
          captured[0]!.params,
        )
          .split("\n")
          .filter((detail) => detail.startsWith("SEARCH"));

        expect(searches).toEqual(
          scopedItems.map(
            () =>
              "SEARCH events USING INDEX events_thread_turn_type_item_sequence_idx (thread_id=? AND turn_id=? AND type=? AND item_id=? AND sequence<?)",
          ),
        );
      }
    });
  });

  it("checks spawn-agent history without reading unrelated event payloads", () => {
    withQueryPlanDb(({ db, thread }) => {
      const captured = captureStatements(db, () => {
        expect(hasStoredSpawnAgentToolCall(db, thread.id)).toBe(false);
      });

      expect(captured).toHaveLength(1);
      expect(
        queryPlanDetails(db, captured[0]!.sql, captured[0]!.params),
      ).toContain(
        "USING INDEX events_delegating_item_lookup_idx (thread_id=?)",
      );

      const insertTool = db.$client.prepare(
        `INSERT INTO events (id, thread_id, scope_kind, sequence, type, item_kind, data, created_at)
         VALUES (?, ?, 'thread', ?, ?, ?, ?, 0)`,
      );

      insertTool.run(
        "ordinary-tool",
        thread.id,
        1,
        "item/started",
        "toolCall",
        JSON.stringify({ item: { tool: "exec" } }),
      );
      expect(hasStoredSpawnAgentToolCall(db, thread.id)).toBe(false);
      insertTool.run(
        "delegation",
        thread.id,
        3,
        "item/completed",
        "delegation",
        JSON.stringify({ item: { tool: "spawnAgent" } }),
      );
      expect(hasStoredSpawnAgentToolCall(db, thread.id)).toBe(false);
      insertTool.run(
        "spawn-tool",
        thread.id,
        2,
        "item/completed",
        "toolCall",
        JSON.stringify({ item: { tool: "spawnAgent" } }),
      );
      expect(hasStoredSpawnAgentToolCall(db, thread.id)).toBe(true);
      expect(hasStoredSpawnAgentToolCall(db, "other-thread")).toBe(false);
      db.$client.prepare("DELETE FROM events WHERE id = ?").run("spawn-tool");
      expect(hasStoredSpawnAgentToolCall(db, thread.id)).toBe(false);
    });
  });

  it("resolves a provider session with two indexed lookups regardless of history length", () => {
    withQueryPlanDb(({ db, thread }) => {
      insertThreadEvents(
        db,
        Array.from({ length: 50 }, (_, index) =>
          makeEventInput(thread.id, index + 1, "thread/identity", {
            providerThreadId: "provider-owner-plan",
            data: { providerThreadId: "provider-owner-plan" },
          }),
        ),
      );

      const captured = captureStatements(db, () => {
        expect(getLastStoredProviderThreadId(db, thread.id)).toBe(
          "provider-owner-plan",
        );
      });

      expect(captured).toHaveLength(2);
      const [identityQuery, ownerQuery] = captured;
      expect(
        queryPlanDetails(db, identityQuery!.sql, identityQuery!.params),
      ).toContain("USING INDEX events_thread_type_sequence_idx");
      expect(
        queryPlanDetails(db, ownerQuery!.sql, ownerQuery!.params),
      ).toContain("USING INDEX events_provider_identity_idx");
    });
  });

  it("finds the latest turn request by type without walking the turn's later events", () => {
    withQueryPlanDb(({ db, thread }) => {
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "client/turn/requested", {
          data: { requestId: "first" },
        }),
        makeEventInput(thread.id, 2, "client/turn/start", {
          data: { input: [{ type: "text", text: "go" }] },
        }),
        makeEventInput(thread.id, 3, "client/turn/start"),
        ...Array.from({ length: 50 }, (_, index) =>
          makeEventInput(thread.id, index + 4, "item/completed", {
            data: { text: "x".repeat(200) },
          }),
        ),
      ]);

      const captured = captureStatements(db, () => {
        expect(getLastStoredTurnRequestEvent(db, thread.id)).toMatchObject({
          sequence: 2,
          type: "client/turn/start",
        });
      });

      expect(captured).toHaveLength(3);

      for (const query of captured) {
        const details = queryPlanDetails(db, query.sql, query.params);
        expect(details).toContain(
          "USING INDEX events_thread_type_sequence_idx (thread_id=? AND type=?)",
        );
        expectNoThreadOnlyEventSeek(details);
      }
    });
  });

  it("seeks accepted inputs past each thread's latest interruption", () => {
    withQueryPlanDb(({ db, thread }) => {
      const captured = captureStatements(db, () => {
        listOpenTurnInputAcceptedRowsByThreadIds(db, {
          threadIds: [thread.id, "missing"],
        });
      });

      expect(captured).toHaveLength(1);

      const queryDetails = queryPlanDetails(
        db,
        captured[0]!.sql,
        captured[0]!.params,
      );

      expect(queryDetails).toContain(
        "events_thread_type_sequence_idx (thread_id=? AND type=? AND sequence>?)",
      );
      expect(queryDetails).not.toMatch(/\bSCAN events\b/u);
      expect(queryDetails).toContain(
        "SEARCH interrupted USING COVERING INDEX events_thread_type_sequence_idx",
      );
    });
  });

  it.each([null, "/tmp/claimed"])(
    "indexes active environment claims for path %s",
    (path) => {
      withQueryPlanDb(({ db }) => {
        const captured = captureStatements(db, () => {
          expect(
            findEnvironmentPathClaim(db, "host_test", path, null),
          ).toBeNull();
        });

        expect(captured).toHaveLength(1);

        const details = queryPlanDetails(
          db,
          captured[0]!.sql,
          captured[0]!.params,
        );

        expect(details).toContain("USING INDEX environments_claim_idx");
        expect(details).not.toContain("SCAN environments");
        expect(details).not.toContain("USE TEMP B-TREE");
      });
    },
  );

  it.each([
    {
      name: "finds due scheduled queued messages through the partial due index",
      run: ({ db }: TestDb) =>
        expect(listDueScheduledQueuedThreadMessages(db, 1_000)).toEqual([]),
      index: /USING INDEX queued_thread_messages_due_idx/u,
      noScan: /SCAN queued_thread_messages/u,
    },
    {
      name: "finds a plugin's held queued messages through the partial holder index",
      run: ({ db }: TestDb) =>
        expect(
          listQueuedThreadMessagesByWaitHolder(db, "plugin:limiter"),
        ).toEqual([]),
      index: /USING INDEX queued_thread_messages_wait_holder_idx/u,
      noScan: /SCAN queued_thread_messages/u,
    },
    {
      name: "finds a provider's own environment through the provider/instance index",
      run: ({ db }: TestDb) =>
        expect(
          listEnvironments(db, {
            environmentProviderId: "git-worktree",
            instanceKey: "thr_1",
            statuses: ["provisioning", "ready", "error"],
          }),
        ).toEqual([]),
      index: /USING INDEX environments_provider_instance_idx/u,
      noScan: /SCAN environments/u,
    },
    {
      name: "finds the occupying threads through the archived/status index",
      run: ({ db }: TestDb) => {
        listRunningThreads(db);
      },
      index: /USING INDEX threads_archived_status_idx/u,
      noScan: /SCAN threads/u,
    },
    {
      name: "skips removed environments in the provider lifecycle sweep",
      run: ({ db }: TestDb) =>
        expect(
          listProviderLifecycleEnvironments(db, "git-worktree", {
            pluginId: "environment-git-worktree",
            teardownMessage: "blocked",
          }),
        ).toEqual([]),
      index: /USING INDEX environments_provider_lifecycle_idx/u,
      noScan: /SCAN environments/u,
    },
    {
      name: "lists live terminals without walking exited session history",
      run: ({ db }: TestDb) => {
        listTerminalSessions(db, { scope: { kind: "all" }, visible: true });
      },
      index: /SEARCH terminal_sessions USING INDEX \S+ \(status=\?\)/u,
      noScan: /SCAN terminal_sessions/u,
    },
    {
      name: "counts standalone terminals by host and live status",
      run: ({ db, host }: TestDb) => {
        countTerminalSessions(db, {
          scope: { kind: "host-path", hostId: host.id, cwd: null },
          visible: true,
        });
      },
      index:
        /SEARCH terminal_sessions USING INDEX \S+ \(host_id=\? AND status=\?\)/u,
      noScan: /SCAN terminal_sessions/u,
    },
  ])("$name", ({ run, index, noScan }) => {
    withQueryPlanDb((ctx) => {
      const captured = captureStatements(ctx.db, () => run(ctx));
      expect(captured).toHaveLength(1);

      const details = queryPlanDetails(
        ctx.db,
        captured[0]!.sql,
        captured[0]!.params,
      );

      expect(details).toMatch(index);
      expect(details).not.toMatch(noScan);
      expect(details).toMatch(/^SEARCH /mu);
      expect(captured[0]!.sql.length).toBeGreaterThan(0);
    });
  });

  it.each([
    { afterSequence: undefined, limit: 25, queryCount: 2 },
    { afterSequence: 20, limit: 25, queryCount: 2 },
    { afterSequence: 20, limit: undefined, queryCount: 1 },
  ])(
    "uses the thread/type/sequence index for filtered event pages after $afterSequence with limit $limit",
    ({ afterSequence, limit, queryCount }) => {
      withQueryPlanDb(({ db, thread }) => {
        const captured = captureStatements(db, () => {
          expect(
            listStoredEventRows(db, {
              afterSequence,
              beforeSequence: 100,
              limit,
              order: "desc",
              threadId: thread.id,
              types: ["provider/error", "turn/completed"],
            }),
          ).toEqual([]);
        });

        expect(captured).toHaveLength(queryCount);

        for (const query of captured) {
          const details = queryPlanDetails(db, query.sql, query.params);
          expect(query.params.length).toBeGreaterThan(0);
          expect(details).toMatch(
            /USING INDEX events_thread_type_sequence_idx/u,
          );
          expect(details).not.toMatch(/events_thread_sequence_idx/u);
          expectNoThreadOnlyEventSeek(details);
        }
      });
    },
  );

  it("looks up completed turns by thread and turn key", () => {
    withQueryPlanDb(({ db, thread }) => {
      insertThreadEvents(
        db,
        ["turn-plan-1", "turn-plan-2", "turn-plan-3"].flatMap(
          (turnId, index) => [
            makeEventInput(thread.id, index * 2 + 1, "turn/started", {
              turnId,
              data: { providerThreadId: "provider-plan" },
            }),
            ...(turnId === "turn-plan-2"
              ? []
              : [
                  makeEventInput(thread.id, index * 2 + 2, "turn/completed", {
                    turnId,
                    data: {
                      providerThreadId: "provider-plan",
                      status: "completed",
                    },
                  }),
                ]),
          ],
        ),
      );

      const captured = captureStatements(db, () => {
        expect(
          listStoredTurnCompletedKeys(db, {
            keys: [
              { threadId: thread.id, turnId: "turn-plan-1" },
              { threadId: thread.id, turnId: "turn-plan-3" },
            ],
          }),
        ).toEqual([
          { threadId: thread.id, turnId: "turn-plan-1" },
          { threadId: thread.id, turnId: "turn-plan-3" },
        ]);
      });

      const fullChunkCaptured = captureStatements(db, () => {
        listStoredTurnCompletedKeys(db, {
          keys: Array.from({ length: 250 }, (_, index) => ({
            threadId: thread.id,
            turnId: `turn-plan-${index + 1}`,
          })),
        });
      });

      expect(captured).toHaveLength(1);
      expect(fullChunkCaptured).toHaveLength(1);

      for (const query of [captured[0]!, fullChunkCaptured[0]!]) {
        const details = queryPlanDetails(db, query.sql, query.params);
        expect(details).toContain("MULTI-INDEX OR");
        expect(details).toContain(
          "events_thread_turn_type_item_sequence_idx (thread_id=? AND turn_id=? AND type=?)",
        );
        expect(details).not.toContain("turn_id>?");
        expect(details).not.toMatch(/SCAN events/u);
      }
    });
  });

  it("loads daemon item lifecycle state through the targeted partial index", () => {
    withQueryPlanDb(({ db, thread }) => {
      const turnId = "turn-lifecycle-plan";
      const itemId = "item-lifecycle-plan";

      const completedData = {
        providerThreadId: "provider-plan",
        item: { type: "agentMessage", id: itemId, text: "done" },
      };

      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "turn/started", {
          turnId,
          data: { providerThreadId: "provider-plan" },
        }),
        makeEventInput(thread.id, 2, "item/completed", {
          turnId,
          itemId,
          itemKind: "agentMessage",
          data: completedData,
        }),
      ]);

      const captured = captureStatements(db, () => {
        db.transaction(
          (tx) =>
            appendDaemonEventsInTransaction(tx, [
              {
                threadId: thread.id,
                environmentId: null,
                type: "item/completed",
                scope: turnScope(turnId),
                itemId,
                itemKind: "agentMessage",
                parentToolCallId: null,
                providerThreadId: "provider-plan",
                data: JSON.stringify(completedData),
              },
            ]),
          { behavior: "immediate" },
        );
      });

      const lifecycleQueries = captured.filter((entry) =>
        entry.sql.includes("requested_item"),
      );

      expect(lifecycleQueries).toHaveLength(1);
      const [query] = lifecycleQueries;

      if (!query) throw new Error("Expected the daemon item lifecycle SQL");
      expect(query.params).toEqual([thread.id, itemId]);

      const details = queryPlanDetails(db, query.sql, query.params);
      expect(
        details.match(/events_item_lifecycle_thread_item_sequence_idx/gu),
      ).toHaveLength(2);
      expect(details).toContain(
        "SEARCH reopening USING INDEX events_background_task_thread_type_item_sequence_idx (thread_id=? AND type=? AND item_id=? AND sequence>?)",
      );
      expect(details).not.toMatch(/SCAN (?:lifecycle|candidate|reopening)/u);
    });
  });

  it("resolves root turn starts for the parented boundary through the turn index", () => {
    withQueryPlanDb(({ db, thread }) => {
      const captured = captureStatements(db, () => {
        expect(
          getFirstParentedTimelineBoundarySequence(db, {
            maxSeq: 10,
            sequenceStart: 0,
            threadId: thread.id,
          }),
        ).toBeNull();
      });

      const query = captured.find((entry) => entry.sql.includes("root_start"));

      if (!query) {
        throw new Error("Expected the parented timeline boundary SQL");
      }

      const details = queryPlanDetails(db, query.sql, query.params);
      expect(details).toMatch(
        /SEARCH root_start (?:EXISTS )?USING (?:COVERING )?INDEX events_thread_turn_type_item_sequence_idx \(thread_id=\? AND turn_id=\? AND type=\?\)/u,
      );
      expect(details).toMatch(
        /SEARCH events USING COVERING INDEX events_parent_tool_call_thread_parent_sequence_idx \(thread_id=\? AND parent_tool_call_id>\?\)/u,
      );
      expect(details.indexOf("SCAN child_spans")).toBeGreaterThanOrEqual(0);
      expect(details.indexOf("SCAN child_spans")).toBeLessThan(
        details.indexOf("INDEX events_delegating_item_lookup_idx"),
      );
      expect(details).toMatch(
        /SEARCH events USING (?:COVERING )?INDEX events_delegating_item_lookup_idx \(thread_id=\? AND item_id=\?/u,
      );
    });
  });

  it.each([
    {
      name: "probes appended grouping-context rows",
      run: (db: DbConnection, threadId: string) =>
        getTimelineGroupingContextChangesInRange(db, {
          afterSequence: 10,
          threadId,
          throughSequence: 30,
        }),
    },
    {
      name: "lists rows in a sequence range",
      run: (db: DbConnection, threadId: string) =>
        listStoredEventRowsInSequenceRange(db, {
          afterSequence: 10,
          limit: 513,
          maxInlineOutputChars: 32_000,
          threadId,
          throughSequence: 30,
        }),
    },
  ])("$name through the thread sequence index", ({ run }) => {
    withQueryPlanDb(({ db, thread }) => {
      const captured = captureStatements(db, () => run(db, thread.id));
      expect(captured).toHaveLength(1);
      const [query] = captured;

      if (!query) throw new Error("Expected the sequence-range SQL");
      expect(query.params).toContain(thread.id);
      expect(queryPlanDetails(db, query.sql, query.params).split("\n")).toEqual(
        [
          "SEARCH events USING INDEX events_thread_sequence_idx (thread_id=? AND sequence>? AND sequence<?)",
        ],
      );
    });
  });

  it("loads parented timeline rows through the normalized parent index", () => {
    withQueryPlanDb(({ db, thread }) => {
      const [query] = captureStatements(db, () => {
        expect(
          listStoredEventRowsByParentToolCallIds(db, {
            maxInlineOutputChars: null,
            parentToolCallIds: ["parent-tool-call"],
            threadId: thread.id,
          }),
        ).toEqual([]);
      });

      if (!query) {
        throw new Error("Expected the parented timeline row lookup SQL");
      }

      expect(queryPlanDetails(db, query.sql, query.params)).toMatch(
        /SEARCH events USING INDEX events_parent_tool_call_thread_parent_sequence_idx/u,
      );
    });
  });

  it("seeks each missing delegating parent through the thread-and-item index", () => {
    withQueryPlanDb(({ db, thread }) => {
      const lifecycle = [
        ["tool-a", "toolCall", "item/started"],
        ["delegation-b", "delegation", "item/started"],
        ["command-c", "commandExecution", "item/started"],
        ["tool-a", "toolCall", "item/completed"],
        ["command-c", "commandExecution", "item/completed"],
        ["delegation-b", "delegation", "item/completed"],
      ] as const;

      insertThreadEvents(
        db,
        lifecycle.map(([itemId, itemKind, type], index) =>
          makeEventInput(thread.id, index + 1, type, {
            itemId,
            itemKind,
            data: { item: { id: itemId, type: itemKind } },
          }),
        ),
      );

      const delegatingRows = listStoredEventRowsInSequenceRange(db, {
        afterSequence: 0,
        limit: lifecycle.length,
        maxInlineOutputChars: 32_000,
        threadId: thread.id,
        throughSequence: lifecycle.length,
      }).filter((row) => row.itemKind !== "commandExecution");

      const [query] = captureStatements(db, () => {
        expect(
          listStoredDelegatingItemRowsByItemIds(db, {
            itemIds: ["delegation-b", "command-c", "tool-a"],
            maxInlineOutputChars: 32_000,
            threadId: thread.id,
          }),
        ).toEqual(delegatingRows);
      });

      if (!query) throw new Error("Expected the delegating item lookup SQL");
      expect(queryPlanDetails(db, query.sql, query.params)).toContain(
        "SEARCH events USING INDEX events_delegating_item_lookup_idx (thread_id=? AND item_id=?)",
      );
    });
  });

  it("seeks latest background-task and delegation state by item", () => {
    withQueryPlanDb(({ db, thread }) => {
      const lifecycle = [
        ["bg-a", "backgroundTask", "item/started"],
        ["delegation-b", "delegation", "item/started"],
        ["bg-a", "backgroundTask", "item/backgroundTask/progress"],
        ["delegation-b", "delegation", "item/delegation/progress"],
        ["command-c", "commandExecution", "item/started"],
        ["bg-a", "backgroundTask", "item/backgroundTask/completed"],
        ["delegation-b", "delegation", "item/delegation/completed"],
      ] as const;

      insertThreadEvents(
        db,
        lifecycle.map(([itemId, itemKind, type], index) =>
          makeEventInput(thread.id, index + 1, type, {
            itemId,
            itemKind,
            data: { item: { id: itemId, type: itemKind } },
          }),
        ),
      );

      const lookup = (beforeSequence?: number) =>
        listLatestBackgroundTaskStateRowsByItemIds(db, {
          beforeSequence,
          itemIds: ["delegation-b", "command-c", "bg-a"],
          threadId: thread.id,
        }).map((row) => [row.itemId, row.type]);

      const [query] = captureStatements(db, () => {
        expect(lookup()).toEqual([
          ["bg-a", "item/backgroundTask/completed"],
          ["delegation-b", "item/delegation/completed"],
        ]);
      });

      expect(lookup(6)).toEqual([
        ["bg-a", "item/backgroundTask/progress"],
        ["delegation-b", "item/delegation/progress"],
      ]);

      if (!query) {
        throw new Error("Expected the background-task state lookup SQL");
      }

      const details = queryPlanDetails(db, query.sql, query.params);
      expect(details).toContain(
        "SEARCH events USING COVERING INDEX events_background_task_thread_type_item_sequence_idx (thread_id=? AND type=? AND item_id=?)",
      );
      expect(details).toContain(
        "SEARCH events USING INDEX events_delegating_item_lookup_idx (thread_id=? AND item_id=?)",
      );
      expectNoThreadOnlyEventSeek(details);
    });
  });

  it("seeks a host's live and running threads by status instead of walking its environments", () => {
    withQueryPlanDb(({ db, host }) => {
      const captured = captureStatements(db, () => {
        listRuntimeHostThreadIds(db, { hostId: host.id });
      });

      expect(captured).toHaveLength(2);

      const details = captured.map((query) =>
        queryPlanDetails(db, query.sql, query.params),
      );

      expect(details[0]).toMatch(
        /SEARCH threads USING INDEX threads_archived_status_idx \(archived_at=\?/u,
      );
      expect(details[1]).toMatch(
        /SEARCH threads USING INDEX threads_active_maintenance_idx \(status=\?\)/u,
      );

      for (const plan of details) {
        expect(plan).not.toMatch(
          /SEARCH environments USING INDEX environments_/u,
        );
      }
    });
  });

  it("probes settled background tasks by item when listing open tasks", () => {
    withQueryPlanDb(({ db, host, project }) => {
      const environment = createEnvironment(db, noopNotifier, {
        providerOwnsPath: false,
        projectId: project.id,
        hostId: host.id,
        path: "/tmp/query-plan-background-tasks",
        status: "ready",
      });

      const thread = createThread(db, noopNotifier, {
        status: "idle",
        projectId: project.id,
        environmentId: environment.id,
        providerId: "codex",
      });

      const lifecycle = [
        ["bg-open", "item/started"],
        ["bg-done", "item/started"],
        ["bg-open", "item/backgroundTask/progress"],
        ["bg-done", "item/backgroundTask/completed"],
      ] as const;

      insertThreadEvents(
        db,
        lifecycle.map(([itemId, type], index) =>
          makeEventInput(thread.id, index + 1, type, {
            itemId,
            itemKind: "backgroundTask",
            data: { item: { id: itemId, type: "backgroundTask" } },
          }),
        ),
      );

      const captured = captureStatements(db, () => {
        expect(
          listOpenBackgroundTaskItemRowsForThread(db, {
            threadId: thread.id,
          }).map((row) => row.itemId),
        ).toEqual(["bg-open"]);
        expect(
          listOpenBackgroundTaskItemRowsForHost(db, { hostId: host.id }).map(
            (row) => row.itemId,
          ),
        ).toEqual(["bg-open"]);
      });

      const eventQueries = captured.filter((query) =>
        /from "?events"?/iu.test(query.sql),
      );

      expect(eventQueries).toHaveLength(2);

      for (const query of eventQueries) {
        // INVARIANT: Host batches reserve six bindings in addition to the selected thread IDs.
        expect(query.params).toHaveLength(7);
        const details = queryPlanDetails(db, query.sql, query.params);
        expect(details).toMatch(
          /SEARCH events USING COVERING INDEX events_background_task_thread_type_item_sequence_idx \(thread_id=\? AND type=\?/u,
        );
        expect(details).toContain(
          "SEARCH events USING INDEX events_thread_sequence_idx (thread_id=? AND sequence=?)",
        );
        expect(details).toMatch(
          /SEARCH later USING INDEX events_item_lifecycle_thread_item_sequence_idx \(thread_id=\? AND item_id=\? AND sequence>\?\)/u,
        );
        expect(details).toMatch(
          /SEARCH \w+_settlement USING COVERING INDEX events_background_task_thread_type_item_sequence_idx \(thread_id=\? AND type=\? AND item_id=\?\)/u,
        );
        expect(details).toMatch(
          /SEARCH \w+_reopening USING INDEX events_background_task_thread_type_item_sequence_idx \(thread_id=\? AND type=\? AND item_id=\? AND sequence>\?\)/u,
        );
        expectNoThreadOnlyEventSeek(details);
      }
    });
  });

  it("seeks each carried settlement's item events by thread and item", () => {
    withQueryPlanDb(({ db, thread }) => {
      const itemEvent = (
        sequence: number,
        type:
          | "item/started"
          | "item/backgroundTask/progress"
          | "item/backgroundTask/completed"
          | "item/delegation/completed",
        itemId: string,
        itemKind: "backgroundTask" | "delegation" = "backgroundTask",
      ) =>
        makeEventInput(thread.id, sequence, type, {
          itemId,
          itemKind,
          data: {
            providerThreadId: "provider-plan",
            item: {
              type: itemKind,
              id: itemId,
              status:
                type === "item/started" ||
                type === "item/backgroundTask/progress"
                  ? "pending"
                  : "completed",
            },
          },
        });

      insertThreadEvents(db, [
        itemEvent(1, "item/started", "task"),
        itemEvent(2, "item/started", "delegation", "delegation"),
        itemEvent(3, "item/started", "reopened-task"),
        itemEvent(4, "item/backgroundTask/completed", "reopened-task"),
        itemEvent(5, "item/backgroundTask/progress", "reopened-task"),
        itemEvent(6, "item/started", "settled-task"),
        itemEvent(7, "item/backgroundTask/completed", "settled-task"),
        itemEvent(8, "item/started", "suffix-reopened-task"),
        itemEvent(9, "item/delegation/completed", "delegation", "delegation"),
        itemEvent(10, "item/backgroundTask/completed", "task"),
        itemEvent(11, "item/backgroundTask/completed", "reopened-task"),
        itemEvent(12, "item/backgroundTask/completed", "settled-task"),
        itemEvent(13, "item/backgroundTask/completed", "suffix-reopened-task"),
        itemEvent(14, "item/backgroundTask/progress", "suffix-reopened-task"),
      ]);

      const captured = captureStatements(db, () => {
        expect(
          listThreadEventSuffixBackgroundSettlementRows(db, {
            threadId: thread.id,
            cutoffSequence: 9,
            oldMaxSequence: 14,
          }).map((row) => row.sequence),
        ).toEqual([9, 10, 11]);
      });

      const plans = captured.map((query) =>
        queryPlanDetails(db, query.sql, query.params),
      );

      for (const details of plans) {
        expectNoThreadOnlyEventSeek(details);
      }

      const settlementSeek =
        "SEARCH events USING INDEX events_thread_type_sequence_idx (thread_id=? AND type=? AND sequence>? AND sequence<?)";

      const backgroundTaskItemSeek = expect.stringMatching(
        /^SEARCH \w+(?: EXISTS)? USING (?:COVERING )?INDEX events_background_task_thread_type_item_sequence_idx \(thread_id=\? AND type=\? AND item_id=\? AND sequence[<>]\?/u,
      );

      const delegationItemSeek = expect.stringMatching(
        /^SEARCH \w+(?: EXISTS)? USING (?:COVERING )?INDEX events_delegating_item_lookup_idx \(thread_id=\? AND item_id=\? AND sequence[<>]\?/u,
      );

      expect(
        plans.map((details) =>
          details.split("\n").filter((detail) => detail.startsWith("SEARCH")),
        ),
      ).toEqual([
        [settlementSeek, ...Array(5).fill(backgroundTaskItemSeek)],
        [settlementSeek, ...Array(3).fill(delegationItemSeek)],
      ]);
    });
  });

  it("finds a terminal client turn request event through the type index", () => {
    withQueryPlanDb(({ db, thread }) => {
      const acceptedRequestId = encodeClientTurnRequestIdNumber({ value: 1 });
      const rejectedRequestId = encodeClientTurnRequestIdNumber({ value: 2 });
      const pendingRequestId = encodeClientTurnRequestIdNumber({ value: 3 });
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "turn/input/accepted", {
          turnId: "turn-1",
          data: { clientRequestId: acceptedRequestId },
        }),
        makeEventInput(thread.id, 2, "client/turn/rejected", {
          data: { requestId: rejectedRequestId },
        }),
      ]);

      const has = (requestId: ClientTurnRequestId) =>
        hasStoredTerminalClientTurnRequestEvent(db, {
          requestId,
          threadId: thread.id,
        });

      const [query] = captureStatements(db, () => {
        expect(has(pendingRequestId)).toBe(false);
      });

      expect(has(acceptedRequestId)).toBe(true);
      expect(has(rejectedRequestId)).toBe(true);

      if (!query) {
        throw new Error("Expected the terminal client turn request SQL");
      }

      const details = queryPlanDetails(db, query.sql, query.params);
      expect(details).toContain(
        "SEARCH events USING INDEX events_thread_type_sequence_idx (thread_id=? AND type=?)",
      );
      expectNoThreadOnlyEventSeek(details);
    });
  });

  it("reads full background-task history from the partial index and then only appended events", () => {
    withQueryPlanDb(({ db, thread }) => {
      const list = () =>
        listActiveBackgroundTaskCountsByThreadIds(db, {
          threadIds: [thread.id],
        });

      const appendTurnStarted = (sequence: number) =>
        insertThreadEvents(db, [
          makeEventInput(thread.id, sequence, "turn/started", {
            turnId: `turn-count-cache-${sequence}`,
            data: { providerThreadId: "provider-plan" },
          }),
        ]);

      const captured = captureStatements(db, () => {
        appendTurnStarted(1);
        list();
        list();
        appendTurnStarted(2);
        list();
      });

      const itemStateQueries = captured.filter((entry) =>
        entry.sql.includes("touched.item_id"),
      );

      const fullScans = itemStateQueries.filter((entry) =>
        entry.sql.includes(
          "SELECT DISTINCT item_id FROM events INDEXED BY events_background_task_thread_type_item_sequence_idx",
        ),
      );

      const appendedScans = itemStateQueries.filter((entry) =>
        entry.sql.includes(
          "SELECT DISTINCT item_id FROM events INDEXED BY events_thread_sequence_idx",
        ),
      );

      expect(itemStateQueries).toHaveLength(2);
      expect(fullScans).toHaveLength(1);
      expect(appendedScans).toHaveLength(1);

      const fullDetails = queryPlanDetails(
        db,
        fullScans[0]!.sql,
        fullScans[0]!.params,
      );

      const appendedDetails = queryPlanDetails(
        db,
        appendedScans[0]!.sql,
        appendedScans[0]!.params,
      );

      expect(fullDetails).toContain(
        "SEARCH events USING COVERING INDEX events_background_task_thread_type_item_sequence_idx (thread_id=? AND type=? AND item_id>?)",
      );
      expect(appendedDetails).toContain(
        "SEARCH events USING INDEX events_thread_sequence_idx (thread_id=? AND sequence>?)",
      );

      const stampQuery = captured.find(
        (entry) =>
          entry.sql.includes("thread_history_epochs") &&
          entry.sql.includes("json_each"),
      );

      if (!stampQuery) throw new Error("Expected the thread event stamp SQL");
      expect(
        queryPlanDetails(db, stampQuery.sql, stampQuery.params),
      ).not.toMatch(/SCAN thread_history_epochs/u);

      for (const details of [fullDetails, appendedDetails]) {
        expect(details).toContain(
          "SEARCH events USING COVERING INDEX events_background_task_thread_type_item_sequence_idx (thread_id=? AND type=? AND item_id=?)",
        );
        expect(details).toContain(
          "SEARCH active_event USING INDEX events_thread_sequence_idx (thread_id=? AND sequence=?)",
        );
        expect(details).not.toMatch(/SCAN events|SCAN active_event/u);
      }
    });
  });

  it("uses selective indexes for conversation-outline events", () => {
    withQueryPlanDb(({ db, thread }) => {
      const captured = captureStatements(db, () => {
        listStoredConversationOutlineEventRows(db, {
          sequenceStart: 0,
          threadId: thread.id,
        });
      });

      const outline = captured.filter((query) =>
        query.sql.includes('from "events"'),
      );

      expect(outline).toHaveLength(1);
      const [query] = outline;
      expect(query?.params).toEqual([
        thread.id,
        0,
        "client/turn/requested",
        "client/turn/rejected",
        "turn/input/accepted",
        "turn/started",
        "turn/completed",
        "system/manager/user_message",
        "system/thread/interrupted",
        "system/error",
        "provider/error",
        "item/agentMessage/delta",
        "item/plan/delta",
        thread.id,
        0,
        "item/completed",
        "agentMessage",
        "plan",
        thread.id,
        0,
        "item/started",
        "item/completed",
        "item/backgroundTask/progress",
        "item/backgroundTask/completed",
        "item/delegation/progress",
        "item/delegation/completed",
        "backgroundTask",
        "delegation",
        "toolCall",
        "delegation",
        "item/started",
      ]);

      const details = queryPlanDetails(
        db,
        query?.sql ?? "",
        query?.params ?? [],
      );

      expect(
        details.match(/USING INDEX events_thread_type_sequence_idx/gu),
      ).toHaveLength(1);
      expect(
        details.match(
          /USING INDEX events_thread_type_item_kind_sequence_idx/gu,
        ),
      ).toHaveLength(2);
      expect(details).toMatch(
        /USING INDEX events_item_lifecycle_thread_item_sequence_idx/u,
      );
      expect(details).toMatch(
        /USING COVERING INDEX events_background_task_thread_type_item_sequence_idx/u,
      );
      expect(details).not.toMatch(/SCAN events/u);
    });
  });

  it("loads the newest plan snapshot through the kind-based plan-steps index", () => {
    withQueryPlanDb(({ db, thread }) => {
      const captured = captureStatements(db, () => {
        expect(
          listTodoSnapshotEventRowsForThread(db, { threadId: thread.id }),
        ).toEqual([]);
      });

      const query = captured.find((entry) => entry.sql.includes("planSteps"));

      if (!query) throw new Error("Expected the plan snapshot SQL");
      expect(query.sql).not.toContain("json_extract");
      expect(query.sql).not.toContain("tool_name");
      expect(query.params).toEqual([thread.id, 1]);
      expect(queryPlanDetails(db, query.sql, query.params)).toContain(
        "events_plan_steps_thread_sequence_idx",
      );
    });
  });

  it.each([
    {
      name: "getLatestStoredThreadEventOfTypes",
      run: (db: DbConnection, threadId: string) =>
        getLatestStoredThreadEventOfTypes(db, {
          afterSequence: 0,
          threadId,
          types: ["system/thread/interrupted", "turn/started"],
        }),
      plan: [
        "SEARCH events USING INDEX events_thread_type_sequence_idx (thread_id=? AND type=? AND sequence>?)",
      ],
    },
    {
      name: "listStoredClientTurnRequestIdsInRange",
      run: (db: DbConnection, threadId: string) =>
        listStoredClientTurnRequestIdsInRange(db, {
          seqEnd: 10,
          seqStart: 1,
          threadId,
        }),
      plan: [
        "SEARCH events USING INDEX events_thread_type_sequence_idx (thread_id=? AND type=? AND sequence>? AND sequence<?)",
      ],
    },
    {
      name: "findLastCompletedRootStoredTurn",
      run: (db: DbConnection, threadId: string) =>
        findLastCompletedRootStoredTurn(db, { threadId }),
      plan: [
        "SEARCH events USING INDEX events_thread_type_sequence_idx (thread_id=? AND type=?)",
        "SEARCH completed USING COVERING INDEX events_thread_turn_type_item_sequence_idx (thread_id=? AND turn_id=? AND type=?)",
      ],
    },
  ])(
    "$name seeks its event types instead of walking the thread",
    (testCase) => {
      withQueryPlanDb(({ db, thread }) => {
        const captured = captureStatements(db, () => {
          testCase.run(db, thread.id);
        });

        expect(captured).toHaveLength(1);
        const [query] = captured;

        if (!query) throw new Error(`Expected the ${testCase.name} SQL`);
        expect(query.params.length).toBeGreaterThan(0);

        const details = queryPlanDetails(db, query.sql, query.params).split(
          "\n",
        );

        expect(details.join("\n")).not.toMatch(/\bSCAN events\b/u);
        expect(
          details.filter((line) => !line.startsWith("USE TEMP B-TREE")),
        ).toEqual(testCase.plan);
      });
    },
  );

  it("resolves open background-task state without per-row subqueries", () => {
    withQueryPlanDb(({ db, thread }) => {
      const [query] = captureStatements(db, () => {
        listLatestOpenBackgroundTaskStateRowsForThread(db, {
          threadId: thread.id,
        });
      });

      if (!query)
        throw new Error("Expected the open background-task lookup SQL");
      expect(query.params).toEqual([
        thread.id,
        thread.id,
        "backgroundTask",
        "item/started",
        "item/backgroundTask/progress",
        "item/backgroundTask/completed",
        "item/started",
        "item/backgroundTask/progress",
      ]);

      const details = queryPlanDetails(db, query.sql, query.params);
      expect(details).toContain(
        "events_background_task_thread_type_item_sequence_idx",
      );
      expect(details).not.toMatch(/CORRELATED/);
      expectNoThreadOnlyEventSeek(details);
    });
  });

  it("uses the closed-session prune index for emitted delete SQL", () => {
    withQueryPlanDb(({ db, host, logger }) => {
      const now = Date.now();

      const staleSession = openSession(db, {
        hostId: host.id,
        instanceId: "closed-prune-query-plan",
        hostName: "query-plan-host",
        dataDir: "/tmp/query-plan-host-data",
        protocolVersion: 1,
        heartbeatIntervalMs: 10_000,
        leaseTimeoutMs: 30_000,
      });

      const closedBefore = now - 5_000;
      db.$client
        .prepare(
          "UPDATE host_daemon_sessions SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?",
        )
        .run(now - 10_000, now - 10_000, staleSession.id);
      logger.clear();
      pruneClosedSessions(db, { closedBefore, limit: 100 });

      const debugLog = findOnlyDebugLog(
        logger,
        (fields) =>
          fields.operation === "run" &&
          fields.sql.startsWith("DELETE FROM host_daemon_sessions"),
      );

      assertEmittedQueryPlanUsesIndex(
        db,
        debugLog,
        "host_daemon_sessions_closed_prune_idx",
        ["closed", closedBefore, 100],
      );
    });
  });

  it("releases preparation owners through the owner index", () => {
    withQueryPlanDb(({ db, logger }) => {
      releaseFinishedEnvironmentPreparationOwners(db);

      const debugLog = findOnlyDebugLog(
        logger,
        (fields) =>
          fields.operation === "run" &&
          fields.sql.startsWith('update "environments" set "owner_thread_id"'),
      );

      assertEmittedQueryPlanUsesIndex(
        db,
        debugLog,
        "environments_owner_thread_idx",
        [null, "removed"],
      );
    });
  });

  it("uses the provider request index for pending interaction lookups", () => {
    withQueryPlanDb(({ db, logger, thread }) => {
      createPendingInteraction(db, {
        threadId: thread.id,
        turnId: "turn-provider-request-query-plan",
        providerId: "codex",
        providerThreadId: "provider-thread-query-plan",
        providerRequestId: "request-query-plan",
        payload: "{}",
      });
      logger.clear();

      expect(
        getPendingInteractionByProviderRequest(db, {
          providerId: "codex",
          providerThreadId: "provider-thread-query-plan",
          providerRequestId: "request-query-plan",
        }),
      ).toMatchObject({ threadId: thread.id });

      const debugLog = findOnlyDebugLog(
        logger,
        (fields) =>
          fields.operation === "get" &&
          fields.sql.includes('from "pending_interactions"') &&
          fields.sql.includes('"provider_request_id" = ?'),
      );

      assertEmittedQueryPlanUsesIndex(
        db,
        debugLog,
        "pending_interactions_provider_request_idx",
        [
          "provider",
          "codex",
          "provider-thread-query-plan",
          "request-query-plan",
        ],
      );
    });
  });

  it.each([
    ["agentMessage", "item/agentMessage/delta"],
    ["reasoning", "item/reasoning/textDelta"],
  ] as const)(
    "does not parse %s completion payloads for retention support",
    (itemKind, deltaType) => {
      withQueryPlanDb(({ db, thread }) => {
        insertThreadEvents(
          db,
          [1, 2, 3].map((sequence) =>
            makeEventInput(
              thread.id,
              sequence,
              sequence === 3 ? "item/completed" : deltaType,
              {
                turnId: "support-turn",
                itemId: "item",
                itemKind: sequence === 3 ? itemKind : null,
              },
            ),
          ),
        );

        const statements = captureStatements(db, () => {
          expect(advanceThreadPruning(db, "resolved-items").removed).toBe(1);
        });

        const supportQueries = statements.filter((statement) =>
          /from events indexed by events_thread_turn_type_item_sequence_idx/i.test(
            statement.sql,
          ),
        );

        expect(supportQueries.length).toBeGreaterThan(0);

        for (const statement of supportQueries) {
          const instructions = db.$client
            .prepare<SqliteParameter[], { p4: string | null }>(
              `EXPLAIN ${statement.sql}`,
            )
            .all(...statement.params);

          expect(instructions.some((row) => row.p4?.startsWith("json_"))).toBe(
            false,
          );
        }
      });
    },
  );

  it("discovers archived teardown work without walking archived thread history", () => {
    withQueryPlanDb(({ db }) => {
      const [statement] = captureStatements(db, () => {
        listArchivedThreadsPendingTeardown(db);
      });

      const details = queryPlanDetails(db, statement!.sql, statement!.params);
      expect(details).toMatch(/SEARCH threads USING INDEX \S+ \(status=\?\)/);
      expect(details).toContain(
        "SEARCH threads USING INDEX sqlite_autoindex_threads_1 (id=?)",
      );
      expect(details).not.toContain("CORRELATED SCALAR SUBQUERY");
      expect(details).not.toContain("SCAN threads");
      expect(details).not.toContain("SCAN terminal_sessions");
    });
  });

  it("uses the active-thread maintenance index for emitted idle checks", () => {
    withQueryPlanDb(({ db, logger }) => {
      logger.clear();

      const statements = captureStatements(db, () => {
        getDatabaseMaintenanceActivity(db);
      });

      expect(statements).toHaveLength(1);

      const debugLog = findOnlyDebugLog(
        logger,
        (fields) =>
          fields.operation === "get" &&
          fields.sql.includes('from "threads"') &&
          fields.sql.includes('"threads"."deleted_at" is null'),
      );

      assertEmittedQueryPlanUsesIndex(
        db,
        debugLog,
        "threads_active_maintenance_idx",
        statements[0]!.params,
      );
    });
  });

  it("uses the thread and sequence index for search segment suffix deletes", () => {
    withQueryPlanDb(({ db }) => {
      const details = queryPlanDetails(
        db,
        "DELETE FROM thread_search_segments WHERE thread_id = ? AND source_seq >= ? AND source_seq <= ?",
        ["thread-query-plan", 10, 20],
      );

      expect(details).toMatch(
        /USING (?:COVERING )?INDEX thread_search_segments_thread_source_seq_idx/,
      );
      expect(details).not.toContain("SCAN thread_search_segments");
    });
  });

  it("uses selective indexes for completed output migration cursor and event scans", () => {
    withQueryPlanDb(({ db, logger, thread }) => {
      const createdBefore = Date.now();

      const commandOutput =
        "command-head-" +
        "a".repeat(COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS) +
        "-command-tail";

      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "item/completed", {
          createdAt: createdBefore - 10_000,
          data: {
            item: {
              aggregatedOutput: commandOutput,
              id: "cmd-truncation-query-plan",
              type: "commandExecution",
            },
          },
          itemId: "cmd-truncation-query-plan",
          itemKind: "commandExecution",
          turnId: "turn_truncation_query_plan",
        }),
      ]);

      const insertedEvent = db.$client
        .prepare<[string, number], { id: string }>(
          "SELECT id FROM events WHERE thread_id = ? AND sequence = ?",
        )
        .get(thread.id, 1);

      if (!insertedEvent) {
        throw new Error("Expected completed output query-plan event");
      }

      logger.clear();
      migrateNextCompletedEventItemOutput(db, {
        itemKind: "commandExecution",
        limit: 10,
        migratedAt: createdBefore,
        outputPath: "aggregatedOutput",
      });

      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "all" &&
            fields.sql.includes('from "maintenance_scan_cursors"') &&
            fields.bindingArgumentCount === 2,
        ),
        "sqlite_autoindex_maintenance_scan_cursors_1",
        [
          "legacy_completed_event_output_sidecar:v1:commandExecution:aggregatedOutput",
          "legacy_completed_event_output_sidecar_window:v1:commandExecution:aggregatedOutput",
        ],
      );
      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "all" &&
            fields.sql.startsWith("SELECT id, created_at FROM events") &&
            fields.sql.includes("ORDER BY created_at, id") &&
            fields.bindingArgumentCount === 6,
        ),
        "events_completed_item_truncation_idx",
        ["item/completed", "commandExecution", createdBefore, 0, "", 10],
      );
      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "get" &&
            fields.sql.startsWith(
              "SELECT id, created_at, created_at AS scan_created_at, data, thread_id FROM events",
            ) &&
            fields.bindingArgumentCount === 14,
        ),
        "events_completed_item_truncation_idx",
        [
          "item/completed",
          "commandExecution",
          createdBefore,
          0,
          "",
          createdBefore - 10_000,
          insertedEvent.id,
          MAX_COMPLETED_EVENT_OUTPUT_MIGRATION_EVENT_DATA_BYTES,
          "$.item.aggregatedOutput",
          "$.item.truncation.aggregatedOutput",
          "$.item.type",
          "commandExecution",
          "$.item.aggregatedOutput",
          COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
        ],
      );
    });
  });

  it("bounds legacy image generation migration with the event primary key", () => {
    withQueryPlanDb(({ db, logger, thread }) => {
      const migratedAt = Date.now();
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "provider/unhandled", {
          createdAt: migratedAt - 10_000,
          data: {
            providerId: "codex",
            rawType: "item/completed",
            rawEvent: {
              jsonrpc: "2.0",
              method: "item/completed",
              params: {
                item: {
                  failure: null,
                  id: "legacy-image-query-plan",
                  result: "i".repeat(
                    COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS + 1,
                  ),
                  revisedPrompt: "Draw an indexed image",
                  savedPath: "/tmp/indexed.png",
                  status: "completed",
                  transparentBackground: false,
                  type: "imageGeneration",
                },
              },
            },
          },
          turnId: "turn_legacy_image_query_plan",
        }),
      ]);

      const insertedEvent = db.$client
        .prepare<[string, number], { id: string }>(
          "SELECT id FROM events WHERE thread_id = ? AND sequence = ?",
        )
        .get(thread.id, 1);

      if (!insertedEvent) {
        throw new Error("Expected legacy image generation query-plan event");
      }

      logger.clear();
      migrateNextLegacyImageGenerationOutput(db, { limit: 10, migratedAt });

      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "all" &&
            fields.sql.startsWith("SELECT id, 0 AS created_at FROM events") &&
            fields.sql.includes("ORDER BY id") &&
            fields.bindingArgumentCount === 2,
        ),
        "sqlite_autoindex_events_1",
        ["", 10],
      );
      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "get" &&
            fields.sql.startsWith(
              "SELECT id, created_at, 0 AS scan_created_at, data, thread_id FROM events",
            ) &&
            fields.bindingArgumentCount === 9,
        ),
        "sqlite_autoindex_events_1",
        [
          "",
          insertedEvent.id,
          "provider/unhandled",
          migratedAt,
          MAX_COMPLETED_EVENT_OUTPUT_MIGRATION_EVENT_DATA_BYTES,
          "item/completed",
          "item/completed",
          "imageGeneration",
          COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS,
        ],
      );
    });
  });

  it("uses the retained-output primary key for hydration", () => {
    withQueryPlanDb(({ db, logger, thread }) => {
      const now = 1_800_000_000_000;
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "item/completed", {
          createdAt: now,
          data: {
            item: {
              aggregatedOutput: "x".repeat(
                COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS + 1,
              ),
              id: "retained-hydration-plan",
              type: "commandExecution",
            },
          },
          itemId: "retained-hydration-plan",
          itemKind: "commandExecution",
          turnId: "turn_retained_hydration_plan",
        }),
      ]);
      const [stored] = listStoredEventRows(db, { threadId: thread.id });

      if (!stored) throw new Error("Expected retained hydration event");
      logger.clear();
      hydrateRetainedEventOutputRows(db, [stored], now);

      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "all" &&
            fields.sql.includes('from "retained_event_outputs"') &&
            fields.sql.includes('"event_id" in'),
        ),
        "sqlite_autoindex_retained_event_outputs_1",
        [stored.id, now],
      );
    });
  });

  it("uses the expiry and primary-key indexes for bounded cleanup", () => {
    withQueryPlanDb(({ db, logger, thread }) => {
      const now = 1_800_000_000_000;
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "item/completed", {
          createdAt: now,
          data: {
            item: {
              aggregatedOutput: "x".repeat(
                COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS + 1,
              ),
              id: "retained-expiry-plan",
              type: "commandExecution",
            },
          },
          itemId: "retained-expiry-plan",
          itemKind: "commandExecution",
          turnId: "turn_retained_expiry_plan",
        }),
      ]);
      const [stored] = listStoredEventRows(db, { threadId: thread.id });

      if (!stored) throw new Error("Expected retained expiry event");
      const expiredAtOrBefore = Number.MAX_SAFE_INTEGER;
      logger.clear();
      deleteExpiredRetainedEventOutputs(db, { expiredAtOrBefore, limit: 1 });

      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "all" &&
            fields.sql.includes('from "retained_event_outputs"') &&
            fields.sql.includes(
              'order by "retained_event_outputs"."expires_at"',
            ),
        ),
        "retained_event_outputs_expiry_idx",
        [expiredAtOrBefore, 1],
      );
      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "run" &&
            fields.sql.startsWith('delete from "retained_event_outputs"'),
        ),
        "sqlite_autoindex_retained_event_outputs_1",
        [stored.id],
      );
    });
  });

  it("uses thread-indexed lookup without scanning events for archived retained output cleanup", () => {
    withQueryPlanDb(({ db, logger, thread }) => {
      const now = 1_800_000_000_000;
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "item/completed", {
          createdAt: now,
          data: {
            item: {
              aggregatedOutput: "x".repeat(
                COMPLETED_EVENT_OUTPUT_TRUNCATION_THRESHOLD_CHARS + 1,
              ),
              id: "retained-archived-plan",
              type: "commandExecution",
            },
          },
          itemId: "retained-archived-plan",
          itemKind: "commandExecution",
          turnId: "turn_retained_archived_plan",
        }),
      ]);
      const [stored] = listStoredEventRows(db, { threadId: thread.id });

      if (!stored) throw new Error("Expected retained archived event");
      db.$client
        .prepare("UPDATE threads SET archived_at = ? WHERE id = ?")
        .run(now, thread.id);
      const archivedBefore = Number.MAX_SAFE_INTEGER;
      logger.clear();
      deleteArchivedRetainedEventOutputs(db, { archivedBefore, limit: 1 });

      const discovery = findOnlyDebugLog(
        logger,
        (fields) =>
          fields.operation === "all" &&
          fields.sql.includes("FROM threads AS t") &&
          fields.sql.includes("retained_event_outputs AS r"),
      );

      assertEmittedQueryPlanUsesIndex(
        db,
        discovery,
        "threads_archived_status_idx",
        [archivedBefore, 1],
      );
      assertEmittedQueryPlanUsesIndex(
        db,
        discovery,
        "retained_event_outputs_thread_event_idx",
        [archivedBefore, 1],
      );
      expect(
        queryPlanDetails(db, discovery.fields.sql, [archivedBefore, 1]),
      ).not.toContain("events");

      assertEmittedQueryPlanUsesIndex(
        db,
        findOnlyDebugLog(
          logger,
          (fields) =>
            fields.operation === "run" &&
            fields.sql.startsWith('delete from "retained_event_outputs"'),
        ),
        "sqlite_autoindex_retained_event_outputs_1",
        [stored.id],
      );
    });
  });

  it("pins maintenance discovery to the typed sequence index", () => {
    withQueryPlanDb(({ db, thread }) => {
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "turn/diff/updated", {
          turnId: "pruning-turn",
          createdAt: 1,
        }),
      ]);

      const statements = captureStatements(db, () => {
        advanceThreadPruning(db, "turn-diffs");
      });

      const discovery = statements.find((statement) =>
        statement.sql.includes(
          "FROM events INDEXED BY events_thread_type_sequence_idx",
        ),
      );

      expect(discovery).toBeDefined();

      if (!discovery) throw new Error("Missing maintenance discovery query");
      expect(queryPlanDetails(db, discovery.sql, discovery.params)).toContain(
        "USING INDEX events_thread_type_sequence_idx",
      );
      expect(discovery.sql).toContain("LIMIT ?");
    });
  });

  it("bounds delta support probes with the consolidated scope index", () => {
    withQueryPlanDb(({ db, logger, thread }) => {
      const turnId = "turn_resolved_delta_query_plan";
      const itemId = "call_resolved_delta_query_plan";
      insertThreadEvents(db, [
        makeEventInput(thread.id, 1, "item/commandExecution/outputDelta", {
          turnId,
          itemId,
          parentToolCallId: "parent",
          data: { output: "first", parentToolCallId: "parent" },
        }),
        makeEventInput(thread.id, 2, "item/commandExecution/outputDelta", {
          turnId,
          itemId,
          parentToolCallId: "parent",
          data: { output: "second", parentToolCallId: "parent" },
        }),
        makeEventInput(thread.id, 3, "item/completed", {
          turnId,
          itemId,
          itemKind: "commandExecution",
          parentToolCallId: "parent",
          data: {
            item: {
              aggregatedOutput: "firstsecond",
              id: itemId,
              parentToolCallId: "parent",
              type: "commandExecution",
            },
          },
        }),
      ]);
      logger.clear();

      const statements = captureStatements(db, () => {
        expect(advanceThreadPruning(db, "resolved-items").removed).toBe(1);
      });

      const discovery = statements.find((statement) =>
        statement.sql.includes("WITH candidate_ids AS MATERIALIZED"),
      );

      if (!discovery)
        throw new Error("Missing typed delta candidate discovery");

      const discoveryPlan = queryPlanDetails(
        db,
        discovery.sql,
        discovery.params,
      );

      expect(
        discoveryPlan.match(
          /USING COVERING INDEX events_thread_type_sequence_idx/gu,
        ),
      ).toHaveLength(4);
      expect(discoveryPlan).toContain("USING INTEGER PRIMARY KEY (rowid=?)");
      expect(discoveryPlan).not.toContain("events_thread_sequence_idx");

      const supportQueries = statements.filter((statement) =>
        /from events indexed by events_thread_turn_type_item_sequence_idx/i.test(
          statement.sql,
        ),
      );

      expect(supportQueries.length).toBeGreaterThan(0);

      for (const statement of supportQueries) {
        expect(queryPlanDetails(db, statement.sql, statement.params)).toContain(
          "USING INDEX events_thread_turn_type_item_sequence_idx",
        );
        expect(statement.sql).toMatch(/LIMIT \?/i);
      }

      const pruneQuery = findOnlyDebugLog(
        logger,
        (fields) =>
          fields.operation === "run" &&
          fields.sql.startsWith("DELETE FROM events"),
      );

      expect(pruneQuery.fields.sql).toContain("WHERE id IN");
      expect(pruneQuery.fields.bindingArgumentCount).toBeLessThanOrEqual(500);
      expect(pruneQuery.fields.sql).not.toContain("json_extract");
    });
  });

  it("discovers token usage keepers without reading payloads or computing unused byte totals", () => {
    withQueryPlanDb(({ db, thread }) => {
      insertThreadEvents(
        db,
        [1, 2].map((sequence) =>
          makeEventInput(thread.id, sequence, "thread/tokenUsage/updated", {
            turnId: "usage-turn",
            data: { tokenUsage: { modelContextWindow: 200000 } },
          }),
        ),
      );
      advanceThreadPruning(db, "usage");
      advanceThreadPruning(db, "usage");

      const statements = captureStatements(db, () => {
        const result = advanceThreadPruning(db, "usage");
        expect(result.scanned).toBe(2);
        expect(result.removed).toBe(0);
        expect(result.removedBytes).toBe(0);
        expect(result.cursor.latestRootSequence).toBe(2);
      });

      for (const statement of statements) {
        const instructions = db.$client
          .prepare<SqliteParameter[], { p4: string | null }>(
            `EXPLAIN ${statement.sql}`,
          )
          .all(...statement.params);

        expect(
          instructions.filter((row) => /^(json_|sum\()/u.test(row.p4 ?? "")),
        ).toEqual([]);
      }
    });
  });

  it.each([
    {
      eventType: "thread/contextWindowUsage/updated" as const,
      prune: pruneContextWindowUsageEventsInTransaction,
    },
    {
      eventType: "thread/tokenUsage/updated" as const,
      prune: pruneTokenUsageEventsInTransaction,
    },
  ])(
    "bounds the outer $eventType deletion to candidate primary keys",
    ({ eventType, prune }) => {
      withQueryPlanDb(({ db, thread }) => {
        insertThreadEvents(
          db,
          Array.from({ length: 32 }, (_, index) =>
            makeEventInput(thread.id, index + 1, eventType, {
              turnId: "usage-delete-plan",
            }),
          ),
        );
        const rows = listStoredEventRows(db, { threadId: thread.id });

        const statements = captureStatements(db, () => {
          expect(
            prune(db, {
              afterSequence: 0,
              candidateIds: rows.map((row) => row.id),
              threadId: thread.id,
              throughSequence: 32,
              usageKeepers: {
                latestContextSequence: 0,
                latestRootSequence: 31,
              },
            }),
          ).toBe(30);
        });

        expect(
          listStoredEventRows(db, { threadId: thread.id }).map(
            (row) => row.sequence,
          ),
        ).toEqual([31, 32]);

        const deletion = statements.find((statement) =>
          statement.sql.startsWith("DELETE FROM events"),
        );

        if (!deletion) throw new Error("Missing usage snapshot deletion");
        expect(deletion.params.length).toBeGreaterThan(0);

        const plan = db.$client
          .prepare<SqliteParameter[], QueryPlanRow>(
            `EXPLAIN QUERY PLAN ${deletion.sql}`,
          )
          .all(...deletion.params);

        expect(plan.length).toBeGreaterThan(0);

        expect(
          plan.find(
            (row) =>
              row.parent === 0 && row.detail.startsWith("SEARCH events "),
          )?.detail,
        ).toBe("SEARCH events USING INDEX sqlite_autoindex_events_1 (id=?)");
      });
    },
  );

  it("rescans only state rows newer than the cached scan watermark", () => {
    withQueryPlanDb(({ db, project, thread }) => {
      const otherThread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const stateEvents = (sequenceStart: number) =>
        [thread, otherThread].flatMap((stateThread, threadIndex) =>
          Array.from({ length: 64 }, (_, index) =>
            makeEventInput(
              stateThread.id,
              sequenceStart + index,
              index === 0 && sequenceStart === 1
                ? "thread/goal/updated"
                : "thread/extensionState/updated",
              {
                data:
                  index === 0 && sequenceStart === 1
                    ? { goal: `goal-${threadIndex}` }
                    : { kind: "other-plugin/state", payload: { index } },
              },
            ),
          ),
        );

      insertThreadEvents(db, stateEvents(1));

      const lookup = () =>
        captureStatements(db, () => {
          expect(
            listLatestThreadStateEventRowsByThreadIds(db, {
              threadIds: [thread.id, otherThread.id],
              kind: "provider-codex/goal",
            }).map((row) => row.sequence),
          ).toEqual([1, 1]);
        }).find((entry) => entry.sql.includes("after_sequence"));

      const cold = lookup();
      insertThreadEvents(db, stateEvents(65));
      const warm = lookup();

      if (!cold || !warm) {
        throw new Error("Expected the latest-thread-state scan SQL");
      }

      expect(cold.params).toContain(
        JSON.stringify([
          [thread.id, -1],
          [otherThread.id, -1],
        ]),
      );
      expect(warm.params).toContain(
        JSON.stringify([
          [thread.id, 64],
          [otherThread.id, 64],
        ]),
      );

      const details = queryPlanDetails(db, warm.sql, warm.params);
      expect(
        details.match(
          /USING COVERING INDEX events_thread_state_thread_sequence_idx \(thread_id=\? AND sequence>\?\)/gu,
        ),
      ).toHaveLength(1);
      expect(details).not.toMatch(
        /USING (?:COVERING )?INDEX events_thread_sequence_idx/u,
      );
      expect(details).not.toContain("USE TEMP B-TREE");
    });
  });

  it("serves the thread-list pending probe from its covering index without a GROUP BY sort", () => {
    withQueryPlanDb(({ db }) => {
      const captured = captureStatements(db, () => {
        listThreadsWithPendingInteractionState(db, { includeHidden: false });
      });

      const statement = captured.find(
        (entry) =>
          entry.sql.includes('from "threads"') &&
          entry.sql.includes("pending_interactions"),
      );

      if (!statement) throw new Error("Expected the thread-list SQL");
      const details = queryPlanDetails(db, statement.sql, statement.params);
      expect(details).toContain(
        "USING COVERING INDEX pending_interactions_thread_status_created_idx",
      );
      expect(details).not.toContain("USE TEMP B-TREE FOR GROUP BY");
    });
  });

  it("drops redundant events indexes after creating their consolidated replacement", () => {
    withQueryPlanDb(({ db }) => {
      const indexNames = db.$client
        .prepare<[], { name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'events'",
        )
        .all()
        .map((row) => row.name);

      expect(indexNames).toContain("events_thread_turn_type_item_sequence_idx");
      expect(indexNames).toContain("events_completed_item_truncation_idx");
      expect(indexNames).not.toContain("events_thread_turn_sequence_idx");
      expect(indexNames).not.toContain("events_thread_item_id_sequence_idx");
      expect(indexNames).not.toContain(
        "events_thread_turn_type_item_kind_item_idx",
      );

      const [statement] = captureStatements(db, () =>
        listItemEventSpansByItems(db, {
          threadId: "query-plan-thread",
          items: ["turn-1", "turn-2"].map((turnId) => ({
            itemId: turnId,
            scopeKind: "turn",
            turnId,
          })),
        }),
      );

      expect(queryPlanDetails(db, statement!.sql, statement!.params)).toContain(
        "events_thread_turn_type_item_sequence_idx",
      );
    });
  });

  it("looks up client turn request rows via thread/type/sequence index without a temp B-tree", () => {
    withQueryPlanDb(({ db, thread }) => {
      const requestId = "creq_23456789aa" as ClientTurnRequestId;

      const captured = captureStatements(db, () => {
        expect(
          listStoredTurnInputAcceptedRowsByClientRequestIds(db, {
            afterSequence: 0,
            clientRequestIds: [requestId],
            threadId: thread.id,
          }),
        ).toEqual([]);
        expect(
          listStoredTurnRejectedRowsByClientRequestIds(db, {
            afterSequence: 0,
            clientRequestIds: [requestId],
            threadId: thread.id,
          }),
        ).toEqual([]);
      });

      expect(captured).toHaveLength(2);

      for (const query of captured) {
        const details = queryPlanDetails(db, query.sql, query.params);
        expect(details).toContain(
          "SEARCH events USING INDEX events_thread_type_sequence_idx (thread_id=? AND type=? AND sequence>?)",
        );
        expect(details).not.toContain("TEMP B-TREE");
      }
    });
  });

  it("checks outline cross-turn state through the covering partial item-kind index", () => {
    withQueryPlanDb(({ db, thread }) => {
      const captured = captureStatements(db, () => {
        getStoredConversationOutlineProjectionState(db, {
          classificationSequenceStart: 0,
          sequenceStart: 0,
          summaryCompactionDeltaThreshold: 100,
          threadId: thread.id,
        });
      });

      const crossTurnQuery = captured.find((query) =>
        query.sql.includes("events_thread_type_item_kind_sequence_idx"),
      );

      if (!crossTurnQuery) {
        throw new Error("Expected outline crossTurnState query");
      }

      const details = queryPlanDetails(
        db,
        crossTurnQuery.sql,
        crossTurnQuery.params,
      );

      expect(details).toContain(
        "USING COVERING INDEX events_thread_type_item_kind_sequence_idx",
      );
      expect(details).not.toContain("TEMP B-TREE");
    });
  });

  it("prunes stored provider model catalogs through the primary-key prefix", () => {
    withQueryPlanDb(({ db, host, logger }) => {
      const pruneWorkspaceRowsFetchedBefore = 10_000;
      logger.clear();
      replaceStoredProviderModelCatalog(db, {
        row: {
          hostId: host.id,
          providerId: "acp-pi-acp",
          scopeKey: "/w/current",
          fingerprint: "catalog-prune-plan",
          modelsJson: "[]",
          selectedOnlyModelsJson: "[]",
          fetchedAt: 20_000,
        },
        pruneWorkspaceRowsFetchedBefore,
      });

      const prune = findOnlyDebugLog(
        logger,
        (fields) =>
          fields.operation === "run" &&
          fields.sql.startsWith('delete from "provider_model_catalogs"'),
      );

      const pruneParams = [
        host.id,
        "acp-pi-acp",
        "",
        pruneWorkspaceRowsFetchedBefore,
      ];

      expect(prune.fields.bindingArgumentCount).toBe(pruneParams.length);
      const pruneDetails = queryPlanDetails(db, prune.fields.sql, pruneParams);
      expect(pruneDetails).toMatch(
        /USING (COVERING )?INDEX sqlite_autoindex_provider_model_catalogs_1 \(host_id=\? AND provider_id=\?\)/u,
      );
      expect(pruneDetails).not.toMatch(/SCAN provider_model_catalogs/u);
    });
  });
});
