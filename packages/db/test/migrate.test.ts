import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defaultAppSettings } from "@omnyo/domain";
import {
  createConnection,
  createProject,
  createThread,
  deleteArchivedRetainedEventOutputs,
  getAppKeybindingOverrides,
  getAppSettings,
  migrate,
  noopNotifier,
  upsertHost,
  type DbConnection,
  type MigrationWarningLogger,
} from "../src/index.js";
import { publishedMigrationWhensByTag } from "../src/migration-history.js";
import { queueTestMessage } from "./helpers/event-fixtures.js";
import {
  createMigratedConnection,
  prepareMigratedConnectionTemplate,
} from "./helpers/migrated-connection.js";
import {
  addColumnIfMissing,
  dropColumnIfPresent,
  dropColumnsIfPresent,
  dropIdleLifecycleIndexes,
  dropIndexes,
  dropMarketplaceSourceGitSubdirectoryColumn,
  dropPluginEnabledFollowsDefaultColumn,
  dropQueuedMessageEditHeldUntilColumn,
  dropReplayCreatedTables,
  dropTables,
  hasTableColumn,
  listTableColumnNames,
  rewindMultiUserTeams,
  rewindThreadPruningWork,
  runMigrationSqlFile,
  withDb,
} from "./helpers/rewind.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

function drizzleMigrationPath(fileName: string): string {
  return resolve(__dirname, "..", "drizzle", fileName);
}

function runMigration(db: DbConnection, fileName: string): void {
  runMigrationSqlFile(db, drizzleMigrationPath(fileName));
}

function allRows<TRow>(
  db: DbConnection,
  sql: string,
  ...params: unknown[]
): TRow[] {
  return db.$client.prepare<unknown[], TRow>(sql).all(...params);
}

function getRow<TRow>(
  db: DbConnection,
  sql: string,
  ...params: unknown[]
): TRow | undefined {
  return db.$client.prepare<unknown[], TRow>(sql).get(...params);
}

function runSql(db: DbConnection, sql: string, ...params: unknown[]): void {
  db.$client.prepare(sql).run(...params);
}

function requirePublishedMigrationWhen(tag: string): number {
  const when = publishedMigrationWhensByTag.get(tag);

  if (when === undefined) {
    throw new Error(`No published migration timestamp for ${tag}`);
  }

  return when;
}

const latestMigrationWhen = Math.max(
  ...(
    JSON.parse(
      readFileSync(
        resolve(__dirname, "../drizzle/meta/_journal.json"),
        "utf-8",
      ),
    ) as { entries: { when: number }[] }
  ).entries.map((entry) => entry.when),
);

const MIGRATION_WHEN = {
  closedSessionPruneIndexes: requirePublishedMigrationWhen(
    "0002_closed_session_prune_indexes",
  ),
  threadPinning: 1779990051923,
  operationStateBackfill: 1780687798957,
  eventProducerColumns: 1780692763264,
  terminalSessionRuntimeStateHonesty: 1780718665310,
  hostDaemonSessionObservability: 1780719536955,
  threadTypeRemoval: 1780973302146,
  threadSearch: 1781660000001,
  threadSearchRowidFts: 1781660000002,
  legacyExperiments: 1781299832942,
  environmentProvisioning: 1789075667774,
  machineProviders: 1789081162875,
  eventLargeValues: 1781403656069,
  eventLargeValuesRestore: 1781557200000,
  cleanupModeDrop: 1781557300000,
  stopRequestedAtDrop: 1781557400000,
  cleanupRequestedAtDrop: 1781557500000,
  threadSourceOrigin: 1781660000000,
  threadSectionsRepair: 1784257485616,
  permissionModes: 1784311522462,
  eventParentToolCall: 1787181956957,
} as const;

const rowidThreadSearchMigrationHash =
  "025358fe89253aec7f5bd970dc3eb88d0e834f0d58fb9d75329a5d39899340f4";

const eventParentToolCallPreJsonValidMigrationHash =
  "79d39e7b68d1db8ba02614fe4cc227cc0c154d77c7183f2e37ed2d8475412993";

const eventLargeValuesPreOptimizationHash =
  "bc111f5134183c37cf135af70231ec5a79823f9868818fdd8377e1ab3c05a23f";

function readIndexNames(db: DbConnection, tableName: string): string[] {
  return allRows<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ? ORDER BY name",
    tableName,
  ).map((row) => row.name);
}

function readTableNames(db: DbConnection): string[] {
  return allRows<{ name: string }>(
    db,
    "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
  ).map((row) => row.name);
}

function readLatestAppliedMigrationCreatedAt(db: DbConnection): number {
  const createdAt = getRow<{ createdAt: number | null }>(
    db,
    "SELECT MAX(created_at) AS createdAt FROM __drizzle_migrations",
  )?.createdAt;

  if (typeof createdAt !== "number") {
    throw new Error("Expected at least one applied migration timestamp");
  }

  return createdAt;
}

function readAppliedMigrationCreatedAts(db: DbConnection): number[] {
  return allRows<{ createdAt: number }>(
    db,
    "SELECT created_at AS createdAt FROM __drizzle_migrations ORDER BY created_at",
  ).map((row) => row.createdAt);
}

function replaceAppliedMigrationHash(
  db: DbConnection,
  createdAt: number,
  hash: string,
): void {
  runSql(
    db,
    "DELETE FROM __drizzle_migrations WHERE created_at = ?",
    createdAt,
  );
  runSql(
    db,
    "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
    hash,
    createdAt,
  );
}

function restoreWideExperimentsTable(db: DbConnection): void {
  if (!hasTableColumn(db, "system_experiments", "key")) return;

  db.$client.exec(`
    CREATE TABLE __wide_system_experiments (
      id text PRIMARY KEY NOT NULL,
      claude_code_mock_cli_traffic integer NOT NULL,
      new_onboarding integer DEFAULT false NOT NULL,
      tools_hub integer DEFAULT false NOT NULL,
      updated_at integer NOT NULL
    );
    INSERT INTO __wide_system_experiments (
      id, claude_code_mock_cli_traffic, new_onboarding, tools_hub, updated_at
    ) VALUES (
      'current',
      COALESCE((SELECT value FROM system_experiments WHERE key = 'claudeCodeMockCliTraffic'), false),
      COALESCE((SELECT value FROM system_experiments WHERE key = 'newOnboarding'), false),
      COALESCE((SELECT value FROM system_experiments WHERE key = 'toolsHub'), false),
      COALESCE((SELECT MAX(updated_at) FROM system_experiments), 0)
    );
    DROP TABLE system_experiments;
    ALTER TABLE __wide_system_experiments RENAME TO system_experiments;
  `);
}

function dropThreadSectionSchema(db: DbConnection): void {
  dropIndexes(db, [
    "threads_folder_archived_deleted_idx",
    "threads_section_archived_deleted_idx",
  ]);
  dropColumnIfPresent(db, "threads", "section_id");
  dropTables(db, ["thread_sections"]);
}

function dropEventToolNameColumn(db: DbConnection): void {
  dropTables(db, [
    "provider_model_catalogs",
    "ui_preference_defaults",
    "ui_preferences",
    "retained_event_outputs",
    "thread_conversation_outlines",
    "deferred_thread_messages",
  ]);
  dropIndexes(db, [
    "events_delegating_item_lookup_idx",
    "events_plan_steps_thread_sequence_idx",
  ]);
  dropColumnIfPresent(db, "events", "tool_name", {
    pragma: "table_xinfo",
    preDropSql:
      "DROP INDEX IF EXISTS events_todo_tool_call_thread_tool_sequence_idx",
  });
}

function dropEventParentToolCallIdColumn(db: DbConnection): void {
  dropEventToolNameColumn(db);
  dropColumnIfPresent(db, "events", "parent_tool_call_id", {
    preDropSql:
      "DROP INDEX IF EXISTS events_parent_tool_call_thread_parent_sequence_idx",
  });
}

function dropQueuedMessageAttemptColumns(db: DbConnection): void {
  dropColumnsIfPresent(db, "queued_thread_messages", [
    "failure_count",
    "next_attempt_at",
  ]);
}

function rewindEnvironmentProvisioningMigration(db: DbConnection): void {
  dropIdleLifecycleIndexes(db);
  rewindThreadPruningWork(db);
  dropPluginEnabledFollowsDefaultColumn(db);
  dropQueuedMessageEditHeldUntilColumn(db);
  dropMarketplaceSourceGitSubdirectoryColumn(db);
  db.$client.exec(`
    DROP TRIGGER IF EXISTS threads_lifecycle_owner_insert;
    DROP TRIGGER IF EXISTS threads_lifecycle_owner_immutable;
  `);
  dropIndexes(db, [
    "threads_lifecycle_owner_idx",
    "environments_provider_lifecycle_idx",
    "environments_owner_thread_idx",
    "environments_claim_idx",
  ]);
  dropColumnIfPresent(db, "threads", "lifecycle_owner_thread_id");

  const envColumns = listTableColumnNames(db, "environments");

  for (const column of envColumns) {
    if (
      [
        "owner_thread_id",
        "attempt",
        "claim_path",
        "status_message",
        "pending_log",
      ].includes(column) ||
      column === "replaced_environment_id"
    ) {
      db.$client.exec(`ALTER TABLE environments DROP COLUMN ${column}`);
    }
  }

  if (hasTableColumn(db, "threads", "startup_context")) {
    db.$client.exec(
      "ALTER TABLE threads RENAME COLUMN startup_context TO pending_start_context",
    );
  }
}

function dropQueueReworkSchema(db: DbConnection): void {
  dropQueuedMessageAttemptColumns(db);
  rewindEnvironmentProvisioningMigration(db);
  dropIndexes(db, [
    "queued_thread_messages_due_idx",
    "queued_thread_messages_wait_holder_idx",
  ]);
  dropColumnsIfPresent(db, "queued_thread_messages", [
    "system_notice",
    "send_at",
    "waiting_on",
    "wait_holder",
    "failure_reason",
    "payload_kind",
    "retry_of_turn_request_id",
    "retry_attempt",
    "retry_reason",
    "origin",
    "origin_plugin_id",
    "requested_by_initiator",
    "requested_by_thread_id",
  ]);
  dropColumnIfPresent(db, "threads", "pending_start_context");
}

function rewindEnvironmentRowFactsMigration(db: DbConnection): void {
  rewindEnvironmentProvisioningMigration(db);
  dropColumnsIfPresent(db, "environments", [
    "provider_owns_path",
    "is_worktree",
  ]);
}

function rewindMachineProvidersMigration(db: DbConnection): void {
  rewindThreadPruningWork(db);
  dropQueuedMessageEditHeldUntilColumn(db);
  dropMarketplaceSourceGitSubdirectoryColumn(db);
  dropTables(db, [
    "ui_preference_defaults",
    "thread_pruning_cursors",
    "project_attachment_threads",
    "project_attachments",
    "project_attachment_backfills",
    "environment_variables",
    "thread_plugin_metadata",
    "provider_model_catalogs",
    "environment_hook_operations",
  ]);
  dropColumnsIfPresent(db, "queued_thread_messages", [
    "origin",
    "origin_plugin_id",
    "requested_by_initiator",
    "requested_by_thread_id",
  ]);
  dropIndexes(db, ["threads_project_id_idx", "hosts_live_launch_key_idx"]);
  dropColumnIfPresent(db, "project_sources", "owns_path");
  dropIdleLifecycleIndexes(db);
  dropColumnsIfPresent(db, "hosts", [
    "machine_provider_id",
    "launch_key",
    "machine_inputs",
    "machine_attempt",
    "pending_log",
    "machine_operation_id",
    "server_access_provider_id",
    "server_access_grant_id",
    "resource",
    "phase",
    "suspended_at",
    "status_message",
    "suspend_retry_at",
    "idle_since",
    "remove_retry_at",
    "teardown_attempt",
    "teardown_status",
  ]);
  addColumnIfMissing(
    db,
    "host_daemon_sessions",
    "host_type",
    "host_type text NOT NULL DEFAULT 'persistent'",
  );
  runSql(
    db,
    "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
    MIGRATION_WHEN.machineProviders,
  );
}

function rewindEnvironmentProvidersMigration(db: DbConnection): void {
  rewindMachineProvidersMigration(db);
  rewindEnvironmentProvisioningMigration(db);
  dropTables(db, [
    "machine_workspace_setups",
    "environment_setup_outcomes",
    "environment_launches",
  ]);
  dropIndexes(db, ["environments_project_host_path_idx"]);
  addColumnIfMissing(
    db,
    "hosts",
    "type",
    "type text NOT NULL DEFAULT 'persistent'",
  );
  dropColumnsIfPresent(db, "environments", [
    "environment_provider_plugin_id",
    "canonical_path",
    "retire_at",
    "teardown_attempt",
    "teardown_status",
    "teardown_message",
    "resource",
  ]);
  addColumnIfMissing(
    db,
    "environments",
    "managed",
    "managed integer NOT NULL DEFAULT 0",
  );
  addColumnIfMissing(
    db,
    "environments",
    "destroy_attempt_id",
    "destroy_attempt_id text",
  );
  addColumnIfMissing(
    db,
    "environments",
    "retire_requested_at",
    "retire_requested_at integer",
  );
  addColumnIfMissing(
    db,
    "environments",
    "workspace_provision_type",
    "workspace_provision_type text NOT NULL DEFAULT 'unmanaged'",
  );
  addColumnIfMissing(
    db,
    "environments",
    "is_worktree",
    "is_worktree integer NOT NULL DEFAULT 0",
  );

  if (!hasTableColumn(db, "environments", "environment_provider_id")) return;
  runSql(
    db,
    `UPDATE environments
       SET workspace_provision_type = 'managed-worktree',
           managed = 1,
           base_branch = COALESCE(
             json_extract(environment_provider_selection, '$.inputs.branch.name'),
             base_branch
           )
     WHERE environment_provider_id = 'git-worktree'`,
  );
  runSql(
    db,
    `UPDATE environments
       SET workspace_provision_type = 'personal', managed = 1
     WHERE environment_provider_id = 'personal-workspace'`,
  );
  dropIndexes(db, ["environments_provider_instance_idx"]);
  dropColumnsIfPresent(db, "environments", [
    "environment_provider_id",
    "environment_provider_selection",
    "environment_provider_instance_key",
  ]);
  db.$client.exec(
    "CREATE UNIQUE INDEX environments_project_host_path_idx ON environments (project_id, host_id, path)",
  );
}

