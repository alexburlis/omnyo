import { investigationMigration, type PluginApi } from "@omnyo/plugin-sdk";

type PluginDatabase = ReturnType<PluginApi["storage"]["database"]>;

export const MIGRATIONS = [
  `
    CREATE TABLE IF NOT EXISTS folders (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      parent_folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      prefix TEXT NOT NULL UNIQUE COLLATE NOCASE,
      next_task_number INTEGER NOT NULL DEFAULT 1 CHECK (next_task_number >= 1),
      color TEXT NOT NULL,
      folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
      linked_bb_project_id TEXT,
      created_at TEXT NOT NULL,
      CHECK (prefix = upper(prefix)),
      CHECK (linked_bb_project_id IS NULL OR linked_bb_project_id GLOB 'proj_*')
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      number INTEGER NOT NULL CHECK (number >= 1),
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK (status IN ('backlog', 'todo', 'in_progress', 'in_review', 'done', 'canceled')),
      priority TEXT NOT NULL CHECK (priority IN ('urgent', 'high', 'medium', 'low', 'none')),
      due_date TEXT,
      parent_task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
      position REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, number),
      CHECK (parent_task_id IS NULL OR parent_task_id <> id),
      CHECK (due_date IS NULL OR due_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
    );

    CREATE TABLE IF NOT EXISTS labels (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      color TEXT NOT NULL,
      UNIQUE (project_id, name)
    );

    CREATE TABLE IF NOT EXISTS task_labels (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      label_id TEXT NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
      PRIMARY KEY (task_id, label_id)
    );

    CREATE TABLE IF NOT EXISTS comments (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('user', 'agent', 'system')),
      author_name TEXT NOT NULL,
      preset_name TEXT,
      thread_id TEXT,
      body TEXT NOT NULL,
      notified_count INTEGER NOT NULL DEFAULT 0 CHECK (notified_count >= 0),
      created_at TEXT NOT NULL,
      CHECK (thread_id IS NULL OR thread_id GLOB 'thr_*')
    );

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
      comment_id TEXT REFERENCES comments(id) ON DELETE CASCADE,
      file_name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
      blob_path TEXT NOT NULL,
      is_image INTEGER NOT NULL CHECK (is_image IN (0, 1)),
      created_at TEXT NOT NULL,
      CHECK ((task_id IS NOT NULL AND comment_id IS NULL) OR (task_id IS NULL AND comment_id IS NOT NULL))
    );

    CREATE TABLE IF NOT EXISTS task_threads (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      thread_id TEXT NOT NULL,
      preset_name TEXT NOT NULL,
      title TEXT NOT NULL,
      live_status TEXT NOT NULL CHECK (live_status IN ('starting', 'working', 'idle', 'completed', 'failed')),
      attached_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (task_id, thread_id),
      CHECK (thread_id GLOB 'thr_*')
    );

    CREATE TABLE IF NOT EXISTS presets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE COLLATE NOCASE,
      provider_id TEXT NOT NULL,
      model_id TEXT NOT NULL,
      reasoning_level TEXT NOT NULL,
      permission_mode TEXT NOT NULL,
      instructions TEXT NOT NULL,
      builtin INTEGER NOT NULL DEFAULT 0 CHECK (builtin IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_folder_id);
    CREATE INDEX IF NOT EXISTS idx_projects_folder ON projects(folder_id);
    CREATE INDEX IF NOT EXISTS idx_tasks_board ON tasks(project_id, status, position);
    CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id, position);
    CREATE INDEX IF NOT EXISTS idx_tasks_priority ON tasks(priority);
    CREATE INDEX IF NOT EXISTS idx_task_labels_label ON task_labels(label_id, task_id);
    CREATE INDEX IF NOT EXISTS idx_comments_task_order ON comments(task_id, created_at, id);
    CREATE INDEX IF NOT EXISTS idx_attachments_task ON attachments(task_id);
    CREATE INDEX IF NOT EXISTS idx_attachments_comment ON attachments(comment_id);
    CREATE INDEX IF NOT EXISTS idx_task_threads_task_status ON task_threads(task_id, live_status);
    CREATE INDEX IF NOT EXISTS idx_task_threads_thread ON task_threads(thread_id);
  `,
  "",
  `
    ALTER TABLE presets
      ADD COLUMN environment_kind TEXT NOT NULL DEFAULT 'project-default'
      CHECK (environment_kind IN ('project-default', 'new-worktree'));
    ALTER TABLE presets ADD COLUMN base_branch TEXT;
    ALTER TABLE presets ADD COLUMN machine_id TEXT;
  `,
  `
    CREATE TABLE task_list_revision (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      revision INTEGER NOT NULL CHECK (revision >= 0)
    );
    INSERT INTO task_list_revision (id, revision) VALUES (1, 0);

    CREATE TRIGGER task_list_revision_tasks_insert
    AFTER INSERT ON tasks BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER task_list_revision_tasks_update
    AFTER UPDATE ON tasks BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER task_list_revision_tasks_delete
    AFTER DELETE ON tasks BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;

    CREATE TRIGGER task_list_revision_labels_insert
    AFTER INSERT ON task_labels BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER task_list_revision_labels_delete
    AFTER DELETE ON task_labels BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER task_list_revision_label_names
    AFTER UPDATE OF name ON labels
    WHEN OLD.name <> NEW.name BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;

    CREATE TRIGGER task_list_revision_threads_insert
    AFTER INSERT ON task_threads BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER task_list_revision_threads_update
    AFTER UPDATE ON task_threads BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER task_list_revision_threads_delete
    AFTER DELETE ON task_threads BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;

    CREATE TRIGGER task_list_revision_project_prefix
    AFTER UPDATE OF prefix ON projects
    WHEN OLD.prefix <> NEW.prefix BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;

    CREATE INDEX idx_tasks_manual_page
      ON tasks(project_id, status, position, id);
    CREATE INDEX idx_tasks_priority_page ON tasks(
      CASE priority
        WHEN 'urgent' THEN 0
        WHEN 'high' THEN 1
        WHEN 'medium' THEN 2
        WHEN 'low' THEN 3
        WHEN 'none' THEN 4
        ELSE 5
      END,
      CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
      due_date,
      project_id,
      status,
      position,
      id
    );
    CREATE INDEX idx_tasks_due_page ON tasks(
      CASE WHEN due_date IS NULL THEN 1 ELSE 0 END,
      due_date,
      CASE priority
        WHEN 'urgent' THEN 0
        WHEN 'high' THEN 1
        WHEN 'medium' THEN 2
        WHEN 'low' THEN 3
        WHEN 'none' THEN 4
        ELSE 5
      END,
      project_id,
      status,
      position,
      id
    );
  `,
  `
    UPDATE presets
    SET permission_mode = CASE permission_mode
      WHEN 'workspace-write' THEN 'accept-edits'
      WHEN 'readonly' THEN 'accept-edits'
    END
    WHERE permission_mode IN ('workspace-write', 'readonly');
  `,
  `
    ALTER TABLE presets ADD COLUMN service_tier TEXT
      CHECK (service_tier IN ('default', 'fast'));
  `,
  `
    CREATE TABLE task_key_aliases (
      prefix TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL CHECK (number >= 1),
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      PRIMARY KEY (prefix, number)
    );
    CREATE INDEX idx_task_key_aliases_task ON task_key_aliases(task_id);
  `,
  `
    ALTER TABLE presets ADD COLUMN service_tier_open TEXT;
    UPDATE presets SET service_tier_open = service_tier;
    ALTER TABLE presets DROP COLUMN service_tier;
    ALTER TABLE presets RENAME COLUMN service_tier_open TO service_tier;
  `,
  "ALTER TABLE projects RENAME COLUMN linked_bb_project_id TO linked_app_project_id;",
  `
    ALTER TABLE tasks ADD COLUMN owner_user_id TEXT DEFAULT 'local-owner';
    ALTER TABLE tasks ADD COLUMN creator_user_id TEXT NOT NULL DEFAULT 'local-owner';
    ALTER TABLE tasks ADD COLUMN status_source TEXT NOT NULL DEFAULT 'manual'
      CHECK (status_source IN ('manual', 'derived'));
    ALTER TABLE tasks ADD COLUMN status_changed_at TEXT;
    ALTER TABLE comments ADD COLUMN author_user_id TEXT;
    UPDATE comments SET author_user_id = 'local-owner' WHERE kind = 'user';
    ALTER TABLE task_threads ADD COLUMN owner_user_id TEXT DEFAULT 'local-owner';
    ALTER TABLE task_threads ADD COLUMN provider_id TEXT;
    ALTER TABLE task_threads ADD COLUMN branch_name TEXT;
    ALTER TABLE task_threads ADD COLUMN branch_seen_at TEXT;
    ALTER TABLE task_threads ADD COLUMN status_reported_at TEXT;
    CREATE INDEX idx_tasks_owner ON tasks(owner_user_id, status);
    CREATE TRIGGER tasks_status_changed_at AFTER UPDATE OF status ON tasks
    WHEN OLD.status IS NOT NEW.status AND NEW.status_changed_at IS OLD.status_changed_at
    BEGIN
      UPDATE tasks SET status_changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id;
    END;
  `,
  `
    CREATE TABLE work_pull_requests (
      id TEXT PRIMARY KEY,
      repo TEXT NOT NULL COLLATE NOCASE,
      number INTEGER NOT NULL CHECK (number >= 1),
      url TEXT NOT NULL,
      title TEXT,
      state TEXT CHECK (state IS NULL OR state IN ('open', 'draft', 'merged', 'closed')),
      head_ref TEXT,
      base_ref TEXT,
      merge_commit_sha TEXT,
      merged_at TEXT,
      checks_state TEXT CHECK (checks_state IS NULL OR checks_state IN ('passing', 'failing', 'pending', 'none')),
      checks_failed INTEGER CHECK (checks_failed IS NULL OR checks_failed >= 0),
      checks_total INTEGER CHECK (checks_total IS NULL OR checks_total >= 0),
      review_decision TEXT,
      gh_updated_at TEXT,
      first_seen_at TEXT NOT NULL,
      fetched_at TEXT,
      fetch_error TEXT,
      UNIQUE (repo, number),
      CHECK (repo GLOB '?*/?*')
    );
    CREATE TABLE task_pull_requests (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      pr_id TEXT NOT NULL REFERENCES work_pull_requests(id) ON DELETE CASCADE,
      source TEXT NOT NULL CHECK (source IN ('chat', 'agent', 'manual')),
      thread_id TEXT CHECK (thread_id IS NULL OR thread_id GLOB 'thr_*'),
      linked_by_user_id TEXT NOT NULL,
      linked_at TEXT NOT NULL,
      PRIMARY KEY (task_id, pr_id)
    );
    CREATE INDEX idx_task_pull_requests_pr ON task_pull_requests(pr_id);
    CREATE TABLE work_pr_review_requests (
      pr_id TEXT NOT NULL REFERENCES work_pull_requests(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK (kind IN ('user', 'team')),
      login TEXT NOT NULL COLLATE NOCASE,
      requested_at TEXT,
      first_seen_at TEXT NOT NULL,
      PRIMARY KEY (pr_id, kind, login)
    );
    CREATE INDEX idx_work_pr_review_requests_login ON work_pr_review_requests(login, pr_id);
    CREATE TABLE work_deploy_sources (
      project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      provider TEXT NOT NULL DEFAULT 'github-deployments' CHECK (provider = 'github-deployments'),
      repo TEXT NOT NULL COLLATE NOCASE,
      environment TEXT NOT NULL,
      set_by_user_id TEXT NOT NULL,
      set_at TEXT NOT NULL,
      last_checked_at TEXT,
      last_error TEXT,
      CHECK (repo GLOB '?*/?*')
    );
    CREATE TABLE work_pr_deploys (
      pr_id TEXT NOT NULL REFERENCES work_pull_requests(id) ON DELETE CASCADE,
      environment TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('pending', 'live')),
      deployment_id INTEGER,
      deploy_sha TEXT,
      environment_url TEXT,
      live_at TEXT,
      checked_at TEXT NOT NULL,
      error TEXT,
      PRIMARY KEY (pr_id, environment)
    );
    CREATE TABLE work_repositories (
      repo TEXT PRIMARY KEY COLLATE NOCASE,
      reason TEXT NOT NULL CHECK (reason IN ('owner_link', 'deploy_source', 'owner_approved')),
      approved_by_user_id TEXT NOT NULL,
      approved_at TEXT NOT NULL,
      CHECK (repo GLOB '?*/?*')
    );
  `,
  `
    CREATE TABLE milestones (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL COLLATE NOCASE,
      description TEXT NOT NULL DEFAULT '',
      target_date TEXT,
      position REAL NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (project_id, name),
      CHECK (target_date IS NULL OR target_date GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')
    );
    CREATE INDEX idx_milestones_project_order ON milestones(project_id, position, id);

    ALTER TABLE tasks ADD COLUMN milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL;
    CREATE INDEX idx_tasks_milestone ON tasks(milestone_id) WHERE milestone_id IS NOT NULL;

    CREATE TRIGGER task_list_revision_milestone_names
    AFTER UPDATE OF name ON milestones
    WHEN OLD.name <> NEW.name COLLATE BINARY BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
    CREATE TRIGGER task_list_revision_milestone_delete
    AFTER DELETE ON milestones BEGIN
      UPDATE task_list_revision SET revision = revision + 1 WHERE id = 1;
    END;
  `,
  `
    CREATE TABLE work_needs_you_dismissals (
      user_id TEXT NOT NULL,
      item_key TEXT NOT NULL,
      pr_id TEXT NOT NULL REFERENCES work_pull_requests(id) ON DELETE CASCADE,
      reviewer_login TEXT NOT NULL COLLATE NOCASE,
      dismissed_at TEXT NOT NULL,
      token TEXT NOT NULL,
      PRIMARY KEY (user_id, item_key)
    );
    CREATE INDEX idx_work_needs_you_dismissals_pr ON work_needs_you_dismissals(pr_id);
  `,
  `
    CREATE TABLE task_bot_assignments (
      task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
      generation INTEGER NOT NULL DEFAULT 0,
      profile_id TEXT, profile_name TEXT, profile_revision TEXT, profile_workspace TEXT,
      proposal TEXT, proposal_id TEXT,
      responsible_user_id TEXT, responsible_name TEXT,
      reference TEXT NOT NULL, app_project TEXT NOT NULL,
      pending TEXT UNIQUE, phase TEXT CHECK(phase IN ('reserved','committed')),
      CHECK((pending IS NULL) = (phase IS NULL))
    );
    CREATE TABLE task_bot_attempts (
      attempt_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, generation INTEGER NOT NULL,
      thread_id TEXT UNIQUE NOT NULL, intent TEXT NOT NULL, submission TEXT UNIQUE NOT NULL,
      destination TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('binding','active','settled','held'))
    );
    CREATE INDEX task_bot_attempt_task ON task_bot_attempts(task_id,generation);
    CREATE TABLE work_reviews (
      request TEXT PRIMARY KEY, owner TEXT NOT NULL, intent TEXT NOT NULL,
      digest TEXT NOT NULL, expires INTEGER NOT NULL, task_id TEXT, result TEXT
    );
    CREATE TABLE work_publications (
      request TEXT PRIMARY KEY REFERENCES work_reviews(request),
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      actor TEXT NOT NULL, action TEXT NOT NULL, fields TEXT NOT NULL, at TEXT NOT NULL
    );
    CREATE INDEX work_publication_item ON work_publications(task_id,at);
    CREATE TABLE work_target_revisions (id TEXT PRIMARY KEY, revision INTEGER NOT NULL);
    CREATE TRIGGER work_attachment_revision AFTER INSERT ON attachments BEGIN
      INSERT INTO work_target_revisions VALUES(coalesce(NEW.task_id,(SELECT task_id FROM comments WHERE id=NEW.comment_id)),1)
        ON CONFLICT DO UPDATE SET revision=revision+1;
    END;
    CREATE TRIGGER work_attachment_delete_revision AFTER DELETE ON attachments
      WHEN OLD.task_id IS NOT NULL OR EXISTS (SELECT 1 FROM comments WHERE id=OLD.comment_id)
    BEGIN
      INSERT INTO work_target_revisions VALUES(coalesce(OLD.task_id,(SELECT task_id FROM comments WHERE id=OLD.comment_id)),1)
        ON CONFLICT DO UPDATE SET revision=revision+1;
    END;
    CREATE TRIGGER work_publication_revision AFTER INSERT ON work_publications BEGIN
      INSERT INTO work_target_revisions VALUES(NEW.task_id,1) ON CONFLICT DO UPDATE SET revision=revision+1;
    END;
    CREATE TRIGGER work_item_revision AFTER UPDATE ON tasks BEGIN
      INSERT INTO work_target_revisions VALUES(NEW.id,1) ON CONFLICT DO UPDATE SET revision=revision+1;
    END;
    CREATE TRIGGER work_project_revision AFTER UPDATE OF linked_app_project_id, name, prefix ON projects BEGIN
      INSERT INTO work_target_revisions VALUES(NEW.id,1) ON CONFLICT DO UPDATE SET revision=revision+1;
    END;
    CREATE TRIGGER work_comment_revision AFTER INSERT ON comments BEGIN
      INSERT INTO work_target_revisions VALUES(NEW.task_id,1) ON CONFLICT DO UPDATE SET revision=revision+1;
    END;
    CREATE TRIGGER work_delete_hold BEFORE DELETE ON tasks
      WHEN EXISTS (SELECT 1 FROM task_bot_assignments WHERE task_id=OLD.id AND (pending IS NOT NULL OR profile_id IS NOT NULL))
      BEGIN SELECT RAISE(ABORT,'Take over this item before deleting it.'); END;
    CREATE TRIGGER work_move_hold BEFORE UPDATE OF project_id ON tasks
      WHEN OLD.project_id<>NEW.project_id AND EXISTS (SELECT 1 FROM task_bot_assignments WHERE task_id=OLD.id AND (pending IS NOT NULL OR profile_id IS NOT NULL))
      BEGIN SELECT RAISE(ABORT,'Take over this item before moving it.'); END;
    CREATE TRIGGER work_relink_hold BEFORE UPDATE OF linked_app_project_id ON projects
      WHEN OLD.linked_app_project_id IS NOT NEW.linked_app_project_id AND EXISTS
        (SELECT 1 FROM task_bot_assignments a JOIN tasks t ON t.id=a.task_id WHERE t.project_id=OLD.id AND (a.pending IS NOT NULL OR a.profile_id IS NOT NULL))
      BEGIN SELECT RAISE(ABORT,'Take over assigned items before changing the project link.'); END;
  `,
  investigationMigration("tasks"),
  `
    CREATE TABLE work_suggestion_acceptances (
      key TEXT PRIMARY KEY, request TEXT UNIQUE NOT NULL REFERENCES work_reviews(request)
    );
    CREATE TABLE work_pr_review_proof (
      pr_id TEXT PRIMARY KEY REFERENCES work_pull_requests(id) ON DELETE CASCADE,
      observed TEXT NOT NULL, head TEXT, reviewed INTEGER, complete INTEGER NOT NULL
    );
  `,
  `
    ALTER TABLE work_pull_requests ADD COLUMN repository_id INTEGER;
    ALTER TABLE work_pull_requests ADD COLUMN pr_node_id TEXT;
    ALTER TABLE work_pull_requests ADD COLUMN review_summary TEXT;
    ALTER TABLE work_deploy_sources ADD COLUMN source_id TEXT;
    ALTER TABLE work_deploy_sources ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE work_deploy_sources ADD COLUMN repository_id INTEGER;
    UPDATE work_deploy_sources SET source_id = lower(hex(randomblob(16)));
    CREATE UNIQUE INDEX work_deploy_source_id ON work_deploy_sources(source_id);

    CREATE TABLE work_bot_review_links (
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      review_id TEXT NOT NULL,
      PRIMARY KEY(task_id, review_id)
    );
    INSERT INTO work_bot_review_links(task_id, review_id)
      SELECT r.task_id,r.request FROM work_reviews r
      JOIN work_publications p ON p.task_id=r.task_id AND p.request=r.request
      WHERE r.result IS NOT NULL AND json_extract(r.intent,'$.intent.action.source.kind')='finding';
    CREATE TABLE work_bot_deploy_proofs (
      project_id TEXT NOT NULL, source_id TEXT NOT NULL, revision INTEGER NOT NULL,
      repo TEXT NOT NULL COLLATE NOCASE, repository_id INTEGER NOT NULL,
      number INTEGER NOT NULL, pr_node_id TEXT NOT NULL,
      pr_id TEXT, watch_scope TEXT,
      merge_sha TEXT NOT NULL, merged_at TEXT NOT NULL, environment TEXT NOT NULL,
      deployment_id INTEGER, deploy_sha TEXT, environment_url TEXT, live_at TEXT,
      ancestry TEXT CHECK (ancestry IN ('exact', 'descendant')),
      checked_at TEXT NOT NULL, error TEXT,
      CHECK ((pr_id IS NULL) <> (watch_scope IS NULL)),
      CHECK ((deployment_id IS NULL AND live_at IS NULL AND ancestry IS NULL) OR
        (deployment_id > 0 AND deploy_sha IS NOT NULL AND live_at IS NOT NULL AND
         julianday(live_at) > julianday(merged_at) AND ancestry IS NOT NULL AND
         (ancestry = 'exact') = (merge_sha = deploy_sha)))
    );
    CREATE UNIQUE INDEX work_proof_identity ON work_bot_deploy_proofs (
      project_id, source_id, revision, repository_id, number, pr_node_id,
      merge_sha, merged_at, environment, ifnull(pr_id,''), ifnull(watch_scope,''), ifnull(deployment_id,0)
    );
    CREATE INDEX work_proof_task ON work_bot_deploy_proofs(pr_id, project_id);
    CREATE INDEX work_proof_watch ON work_bot_deploy_proofs(watch_scope);
    CREATE VIEW work_current_deploys AS
    SELECT d.rowid AS proof_id,d.*, CASE WHEN deployment_id IS NULL THEN 'pending' ELSE 'live' END AS state
    FROM work_bot_deploy_proofs d
    JOIN work_deploy_sources s ON s.project_id = d.project_id AND s.source_id = d.source_id
      AND s.revision = d.revision AND s.environment = d.environment AND s.repo = d.repo
      AND s.repository_id = d.repository_id
    JOIN work_pull_requests p ON p.id = d.pr_id AND p.state = 'merged'
      AND p.repository_id = d.repository_id AND p.pr_node_id = d.pr_node_id
      AND p.repo = d.repo AND p.number = d.number AND p.merge_commit_sha = d.merge_sha
      AND p.merged_at = d.merged_at AND p.fetch_error IS NULL
    WHERE d.watch_scope IS NULL AND EXISTS (
      SELECT 1 FROM task_pull_requests l JOIN tasks t ON t.id = l.task_id
      WHERE l.pr_id = p.id AND t.project_id = d.project_id
    ) AND d.rowid = (
      SELECT x.rowid FROM work_bot_deploy_proofs x
      WHERE x.pr_id = d.pr_id AND x.project_id = d.project_id AND x.source_id = d.source_id
        AND x.revision = d.revision AND x.repository_id = d.repository_id
        AND x.pr_node_id = d.pr_node_id AND x.number = d.number AND x.repo = d.repo
        AND x.environment = d.environment AND x.merge_sha = d.merge_sha AND x.merged_at = d.merged_at
      ORDER BY x.live_at IS NULL, x.live_at, x.rowid LIMIT 1
    );
  `,
  `
    ALTER TABLE projects ADD COLUMN discovery_epoch INTEGER NOT NULL DEFAULT 1;
    CREATE TRIGGER work_discovery_relink AFTER UPDATE OF linked_app_project_id ON projects
      WHEN OLD.linked_app_project_id IS NOT NEW.linked_app_project_id
      BEGIN UPDATE projects SET discovery_epoch=OLD.discovery_epoch+1 WHERE id=NEW.id; END;
  `,
] as const;

export function initializeTasksSchema(
  db: PluginDatabase,
  migrations: readonly string[] = MIGRATIONS,
): void {
  db.pragma("foreign_keys = ON");
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_version (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    )
  `);

  const hasVersion = db.prepare<[number], { found: number }>(
    "SELECT 1 AS found FROM schema_version WHERE version = ?",
  );

  const recordVersion = db.prepare<[number, string]>(
    "INSERT INTO schema_version (version, applied_at) VALUES (?, ?)",
  );

  const migrate = db.transaction(() => {
    for (const [index, sql] of migrations.entries()) {
      const version = index + 1;

      if (hasVersion.get(version)) continue;
      db.exec(sql);
      recordVersion.run(version, new Date().toISOString());
    }
  });

  migrate();
}
