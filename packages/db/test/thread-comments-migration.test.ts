import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  createConnection,
  createProject,
  createThread,
  createThreadComment,
  getThread,
  listThreadComments,
  migrate,
  noopNotifier,
  threadComments,
  upsertHost,
} from "../src/index.js";
import {
  dropPluginThreadWorkspaceReleases,
  rewindMultiUserTeams,
  withDb,
} from "./helpers/rewind.js";

const journal = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../drizzle/meta/_journal.json", import.meta.url)),
    "utf8",
  ),
) as { entries: { tag: string; when: number }[] };

const commentsMigrationWhen = journal.entries.find(
  (entry) => entry.tag === "0182_thread_comments",
)!.when;

const teamsMigrationWhen = journal.entries.find(
  (entry) => entry.tag === "0179_multi_user_teams",
)!.when;

describe("0182 thread comments migration", () => {
  it("preserves preceding content without sharing it and enforces bounded comment rows", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      const host = upsertHost(db, noopNotifier, { name: "Fixture" });

      const { project } = createProject(db, noopNotifier, {
        name: "Fixture",
        source: { type: "local_path", hostId: host.id, path: "/fixture" },
      });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        environmentId: null,
        providerId: "codex",
        ownerUserId: "creator",
      });

      dropPluginThreadWorkspaceReleases(db);
      db.$client.exec("DROP TABLE thread_comments");
      db.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
        .run(commentsMigrationWhen);
      migrate(db);
      migrate(db);
      expect(getThread(db, thread.id)?.ownerUserId).toBe("creator");
      expect(
        db.$client
          .prepare("SELECT COUNT(*) AS count FROM resource_grants")
          .get(),
      ).toEqual({ count: 0 });
      expect(listThreadComments(db, thread.id)).toEqual([]);

      const comment = createThreadComment(db, {
        threadId: thread.id,
        authorUserId: "creator",
        anchorMessageId: null,
        body: "Comment",
      });

      expect(comment?.kind).toBe("comment");
      expect(() =>
        createThreadComment(db, {
          threadId: "missing",
          authorUserId: "creator",
          anchorMessageId: null,
          body: "Comment",
        }),
      ).toThrow();
      expect(() =>
        db
          .insert(threadComments)
          .values({
            id: "blank",
            threadId: thread.id,
            authorUserId: "creator",
            body: " ",
            createdAt: 1,
            updatedAt: 1,
          })
          .run(),
      ).toThrow();
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    });
  });
  it("rewinds the comments table with historical team migrations before replay", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      rewindMultiUserTeams(db);
      expect(
        db.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'thread_comments'",
          )
          .get(),
      ).toBeUndefined();
      db.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
        .run(teamsMigrationWhen);
      migrate(db);
      expect(listThreadComments(db, "missing")).toEqual([]);
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
    });
  });

  it("does not accept an existing incompatible comments table when its migration is pending", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      db.$client.exec(
        "DROP TABLE thread_comments; CREATE TABLE thread_comments (id text PRIMARY KEY)",
      );
      db.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
        .run(commentsMigrationWhen);
      let migrationError: unknown;

      try {
        migrate(db);
      } catch (error) {
        migrationError = error;
      }

      expect(migrationError).toMatchObject({
        cause: { message: expect.stringContaining("already exists") },
      });
      expect(db.$client.pragma("table_info(thread_comments)")).toHaveLength(1);
    });
  });
});