function dropMarketplaceCatalogSchema(db: DbConnection): void {
  dropTables(db, ["plugin_marketplace_icons", "plugin_marketplaces"]);
  dropColumnsIfPresent(db, "plugins", [
    "catalog_marketplace_name",
    "source_git_range",
    "source_git_tag_prefix",
    "source_git_resolved_tag",
  ]);
}

function dropRewindAddedTables(db: DbConnection): void {
  dropReplayCreatedTables(db);
  rewindEnvironmentRowFactsMigration(db);
  rewindEnvironmentProvidersMigration(db);
  dropMarketplaceCatalogSchema(db);
  dropEventParentToolCallIdColumn(db);
  dropQueueReworkSchema(db);
  dropTables(db, [
    "thread_conversation_outlines",
    "thread_tabs",
    "automation_runs",
    "automations",
    "app_theme",
    "app_settings",
    "app_settings_values",
    "plugin_state_snapshots",
    "plugin_artifacts",
    "plugin_catalog",
    "marketplaces",
    "plugins",
    "plugin_kv",
    "plugin_settings",
    "plugin_schedules",
  ]);
  dropColumnIfPresent(db, "hosts", "last_rejected_protocol_version");
  dropColumnIfPresent(db, "hosts", "max_permission_mode");
  dropColumnIfPresent(db, "environments", "retire_requested_at");
  dropColumnIfPresent(db, "plugin_artifacts", "git_checkout_root");
  dropThreadSectionSchema(db);
  restoreWideExperimentsTable(db);
  dropColumnsIfPresent(db, "system_experiments", [
    "plugins",
    "bb_connect",
    "multi_machine",
    "thread_splits",
    "side_chat_plugin",
    "tools_hub",
    "new_onboarding",
  ]);
  dropColumnsIfPresent(db, "app_settings", [
    "steer_active_thread_on_enter",
    "onboarding_completed_at",
  ]);
  dropIndexes(db, [
    "threads_search_rank_idx",
    "threads_origin_plugin_archived_idx",
  ]);
  dropColumnsIfPresent(db, "threads", ["visibility", "origin_plugin_id"]);
  dropColumnIfPresent(db, "projects", "git_remote_url");
}

function restoreLegacyThreadOriginColumn(db: DbConnection): void {
  addColumnIfMissing(db, "threads", "child_origin", "COLUMN child_origin text");
}

function rewindLegacyEnvironmentAndPluginArtifacts(db: DbConnection): void {
  rewindEnvironmentRowFactsMigration(db);
  rewindEnvironmentProvidersMigration(db);
  addColumnIfMissing(
    db,
    "system_experiments",
    "plugins",
    "`plugins` integer DEFAULT false NOT NULL",
  );

  if (listTableColumnNames(db, "app_settings").length === 0) {
    db.$client.exec(`
      CREATE TABLE app_settings (
        id text PRIMARY KEY NOT NULL,
        caffeinate integer DEFAULT false NOT NULL,
        show_keyboard_hints integer DEFAULT true NOT NULL,
        show_unhandled_provider_events integer DEFAULT false NOT NULL,
        codex_memory_enabled integer DEFAULT true NOT NULL,
        claude_code_memory_enabled integer DEFAULT true NOT NULL,
        codex_subagents_disabled integer DEFAULT false NOT NULL,
        claude_code_subagents_disabled integer DEFAULT false NOT NULL,
        claude_code_workflows_disabled integer DEFAULT false NOT NULL,
        keybinding_overrides text DEFAULT '[]' NOT NULL,
        updated_at integer NOT NULL
      );
    `);
  }

  dropColumnsIfPresent(db, "system_experiments", [
    "side_chat_plugin",
    "tools_hub",
    "new_onboarding",
  ]);
  dropColumnsIfPresent(db, "app_settings", [
    "steer_active_thread_on_enter",
    "onboarding_completed_at",
  ]);
  dropTables(db, ["app_settings_values"]);
  dropColumnIfPresent(db, "hosts", "max_permission_mode");
  dropColumnIfPresent(db, "environments", "retire_requested_at");
  dropColumnIfPresent(db, "plugin_artifacts", "git_checkout_root");
  dropMarketplaceCatalogSchema(db);
  dropEventParentToolCallIdColumn(db);
  dropQueueReworkSchema(db);
  restoreLegacyThreadOriginColumn(db);
}

function restoreEnvironmentCleanupRequestedAtColumn(db: DbConnection): void {
  addColumnIfMissing(
    db,
    "environments",
    "cleanup_requested_at",
    "COLUMN cleanup_requested_at integer",
  );
  db.$client.exec(
    "CREATE INDEX IF NOT EXISTS environments_cleanup_requested_idx ON environments (cleanup_requested_at)",
  );
}

function dropThreadSearchTables(db: DbConnection): void {
  db.$client.exec(`
    DROP TRIGGER IF EXISTS thread_search_segments_after_text_update;
    DROP TRIGGER IF EXISTS thread_search_segments_after_delete;
    DROP TRIGGER IF EXISTS thread_search_segments_after_insert;
  `);
  dropTables(db, ["thread_search_segments_fts", "thread_search_segments"]);
}

function dropLegacyThreadSourceOriginColumns(db: DbConnection): void {
  dropIndexes(db, ["threads_source_origin_idx"]);
  dropColumnsIfPresent(db, "threads", [
    "source_thread_id",
    "origin_kind",
    "child_origin",
  ]);
}

interface SeededLargeValueBackfillValues {
  commandOutput: string;
  firstDiff: string;
  secondDiff: string;
  toolResult: { body: string };
  webFetchResult: string;
  webSearchResult: string;
}

function seedEventLargeValueBackfill(
  db: DbConnection,
): SeededLargeValueBackfillValues {
  db.$client.exec(`
    INSERT INTO projects (id, name, created_at, updated_at)
    VALUES ('proj_large_value_backfill', 'Large Value Backfill', 1000, 1000);
    INSERT INTO threads (id, project_id, provider_id, latest_attention_at, created_at, updated_at)
    VALUES ('thr_large_value_backfill', 'proj_large_value_backfill', 'codex', 1000, 1000, 1000);
  `);

  const values: SeededLargeValueBackfillValues = {
    commandOutput: "command output ".repeat(48),
    toolResult: { body: "tool result ".repeat(48) },
    webFetchResult: "web fetch result ".repeat(40),
    webSearchResult: "web search result ".repeat(40),
    firstDiff: "first diff ".repeat(60),
    secondDiff: "second diff ".repeat(60),
  };

  const insert = db.$client.prepare<
    [string, number, string, string, string, number]
  >(
    `INSERT INTO events (id, thread_id, scope_kind, turn_id, sequence, type, item_id, item_kind, data, created_at)
     VALUES (?, 'thr_large_value_backfill', 'turn', 'turn_large_value_backfill', ?, 'item/completed', ?, ?, ?, ?)`,
  );

  const items: Array<[string, number, string, string, unknown, number]> = [
    [
      "evt_large_command_output",
      1,
      "cmd_large",
      "commandExecution",
      {
        id: "cmd_large",
        type: "commandExecution",
        aggregatedOutput: values.commandOutput,
      },
      2001,
    ],
    [
      "evt_large_tool_result",
      2,
      "tool_large",
      "toolCall",
      { id: "tool_large", type: "toolCall", result: values.toolResult },
      2002,
    ],
    [
      "evt_large_web_fetch",
      3,
      "web_fetch_large",
      "webFetch",
      {
        id: "web_fetch_large",
        type: "webFetch",
        resultText: values.webFetchResult,
      },
      2003,
    ],
    [
      "evt_large_web_search",
      4,
      "web_search_large",
      "webSearch",
      {
        id: "web_search_large",
        type: "webSearch",
        resultText: values.webSearchResult,
      },
      2004,
    ],
    [
      "evt_large_file_diffs",
      5,
      "file_large",
      "fileChange",
      {
        id: "file_large",
        type: "fileChange",
        changes: [
          { path: "a.ts", diff: values.firstDiff },
          { path: "b.ts", diff: "small diff" },
          { path: "c.ts", diff: values.secondDiff },
        ],
      },
      2005,
    ],
  ];

  for (const [id, sequence, itemId, itemKind, item, createdAt] of items) {
    insert.run(
      id,
      sequence,
      itemId,
      itemKind,
      JSON.stringify({ item }),
      createdAt,
    );
  }

  return values;
}

function markEventLargeValuesMigrationUnapplied(db: DbConnection): void {
  dropTables(db, ["event_large_values"]);
  runSql(db, "ALTER TABLE environments ADD COLUMN cleanup_mode text");
  restoreEnvironmentCleanupRequestedAtColumn(db);
  runSql(db, "ALTER TABLE threads ADD COLUMN stop_requested_at integer");
  dropThreadSectionSchema(db);
  runSql(
    db,
    "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
    MIGRATION_WHEN.eventLargeValues,
  );
  dropLegacyThreadSourceOriginColumns(db);
  dropThreadSearchTables(db);
}

function expectEventLargeValuesInline(
  db: DbConnection,
  values: SeededLargeValueBackfillValues,
): void {
  const item = (eventId: string) => {
    const row = getRow<{ data: string }>(
      db,
      "SELECT data FROM events WHERE id = ?",
      eventId,
    );

    if (!row) throw new Error(`Expected migrated event ${eventId}`);

    return JSON.parse(row.data).item;
  };

  const commandItem = item("evt_large_command_output");
  expect(commandItem.aggregatedOutput).toBe(values.commandOutput);
  expect(commandItem.truncation).toBeUndefined();

  const toolItem = item("evt_large_tool_result");
  expect(toolItem.result).toEqual(values.toolResult);
  expect(toolItem.truncation).toBeUndefined();

  const webFetchItem = item("evt_large_web_fetch");
  expect(webFetchItem.resultText).toBe(values.webFetchResult);
  expect(webFetchItem.truncation).toBeUndefined();

  const webSearchItem = item("evt_large_web_search");
  expect(webSearchItem.resultText).toBe(values.webSearchResult);
  expect(webSearchItem.truncation).toBeUndefined();

  expect(item("evt_large_file_diffs").changes).toEqual([
    { path: "a.ts", diff: values.firstDiff },
    { path: "b.ts", diff: "small diff" },
    { path: "c.ts", diff: values.secondDiff },
  ]);
}

const LEGACY_APP_SETTINGS_DDL = `
  CREATE TABLE app_settings (
    id text PRIMARY KEY NOT NULL,
    caffeinate integer DEFAULT false NOT NULL,
    show_keyboard_hints integer DEFAULT true NOT NULL,
    steer_active_thread_on_enter integer DEFAULT false NOT NULL,
    show_unhandled_provider_events integer DEFAULT false NOT NULL,
    codex_memory_enabled integer DEFAULT true NOT NULL,
    claude_code_memory_enabled integer DEFAULT true NOT NULL,
    codex_subagents_disabled integer DEFAULT false NOT NULL,
    claude_code_subagents_disabled integer DEFAULT false NOT NULL,
    claude_code_workflows_disabled integer DEFAULT false NOT NULL,
    keybinding_overrides text DEFAULT '[]' NOT NULL,
    onboarding_completed_at text,
    updated_at integer NOT NULL
  );
`;

const APP_SETTINGS_VALUES_DDL = `
  CREATE TABLE app_settings_values (
    key text PRIMARY KEY NOT NULL,
    value text NOT NULL,
    updated_at integer NOT NULL
  );
  CREATE TABLE projects (id text PRIMARY KEY NOT NULL, kind text NOT NULL);
  CREATE TABLE threads (id text PRIMARY KEY NOT NULL);
`;

const ONBOARDING_STAMP_FIXTURE = `
  ${APP_SETTINGS_VALUES_DDL}
  INSERT INTO projects (id, kind) VALUES ('proj_personal', 'personal');
`;

const LEGACY_PLUGINS_MARKETPLACES_DDL = `
  CREATE TABLE plugins (
    id text PRIMARY KEY NOT NULL,
    provenance text NOT NULL,
    marketplace_id text,
    marketplace_entry_id text,
    source text NOT NULL
  );
  CREATE TABLE marketplaces (
    id text PRIMARY KEY NOT NULL,
    source_kind text NOT NULL,
    location text NOT NULL,
    requested_git_ref text,
    catalog_json text,
    last_successful_refresh_at integer,
    last_attempted_refresh_at integer,
    last_error text,
    created_at integer NOT NULL,
    updated_at integer NOT NULL
  );
`;

