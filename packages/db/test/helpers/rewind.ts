import { readFileSync } from "node:fs";
import type { DbConnection } from "../../src/index.js";

export function withDb<T>(db: DbConnection, fn: (db: DbConnection) => T): T {
  try {
    return fn(db);
  } finally {
    db.$client.close();
  }
}

export function listTableColumnNames(
  db: DbConnection,
  table: string,
  pragma: "table_info" | "table_xinfo" = "table_info",
): string[] {
  return db.$client
    .prepare<[], { name: string }>(`PRAGMA ${pragma}(${table})`)
    .all()
    .map((column) => column.name);
}

export function hasTableColumn(
  db: DbConnection,
  table: string,
  column: string,
  pragma: "table_info" | "table_xinfo" = "table_info",
): boolean {
  return listTableColumnNames(db, table, pragma).includes(column);
}

export function addColumnIfMissing(
  db: DbConnection,
  table: string,
  column: string,
  columnDefinitionSql: string,
): void {
  if (!hasTableColumn(db, table, column)) {
    db.$client.exec(`ALTER TABLE ${table} ADD ${columnDefinitionSql}`);
  }
}

export function dropColumnIfPresent(
  db: DbConnection,
  table: string,
  column: string,
  options?: { pragma?: "table_info" | "table_xinfo"; preDropSql?: string },
): void {
  if (hasTableColumn(db, table, column, options?.pragma)) {
    if (options?.preDropSql) {
      db.$client.exec(options.preDropSql);
    }

    db.$client.prepare(`ALTER TABLE ${table} DROP COLUMN ${column}`).run();
  }
}

export function dropColumnsIfPresent(
  db: DbConnection,
  table: string,
  columns: readonly string[],
): void {
  const existing = new Set(listTableColumnNames(db, table));

  for (const column of columns) {
    if (existing.has(column)) {
      db.$client.prepare(`ALTER TABLE ${table} DROP COLUMN ${column}`).run();
    }
  }
}

export function dropTables(db: DbConnection, tables: readonly string[]): void {
  for (const table of tables) {
    db.$client.exec(`DROP TABLE IF EXISTS ${table}`);
  }
}

export function dropIndexes(
  db: DbConnection,
  indexes: readonly string[],
): void {
  for (const index of indexes) {
    db.$client.exec(`DROP INDEX IF EXISTS \`${index}\``);
  }
}

export function runMigrationSqlFile(
  db: DbConnection,
  migrationPath: string,
): void {
  for (const statement of readFileSync(migrationPath, "utf-8")
    .split("--> statement-breakpoint")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)) {
    db.$client.exec(statement);
  }
}

export function dropPluginEnabledFollowsDefaultColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "plugins", "enabled_follows_default");
}

export function rewindThreadPruningWork(db: DbConnection): void {
  db.$client.exec(`
    DROP TRIGGER IF EXISTS timeline_history_thread_insert;
    DROP TRIGGER IF EXISTS timeline_history_event_replacement;
    DROP TRIGGER IF EXISTS timeline_history_event_insert;
    DROP TRIGGER IF EXISTS timeline_history_event_update;
    DROP TRIGGER IF EXISTS timeline_history_event_delete;
    DROP INDEX IF EXISTS events_thread_accepted_client_request_idx;
    DELETE FROM __drizzle_migrations WHERE created_at >= 1791399370294;
  `);
  dropTables(db, [
    "thread_timeline_records",
    "thread_history_epochs",
    "server_access_retirements",
    "thread_pruning_work",
  ]);
  dropReplayCreatedTables(db);
  dropThreadLastMessageAtColumn(db);
  dropHostAvailabilityColumn(db);
  dropColumnIfPresent(db, "thread_pruning_cursors", "work_revision");
}

export function dropIdleLifecycleIndexes(db: DbConnection): void {
  dropIndexes(db, [
    "hosts_pending_provider_idx",
    "threads_deleted_cleanup_idx",
  ]);
}

export function dropQueuedMessageEditHeldUntilColumn(db: DbConnection): void {
  dropQueuedMessageCoalesceColumns(db);
  dropColumnIfPresent(db, "queued_thread_messages", "edit_held_until");
}

export function dropQueuedMessageCoalesceColumns(db: DbConnection): void {
  dropIndexes(db, ["queued_thread_messages_coalesce_idx"]);
  dropColumnsIfPresent(db, "queued_thread_messages", [
    "coalesce_state",
    "coalesce_key",
  ]);
}

export function dropMarketplaceSourceGitSubdirectoryColumn(
  db: DbConnection,
): void {
  dropColumnIfPresent(db, "plugin_marketplaces", "source_git_subdirectory");
}

export function dropThreadLastMessageAtColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "threads", "last_message_at");
}

export function dropHostAvailabilityColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "hosts", "availability");
}

export function dropProjectCustomIconColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "projects", "custom_icon");
}

export function dropPluginArtifactBundledRootDirColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "plugin_artifacts", "bundled_root_dir");
}

export function dropQueuedMessageDeliveryModeColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "queued_thread_messages", "delivery_mode");
}

export function rewindInboxStateMigration(db: DbConnection): void {
  dropTables(db, [
    "thread_wait_conditions",
    "thread_wait_results",
    "thread_waits",
    "thread_turn_marks",
    "thread_receipts",
    "thread_producers",
    "thread_owner_inputs",
    "thread_moves",
    "thread_failures",
  ]);

  if (hasTableColumn(db, "plugin_state_snapshots", "rollback_core_version")) {
    db.$client.exec(
      "ALTER TABLE plugin_state_snapshots RENAME COLUMN rollback_core_version TO rollback_bb_version",
    );
  }
}

export function dropThreadLaunchedByColumn(db: DbConnection): void {
  dropIndexes(db, ["threads_launched_by_idx"]);
  dropColumnIfPresent(db, "threads", "launched_by_thread_id");
}

export function dropQueuedMessageOverridesFailureColumn(
  db: DbConnection,
): void {
  dropColumnIfPresent(db, "queued_thread_messages", "overrides_failure_id");
}

export function dropThreadStatusChangedAtColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "threads", "status_changed_at");
}

export function dropThreadShelfSortKeyColumn(db: DbConnection): void {
  dropColumnIfPresent(db, "threads", "shelf_sort_key");
}

export function dropNativeThreadImportsTable(db: DbConnection): void {
  dropTables(db, ["native_thread_imports"]);
}

function rewindProtectedSubmissions(db: DbConnection): void {
  db.$client.exec(`
    DROP TRIGGER IF EXISTS bot_identity_exclusion;
    DROP TRIGGER IF EXISTS bot_import_exclusion;
    DROP TRIGGER IF EXISTS bot_marked_exclusions;
    DROP TRIGGER IF EXISTS bot_keep_protection;
  `);
  dropTables(db, [
    "bot_reservations",
    "bot_windows",
    "bot_pauses",
    "protected_native_sessions",
  ]);

  for (const table of ["queued_thread_messages", "threads"]) {
    dropColumnsIfPresent(db, table, [
      "protection_digest",
      "protection_scope_json",
    ]);
  }
}

export function rewindExplicitWaits(db: DbConnection): void {
  dropTables(db, ["command_admissions", "thread_idle_moves"]);
  dropIndexes(db, [
    "thread_waits_current_explicit_idx",
    "thread_waits_yield_request_idx",
    "thread_waits_yield_call_idx",
    "thread_results_producer_idx",
    "thread_results_event_idx",
    "thread_results_request_idx",
  ]);
  dropColumnsIfPresent(db, "thread_waits", [
    "explicit_phase",
    "owner_turn_id",
    "yield_call_id",
    "yield_request_key",
    "yield_input_hash",
    "yield_evidence",
    "yield_response",
    "explicit_delivery",
    "explicit_waiting_on",
    "migration_link",
  ]);
  dropColumnsIfPresent(db, "thread_wait_results", [
    "handle_kind",
    "correlation_id",
    "producer_attempt",
    "producer_request_id",
    "producer_turn_id",
    "event_key",
    "expires_at",
    "outcome",
    "result_ref",
  ]);
  dropColumnsIfPresent(db, "thread_owner_inputs", [
    "reserved_wait_id",
    "reserved_generation",
  ]);
}

export function rewindRepositoryMembers(db: DbConnection): void {
  rewindExplicitWaits(db);
  dropColumnIfPresent(db, "hosts", "platform");
  dropTables(db, ["machine_command_sessions", "machine_access_decisions"]);
  dropIndexes(db, ["retained_event_outputs_thread_event_idx"]);
  dropColumnIfPresent(db, "retained_event_outputs", "thread_id");
  dropColumnsIfPresent(db, "thread_waits", [
    "requested_deadline",
    "requested_deadline_duration_ms",
  ]);
  dropColumnsIfPresent(db, "terminal_sessions", [
    "single_command",
    "exited_at",
  ]);
  dropIndexes(db, ["thread_moves_root_idx"]);
  dropColumnsIfPresent(db, "threads", ["storage_retention"]);
  dropTables(db, [
    "thread_handoffs",
    "native_cleanup_holds",
    "environment_repo_members",
    "project_repo_members",
  ]);
}

export function dropBotInvestigationReceipts(db: DbConnection): void {
  rewindRepositoryMembers(db);
  dropTables(db, [
    "bot_investigation_effects",
    "bot_investigation_completions",
  ]);
}

export function dropThreadFailureErrorCodeColumn(db: DbConnection): void {
  dropBotInvestigationReceipts(db);
  rewindProtectedSubmissions(db);
  dropTables(db, [
    "work_handoffs",
    "work_attempt_threads",
    "bot_assignment_fences",
  ]);
  dropColumnIfPresent(db, "thread_questions", "work_binding");
  dropColumnIfPresent(db, "thread_failures", "error_code");
}

