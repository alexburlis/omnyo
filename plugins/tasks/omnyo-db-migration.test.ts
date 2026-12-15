import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { expect, test } from "vitest";
import { initializeTasksSchema, MIGRATIONS } from "./db/schema";
import { createTasksStore } from "./db/store";

const legacyStatementHashesV1 = [
  "94814ac6f7457b7d87355fcbd53f7cbb93cfa42805c1a6180fef663edb61caaf",
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "8d1980ff1f59b459f7eef6bd1b3b4d96ca5b8e48a519cca50bdac2124ba8b895",
  "271ff971f05b4c388e786969dba3856372a6bf7ab9c2ca68b40a5bda19f7ac06",
  "4b84e703e1b6268b94ef1076aa3390302da8b1418f93a7926c15bdb2a7daebd5",
  "609b59f72cb5ff68a7377d15cc116d8182bd7bc9f4a6c62ca6279e66e5f87d43",
  "3673aaf69e67431322e375f52906a3985e86f54eec400dfdfe6e594ce4f159ca",
  "1fd0e8bb37de9a6a532b9ea3d89473c59ed2f8729356d887af6c370c17a3a479",
];

const appliedStatementHashesV9toV11 = [
  "c1ed58df5accf324a56cbd636fdc89aaa91a30a16907324b60e5571fe34717ea",
  "90cf00fa02ea7ff0ba51464bd54da2bd4bc26816d835f3de86889dd0149db536",
  "bb55ebc56609cebffd67d96591cba1fd7dba175a8330edfb5b118e75e441f818",
];

const appliedStatementHashV12 =
  "e9afe099fb64ff3732d16997a7fdcd63379410b7784f7a1f1061e3ff3ba599f2";