describe("migrate", () => {
  beforeAll(() => {
    prepareMigratedConnectionTemplate();
  });

  it("adds retained outputs without rewriting events", () => {
    withDb(createMigratedConnection(), (db) => {
      const host = upsertHost(db, noopNotifier, {
        id: "host-retained-output-migration",
        name: "Migration Host",
      });

      const { project } = createProject(db, noopNotifier, {
        name: "Migration Project",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/retained-output-migration",
        },
      });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const eventData = JSON.stringify({ message: "existing event" });
      dropTables(db, [
        "provider_model_catalogs",
        "ui_preference_defaults",
        "ui_preferences",
        "retained_event_outputs",
      ]);
      runSql(
        db,
        `INSERT INTO events (id, thread_id, scope_kind, sequence, type, data, created_at)
         VALUES (?, ?, 'thread', 1, 'system/error', ?, 1234)`,
        "evt-retained-output-migration",
        thread.id,
        eventData,
      );

      runMigration(db, "0114_public_iron_lad.sql");

      expect(
        getRow<{ data: string }>(
          db,
          "SELECT data FROM events WHERE id = 'evt-retained-output-migration'",
        ),
      ).toEqual({ data: eventData });
      expect(readIndexNames(db, "retained_event_outputs")).toContain(
        "retained_event_outputs_expiry_idx",
      );
      expect(
        getRow<{
          childColumn: string;
          onDelete: string;
          parentColumn: string;
          parentTable: string;
        }>(
          db,
          `SELECT "table" AS parentTable, "from" AS childColumn, "to" AS parentColumn, on_delete AS onDelete
           FROM pragma_foreign_key_list('retained_event_outputs')`,
        ),
      ).toEqual({
        childColumn: "event_id",
        onDelete: "CASCADE",
        parentColumn: "id",
        parentTable: "events",
      });
    });
  });

  it("backfills the first checkout commit component for every artifact shape", () => {
    withDb(createConnection(":memory:"), (db) => {
      const commit = "d".repeat(40);
      db.$client.exec(`
        CREATE TABLE plugin_artifacts (
          id text PRIMARY KEY NOT NULL,
          source_kind text NOT NULL,
          git_resolved_commit text,
          path text NOT NULL
        );
      `);

      const insert = db.$client.prepare<
        [string, string, string | null, string]
      >(
        "INSERT INTO plugin_artifacts (id, source_kind, git_resolved_commit, path) VALUES (?, ?, ?, ?)",
      );

      insert.run("root", "git", commit, `/cache/repo/${commit}`);
      insert.run("nested", "git", commit, `/cache/repo/${commit}/plugins/a`);
      insert.run(
        "collision",
        "git",
        commit,
        `/cache/repo/${commit}/vendor/${commit}`,
      );
      insert.run(
        "windows",
        "git",
        commit,
        `C:\\cache\\repo\\${commit}\\plugins\\a`,
      );
      insert.run("npm", "npm", null, "/cache/npm/package/1.0.0");
      insert.run("unresolved-git", "git", null, "/cache/git/legacy");

      runMigration(db, "0094_mighty_polaris.sql");

      expect(
        allRows<{ id: string; root: string | null }>(
          db,
          "SELECT id, git_checkout_root AS root FROM plugin_artifacts ORDER BY id",
        ),
      ).toEqual([
        { id: "collision", root: `/cache/repo/${commit}` },
        { id: "nested", root: `/cache/repo/${commit}` },
        { id: "npm", root: null },
        { id: "root", root: `/cache/repo/${commit}` },
        { id: "unresolved-git", root: null },
        { id: "windows", root: `C:\\cache\\repo\\${commit}` },
      ]);
    });
  });

  it("backfills the retirement clock only for environments already retiring", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE environments (id text PRIMARY KEY NOT NULL, status text NOT NULL, updated_at integer NOT NULL);
        INSERT INTO environments (id, status, updated_at) VALUES
          ('env_retiring', 'retiring', 1234),
          ('env_ready', 'ready', 2345);
      `);

      runMigration(db, "0091_daffy_dark_phoenix.sql");

      expect(
        allRows<{ id: string; retireRequestedAt: number | null }>(
          db,
          "SELECT id, retire_requested_at AS retireRequestedAt FROM environments ORDER BY id",
        ),
      ).toEqual([
        { id: "env_ready", retireRequestedAt: null },
        { id: "env_retiring", retireRequestedAt: 1234 },
      ]);
    });
  });

  it("backfills each thread's status change time from its last update", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE threads (id text PRIMARY KEY NOT NULL, updated_at integer NOT NULL);
        INSERT INTO threads (id, updated_at) VALUES ('thr_old', 1234), ('thr_new', 2345);
      `);

      runMigration(db, "0169_thread_status_changed_at.sql");

      expect(
        allRows<{ id: string; statusChangedAt: number }>(
          db,
          "SELECT id, status_changed_at AS statusChangedAt FROM threads ORDER BY id",
        ),
      ).toEqual([
        { id: "thr_new", statusChangedAt: 2345 },
        { id: "thr_old", statusChangedAt: 1234 },
      ]);
    });
  });

  it("moves experiment columns into key/value rows without losing values", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE system_experiments (
          id text PRIMARY KEY NOT NULL,
          claude_code_mock_cli_traffic integer NOT NULL,
          new_onboarding integer DEFAULT false NOT NULL,
          tools_hub integer DEFAULT false NOT NULL,
          updated_at integer NOT NULL
        );
        INSERT INTO system_experiments VALUES ('current', true, false, true, 1234);
      `);

      runMigration(db, "0090_equal_reaper.sql");

      expect(
        allRows<{ key: string; updatedAt: number; value: number }>(
          db,
          "SELECT key, value, updated_at AS updatedAt FROM system_experiments ORDER BY key",
        ),
      ).toEqual([
        { key: "claudeCodeMockCliTraffic", updatedAt: 1234, value: 1 },
        { key: "newOnboarding", updatedAt: 1234, value: 0 },
        { key: "toolsHub", updatedAt: 1234, value: 1 },
      ]);
    });
  });

  it("moves app settings columns into key/value rows without losing values", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        ${LEGACY_APP_SETTINGS_DDL}
        INSERT INTO app_settings VALUES (
          'current', true, false, true, true, false, true, true, false, true,
          '[{"command":"thread.new","shortcut":null}]',
          '2026-08-01T00:00:00.000Z',
          1234
        );
      `);

      runMigration(db, "0102_app_settings_key_value.sql");

      expect(getAppSettings(db)).toEqual({
        showKeyboardHints: false,
        autoUpdateProviderClisOnStartup: true,
        showGitChanges: true,
        steerActiveThreadOnEnter: true,
        confirmThreadArchive: true,
        showDiagnosticEvents: true,
        keepHistoryAfterContextClear: false,
        providerOrder: [],
        defaultProviderId: null,
        defaultThreadMachineId: null,
        defaultPermissionMode: "auto",
        modelPermissionModes: {},
        providerCompletedTurnDisplay: {},
        machineServerUrl: null,
        defaultMachineAccess: null,
        machineGitCredentialsEnabled: true,
        streamerMode: false,
        allowFastServiceTier: true,
        providerAllowFastServiceTier: {},
        telemetryEnabled: true,
        usageConsent: defaultAppSettings.usageConsent,
        crashReportsEnabled: true,
        managedBranchPrefix: "omnyo/",
        onboardingCompletedAt: "2026-08-01T00:00:00.000Z",
        onboardingProgress: null,
        compactExpiredCache: true,
      });
      expect(
        allRows<{ key: string; value: string }>(
          db,
          "SELECT key, value FROM app_settings_values WHERE key LIKE 'codex%' OR key LIKE 'claudeCode%' ORDER BY key",
        ),
      ).toEqual([
        { key: "claudeCodeMemoryEnabled", value: "true" },
        { key: "claudeCodeSubagentsDisabled", value: "false" },
        { key: "claudeCodeWorkflowsDisabled", value: "true" },
        { key: "codexMemoryEnabled", value: "false" },
        { key: "codexSubagentsDisabled", value: "true" },
      ]);
      expect(getAppKeybindingOverrides(db)).toEqual([
        { command: "thread.new", shortcut: null },
      ]);
      expect(
        getRow<{ updatedAt: number }>(
          db,
          "SELECT updated_at AS updatedAt FROM app_settings_values WHERE key = 'showKeyboardHints'",
        ),
      ).toEqual({ updatedAt: 1234 });
    });
  });

  it("carries the provider knobs into plugin settings and retires the shared rows", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE app_settings_values (key text PRIMARY KEY NOT NULL, value text NOT NULL, updated_at integer NOT NULL);
        CREATE TABLE plugin_settings (plugin_id text NOT NULL, key text NOT NULL, value text NOT NULL, updated_at integer NOT NULL, PRIMARY KEY (plugin_id, key));
        INSERT INTO app_settings_values (key, value, updated_at) VALUES
          ('showKeyboardHints', 'false', 10),
          ('codexMemoryEnabled', 'false', 11),
          ('codexSubagentsDisabled', 'true', 12),
          ('claudeCodeMemoryEnabled', 'true', 13),
          ('claudeCodeSubagentsDisabled', 'false', 14),
          ('claudeCodeWorkflowsDisabled', 'true', 15);
        INSERT INTO plugin_settings (plugin_id, key, value, updated_at) VALUES
          ('provider-claude-code', 'memoryEnabled', 'false', 99);
      `);

      runMigration(db, "0105_provider_settings_to_plugins.sql");

      expect(
        allRows<{
          pluginId: string;
          key: string;
          value: string;
          updatedAt: number;
        }>(
          db,
          "SELECT plugin_id AS pluginId, key, value, updated_at AS updatedAt FROM plugin_settings ORDER BY plugin_id, key",
        ),
      ).toEqual([
        {
          pluginId: "provider-claude-code",
          key: "memoryEnabled",
          value: "false",
          updatedAt: 99,
        },
        {
          pluginId: "provider-claude-code",
          key: "subagentsDisabled",
          value: "false",
          updatedAt: 14,
        },
        {
          pluginId: "provider-claude-code",
          key: "workflowsDisabled",
          value: "true",
          updatedAt: 15,
        },
        {
          pluginId: "provider-codex",
          key: "memoryEnabled",
          value: "false",
          updatedAt: 11,
        },
        {
          pluginId: "provider-codex",
          key: "subagentsDisabled",
          value: "true",
          updatedAt: 12,
        },
      ]);
      expect(
        allRows<{ key: string }>(
          db,
          "SELECT key FROM app_settings_values ORDER BY key",
        ),
      ).toEqual([{ key: "showKeyboardHints" }]);
    });
  });

  it("keeps a never-onboarded install null through the app settings move", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        ${LEGACY_APP_SETTINGS_DDL}
        INSERT INTO app_settings (id, updated_at) VALUES ('current', 1234);
      `);

      runMigration(db, "0102_app_settings_key_value.sql");

      expect(getAppSettings(db)).toEqual({
        ...defaultAppSettings,
        steerActiveThreadOnEnter: false,
      });
      expect(getAppKeybindingOverrides(db)).toEqual([]);
    });
  });

  it("leaves app settings unset when there is no legacy row", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(LEGACY_APP_SETTINGS_DDL);
      runMigration(db, "0102_app_settings_key_value.sql");

      expect(
        getRow<{ count: number }>(
          db,
          "SELECT COUNT(*) AS count FROM app_settings_values",
        ),
      ).toEqual({ count: 0 });
      expect(getAppSettings(db)).toEqual(defaultAppSettings);
    });
  });

  it.each([
    {
      name: "a store that predates the steer default",
      seed: "INSERT INTO projects (id, kind) VALUES ('proj_personal', 'personal'), ('project-1', 'standard');",
    },
    {
      name: "a store whose only work is a personal thread",
      seed: "INSERT INTO projects (id, kind) VALUES ('proj_personal', 'personal'); INSERT INTO threads (id) VALUES ('thread-1');",
    },
  ])("keeps queue-on-enter for $name", ({ seed }) => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`${APP_SETTINGS_VALUES_DDL}\n${seed}`);
      runMigration(db, "0112_steer_on_enter_default.sql");
      expect(getAppSettings(db).steerActiveThreadOnEnter).toBe(false);
    });
  });

  it("steers on enter for a store that only holds the seeded personal project", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(ONBOARDING_STAMP_FIXTURE);
      runMigration(db, "0112_steer_on_enter_default.sql");

      expect(
        getRow<{ count: number }>(
          db,
          "SELECT COUNT(*) AS count FROM app_settings_values",
        ),
      ).toEqual({ count: 0 });
      expect(getAppSettings(db).steerActiveThreadOnEnter).toBe(true);
    });
  });

  it("steers on enter for a store built by a full migration run", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      expect(getAppSettings(db).steerActiveThreadOnEnter).toBe(true);
      expect(readLatestAppliedMigrationCreatedAt(db)).toBe(latestMigrationWhen);
      expect(allRows(db, "PRAGMA foreign_key_check")).toEqual([]);
    });
  });

  it("keeps a chosen steer preference through the steer default change", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        ${APP_SETTINGS_VALUES_DDL}
        INSERT INTO projects (id, kind) VALUES ('project-1', 'standard');
        INSERT INTO app_settings_values (key, value, updated_at) VALUES ('steerActiveThreadOnEnter', 'true', 1234);
      `);
      runMigration(db, "0112_steer_on_enter_default.sql");

      expect(
        getRow<{ value: string; updatedAt: number }>(
          db,
          "SELECT value, updated_at AS updatedAt FROM app_settings_values WHERE key = 'steerActiveThreadOnEnter'",
        ),
      ).toEqual({ value: "true", updatedAt: 1234 });
      expect(getAppSettings(db).steerActiveThreadOnEnter).toBe(true);
    });
  });

  it.each([
    {
      name: "a store with a real project",
      seed: "INSERT INTO projects (id, kind) VALUES ('project-1', 'standard');",
    },
    {
      name: "a store whose only work is a personal thread",
      seed: "INSERT INTO threads (id) VALUES ('thread-1');",
    },
    {
      name: "a store whose earlier setup guide never finished",
      seed: `
        INSERT INTO projects (id, kind) VALUES ('project-1', 'standard');
        INSERT INTO app_settings_values (key, value, updated_at)
        VALUES ('onboardingCompletedAt', 'null', 1234);
      `,
    },
  ])("marks $name as already set up", ({ seed }) => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`${ONBOARDING_STAMP_FIXTURE}\n${seed}`);
      runMigration(db, "0140_stamp_onboarding_existing_installs.sql");

      const completedAt = getAppSettings(db).onboardingCompletedAt;
      expect(completedAt).not.toBeNull();
      expect(Number.isNaN(Date.parse(completedAt ?? ""))).toBe(false);
    });
  });

  it("leaves the setup guide pending for a store that only holds the seeded personal project", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(ONBOARDING_STAMP_FIXTURE);
      runMigration(db, "0140_stamp_onboarding_existing_installs.sql");

      expect(
        getRow<{ count: number }>(
          db,
          "SELECT count(*) AS count FROM app_settings_values WHERE key = 'onboardingCompletedAt'",
        ),
      ).toEqual({ count: 0 });
      expect(getAppSettings(db).onboardingCompletedAt).toBeNull();
    });
  });

  it("keeps the time an earlier setup guide was finished", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        ${ONBOARDING_STAMP_FIXTURE}
        INSERT INTO projects (id, kind) VALUES ('project-1', 'standard');
        INSERT INTO app_settings_values (key, value, updated_at)
        VALUES ('onboardingCompletedAt', '"2026-08-01T00:00:00.000Z"', 1234);
      `);
      runMigration(db, "0140_stamp_onboarding_existing_installs.sql");

      expect(getAppSettings(db).onboardingCompletedAt).toBe(
        "2026-08-01T00:00:00.000Z",
      );
    });
  });

  it("adopts legacy side chats as the side-chat plugin's hidden forks", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);

      const host = upsertHost(db, noopNotifier, {
        name: "side-chat-adoption-host",
      });

      const { project } = createProject(db, noopNotifier, {
        name: "side-chat-adoption-project",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/side-chat-adoption",
        },
      });

      const source = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const sideChat = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        originKind: "fork",
        sourceThreadId: source.id,
      });

      const orphanSideChat = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const pluginFork = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        originKind: "fork",
        originPluginId: "workflows",
        sourceThreadId: source.id,
      });

      runSql(
        db,
        "UPDATE threads SET origin_kind = 'side-chat' WHERE id IN (?, ?)",
        sideChat.id,
        orphanSideChat.id,
      );
      dropIndexes(db, ["threads_origin_plugin_archived_idx"]);
      addColumnIfMissing(
        db,
        "system_experiments",
        "side_chat_plugin",
        "`side_chat_plugin` integer DEFAULT false NOT NULL",
      );
      restoreLegacyThreadOriginColumn(db);
      runMigration(db, "0084_side_chat_plugin_only.sql");

      const rows = allRows<{
        id: string;
        originKind: string | null;
        originPluginId: string | null;
        visibility: string;
      }>(
        db,
        "SELECT id, origin_kind AS originKind, origin_plugin_id AS originPluginId, visibility FROM threads",
      );

      const byId = new Map(rows.map((row) => [row.id, row]));

      expect(byId.get(sideChat.id)).toMatchObject({
        originKind: "fork",
        originPluginId: "side-chat",
        visibility: "hidden",
      });
      expect(byId.get(orphanSideChat.id)).toMatchObject({
        originKind: null,
        originPluginId: null,
        visibility: "visible",
      });
      expect(byId.get(pluginFork.id)).toMatchObject({
        originKind: "fork",
        originPluginId: "workflows",
      });
      expect(rows.filter((row) => row.originKind === "side-chat")).toHaveLength(
        0,
      );
    });
  });

  it("migrates mutable permission state while preserving side-chat source intent", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);

      const host = upsertHost(db, noopNotifier, {
        name: "permission-migration-host",
      });

      const { project } = createProject(db, noopNotifier, {
        name: "permission-migration-project",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/permission-migration-project",
        },
      });

      const createIdleThread = (overrides = {}) =>
        createThread(db, noopNotifier, {
          projectId: project.id,
          providerId: "codex",
          status: "idle",
          ...overrides,
        });

      const sourceWithHistory = createIdleThread();
      const sourceWithoutHistory = createIdleThread();

      const sideChatWithHistory = createIdleThread({
        originKind: "fork",
        sourceThreadId: sourceWithHistory.id,
      });

      const sideChatWithoutHistory = createIdleThread({
        originKind: "fork",
        sourceThreadId: sourceWithoutHistory.id,
      });

      runSql(
        db,
        "UPDATE threads SET origin_kind = 'side-chat' WHERE id IN (?, ?)",
        sideChatWithHistory.id,
        sideChatWithoutHistory.id,
      );

      const regularThread = createIdleThread();

      const queueInline = (threadId: string, text: string) =>
        queueTestMessage(db, threadId, {
          content: [{ type: "text", text, mentions: [] }],
          waitingOn: null,
        });

      const workspaceWriteQueue = queueInline(
        regularThread.id,
        "legacy workspace write",
      );

      const inheritedQueue = queueInline(
        sideChatWithHistory.id,
        "legacy side chat",
      );

      const fallbackQueue = queueInline(
        sideChatWithoutHistory.id,
        "legacy fallback",
      );

      runSql(
        db,
        `INSERT INTO events (id, thread_id, scope_kind, sequence, type, data, created_at)
         VALUES (?, ?, 'thread', 1, 'client/turn/requested', ?, ?)`,
        "evt_permission_source_full",
        sourceWithHistory.id,
        JSON.stringify({ execution: { permissionMode: "full" } }),
        Date.now(),
      );
      runSql(
        db,
        `INSERT INTO project_execution_defaults (
           project_id, provider_id, model, service_tier, reasoning_level, permission_mode, updated_at
         ) VALUES (?, 'codex', 'gpt-5', 'default', 'medium', 'readonly', ?)`,
        project.id,
        Date.now(),
      );
      runSql(
        db,
        `UPDATE queued_thread_messages
         SET permission_mode = CASE id WHEN ? THEN 'workspace-write' ELSE 'readonly' END
         WHERE id IN (?, ?, ?)`,
        workspaceWriteQueue.id,
        workspaceWriteQueue.id,
        inheritedQueue.id,
        fallbackQueue.id,
      );
      restoreWideExperimentsTable(db);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
        MIGRATION_WHEN.permissionModes,
      );
      rewindLegacyEnvironmentAndPluginArtifacts(db);
      migrate(db);

      expect(
        getRow<{ permissionMode: string }>(
          db,
          "SELECT permission_mode AS permissionMode FROM project_execution_defaults WHERE project_id = ?",
          project.id,
        ),
      ).toEqual({ permissionMode: "accept-edits" });
      expect(
        allRows<{ id: string; permissionMode: string }>(
          db,
          "SELECT id, permission_mode AS permissionMode FROM queued_thread_messages WHERE id IN (?, ?, ?) ORDER BY id",
          workspaceWriteQueue.id,
          inheritedQueue.id,
          fallbackQueue.id,
        ),
      ).toEqual(
        [
          { id: workspaceWriteQueue.id, permissionMode: "accept-edits" },
          { id: inheritedQueue.id, permissionMode: "full" },
          { id: fallbackQueue.id, permissionMode: "accept-edits" },
        ].sort((left, right) => left.id.localeCompare(right.id)),
      );
    });
  });

  it("provisions the singleton personal project", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);

      const personalProject = getRow<{ count: number }>(
        db,
        "SELECT COUNT(*) AS count FROM projects WHERE id = 'proj_personal' AND kind = 'personal' AND name = 'Personal'",
      );

      expect(personalProject?.count).toBe(1);
      expect(() =>
        runSql(
          db,
          "INSERT INTO projects (id, kind, name, sort_key, created_at, updated_at) VALUES ('proj_second_personal', 'personal', 'Second personal', 'V', 1, 1)",
        ),
      ).toThrow();
    });
  });

  it("applies rowid thread search rebuild after the compatible thread search hash", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      replaceAppliedMigrationHash(
        db,
        MIGRATION_WHEN.threadSearch,
        rowidThreadSearchMigrationHash,
      );
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at = ?",
        MIGRATION_WHEN.threadSearchRowidFts,
      );
      restoreLegacyThreadOriginColumn(db);
      dropRewindAddedTables(db);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at > ?",
        MIGRATION_WHEN.threadSearchRowidFts,
      );

      expect(() => migrate(db)).not.toThrow();
      expect(listTableColumnNames(db, "thread_search_segments_fts")).toEqual([
        "text",
      ]);
      expect(
        getRow<{ count: number }>(
          db,
          "SELECT COUNT(*) AS count FROM __drizzle_migrations WHERE created_at = ?",
          MIGRATION_WHEN.threadSearchRowidFts,
        ),
      ).toEqual({ count: 1 });
    });
  });

  it("renames thread section storage without losing assignments", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      restoreWideExperimentsTable(db);
      rewindMultiUserTeams(db);
      db.$client.exec(`
        INSERT INTO projects (id, name, created_at, updated_at) VALUES ('proj_section_migration', 'Section migration', 1000, 1000);
        INSERT INTO thread_sections (id, name, created_at, updated_at) VALUES ('sec_preserved', 'Release QA', 1000, 1000);
        INSERT INTO threads (id, project_id, provider_id, section_id, latest_attention_at, created_at, updated_at)
        VALUES ('thr_section_migration', 'proj_section_migration', 'codex', 'sec_preserved', 1000, 1000, 1000);
        DROP INDEX threads_section_archived_deleted_idx;
        DROP INDEX thread_sections_name_idx;
        ALTER TABLE thread_sections RENAME TO thread_folders;
        CREATE UNIQUE INDEX thread_folders_name_idx ON thread_folders (name);
        ALTER TABLE threads RENAME COLUMN section_id TO folder_id;
        CREATE INDEX threads_folder_archived_deleted_idx ON threads (folder_id, archived_at, deleted_at, id);
        ALTER TABLE system_experiments ADD COLUMN thread_splits integer DEFAULT false NOT NULL;
      `);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
        MIGRATION_WHEN.threadSectionsRepair,
      );
      rewindLegacyEnvironmentAndPluginArtifacts(db);
      expect(() => migrate(db)).not.toThrow();

      expect(readTableNames(db)).toContain("thread_sections");
      expect(readTableNames(db)).not.toContain("thread_folders");
      expect(
        getRow<{ sectionId: string | null }>(
          db,
          "SELECT section_id AS sectionId FROM threads WHERE id = 'thr_section_migration'",
        ),
      ).toEqual({ sectionId: "sec_preserved" });
      expect(readIndexNames(db, "threads")).toContain(
        "threads_section_archived_deleted_idx",
      );
      expect(allRows(db, "PRAGMA foreign_key_check")).toEqual([]);
    });
  });

  it("removes manager thread type schema while preserving existing threads", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      dropRewindAddedTables(db);
      db.$client.exec(`
        ALTER TABLE project_execution_defaults ADD COLUMN thread_type text DEFAULT 'standard' NOT NULL;
        DROP INDEX project_execution_defaults_project_idx;
        CREATE UNIQUE INDEX project_execution_defaults_project_thread_type_idx ON project_execution_defaults (project_id, thread_type);
        CREATE INDEX project_execution_defaults_project_idx ON project_execution_defaults (project_id);
        ALTER TABLE threads ADD COLUMN type text DEFAULT 'standard' NOT NULL;
        ALTER TABLE threads ADD COLUMN sort_key text;
        CREATE INDEX threads_project_type_sort_idx ON threads (project_id, type, sort_key, id);
      `);
      dropLegacyThreadSourceOriginColumns(db);
      db.$client.exec(`
        INSERT INTO projects (id, name, created_at, updated_at) VALUES ('proj_manager_cleanup', 'Manager cleanup', 1000, 1000);
        INSERT INTO threads (id, project_id, provider_id, type, sort_key, title, status, latest_attention_at, created_at, updated_at)
        VALUES ('thr_former_manager', 'proj_manager_cleanup', 'codex', 'manager', '0000000000000001', 'Former manager', 'idle', 2000, 2000, 2000);
        INSERT INTO threads (id, project_id, provider_id, type, parent_thread_id, title, status, latest_attention_at, created_at, updated_at)
        VALUES ('thr_former_child', 'proj_manager_cleanup', 'codex', 'standard', 'thr_former_manager', 'Former child', 'idle', 3000, 3000, 3000);
        INSERT INTO project_execution_defaults (project_id, provider_id, thread_type, model, service_tier, reasoning_level, permission_mode, updated_at)
        VALUES
          ('proj_manager_cleanup', 'codex', 'standard', 'gpt-5', 'default', 'medium', 'full', 4000),
          ('proj_manager_cleanup', 'codex', 'manager', 'gpt-5.5', 'default', 'xhigh', 'full', 5000);
      `);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
        MIGRATION_WHEN.threadTypeRemoval,
      );
      dropEventParentToolCallIdColumn(db);
      dropQueueReworkSchema(db);
      dropColumnIfPresent(db, "environments", "retire_requested_at");
      dropColumnIfPresent(db, "plugin_artifacts", "git_checkout_root");
      dropColumnIfPresent(db, "projects", "git_remote_url");
      dropThreadSearchTables(db);
      dropTables(db, [
        "thread_tabs",
        "workflow_run_events",
        "workflow_run_operations",
        "workflow_runs",
        "project_workflow_policies",
        "system_experiments",
        "event_large_values",
      ]);
      dropThreadSectionSchema(db);
      runSql(db, "ALTER TABLE environments ADD COLUMN cleanup_mode text");
      restoreEnvironmentCleanupRequestedAtColumn(db);
      runSql(db, "ALTER TABLE threads ADD COLUMN stop_requested_at integer");

      migrate(db);

      const threadColumns = listTableColumnNames(db, "threads");
      expect(threadColumns).not.toContain("type");
      expect(threadColumns).not.toContain("sort_key");
      expect(
        listTableColumnNames(db, "project_execution_defaults"),
      ).not.toContain("thread_type");
      expect(
        allRows<{ id: string; parentThreadId: string | null }>(
          db,
          "SELECT id, parent_thread_id AS parentThreadId FROM threads WHERE id IN ('thr_former_manager', 'thr_former_child') ORDER BY id",
        ),
      ).toEqual([
        { id: "thr_former_child", parentThreadId: "thr_former_manager" },
        { id: "thr_former_manager", parentThreadId: null },
      ]);
      expect(
        getRow<{
          model: string;
          permissionMode: string;
          providerId: string;
          reasoningLevel: string;
          serviceTier: string;
        }>(
          db,
          `SELECT provider_id AS providerId, model, service_tier AS serviceTier, reasoning_level AS reasoningLevel, permission_mode AS permissionMode
           FROM project_execution_defaults WHERE project_id = 'proj_manager_cleanup'`,
        ),
      ).toEqual({
        providerId: "codex",
        model: "gpt-5",
        serviceTier: "default",
        reasoningLevel: "medium",
        permissionMode: "full",
      });
    });
  });

  it("moves fork and side-chat provenance out of parent_thread_id", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      dropLegacyThreadSourceOriginColumns(db);
      restoreLegacyThreadOriginColumn(db);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
        MIGRATION_WHEN.threadSourceOrigin,
      );
      dropRewindAddedTables(db);
      dropThreadSearchTables(db);
      db.$client.exec(`
        INSERT INTO projects (id, kind, name, sort_key, created_at, updated_at)
        VALUES ('proj_thread_provenance', 'standard', 'Thread provenance', 'a', 1000, 1000);
        INSERT INTO threads (id, project_id, provider_id, title, status, latest_attention_at, created_at, updated_at)
        VALUES ('thr_source', 'proj_thread_provenance', 'codex', 'Source', 'idle', 1000, 1000, 1000);
        INSERT INTO threads (id, project_id, provider_id, parent_thread_id, child_origin, title, status, latest_attention_at, created_at, updated_at)
        VALUES
          ('thr_delegated_child', 'proj_thread_provenance', 'codex', 'thr_source', NULL, 'Delegated child', 'idle', 1100, 1100, 1100),
          ('thr_fork', 'proj_thread_provenance', 'codex', 'thr_source', 'fork', 'Fork', 'idle', 1200, 1200, 1200),
          ('thr_side_chat', 'proj_thread_provenance', 'codex', 'thr_source', 'side-chat', 'Side chat', 'idle', 1300, 1300, 1300);
      `);

      migrate(db);

      expect(
        allRows<{
          id: string;
          originKind: string | null;
          parentThreadId: string | null;
          sourceThreadId: string | null;
        }>(
          db,
          `SELECT id, parent_thread_id AS parentThreadId, source_thread_id AS sourceThreadId, origin_kind AS originKind
           FROM threads WHERE id IN ('thr_delegated_child', 'thr_fork', 'thr_side_chat') ORDER BY id`,
        ),
      ).toEqual([
        {
          id: "thr_delegated_child",
          parentThreadId: "thr_source",
          sourceThreadId: null,
          originKind: null,
        },
        {
          id: "thr_fork",
          parentThreadId: null,
          sourceThreadId: "thr_source",
          originKind: "fork",
        },
        {
          id: "thr_side_chat",
          parentThreadId: null,
          sourceThreadId: "thr_source",
          originKind: "fork",
        },
      ]);
      expect(hasTableColumn(db, "threads", "child_origin")).toBe(false);
    });
  });

  it("repairs history for cleanup migrations already reflected in schema", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      db.$client.exec(`
        ALTER TABLE environments ADD COLUMN cleanup_mode text DEFAULT 'defer' NOT NULL;
        ALTER TABLE environments ADD COLUMN cleanup_requested_at integer;
        CREATE INDEX environments_cleanup_requested_idx ON environments (cleanup_requested_at);
        ALTER TABLE threads ADD COLUMN stop_requested_at integer;
      `);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at IN (?, ?, ?)",
        MIGRATION_WHEN.cleanupModeDrop,
        MIGRATION_WHEN.stopRequestedAtDrop,
        MIGRATION_WHEN.cleanupRequestedAtDrop,
      );

      migrate(db);

      const environmentColumns = listTableColumnNames(db, "environments");
      expect(environmentColumns).not.toContain("cleanup_mode");
      expect(environmentColumns).not.toContain("cleanup_requested_at");
      expect(listTableColumnNames(db, "threads")).not.toContain(
        "stop_requested_at",
      );
      expect(
        allRows<{ createdAt: number }>(
          db,
          "SELECT created_at AS createdAt FROM __drizzle_migrations WHERE created_at IN (?, ?, ?) ORDER BY created_at",
          MIGRATION_WHEN.cleanupModeDrop,
          MIGRATION_WHEN.stopRequestedAtDrop,
          MIGRATION_WHEN.cleanupRequestedAtDrop,
        ).map((row) => row.createdAt),
      ).toEqual([
        MIGRATION_WHEN.cleanupModeDrop,
        MIGRATION_WHEN.stopRequestedAtDrop,
        MIGRATION_WHEN.cleanupRequestedAtDrop,
      ]);
    });
  });

  it("normalizes legacy expired pending interactions and drops session_id", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE pending_interactions (
          id text PRIMARY KEY NOT NULL, thread_id text NOT NULL, turn_id text NOT NULL,
          provider_id text NOT NULL, provider_thread_id text NOT NULL, provider_request_id text NOT NULL,
          session_id text NOT NULL, status text NOT NULL, payload text NOT NULL,
          resolution text, status_reason text, created_at integer NOT NULL, resolved_at integer, updated_at integer NOT NULL
        );
        INSERT INTO pending_interactions VALUES
          ('pi_expired_without_reason', 'thr_legacy_pending', 'turn_legacy_pending_1', 'codex', 'provider-thread-legacy-pending', 'request-legacy-pending-1', 'session-legacy-pending', 'expired', '{}', NULL, NULL, 10, NULL, 20),
          ('pi_expired_with_reason', 'thr_legacy_pending', 'turn_legacy_pending_2', 'codex', 'provider-thread-legacy-pending', 'request-legacy-pending-2', 'session-legacy-pending', 'expired', '{}', NULL, 'Already expired', 30, 50, 40),
          ('pi_interrupted', 'thr_legacy_pending', 'turn_legacy_pending_3', 'codex', 'provider-thread-legacy-pending', 'request-legacy-pending-3', 'session-legacy-pending', 'interrupted', '{}', NULL, 'Manual stop', 60, 70, 80);
        CREATE TABLE events (id text PRIMARY KEY NOT NULL, type text NOT NULL, data text NOT NULL);
        INSERT INTO events VALUES
          ('evt_expired_permission_grant', 'system/permissionGrant/lifecycle', '{"status":"expired","statusReason":"Already expired"}'),
          ('evt_expired_user_question', 'system/userQuestion/lifecycle', '{"status":"expired"}'),
          ('evt_interrupted_permission_grant', 'system/permissionGrant/lifecycle', '{"status":"interrupted","statusReason":"Manual stop"}'),
          ('evt_other_expired', 'system/operation', '{"status":"expired"}');
      `);

      runMigration(db, "0019_pending_interactions_schema_honesty.sql");

      expect(
        allRows<{
          id: string;
          resolvedAt: number | null;
          status: string;
          statusReason: string | null;
          updatedAt: number;
        }>(
          db,
          "SELECT id, status, status_reason AS statusReason, resolved_at AS resolvedAt, updated_at AS updatedAt FROM pending_interactions ORDER BY id",
        ),
      ).toEqual([
        {
          id: "pi_expired_with_reason",
          status: "interrupted",
          statusReason: "Already expired",
          resolvedAt: 50,
          updatedAt: 50,
        },
        {
          id: "pi_expired_without_reason",
          status: "interrupted",
          statusReason: "Pending interaction expired",
          resolvedAt: 20,
          updatedAt: 20,
        },
        {
          id: "pi_interrupted",
          status: "interrupted",
          statusReason: "Manual stop",
          resolvedAt: 70,
          updatedAt: 80,
        },
      ]);
      expect(listTableColumnNames(db, "pending_interactions")).toEqual([
        "id",
        "thread_id",
        "turn_id",
        "provider_id",
        "provider_thread_id",
        "provider_request_id",
        "status",
        "payload",
        "resolution",
        "status_reason",
        "created_at",
        "resolved_at",
        "updated_at",
      ]);
      expect(
        allRows<{
          id: string;
          status: string | null;
          statusReason: string | null;
        }>(
          db,
          "SELECT id, json_extract(data, '$.status') AS status, json_extract(data, '$.statusReason') AS statusReason FROM events ORDER BY id",
        ),
      ).toEqual([
        {
          id: "evt_expired_permission_grant",
          status: "interrupted",
          statusReason: "Already expired",
        },
        {
          id: "evt_expired_user_question",
          status: "interrupted",
          statusReason: "Pending interaction expired",
        },
        {
          id: "evt_interrupted_permission_grant",
          status: "interrupted",
          statusReason: "Manual stop",
        },
        { id: "evt_other_expired", status: "expired", statusReason: null },
      ]);
    });
  });

  it("warns when applied migration timestamps are in the future", () => {
    const db = createConnection(":memory:");
    const logger = { warn: vi.fn() } satisfies MigrationWarningLogger;

    try {
      migrate(db);
      const latestMigrationCreatedAt = readLatestAppliedMigrationCreatedAt(db);
      vi.useFakeTimers();
      vi.setSystemTime(latestMigrationCreatedAt + 10_000);

      migrate(db, { logger });
      expect(logger.warn).not.toHaveBeenCalled();

      const futureCreatedAt = Date.now() + 60_000;
      runSql(
        db,
        "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?, ?)",
        "future-migration-hash",
        futureCreatedAt,
      );

      migrate(db, { logger });

      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        {
          migrations: [
            { createdAt: futureCreatedAt, hash: "future-migration-hash" },
          ],
          now: expect.any(Number),
        },
        "Applied database migrations have future timestamps",
      );
    } finally {
      db.$client.close();
      vi.useRealTimers();
    }
  });

  it("defers destructive legacy cleanup while preserving state backfills", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      dropIdleLifecycleIndexes(db);
      rewindThreadPruningWork(db);
      dropQueuedMessageEditHeldUntilColumn(db);
      dropMarketplaceSourceGitSubdirectoryColumn(db);
      db.$client.exec(`
        DROP INDEX projects_deleted_idx;
        ALTER TABLE projects DROP COLUMN deleted_at;
        ALTER TABLE events ADD producer_event_id text;
        ALTER TABLE events ADD producer_event_payload_hash text;
        CREATE UNIQUE INDEX events_producer_event_id_idx ON events (producer_event_id);
        ALTER TABLE hosts ADD command_cursor integer DEFAULT 0 NOT NULL;
        CREATE TABLE host_daemon_commands (id text PRIMARY KEY NOT NULL);
        CREATE TABLE host_daemon_command_attempts (id text PRIMARY KEY NOT NULL);
        CREATE TABLE client_turn_requests (id text PRIMARY KEY NOT NULL);
        CREATE TABLE environment_operations (id text PRIMARY KEY NOT NULL, environment_id text NOT NULL, kind text NOT NULL, state text NOT NULL);
        CREATE TABLE project_operations (id text PRIMARY KEY NOT NULL, project_id text NOT NULL, kind text NOT NULL, state text NOT NULL, requested_at integer NOT NULL);
        CREATE TABLE thread_operations (id text PRIMARY KEY NOT NULL, thread_id text NOT NULL, kind text NOT NULL, state text NOT NULL, payload text NOT NULL, requested_at integer NOT NULL);
        INSERT INTO hosts (id, name, type, command_cursor, created_at, updated_at) VALUES ('host_deferred_cleanup', 'Deferred cleanup host', 'persistent', 0, 1000, 1000);
        INSERT INTO projects (id, name, created_at, updated_at) VALUES ('proj_deferred_cleanup', 'Deferred cleanup project', 1000, 1000);
        INSERT INTO environments (id, project_id, host_id, path, status, created_at, updated_at) VALUES ('env_deferred_cleanup', 'proj_deferred_cleanup', 'host_deferred_cleanup', '/tmp/deferred-cleanup', 'provisioning', 1000, 1000);
        INSERT INTO threads (id, project_id, environment_id, provider_id, status, latest_attention_at, created_at, updated_at) VALUES
          ('thr_deferred_cleanup', 'proj_deferred_cleanup', 'env_deferred_cleanup', 'codex', 'provisioning', 1000, 1000, 1000),
          ('thr_deferred_bad_stop_reason', 'proj_deferred_cleanup', 'env_deferred_cleanup', 'codex', 'active', 1000, 1000, 1000);
        INSERT INTO thread_operations (id, thread_id, kind, state, payload, requested_at) VALUES
          ('top_deferred_provision', 'thr_deferred_cleanup', 'provision', 'queued', '{}', 2000),
          ('top_deferred_stop', 'thr_deferred_cleanup', 'stop', 'requested', '{"interruptionReason":"host-daemon-restarted"}', 2500),
          ('top_deferred_bad_stop_reason', 'thr_deferred_bad_stop_reason', 'stop', 'queued', '{"interruptionReason":"legacy-freeform-reason"}', 2550);
        INSERT INTO environment_operations (id, environment_id, kind, state) VALUES ('eop_deferred_provision', 'env_deferred_cleanup', 'provision', 'queued');
        INSERT INTO project_operations (id, project_id, kind, state, requested_at) VALUES ('pop_deferred_delete', 'proj_deferred_cleanup', 'delete', 'requested', 3000);
      `);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at IN (?, ?, ?, ?)",
        MIGRATION_WHEN.operationStateBackfill,
        MIGRATION_WHEN.eventProducerColumns,
        MIGRATION_WHEN.terminalSessionRuntimeStateHonesty,
        MIGRATION_WHEN.hostDaemonSessionObservability,
      );
      restoreEnvironmentCleanupRequestedAtColumn(db);
      runSql(db, "ALTER TABLE threads ADD COLUMN stop_requested_at integer");

      migrate(db);

      expect(readTableNames(db)).toEqual(
        expect.arrayContaining([
          "client_turn_requests",
          "environment_operations",
          "host_daemon_command_attempts",
          "host_daemon_commands",
          "project_operations",
          "thread_operations",
        ]),
      );
      expect(listTableColumnNames(db, "events")).toEqual(
        expect.arrayContaining(["producer_event_id"]),
      );
      expect(listTableColumnNames(db, "hosts")).toEqual(
        expect.arrayContaining(["command_cursor"]),
      );
      expect(
        getRow<{ status: string }>(
          db,
          "SELECT status FROM threads WHERE id = 'thr_deferred_cleanup'",
        ),
      ).toEqual({ status: "error" });
      expect(
        getRow<{ deletedAt: number | null }>(
          db,
          "SELECT deleted_at AS deletedAt FROM projects WHERE id = 'proj_deferred_cleanup'",
        ),
      ).toEqual({ deletedAt: 3_000 });
      expect(
        getRow<{ status: string }>(
          db,
          "SELECT status FROM environments WHERE id = 'env_deferred_cleanup'",
        ),
      ).toEqual({ status: "error" });
      expect(
        getRow<{
          createdAt: number;
          data: string;
          environmentId: string | null;
          id: string;
          itemId: string | null;
          itemKind: string | null;
          providerThreadId: string | null;
          scopeKind: string;
          sequence: number;
          threadId: string;
          turnId: string | null;
          type: string;
        }>(
          db,
          `SELECT id, thread_id AS threadId, environment_id AS environmentId, scope_kind AS scopeKind,
             turn_id AS turnId, provider_thread_id AS providerThreadId, sequence, type, item_id AS itemId,
             item_kind AS itemKind, data, created_at AS createdAt
           FROM events WHERE id = 'evt_top_deferred_stop'`,
        ),
      ).toEqual({
        createdAt: 2_500,
        data: '{"reason":"host-daemon-restarted"}',
        environmentId: "env_deferred_cleanup",
        id: "evt_top_deferred_stop",
        itemId: null,
        itemKind: null,
        providerThreadId: null,
        scopeKind: "thread",
        sequence: 1,
        threadId: "thr_deferred_cleanup",
        turnId: null,
        type: "system/thread/interrupted",
      });
      expect(
        getRow<{ data: string }>(
          db,
          "SELECT data FROM events WHERE id = 'evt_top_deferred_bad_stop_reason'",
        ),
      ).toEqual({ data: '{"reason":"manual-stop"}' });
      expect(readAppliedMigrationCreatedAts(db)).toEqual(
        expect.arrayContaining([
          MIGRATION_WHEN.operationStateBackfill,
          MIGRATION_WHEN.eventProducerColumns,
          MIGRATION_WHEN.terminalSessionRuntimeStateHonesty,
          MIGRATION_WHEN.hostDaemonSessionObservability,
        ]),
      );
    });
  });

  it("skips legacy large event value round trip when values are already inline", () => {
    withDb(createMigratedConnection(), (db) => {
      dropRewindAddedTables(db);
      const values = seedEventLargeValueBackfill(db);
      markEventLargeValuesMigrationUnapplied(db);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at = ?",
        MIGRATION_WHEN.legacyExperiments,
      );

      migrate(db);

      expect(readLatestAppliedMigrationCreatedAt(db)).toBe(latestMigrationWhen);
      expect(readTableNames(db)).not.toContain("event_large_values");
      expect(
        getRow<{ count: number }>(
          db,
          "SELECT COUNT(*) AS count FROM __drizzle_migrations WHERE created_at = ?",
          MIGRATION_WHEN.eventLargeValues,
        ),
      ).toEqual({ count: 1 });
      expect(
        getRow<{ count: number }>(
          db,
          "SELECT COUNT(*) AS count FROM __drizzle_migrations WHERE created_at = ?",
          MIGRATION_WHEN.eventLargeValuesRestore,
        ),
      ).toEqual({ count: 1 });
      expectEventLargeValuesInline(db, values);
    });
  });

  it("restores legacy large event values to inline payloads", () => {
    withDb(createMigratedConnection(), (db) => {
      dropRewindAddedTables(db);
      const values = seedEventLargeValueBackfill(db);
      markEventLargeValuesMigrationUnapplied(db);
      runMigration(db, "0031_mysterious_zaran.sql");
      replaceAppliedMigrationHash(
        db,
        MIGRATION_WHEN.eventLargeValues,
        eventLargeValuesPreOptimizationHash,
      );

      migrate(db);

      expect(readAppliedMigrationCreatedAts(db)).toContain(
        MIGRATION_WHEN.eventLargeValuesRestore,
      );
      expect(readLatestAppliedMigrationCreatedAt(db)).toBe(latestMigrationWhen);
      expect(readTableNames(db)).not.toContain("event_large_values");
      expectEventLargeValuesInline(db, values);
    });
  });

  it("throws when an applied migration hash is missing behind the latest timestamp", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at = ?",
        MIGRATION_WHEN.threadPinning,
      );
      expect(() => migrate(db)).toThrow(
        /Missing applied migration timestamps: 0008_thread_pinning/,
      );
    });
  });

  it.each([
    {
      name: "published migration row with a released timestamp and historical hash",
      createdAt: MIGRATION_WHEN.closedSessionPruneIndexes,
      hash: "published-0002-historical-hash",
    },
    {
      name: "pre-optimization event large values migration hash",
      createdAt: MIGRATION_WHEN.eventLargeValues,
      hash: eventLargeValuesPreOptimizationHash,
    },
    {
      name: "event parent migration hash from before its JSON guard",
      createdAt: MIGRATION_WHEN.eventParentToolCall,
      hash: eventParentToolCallPreJsonValidMigrationHash,
    },
  ])("accepts the $name", ({ createdAt, hash }) => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      replaceAppliedMigrationHash(db, createdAt, hash);
      expect(() => migrate(db)).not.toThrow();
      expect(readLatestAppliedMigrationCreatedAt(db)).toBe(latestMigrationWhen);
      expect(allRows(db, "PRAGMA foreign_key_check")).toEqual([]);
    });
  });

  it("fails clearly before provider-request uniqueness migration when pending interaction duplicates exist", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE pending_interactions (
          provider_id text, provider_thread_id text, provider_request_id text, session_id text NOT NULL
        );
        INSERT INTO pending_interactions VALUES
          ('codex', 'provider-thread-1', 'request-1', 'session-1'),
          ('codex', 'provider-thread-1', 'request-1', 'session-2'),
          (NULL, NULL, NULL, 'plugin-session-1'),
          (NULL, NULL, NULL, 'plugin-session-2');
      `);

      expect(() => migrate(db)).toThrow(
        /Duplicates: codex\/provider-thread-1\/request-1 count=2\./,
      );
    });
  });

  it("rejects a non-published migration row with a matching timestamp and wrong hash", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      replaceAppliedMigrationHash(
        db,
        MIGRATION_WHEN.threadPinning,
        "non-published-0008-wrong-hash",
      );
      expect(() => migrate(db)).toThrow(
        /Mismatched applied migration hashes: 0008_thread_pinning/,
      );
    });
  });

  it("backfills queued message sort keys in existing created order", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE threads (id text PRIMARY KEY NOT NULL);
        CREATE TABLE queued_thread_messages (
          id text PRIMARY KEY NOT NULL, thread_id text NOT NULL, content text NOT NULL,
          model text NOT NULL, reasoning_level text NOT NULL, permission_mode text NOT NULL,
          service_tier text NOT NULL, claimed_at integer, claim_token text,
          created_at integer NOT NULL, updated_at integer NOT NULL,
          FOREIGN KEY (thread_id) REFERENCES threads(id) ON DELETE cascade
        );
        INSERT INTO threads (id) VALUES ('thr_a'), ('thr_b');
        INSERT INTO queued_thread_messages (id, thread_id, content, model, reasoning_level, permission_mode, service_tier, created_at, updated_at) VALUES
          ('qmsg_b', 'thr_a', '[]', 'gpt-5', 'medium', 'full', 'default', 1000, 1000),
          ('qmsg_a', 'thr_a', '[]', 'gpt-5', 'medium', 'full', 'default', 1000, 1000),
          ('qmsg_c', 'thr_a', '[]', 'gpt-5', 'medium', 'full', 'default', 2000, 2000),
          ('qmsg_other', 'thr_b', '[]', 'gpt-5', 'medium', 'full', 'default', 500, 500);
      `);

      runMigration(db, "0004_wild_justice.sql");

      expect(
        allRows<{ id: string; sortKey: string; threadId: string }>(
          db,
          "SELECT id, thread_id AS threadId, sort_key AS sortKey FROM queued_thread_messages ORDER BY thread_id, sort_key",
        ),
      ).toEqual([
        { id: "qmsg_a", threadId: "thr_a", sortKey: "0000000000000001" },
        { id: "qmsg_b", threadId: "thr_a", sortKey: "0000000000000002" },
        { id: "qmsg_c", threadId: "thr_a", sortKey: "0000000000000003" },
        { id: "qmsg_other", threadId: "thr_b", sortKey: "0000000000000001" },
      ]);
    });
  });

  it("backfills project and manager thread sort keys", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE projects (id text PRIMARY KEY NOT NULL, name text NOT NULL, created_at integer NOT NULL, updated_at integer NOT NULL);
        CREATE TABLE threads (id text PRIMARY KEY NOT NULL, project_id text NOT NULL, type text NOT NULL, created_at integer NOT NULL);
        INSERT INTO projects VALUES ('proj_b', 'Project B', 1000, 1000), ('proj_a', 'Project A', 1000, 1000), ('proj_c', 'Project C', 2000, 2000);
        INSERT INTO threads VALUES
          ('thr_manager_b', 'proj_a', 'manager', 1000),
          ('thr_manager_a', 'proj_a', 'manager', 2000),
          ('thr_standard', 'proj_a', 'standard', 3000),
          ('thr_other', 'proj_b', 'manager', 500);
      `);

      runMigration(db, "0005_strong_exodus.sql");

      expect(
        allRows<{ id: string; sortKey: string }>(
          db,
          "SELECT id, sort_key AS sortKey FROM projects ORDER BY sort_key",
        ),
      ).toEqual([
        { id: "proj_a", sortKey: "0000000000000001" },
        { id: "proj_b", sortKey: "0000000000000002" },
        { id: "proj_c", sortKey: "0000000000000003" },
      ]);
      expect(
        allRows<{ id: string; sortKey: string | null }>(
          db,
          "SELECT id, sort_key AS sortKey FROM threads WHERE project_id = 'proj_a' ORDER BY sort_key",
        ),
      ).toEqual([
        { id: "thr_standard", sortKey: null },
        { id: "thr_manager_a", sortKey: "0000000000000001" },
        { id: "thr_manager_b", sortKey: "0000000000000002" },
      ]);
    });
  });

  it("adds nullable thread pinning columns and index", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(
        "CREATE TABLE threads (id text PRIMARY KEY NOT NULL, project_id text NOT NULL, archived_at integer, deleted_at integer);",
      );
      runMigration(db, "0008_thread_pinning.sql");

      const columnsByName = new Map(
        allRows<{ name: string; notnull: number }>(
          db,
          "PRAGMA table_info(threads)",
        ).map((column) => [column.name, column]),
      );

      expect(columnsByName.get("pinned_at")?.notnull).toBe(0);
      expect(columnsByName.get("pin_sort_key")?.notnull).toBe(0);
      expect(readIndexNames(db, "threads")).toContain("threads_pin_sort_idx");
    });
  });

  it("adds an empty nullable thread shelf column and index", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE threads (id text PRIMARY KEY NOT NULL, project_id text NOT NULL, archived_at integer, deleted_at integer);
        INSERT INTO threads (id, project_id) VALUES ('thr_existing', 'proj_a');
      `);
      runMigration(db, "0155_thread_shelf.sql");

      const shelvedAtColumn = allRows<{ name: string; notnull: number }>(
        db,
        "PRAGMA table_info(threads)",
      ).find((column) => column.name === "shelved_at");

      expect(shelvedAtColumn?.notnull).toBe(0);
      expect(
        getRow<{ shelvedAt: number | null }>(
          db,
          "SELECT shelved_at AS shelvedAt FROM threads WHERE id = 'thr_existing'",
        ),
      ).toEqual({ shelvedAt: null });
      expect(readIndexNames(db, "threads")).toContain("threads_shelf_sort_idx");
    });
  });

  it("migrates official marketplace provenance to the singleton catalog without changing direct source data", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        ${LEGACY_PLUGINS_MARKETPLACES_DDL}
        INSERT INTO marketplaces VALUES
          ('bb-official', 'git', 'https://github.com/ymichael/bb.git', 'main', '{"schemaVersion":1,"name":"bb-official","displayName":"BB Official","plugins":[]}', 10, 20, NULL, 1, 20),
          ('other', 'git', 'https://example.test/catalog.git', 'main', '{"schemaVersion":1}', 30, 40, NULL, 2, 40);
        INSERT INTO plugins VALUES
          ('official', 'marketplace', 'bb-official', 'notes', 'npm:notes@^1'),
          ('third-party', 'marketplace', 'other', 'tasks', 'git:https://example.test/tasks@main'),
          ('already-direct', 'direct', NULL, NULL, 'path:/tmp/plugin');
      `);

      runMigration(db, "0072_bizarre_the_liberteens.sql");

      expect(
        allRows<{
          catalogEntryId: string | null;
          id: string;
          provenance: string;
        }>(
          db,
          "SELECT id, provenance, catalog_entry_id AS catalogEntryId FROM plugins ORDER BY id",
        ),
      ).toEqual([
        { id: "already-direct", provenance: "direct", catalogEntryId: null },
        { id: "official", provenance: "catalog", catalogEntryId: "notes" },
        { id: "third-party", provenance: "direct", catalogEntryId: null },
      ]);
      expect(
        getRow<{ catalogJson: string; lastAttemptedRefreshAt: number | null }>(
          db,
          "SELECT catalog_json AS catalogJson, last_attempted_refresh_at AS lastAttemptedRefreshAt FROM plugin_catalog",
        ),
      ).toEqual({
        catalogJson: '{"schemaVersion":1,"plugins":[]}',
        lastAttemptedRefreshAt: 20,
      });
      expect(readTableNames(db)).not.toContain("marketplaces");
      expect(
        getRow<{ source: string }>(
          db,
          "SELECT source FROM plugins WHERE id = 'third-party'",
        ),
      ).toEqual({ source: "git:https://example.test/tasks@main" });
    });
  });

  it("does not grant catalog provenance to a custom marketplace named bb-official", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        ${LEGACY_PLUGINS_MARKETPLACES_DDL}
        INSERT INTO marketplaces VALUES ('bb-official', 'git', 'https://example.test/custom.git', 'main', '{"schemaVersion":1}', 10, 20, NULL, 1, 20);
        INSERT INTO plugins VALUES ('custom', 'marketplace', 'bb-official', 'custom-entry', 'npm:bb-plugin-custom@^1');
      `);

      runMigration(db, "0072_bizarre_the_liberteens.sql");

      expect(
        getRow<{
          catalogEntryId: string | null;
          id: string;
          provenance: string;
        }>(
          db,
          "SELECT id, provenance, catalog_entry_id AS catalogEntryId FROM plugins",
        ),
      ).toEqual({ id: "custom", provenance: "direct", catalogEntryId: null });
      expect(
        getRow<{ count: number }>(
          db,
          "SELECT COUNT(*) AS count FROM plugin_catalog",
        ),
      ).toEqual({ count: 0 });
    });
  });

  it("moves the curated marketplace, its icons, and its installs together", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE plugin_marketplaces (name text PRIMARY KEY NOT NULL, etag text, last_modified text);
        CREATE TABLE plugin_marketplace_icons (marketplace_name text NOT NULL, entry_id text NOT NULL, PRIMARY KEY (marketplace_name, entry_id));
        CREATE TABLE plugins (id text PRIMARY KEY NOT NULL, catalog_marketplace_name text);
        INSERT INTO plugin_marketplaces VALUES ('bb-official', 'W/"abc"', 'Wed, 01 Jan 2025 00:00:00 GMT'), ('acme', 'W/"xyz"', 'Thu, 02 Jan 2025 00:00:00 GMT');
        INSERT INTO plugin_marketplace_icons VALUES ('bb-official', 'notes'), ('acme', 'tasks');
        INSERT INTO plugins VALUES ('notes', 'bb-official'), ('tasks', 'acme'), ('local', NULL);
      `);

      runMigration(db, "0098_rename_curated_marketplace.sql");

      expect(
        allRows<{ name: string }>(
          db,
          "SELECT name FROM plugin_marketplaces ORDER BY name",
        ),
      ).toEqual([{ name: "acme" }, { name: "bb-community" }]);
      expect(
        allRows<{ marketplaceName: string }>(
          db,
          "SELECT marketplace_name AS marketplaceName FROM plugin_marketplace_icons ORDER BY marketplace_name",
        ),
      ).toEqual([
        { marketplaceName: "acme" },
        { marketplaceName: "bb-community" },
      ]);
      expect(
        allRows<{ catalogMarketplaceName: string | null; id: string }>(
          db,
          "SELECT id, catalog_marketplace_name AS catalogMarketplaceName FROM plugins ORDER BY id",
        ),
      ).toEqual([
        { id: "local", catalogMarketplaceName: null },
        { id: "notes", catalogMarketplaceName: "bb-community" },
        { id: "tasks", catalogMarketplaceName: "acme" },
      ]);
      expect(
        allRows<{
          etag: string | null;
          lastModified: string | null;
          name: string;
        }>(
          db,
          "SELECT name, etag, last_modified AS lastModified FROM plugin_marketplaces ORDER BY name",
        ),
      ).toEqual([
        {
          name: "acme",
          etag: 'W/"xyz"',
          lastModified: "Thu, 02 Jan 2025 00:00:00 GMT",
        },
        { name: "bb-community", etag: null, lastModified: null },
      ]);
    });
  });

  it("moves the bundled provider usage plugin and its footer preferences to the bb-- id", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      db.$client.exec(`
        INSERT INTO plugins (id, source, root_dir, version, enabled, installed_at, updated_at, provenance, source_kind, source_builtin_name, removed_at)
        VALUES
          ('provider-usage', 'builtin:provider-usage', '/bundled/provider-usage', '0.1.0', 0, 1, 1, 'builtin', 'builtin', 'provider-usage', 7),
          ('usage', 'git:https://example.com/usage.git', '/managed/usage', '0.3.1', 1, 1, 1, 'catalog', 'git', NULL, NULL);
        INSERT INTO ui_preferences (key, value_json, revision, updated_at) VALUES
          ('sidebar.footerOrder', '["builtin:settings","plugin:provider-usage/usage","plugin:usage/usage"]', 3, 1),
          ('sidebar.hiddenFooterItems', '["plugin:provider-usage/usage"]', 5, 1),
          ('sidebar.visiblePluginPanels', '["provider-usage/usage"]', 2, 1);
      `);

      runMigration(db, "0135_rename_provider_usage_plugin_id.sql");

      expect(
        allRows<{ enabled: number; id: string; removedAt: number | null }>(
          db,
          "SELECT id, enabled, removed_at AS removedAt FROM plugins ORDER BY id",
        ),
      ).toEqual([
        { id: "bb--provider-usage", enabled: 0, removedAt: 7 },
        { id: "usage", enabled: 1, removedAt: null },
      ]);
      expect(
        allRows<{ key: string; revision: number; valueJson: string }>(
          db,
          "SELECT key, value_json AS valueJson, revision FROM ui_preferences ORDER BY key",
        ),
      ).toEqual([
        {
          key: "sidebar.footerOrder",
          valueJson:
            '["builtin:settings","plugin:bb--provider-usage/usage","plugin:usage/usage"]',
          revision: 4,
        },
        {
          key: "sidebar.hiddenFooterItems",
          valueJson: '["plugin:bb--provider-usage/usage"]',
          revision: 6,
        },
        {
          key: "sidebar.visiblePluginPanels",
          valueJson: '["provider-usage/usage"]',
          revision: 2,
        },
      ]);
    });
  });

  it("leaves a user-installed provider-usage plugin under its own id", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      db.$client.exec(
        `INSERT INTO plugins (id, source, root_dir, version, enabled, installed_at, updated_at, provenance, source_kind)
         VALUES ('provider-usage', 'git:https://github.com/braedonsaunders/bb-plugin-provider-usage.git', '/managed/provider-usage', '0.4.0', 1, 1, 1, 'catalog', 'git')`,
      );
      runMigration(db, "0135_rename_provider_usage_plugin_id.sql");
      expect(allRows(db, "SELECT id FROM plugins")).toEqual([
        { id: "provider-usage" },
      ]);
    });
  });

  it("names only catalog provenance during the marketplace upgrade", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE plugins (id text PRIMARY KEY NOT NULL, provenance text NOT NULL, catalog_entry_id text);
        INSERT INTO plugins VALUES ('catalog-plugin', 'catalog', 'catalog-entry'), ('direct-plugin', 'direct', NULL), ('builtin-plugin', 'builtin', NULL);
      `);
      runMigration(db, "0095_normal_elektra.sql");

      expect(
        allRows<{ catalogMarketplaceName: string | null; id: string }>(
          db,
          "SELECT id, catalog_marketplace_name AS catalogMarketplaceName FROM plugins ORDER BY id",
        ),
      ).toEqual([
        { id: "builtin-plugin", catalogMarketplaceName: null },
        { id: "catalog-plugin", catalogMarketplaceName: "bb-official" },
        { id: "direct-plugin", catalogMarketplaceName: null },
      ]);
    });
  });

  it("seeds the Keep Awake configuration from the legacy preference", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      rewindMultiUserTeams(db);
      db.$client.exec(`
        CREATE TABLE app_settings (id text PRIMARY KEY NOT NULL, caffeinate integer DEFAULT false NOT NULL, updated_at integer NOT NULL);
        INSERT INTO app_settings (id, caffeinate, updated_at) VALUES ('current', 1, 123);
        DELETE FROM plugin_kv WHERE plugin_id = 'keep-awake' AND key = 'configuration';
        DELETE FROM __drizzle_migrations WHERE created_at >= 1795638421768;
      `);
      migrate(db);
      expect(readTableNames(db)).not.toContain("app_settings");
      expect(
        getRow<{
          key: string;
          pluginId: string;
          updatedAt: number;
          value: string;
        }>(
          db,
          "SELECT plugin_id AS pluginId, key, value, updated_at AS updatedAt FROM plugin_kv WHERE plugin_id = 'keep-awake' AND key = 'configuration'",
        ),
      ).toEqual({
        pluginId: "keep-awake",
        key: "configuration",
        value: JSON.stringify({
          enabled: true,
          selection: { mode: "all" },
        }),
        updatedAt: 123,
      });
    });
  });

  it("backfills legacy side-chat rows to hidden visibility", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);

      const host = upsertHost(db, noopNotifier, {
        id: "host-side-chat-visibility",
        name: "Migration Host",
      });

      const { project } = createProject(db, noopNotifier, {
        name: "Migration Project",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/side-chat-visibility",
        },
      });

      const originKindSideChat = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        originKind: "fork",
      });

      restoreLegacyThreadOriginColumn(db);

      const legacyOriginSideChat = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      const fork = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        originKind: "fork",
      });

      runSql(
        db,
        "UPDATE threads SET origin_kind = 'side-chat' WHERE id = ?",
        originKindSideChat.id,
      );
      runSql(
        db,
        "UPDATE threads SET child_origin = 'side-chat' WHERE id = ?",
        legacyOriginSideChat.id,
      );
      dropColumnIfPresent(db, "system_experiments", "side_chat_plugin");
      runMigration(db, "0079_side_chat_plugin.sql");

      expect(
        allRows<{ id: string; visibility: string }>(
          db,
          "SELECT id, visibility FROM threads WHERE id IN (?, ?, ?) ORDER BY id",
          originKindSideChat.id,
          legacyOriginSideChat.id,
          fork.id,
        ),
      ).toEqual(
        [
          { id: originKindSideChat.id, visibility: "hidden" },
          { id: legacyOriginSideChat.id, visibility: "hidden" },
          { id: fork.id, visibility: "visible" },
        ].sort((left, right) => left.id.localeCompare(right.id)),
      );
    });
  });

  it("backfills normalized parent tool-call ids from legacy event payloads", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);

      const host = upsertHost(db, noopNotifier, {
        name: "event-parent-migration-host",
      });

      const { project } = createProject(db, noopNotifier, {
        name: "event-parent-migration-project",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/event-parent-migration",
        },
      });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      rewindEnvironmentRowFactsMigration(db);
      rewindEnvironmentProvidersMigration(db);
      dropEventParentToolCallIdColumn(db);
      dropColumnIfPresent(db, "plugin_marketplaces", "stats_json");
      dropQueueReworkSchema(db);
      runSql(
        db,
        "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
        MIGRATION_WHEN.eventParentToolCall,
      );
      db.$client.exec(`
        INSERT INTO events (id, thread_id, scope_kind, turn_id, sequence, type, item_id, item_kind, data, created_at) VALUES
          ('evt_top_level_parent', '${thread.id}', 'turn', 'legacy-turn', 1, 'turn/started', NULL, NULL, '{"parentToolCallId":"parent-top-level"}', 1),
          ('evt_item_parent', '${thread.id}', 'turn', 'legacy-turn', 2, 'item/completed', 'child-message', 'agentMessage', '{"item":{"id":"child-message","type":"agentMessage","parentToolCallId":"parent-item"}}', 2),
          ('evt_no_parent', '${thread.id}', 'thread', NULL, 3, 'system/error', NULL, NULL, '{"message":"parentToolCallId is only text here"}', 3),
          ('evt_malformed_parent', '${thread.id}', 'thread', NULL, 4, 'system/error', NULL, NULL, '{"parentToolCallId":', 4);
      `);

      migrate(db);

      expect(
        allRows<{ id: string; parentToolCallId: string | null }>(
          db,
          "SELECT id, parent_tool_call_id AS parentToolCallId FROM events WHERE id LIKE 'evt_%_parent' ORDER BY id",
        ),
      ).toEqual([
        { id: "evt_item_parent", parentToolCallId: "parent-item" },
        { id: "evt_malformed_parent", parentToolCallId: null },
        { id: "evt_no_parent", parentToolCallId: null },
        { id: "evt_top_level_parent", parentToolCallId: "parent-top-level" },
      ]);
      expect(readIndexNames(db, "events")).toContain(
        "events_parent_tool_call_thread_parent_sequence_idx",
      );
    });
  });
});

describe("environment providers migration", () => {
  const environmentProvidersMigrationWhen = 1788386943764;

  function seedPreProviderEnvironments(db: DbConnection): void {
    dropTables(db, [
      "provider_model_catalogs",
      "ui_preference_defaults",
      "ui_preferences",
      "retained_event_outputs",
    ]);
    rewindEnvironmentRowFactsMigration(db);
    rewindEnvironmentProvidersMigration(db);
    dropQueuedMessageAttemptColumns(db);
    runSql(
      db,
      "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
      environmentProvidersMigrationWhen,
    );
    db.$client.exec(`
      INSERT INTO hosts (id, name, type, created_at, updated_at) VALUES ('host_ep', 'provider host', 'persistent', 1000, 1000);
      INSERT INTO projects (id, name, created_at, updated_at) VALUES ('proj_ep', 'provider project', 1000, 1000);
      INSERT INTO environments (
        id, project_id, host_id, path, managed, base_branch,
        retire_requested_at, destroy_attempt_id, workspace_provision_type,
        status, created_at, updated_at
      ) VALUES
        ('env_named', 'proj_ep', 'host_ep', '/w/named', 1, 'release/1.2', NULL, NULL, 'managed-worktree', 'ready', 1000, 1000),
        ('env_default', 'proj_ep', 'host_ep', '/w/default', 1, NULL, NULL, NULL, 'managed-worktree', 'ready', 1000, 1000),
        ('env_personal', 'proj_ep', 'host_ep', '/w/personal', 1, NULL, NULL, NULL, 'personal', 'ready', 1000, 1000),
        ('env_personal_gone', 'proj_ep', 'host_ep', NULL, 1, NULL, NULL, NULL, 'personal', 'destroyed', 1000, 1000),
        ('env_retiring', 'proj_ep', 'host_ep', '/w/retiring', 1, NULL, 5000, NULL, 'managed-worktree', 'retiring', 1000, 1000),
        ('env_destroying', 'proj_ep', 'host_ep', '/w/destroying', 1, NULL, 5000, 'rpc_attempt', 'managed-worktree', 'destroying', 1000, 1000),
        ('env_unmanaged', 'proj_ep', 'host_ep', '/w/unmanaged', 0, NULL, NULL, NULL, 'unmanaged', 'ready', 1000, 1000);
    `);

    const insertPendingThread = db.$client.prepare<[string, string]>(
      `INSERT INTO threads (id, project_id, provider_id, status, pending_start_context, latest_attention_at, created_at, updated_at)
       VALUES (?, 'proj_ep', 'codex', 'pending', ?, 1000, 1000, 1000)`,
    );

    insertPendingThread.run(
      "thr_worktree_pending",
      JSON.stringify({
        environmentIntent: {
          type: "direct-managed",
          hostId: "host_ep",
          sourcePath: "/checkouts/omnyo",
          baseBranch: { kind: "named", name: "release/1.2" },
          workspaceProvisionType: "managed-worktree",
        },
      }),
    );
    insertPendingThread.run(
      "thr_personal_pending",
      JSON.stringify({
        environmentIntent: {
          type: "direct-personal",
          hostId: "host_ep",
          workspaceProvisionType: "personal",
        },
      }),
    );
  }

  function readPendingStartContext(db: DbConnection, threadId: string) {
    const row = getRow<{ startupContext: string | null }>(
      db,
      "SELECT startup_context AS startupContext FROM threads WHERE id = ?",
      threadId,
    );

    return JSON.parse(row?.startupContext ?? "null") as unknown;
  }

  it("records bundled plugin owners while migrating legacy environments", () => {
    withDb(createMigratedConnection(), (db) => {
      seedPreProviderEnvironments(db);
      migrate(db);
      expect(
        allRows<{ owner: string | null; provider: string }>(
          db,
          "SELECT DISTINCT environment_provider_id AS provider, environment_provider_plugin_id AS owner FROM environments ORDER BY provider",
        ),
      ).toEqual([
        { provider: "git-worktree", owner: "environment-git-worktree" },
        {
          provider: "personal-workspace",
          owner: "environment-personal-workspace",
        },
        { provider: "project-checkout", owner: "environment-project-checkout" },
      ]);
    });
  });

  it("hands managed worktree, personal, and attached rows to their providers", () => {
    withDb(createMigratedConnection(), (db) => {
      seedPreProviderEnvironments(db);
      migrate(db);

      expect(
        allRows<{
          environmentProviderId: string | null;
          environmentProviderInstanceKey: string | null;
          environmentProviderSelection: string | null;
          id: string;
        }>(
          db,
          `SELECT id, environment_provider_id AS environmentProviderId,
             environment_provider_selection AS environmentProviderSelection,
             environment_provider_instance_key AS environmentProviderInstanceKey
           FROM environments ORDER BY id`,
        ),
      ).toEqual([
        {
          id: "env_default",
          environmentProviderId: "git-worktree",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":{"branch":{"kind":"default"}}}',
          environmentProviderInstanceKey: null,
        },
        {
          id: "env_destroying",
          environmentProviderId: "git-worktree",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":{"branch":{"kind":"default"}}}',
          environmentProviderInstanceKey: null,
        },
        {
          id: "env_named",
          environmentProviderId: "git-worktree",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":{"branch":{"kind":"named","name":"release/1.2"}}}',
          environmentProviderInstanceKey: null,
        },
        {
          id: "env_personal",
          environmentProviderId: "personal-workspace",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":null}',
          environmentProviderInstanceKey: null,
        },
        {
          id: "env_personal_gone",
          environmentProviderId: "personal-workspace",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":null}',
          environmentProviderInstanceKey: null,
        },
        {
          id: "env_retiring",
          environmentProviderId: "git-worktree",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":{"branch":{"kind":"default"}}}',
          environmentProviderInstanceKey: null,
        },
        {
          id: "env_unmanaged",
          environmentProviderId: "project-checkout",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":{"path":"/w/unmanaged"}}',
          environmentProviderInstanceKey: null,
        },
      ]);
    });
  });

  it("hands main's path-less legacy rows to each environment provider", () => {
    withDb(createMigratedConnection(), (db) => {
      seedPreProviderEnvironments(db);
      db.$client.exec(`
        INSERT INTO environments (
          id, project_id, host_id, path, managed, base_branch,
          retire_requested_at, destroy_attempt_id, workspace_provision_type,
          status, created_at, updated_at
        ) VALUES
          ('env_pathless_managed', 'proj_ep', 'host_ep', NULL, 1, NULL, NULL, NULL, 'managed-worktree', 'error', 1000, 1000),
          ('env_pathless_personal', 'proj_ep', 'host_ep', NULL, 1, NULL, NULL, NULL, 'personal', 'error', 1000, 1000),
          ('env_pathless_unmanaged', 'proj_ep', 'host_ep', NULL, 0, NULL, NULL, NULL, 'unmanaged', 'error', 1000, 1000);
      `);
      migrate(db);

      expect(
        allRows<{
          environmentProviderId: string | null;
          environmentProviderSelection: string | null;
          id: string;
          isWorktree: number;
          path: string | null;
          providerOwnsPath: number;
          status: string;
        }>(
          db,
          `SELECT id, path, status, environment_provider_id AS environmentProviderId,
             environment_provider_selection AS environmentProviderSelection,
             is_worktree AS isWorktree, provider_owns_path AS providerOwnsPath
           FROM environments WHERE id LIKE 'env_pathless_%' ORDER BY id`,
        ),
      ).toEqual([
        {
          id: "env_pathless_managed",
          path: null,
          status: "error",
          environmentProviderId: "git-worktree",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":{"branch":{"kind":"default"}}}',
          isWorktree: 1,
          providerOwnsPath: 1,
        },
        {
          id: "env_pathless_personal",
          path: null,
          status: "error",
          environmentProviderId: "personal-workspace",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":null}',
          isWorktree: 0,
          providerOwnsPath: 1,
        },
        {
          id: "env_pathless_unmanaged",
          path: null,
          status: "error",
          environmentProviderId: "project-checkout",
          environmentProviderSelection:
            '{"machine":{"type":"existing","hostId":"host_ep"},"inputs":{}}',
          isWorktree: 0,
          providerOwnsPath: 0,
        },
      ]);
    });
  });

  it("backfills the worktree and path-ownership row facts by provider", () => {
    withDb(createMigratedConnection(), (db) => {
      seedPreProviderEnvironments(db);
      migrate(db);

      expect(
        allRows<{ id: string; isWorktree: number; providerOwnsPath: number }>(
          db,
          "SELECT id, is_worktree AS isWorktree, provider_owns_path AS providerOwnsPath FROM environments ORDER BY id",
        ),
      ).toEqual([
        { id: "env_default", isWorktree: 1, providerOwnsPath: 1 },
        { id: "env_destroying", isWorktree: 1, providerOwnsPath: 1 },
        { id: "env_named", isWorktree: 1, providerOwnsPath: 1 },
        { id: "env_personal", isWorktree: 0, providerOwnsPath: 1 },
        { id: "env_personal_gone", isWorktree: 0, providerOwnsPath: 1 },
        { id: "env_retiring", isWorktree: 1, providerOwnsPath: 1 },
        { id: "env_unmanaged", isWorktree: 0, providerOwnsPath: 0 },
      ]);
    });
  });

  it("settles retiring and destroying rows and drops core's retire, destroy and provision type columns", () => {
    withDb(createMigratedConnection(), (db) => {
      seedPreProviderEnvironments(db);
      migrate(db);

      expect(
        allRows<{ id: string; status: string }>(
          db,
          "SELECT id, status FROM environments ORDER BY id",
        ),
      ).toEqual([
        { id: "env_default", status: "ready" },
        { id: "env_destroying", status: "error" },
        { id: "env_named", status: "ready" },
        { id: "env_personal", status: "ready" },
        { id: "env_personal_gone", status: "destroyed" },
        { id: "env_retiring", status: "ready" },
        { id: "env_unmanaged", status: "ready" },
      ]);

      const environmentColumns = listTableColumnNames(db, "environments");
      expect(environmentColumns).not.toContain("managed");
      expect(environmentColumns).not.toContain("retire_requested_at");
      expect(environmentColumns).not.toContain("destroy_attempt_id");
      expect(environmentColumns).not.toContain("workspace_provision_type");
    });
  });

  it("rewrites pending threads' stored direct intents into provider selections", () => {
    withDb(createMigratedConnection(), (db) => {
      seedPreProviderEnvironments(db);
      migrate(db);

      expect(readPendingStartContext(db, "thr_worktree_pending")).toEqual({
        kind: "pending",
        environmentIntent: {
          type: "provider",
          environmentProviderId: "git-worktree",
          machine: { type: "existing", hostId: "host_ep" },
          inputs: { branch: { kind: "named", name: "release/1.2" } },
        },
      });
      expect(readPendingStartContext(db, "thr_personal_pending")).toEqual({
        kind: "pending",
        environmentIntent: {
          type: "provider",
          environmentProviderId: "personal-workspace",
          machine: { type: "existing", hostId: "host_ep" },
          inputs: null,
        },
      });
    });
  });
});

describe("machine providers migration", () => {
  it("backfills server access for machines with a legacy access identity", () => {
    withDb(createConnection(":memory:"), (db) => {
      db.$client.exec(`
        CREATE TABLE hosts (id text PRIMARY KEY NOT NULL, name text NOT NULL, type text NOT NULL, connect_machine_id text, destroyed_at integer);
        CREATE TABLE project_sources (id text PRIMARY KEY NOT NULL);
        CREATE TABLE host_daemon_sessions (id text PRIMARY KEY NOT NULL, host_type text NOT NULL);
        CREATE TEMP TABLE bb_migration_local_host (id text PRIMARY KEY NOT NULL);
        INSERT INTO hosts VALUES ('legacy', 'Legacy', 'persistent', 'cloud-machine', NULL), ('direct', 'Direct', 'persistent', NULL, NULL);
      `);
      runMigration(db, "0117_machine_providers.sql");

      expect(
        allRows<{ id: string; providerId: string | null; type: string }>(
          db,
          "SELECT id, server_access_provider_id AS providerId, type FROM hosts ORDER BY id",
        ),
      ).toEqual([
        { id: "direct", providerId: null, type: "persistent" },
        { id: "legacy", providerId: "connect", type: "persistent" },
      ]);
    });
  });
});

describe("environment and thread startup ownership migration", () => {
  it.each(["creating", "cancelled"])(
    "preserves %s allocation checkpoints and keeps attached environment resources authoritative",
    (phase) => {
      withDb(createMigratedConnection(), (db) => {
        rewindMachineProvidersMigration(db);
        rewindEnvironmentProvisioningMigration(db);
        dropQueuedMessageAttemptColumns(db);

        const legacySchema = readFileSync(
          drizzleMigrationPath("0113_environment_providers.sql"),
          "utf8",
        ).split("--> statement-breakpoint")[0]!;

        db.$client.exec(legacySchema);
        dropTables(db, ["environment_hook_operations"]);
        runSql(
          db,
          "DELETE FROM __drizzle_migrations WHERE created_at >= ?",
          MIGRATION_WHEN.environmentProvisioning,
        );
        db.$client.exec(`
          INSERT INTO hosts (id, name, type, created_at, updated_at) VALUES ('host_ownership', 'test', 'persistent', 1, 1);
          INSERT INTO projects (id, name, created_at, updated_at) VALUES ('proj_ownership', 'test', 1, 1);
          INSERT INTO threads (id, project_id, provider_id, status, latest_attention_at, created_at, updated_at)
            VALUES ('thr_creating', 'proj_ownership', 'codex', 'starting', 1, 1, 1), ('thr_attached', 'proj_ownership', 'codex', 'starting', 1, 1, 1);
          INSERT INTO environments (id, project_id, host_id, path, status, resource, created_at, updated_at)
            VALUES ('env_attached', 'proj_ownership', 'host_ownership', '/tmp/attached', 'ready', '{"new":"checkpoint"}', 1, 1);
        `);

        const request = {
          clientRequestId: "request",
          environmentIntent: {
            type: "provider",
            environmentProviderId: "test",
            machine: { type: "existing", hostId: "host_ownership" },
            inputs: null,
          },
          input: [{ type: "text", text: "original message" }],
        };

        const selection = JSON.stringify({
          machine: { type: "existing", hostId: "host_ownership" },
          inputs: null,
        });

        const insert = db.$client.prepare(
          `INSERT INTO environment_launches (thread_id, provider_id, provider_plugin_id, path_rejected, attempt, phase, started_at, failed_at, failure, message, transient_failures, path_key, host_id, path, claim_path, owns_path, resource, step_text, pending_log, environment_id, selection, request, cancel_pending)
           VALUES (?, 'test', 'test-plugin', 0, 3, ?, 20, NULL, NULL, NULL, 1, 'stable-key', 'host_ownership', ?, ?, 1, ?, 'Preparing', 'output', ?, ?, ?, 0)`,
        );

        insert.run(
          "thr_creating",
          "creating",
          "/tmp/creating",
          "/tmp/creating",
          '{"allocated":"resource"}',
          null,
          selection,
          JSON.stringify(request),
        );
        insert.run(
          "thr_attached",
          "ready",
          "/tmp/attached",
          "/tmp/attached",
          '{"old":"checkpoint"}',
          "env_attached",
          selection,
          JSON.stringify(request),
        );

        if (phase === "cancelled") {
          db.$client.exec(
            "UPDATE environment_launches SET phase = 'cancelled', cancel_pending = 1 WHERE thread_id = 'thr_creating'",
          );
        }

        migrate(db);

        expect(
          getRow(
            db,
            "SELECT teardown_status FROM environments WHERE owner_thread_id = 'thr_creating'",
          ),
        ).toEqual({
          teardown_status: phase === "cancelled" ? "running" : null,
        });
        expect(
          getRow(
            db,
            "SELECT id, resource, attempt, claim_path FROM environments WHERE owner_thread_id = 'thr_creating'",
          ),
        ).toEqual({
          id: "env_provision_thr_creating",
          resource: '{"allocated":"resource"}',
          attempt: 3,
          claim_path: "/tmp/creating",
        });
        expect(
          getRow(
            db,
            "SELECT resource FROM environments WHERE id = 'env_attached'",
          ),
        ).toEqual({ resource: '{"new":"checkpoint"}' });

        const stored = getRow<{ startup_context: string }>(
          db,
          "SELECT startup_context FROM threads WHERE id = 'thr_creating'",
        )!;

        expect(JSON.parse(stored.startup_context).state).not.toHaveProperty(
          "stage",
        );
        expect(JSON.parse(stored.startup_context)).toMatchObject({
          kind: "provisioning",
          request,
          state: {
            environmentId: null,
            provisioningId: "provision_migrated_thr_creating",
          },
        });
        expect(
          getRow(
            db,
            "SELECT name FROM sqlite_master WHERE name = 'environment_launches'",
          ),
        ).toBeUndefined();
        expect(allRows(db, "PRAGMA foreign_key_check")).toEqual([]);
      });
    },
  );

  it("backfills retained_event_outputs.thread_id and creates the thread lookup index in 0192", () => {
    withDb(createMigratedConnection(), (db) => {
      const host = upsertHost(db, noopNotifier, { name: "local" });

      const { project } = createProject(db, noopNotifier, {
        name: "retained-output-migration-project",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/inert/retained-output-migration",
        },
      });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
      });

      runSql(
        db,
        `INSERT INTO events (id, thread_id, scope_kind, sequence, type, data, created_at)
         VALUES (?, ?, 'thread', 1, 'item/completed', '{}', 1234)`,
        "evt-archived-backfill",
        thread.id,
      );
      runSql(
        db,
        `UPDATE threads SET archived_at = 1000 WHERE id = ?`,
        thread.id,
      );
      dropIndexes(db, ["retained_event_outputs_thread_event_idx"]);
      dropColumnIfPresent(db, "retained_event_outputs", "thread_id");
      runSql(
        db,
        `INSERT INTO retained_event_outputs (event_id, output_path, value, expires_at)
         VALUES (?, 'aggregatedOutput', '"hello"', 9999999999999)`,
        "evt-archived-backfill",
      );

      runMigration(db, "0192_retained_event_outputs_thread_idx.sql");

      expect(readIndexNames(db, "retained_event_outputs")).toContain(
        "retained_event_outputs_thread_event_idx",
      );
      expect(
        getRow<{ thread_id: string | null }>(
          db,
          "SELECT thread_id FROM retained_event_outputs WHERE event_id = 'evt-archived-backfill'",
        ),
      ).toEqual({ thread_id: thread.id });

      expect(
        deleteArchivedRetainedEventOutputs(db, {
          archivedBefore: 2000,
          limit: 10,
        }),
      ).toEqual({
        deleted: 1,
        deletedBytes: 7,
        threadIds: [thread.id],
      });
    });
  });
});