export function dropPluginThreadWorkspaceReleases(db: DbConnection): void {
  dropThreadFailureErrorCodeColumn(db);
  db.$client.exec(`
    DROP TRIGGER IF EXISTS plugin_workspace_release_thread_use;
    DROP TRIGGER IF EXISTS plugin_workspace_release_queue_insert;
    DROP TRIGGER IF EXISTS plugin_workspace_release_queue_update;
    DROP TRIGGER IF EXISTS plugin_workspace_release_turn_insert;
    DROP TRIGGER IF EXISTS plugin_workspace_release_turn_update;
    DROP TRIGGER IF EXISTS plugin_workspace_release_wait_insert;
    DROP TRIGGER IF EXISTS plugin_workspace_release_wait_update;
    DROP TRIGGER IF EXISTS plugin_workspace_release_condition_insert;
    DROP TRIGGER IF EXISTS plugin_workspace_release_condition_update;
    DROP TRIGGER IF EXISTS plugin_workspace_release_producer_insert;
    DROP TRIGGER IF EXISTS plugin_workspace_release_producer_update;
    DROP TRIGGER IF EXISTS plugin_workspace_release_interaction_insert;
    DROP TRIGGER IF EXISTS plugin_workspace_release_interaction_update;
    DROP TRIGGER IF EXISTS plugin_workspace_release_background_insert;
    DROP TRIGGER IF EXISTS plugin_workspace_release_background_update;
    DROP TABLE IF EXISTS plugin_thread_workspace_releases;
  `);
}

export function rewindMultiUserTeams(db: DbConnection): void {
  dropPluginThreadWorkspaceReleases(db);
  db.$client.pragma("foreign_keys = OFF");

  try {
    dropIndexes(db, [
      "team_members_relay_user_idx",
      "team_members_role_idx",
      "thread_sections_owner_name_idx",
      "hosts_owner_idx",
      "thread_groups_owner_idx",
    ]);
    dropTables(db, [
      "thread_comments",
      "resource_grants",
      "audit_events",
      "team_members",
      "user_preferences",
      "user_ui_preferences",
      "workspace_settings",
    ]);

    const hasThreadSections =
      db.$client
        .prepare(
          "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'thread_sections'",
        )
        .get() !== undefined;

    dropColumnsIfPresent(db, "thread_sections", ["owner_user_id"]);
    dropColumnsIfPresent(db, "hosts", ["owner_user_id", "execution_enabled"]);
    dropColumnsIfPresent(db, "project_attachments", ["owner_user_id"]);
    dropColumnsIfPresent(db, "projects", ["owner_user_id"]);
    dropColumnsIfPresent(db, "prompt_history_entries", ["owner_user_id"]);
    dropColumnsIfPresent(db, "thread_groups", ["owner_user_id"]);
    dropColumnsIfPresent(db, "threads", ["owner_user_id"]);

    if (
      hasThreadSections &&
      listTableColumnNames(db, "thread_sections").includes("name")
    ) {
      db.$client.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS `thread_sections_name_idx` ON `thread_sections` (`name`)",
      );
    }
  } finally {
    db.$client.pragma("foreign_keys = ON");
  }
}

export function dropPostShelfMigrationArtifacts(db: DbConnection): void {
  rewindMultiUserTeams(db);
  dropIndexes(db, ["threads_group_idx"]);
  dropColumnsIfPresent(db, "threads", [
    "group_id",
    "plugin_home",
    "quiet",
    "claude_profile_binding",
  ]);
  dropTables(db, [
    "thread_groups",
    "coordinator_store",
    "submission_receipts",
    "dispatched_queued_thread_messages",
  ]);
  dropColumnIfPresent(db, "thread_questions", "answered_by");
}

export function dropReplayCreatedTables(db: DbConnection): void {
  dropPostShelfMigrationArtifacts(db);
  dropThreadShelfSortKeyColumn(db);
  dropThreadStatusChangedAtColumn(db);
  dropNativeThreadImportsTable(db);
  dropQueuedMessageOverridesFailureColumn(db);
  dropThreadLaunchedByColumn(db);
  rewindInboxStateMigration(db);
  dropQueuedMessageCoalesceColumns(db);
  dropQueuedMessageDeliveryModeColumn(db);
  dropProjectCustomIconColumn(db);
  dropPluginArtifactBundledRootDirColumn(db);
  dropTables(db, [
    "managed_previews",
    "thread_questions",
    "thread_callbacks",
    "thread_attention_imports",
    "daemon_event_receipts",
  ]);
  dropIndexes(db, ["threads_shelf_sort_idx"]);
  dropColumnIfPresent(db, "threads", "shelved_at");
}