function legacyStatements() {
  const source = ts.createSourceFile(
    "schema.ts",
    readFileSync(new URL("./db/schema.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );

  let statements: string[] | undefined;

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      node.name.getText(source) === "MIGRATIONS" &&
      node.initializer
    ) {
      const value = ts.isAsExpression(node.initializer)
        ? node.initializer.expression
        : node.initializer;

      if (!ts.isArrayLiteralExpression(value))
        throw new Error("Expected literal applied migration history");
      statements = value.elements.slice(0, 8).map((entry) => {
        if (
          !ts.isStringLiteral(entry) &&
          !ts.isNoSubstitutionTemplateLiteral(entry)
        )
          throw new Error("Applied migration is no longer a literal");

        return entry.text;
      });
    }

    ts.forEachChild(node, visit);
  };

  visit(source);

  if (!statements) throw new Error("Missing applied migration history");
  expect(
    statements.map((sql) => createHash("sha256").update(sql).digest("hex")),
  ).toEqual(legacyStatementHashesV1);

  return statements;
}

function legacyFixture() {
  const { api, harness } = createFakePluginHost({
    pluginId: "tasks-migration-fixture",
  });

  const db = api.storage.database();
  db.pragma("foreign_keys = ON");
  db.exec(
    "CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)",
  );

  for (const [index, sql] of legacyStatements().entries()) {
    db.exec(sql);
    db.prepare("INSERT INTO schema_version VALUES (?, ?)").run(
      index + 1,
      "original-applied-time",
    );
  }

  db.prepare(
    "INSERT INTO projects (id, name, prefix, color, linked_bb_project_id, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    "stable-project",
    "Preserved project",
    "MIG",
    "blue",
    "proj_preserved",
    "original-created-time",
  );
  db.prepare(
    "INSERT INTO tasks (id, project_id, number, title, description, status, priority, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    "stable-task",
    "stable-project",
    1,
    "Preserved task",
    "Keep literal bbtask://user-prose unchanged",
    "todo",
    "none",
    1,
    "original-created-time",
    "original-updated-time",
  );

  return { db, harness };
}

test("upgrades populated task links once without rewriting applied statements or user work", async () => {
  const { db, harness } = legacyFixture();

  try {
    initializeTasksSchema(db);
    initializeTasksSchema(db);
    expect(
      db.prepare("SELECT id, linked_app_project_id FROM projects").all(),
    ).toEqual([
      { id: "stable-project", linked_app_project_id: "proj_preserved" },
    ]);
    expect(db.prepare("SELECT id, description FROM tasks").all()).toEqual([
      {
        id: "stable-task",
        description: "Keep literal bbtask://user-prose unchanged",
      },
    ]);
    expect(
      db.prepare("SELECT count(*) AS count FROM schema_version").get(),
    ).toEqual({ count: MIGRATIONS.length });
    expect(
      db
        .prepare(
          "SELECT DISTINCT applied_at FROM schema_version WHERE version <= 8",
        )
        .all(),
    ).toEqual([{ applied_at: "original-applied-time" }]);
    const store = createTasksStore(db);
    const project = store.getProject("stable-project");
    expect(project).toMatchObject({
      id: "stable-project",
      linkedAppProjectId: "proj_preserved",
    });
    expect(project).not.toHaveProperty("linkedBbProjectId");
    store.updateProject("stable-project", {
      linkedAppProjectId: "proj_updated",
    });
    expect(createTasksStore(db).getProject("stable-project")).toMatchObject({
      id: "stable-project",
      linkedAppProjectId: "proj_updated",
    });
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    await harness.dispose();
  }
});

test("refuses conflicting task columns and leaves both values and prior versions intact", async () => {
  const { db, harness } = legacyFixture();

  try {
    db.exec("ALTER TABLE projects ADD COLUMN linked_app_project_id TEXT");
    db.exec("UPDATE projects SET linked_app_project_id = 'proj_conflict'");
    expect(() => initializeTasksSchema(db)).toThrow(
      /duplicate column|already exists/i,
    );
    expect(
      db
        .prepare(
          "SELECT linked_bb_project_id, linked_app_project_id FROM projects",
        )
        .get(),
    ).toEqual({
      linked_bb_project_id: "proj_preserved",
      linked_app_project_id: "proj_conflict",
    });
    expect(
      db.prepare("SELECT count(*) AS count FROM schema_version").get(),
    ).toEqual({ count: 8 });
  } finally {
    await harness.dispose();
  }
});

test("pins statement hashes for v9 through v11", () => {
  expect(
    MIGRATIONS.slice(8, 11).map((sql) =>
      createHash("sha256").update(sql).digest("hex"),
    ),
  ).toEqual(appliedStatementHashesV9toV11);
});

test("pins the statement hash for v12", () => {
  expect(createHash("sha256").update(MIGRATIONS[11]).digest("hex")).toBe(
    appliedStatementHashV12,
  );
});

test("v13 adds per-user review dismissals once and preserves existing milestones", async () => {
  const { db, harness } = legacyFixture();

  try {
    initializeTasksSchema(db, MIGRATIONS.slice(0, 12));
    db.prepare(`INSERT INTO milestones
      (id, project_id, name, position, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)`).run(
      "prior-milestone",
      "stable-project",
      "Beta",
      "then",
      "then",
    );

    const previous = db
      .prepare("SELECT * FROM schema_version ORDER BY version")
      .all();

    const dismissals = () =>
      db.prepare("PRAGMA table_info(work_needs_you_dismissals)").all();

    expect(dismissals()).toEqual([]);
    initializeTasksSchema(db);
    initializeTasksSchema(db);
    expect(dismissals()).toEqual([
      expect.objectContaining({ name: "user_id", pk: 1 }),
      expect.objectContaining({ name: "item_key", pk: 2 }),
      expect.objectContaining({ name: "pr_id" }),
      expect.objectContaining({ name: "reviewer_login" }),
      expect.objectContaining({ name: "dismissed_at" }),
      expect.objectContaining({ name: "token" }),
    ]);
    expect(
      db.prepare("SELECT * FROM schema_version ORDER BY version").all(),
    ).toEqual([
      ...previous,
      ...MIGRATIONS.slice(12).map((_, index) =>
        expect.objectContaining({ version: index + 13 }),
      ),
    ]);
    expect(db.prepare("SELECT id, name FROM milestones").all()).toEqual([
      { id: "prior-milestone", name: "Beta" },
    ]);
  } finally {
    await harness.dispose();
  }
});

test("the previous build preserves the discovery trigger and complete migration history", async () => {
  const { db, harness } = legacyFixture();

  try {
    initializeTasksSchema(db);

    const history = () =>
      db.prepare("SELECT * FROM schema_version ORDER BY version").all();

    const before = history();
    expect(() =>
      initializeTasksSchema(db, MIGRATIONS.slice(0, -1)),
    ).not.toThrow();
    expect(history()).toEqual(before);

    const epoch = () =>
      db
        .prepare("SELECT discovery_epoch FROM projects WHERE id = ?")
        .get("stable-project");

    expect(epoch()).toEqual({ discovery_epoch: 1 });
    db.prepare(
      "UPDATE projects SET linked_app_project_id = ? WHERE id = ?",
    ).run("proj_different", "stable-project");
    expect(epoch()).toEqual({ discovery_epoch: 2 });
    expect(
      db.prepare("SELECT count(*) AS count FROM schema_version").get(),
    ).toEqual({ count: MIGRATIONS.length });
    db.prepare(`
      INSERT INTO tasks (
        id, project_id, number, title, description, status, priority, due_date,
        parent_task_id, position, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "old-task",
      "stable-project",
      2,
      "Old task",
      "",
      "todo",
      "none",
      null,
      null,
      2,
      "created",
      "updated",
    );
    db.prepare(`
      INSERT INTO comments (
        id, task_id, kind, author_name, preset_name, thread_id, body,
        created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      "old-comment",
      "old-task",
      "user",
      "Owner",
      null,
      null,
      "comment",
      "created",
    );
    db.prepare(`
      INSERT INTO task_threads (
        id, task_id, thread_id, preset_name, title, live_status, attached_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (task_id, thread_id) DO UPDATE SET
        preset_name = excluded.preset_name,
        title = excluded.title,
        live_status = excluded.live_status,
        updated_at = excluded.updated_at
    `).run(
      "old-link",
      "old-task",
      "thr_old",
      "Preset",
      "Chat",
      "working",
      "created",
      "updated",
    );
    expect(
      db
        .prepare(
          "SELECT owner_user_id, creator_user_id, status_source, status_changed_at FROM tasks WHERE id = 'old-task'",
        )
        .get(),
    ).toEqual({
      owner_user_id: "local-owner",
      creator_user_id: "local-owner",
      status_source: "manual",
      status_changed_at: null,
    });
    expect(
      db
        .prepare("SELECT author_user_id FROM comments WHERE id = 'old-comment'")
        .get(),
    ).toEqual({ author_user_id: null });
    expect(
      db
        .prepare(
          "SELECT owner_user_id, provider_id, branch_name, branch_seen_at, status_reported_at FROM task_threads WHERE id = 'old-link'",
        )
        .get(),
    ).toEqual({
      owner_user_id: "local-owner",
      provider_id: null,
      branch_name: null,
      branch_seen_at: null,
      status_reported_at: null,
    });
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    await harness.dispose();
  }
});

test("v10 backfills existing rows", async () => {
  const { db, harness } = legacyFixture();

  try {
    const insertComment = db.prepare(`
      INSERT INTO comments (id, task_id, kind, author_name, thread_id, body, created_at)
      VALUES (?, 'stable-task', ?, 'Original', ?, 'body', 'created')
    `);

    insertComment.run("user", "user", null);
    insertComment.run("agent", "agent", "thr_agent");
    insertComment.run("system", "system", null);
    db.prepare(`
      INSERT INTO task_threads (id, task_id, thread_id, preset_name, title, live_status, attached_at, updated_at)
      VALUES ('link', 'stable-task', 'thr_agent', 'Original', 'Chat', 'working', 'created', 'updated')
    `).run();

    initializeTasksSchema(db);
    expect(
      db
        .prepare(
          "SELECT owner_user_id, creator_user_id, status_source FROM tasks",
        )
        .all(),
    ).toEqual([
      {
        owner_user_id: "local-owner",
        creator_user_id: "local-owner",
        status_source: "manual",
      },
    ]);
    expect(
      db
        .prepare("SELECT kind, author_user_id FROM comments ORDER BY kind")
        .all(),
    ).toEqual([
      { kind: "agent", author_user_id: null },
      { kind: "system", author_user_id: null },
      { kind: "user", author_user_id: "local-owner" },
    ]);
    expect(db.prepare("SELECT owner_user_id FROM task_threads").all()).toEqual([
      { owner_user_id: "local-owner" },
    ]);
  } finally {
    await harness.dispose();
  }
});

test("status changes stamp status_changed_at on every path", async () => {
  const { db, harness } = legacyFixture();

  try {
    const stamp = "2026-12-05T12:00:00.000Z";
    const store = createTasksStore(db, { now: () => new Date(stamp) });
    store.updatePosition("stable-task", {
      status: "done",
      statusSource: "manual",
    });
    expect(store.getTask("stable-task")).toMatchObject({
      status: "done",
      statusSource: "manual",
      statusChangedAt: expect.any(String),
    });
    store.updateTask("stable-task", { status: "in_review" });
    expect(store.getTask("stable-task")).toMatchObject({
      status: "in_review",
      statusChangedAt: stamp,
    });
  } finally {
    await harness.dispose();
  }
});

function milestoneTables(db: ReturnType<typeof legacyFixture>["db"]) {
  return {
    milestoneTable: db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'milestones'",
      )
      .all(),
    taskColumn: db
      .prepare<[], { name: string }>("PRAGMA table_info(tasks)")
      .all()
      .some((column) => column.name === "milestone_id"),
  };
}

test("v12 adds milestones to a fresh database", async () => {
  const { api, harness } = createFakePluginHost({
    pluginId: "tasks-milestone-fresh",
  });

  try {
    const db = api.storage.database();
    initializeTasksSchema(db);
    expect(milestoneTables(db)).toEqual({
      milestoneTable: [{ name: "milestones" }],
      taskColumn: true,
    });
    expect(
      db.prepare("SELECT count(*) AS count FROM schema_version").get(),
    ).toEqual({ count: MIGRATIONS.length });
  } finally {
    await harness.dispose();
  }
});

test("v12 upgrades a populated v11 database without touching its rows", async () => {
  const { db, harness } = legacyFixture();

  try {
    initializeTasksSchema(db, MIGRATIONS.slice(0, 11));
    expect(milestoneTables(db)).toEqual({
      milestoneTable: [],
      taskColumn: false,
    });
    db.prepare(
      "UPDATE schema_version SET applied_at = 'v11-applied-time'",
    ).run();

    const revisionBefore = db
      .prepare("SELECT revision FROM task_list_revision")
      .get();

    initializeTasksSchema(db);
    initializeTasksSchema(db);

    expect(milestoneTables(db)).toEqual({
      milestoneTable: [{ name: "milestones" }],
      taskColumn: true,
    });
    expect(
      db.prepare("SELECT version FROM schema_version ORDER BY version").all(),
    ).toHaveLength(MIGRATIONS.length);
    expect(
      db
        .prepare(
          "SELECT DISTINCT applied_at FROM schema_version WHERE version <= 11",
        )
        .all(),
    ).toEqual([{ applied_at: "v11-applied-time" }]);
    expect(
      db.prepare("SELECT id, title, milestone_id FROM tasks").all(),
    ).toEqual([
      { id: "stable-task", title: "Preserved task", milestone_id: null },
    ]);
    expect(db.prepare("SELECT revision FROM task_list_revision").get()).toEqual(
      revisionBefore,
    );
    expect(db.pragma("foreign_key_check")).toEqual([]);
  } finally {
    await harness.dispose();
  }
});

test("v12 enforces milestone integrity in the database", async () => {
  const { db, harness } = legacyFixture();

  try {
    initializeTasksSchema(db);

    const insert = db.prepare(
      "INSERT INTO milestones (id, project_id, name, description, target_date, position, created_at, updated_at) VALUES (?, ?, ?, '', ?, ?, 'c', 'u')",
    );

    insert.run("m1", "stable-project", "Beta", "2026-12-31", 1);
    expect(() => insert.run("m2", "stable-project", "BETA", null, 2)).toThrow(
      /UNIQUE constraint failed: milestones.project_id, milestones.name/,
    );
    expect(() =>
      insert.run("m3", "stable-project", "Late", "31/12/2026", 3),
    ).toThrow(/CHECK constraint failed/);
    expect(() =>
      insert.run("m4", "missing-project", "Orphan", null, 4),
    ).toThrow(/FOREIGN KEY constraint failed/);

    db.prepare(
      "UPDATE tasks SET milestone_id = 'm1' WHERE id = 'stable-task'",
    ).run();
    db.prepare("DELETE FROM milestones WHERE id = 'm1'").run();
    expect(
      db
        .prepare("SELECT milestone_id FROM tasks WHERE id = 'stable-task'")
        .get(),
    ).toEqual({ milestone_id: null });

    insert.run("m5", "stable-project", "Gone with project", null, 5);
    db.prepare("DELETE FROM tasks").run();
    db.prepare("DELETE FROM projects WHERE id = 'stable-project'").run();
    expect(db.prepare("SELECT id FROM milestones").all()).toEqual([]);
  } finally {
    await harness.dispose();
  }
});

test("v12 bumps the task-list revision on assignment, rename and delete but not on edits no list shows", async () => {
  const { db, harness } = legacyFixture();

  try {
    initializeTasksSchema(db);

    const revision = () =>
      db
        .prepare<[], { revision: number }>(
          "SELECT revision FROM task_list_revision",
        )
        .get()?.revision;

    const insertMilestone = db.prepare(
      "INSERT INTO milestones (id, project_id, name, description, position, created_at, updated_at) VALUES (?, 'stable-project', ?, '', 1, 'c', 'u')",
    );

    const expectBump = (label: string, change: () => void) => {
      const before = revision();
      change();
      expect(revision(), label).toBeGreaterThan(before ?? Number.MAX_VALUE);
    };

    const expectQuiet = (label: string, change: () => void) => {
      const before = revision();
      change();
      expect(revision(), label).toBe(before);
    };

    expectQuiet("create", () => insertMilestone.run("m1", "Beta"));
    expectBump("assign", () =>
      db.prepare("UPDATE tasks SET milestone_id = 'm1'").run(),
    );
    expectQuiet("describe", () =>
      db
        .prepare(
          "UPDATE milestones SET description = 'text', target_date = '2026-12-31', position = 5 WHERE id = 'm1'",
        )
        .run(),
    );
    expectBump("rename", () =>
      db.prepare("UPDATE milestones SET name = 'Beta 2' WHERE id = 'm1'").run(),
    );
    expectBump("recase", () =>
      db.prepare("UPDATE milestones SET name = 'BETA 2' WHERE id = 'm1'").run(),
    );
    expectBump("delete", () =>
      db.prepare("DELETE FROM milestones WHERE id = 'm1'").run(),
    );
    insertMilestone.run("m2", "Unused");
    expectBump("delete unused", () =>
      db.prepare("DELETE FROM milestones WHERE id = 'm2'").run(),
    );
  } finally {
    await harness.dispose();
  }
});
