import { describe, expect, it } from "vitest";
import {
  createConnection,
  createProject,
  createThread,
  createThreadSection,
  deleteThreadSection,
  listStoredUiPreferences,
  listTeamMembers,
  listThreadSections,
  LOCAL_OWNER_USER_ID,
  migrate,
  noopNotifier,
  overwriteStoredUiPreference,
  renameThreadSection,
  replaceStoredUiPreference,
  updateTeamMemberSelf,
  upsertHost,
  upsertTeamMember,
  upsertWorkspaceName,
  getWorkspaceSettings,
} from "../src/index.js";
import { rewindMultiUserTeams, withDb } from "./helpers/rewind.js";

const MULTI_USER_MIGRATION_WHEN = 1796074205253;

describe("0179_multi_user_teams", () => {
  it("backfills ui_preferences revisions and owner_user_id while scoping per-user data", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);

      const host = upsertHost(db, noopNotifier, { name: "Legacy host" });

      const { project } = createProject(db, noopNotifier, {
        name: "Legacy project",
        source: {
          type: "local_path",
          hostId: host.id,
          path: "/tmp/legacy-project",
        },
      });

      const thread = createThread(db, noopNotifier, {
        projectId: project.id,
        providerId: "codex",
        title: "Legacy thread",
      });

      rewindMultiUserTeams(db);

      db.$client
        .prepare(
          "INSERT INTO ui_preferences (key, value_json, revision, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("sidebar.collapsed", JSON.stringify(true), 7, 1_700_000_000_000);
      db.$client
        .prepare(
          "INSERT INTO thread_sections (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
        )
        .run("sec_owner_pinned", "Pinned", 1_000, 1_000);

      db.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
        .run(MULTI_USER_MIGRATION_WHEN);

      migrate(db);

      expect(db.$client.pragma("foreign_key_check")).toEqual([]);

      const ownerPrefs = listStoredUiPreferences(db, LOCAL_OWNER_USER_ID);
      expect(ownerPrefs).toEqual([
        {
          key: "sidebar.collapsed",
          revision: 7,
          valueJson: JSON.stringify(true),
        },
      ]);

      expect(
        db.$client
          .prepare<
            [string],
            { owner_user_id: string; execution_enabled: number }
          >("SELECT owner_user_id, execution_enabled FROM hosts WHERE id = ?")
          .get(host.id),
      ).toEqual({ owner_user_id: LOCAL_OWNER_USER_ID, execution_enabled: 1 });
      expect(
        db.$client
          .prepare<[string], { owner_user_id: string }>(
            "SELECT owner_user_id FROM projects WHERE id = ?",
          )
          .get(project.id),
      ).toEqual({ owner_user_id: LOCAL_OWNER_USER_ID });
      expect(
        db.$client
          .prepare<[string], { owner_user_id: string }>(
            "SELECT owner_user_id FROM threads WHERE id = ?",
          )
          .get(thread.id),
      ).toEqual({ owner_user_id: LOCAL_OWNER_USER_ID });
      expect(
        db.$client
          .prepare<[string], { owner_user_id: string }>(
            "SELECT owner_user_id FROM thread_sections WHERE id = ?",
          )
          .get("sec_owner_pinned"),
      ).toEqual({ owner_user_id: LOCAL_OWNER_USER_ID });

      db.$client
        .prepare(
          "INSERT INTO thread_sections (id, owner_user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run("sec_member_pinned", "usr_member_1", "Pinned", 2_000, 2_000);

      expect(() =>
        db.$client
          .prepare(
            "INSERT INTO thread_sections (id, owner_user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
          )
          .run("sec_member_dup", "usr_member_1", "Pinned", 3_000, 3_000),
      ).toThrow();

      expect(
        replaceStoredUiPreference(db, {
          userId: "usr_member_1",
          expectedRevision: 0,
          key: "sidebar.collapsed",
          valueJson: JSON.stringify(false),
        }),
      ).toEqual({ outcome: "updated", revision: 1 });
      expect(
        overwriteStoredUiPreference(db, {
          userId: "usr_member_1",
          key: "sidebar.collapsed",
          valueJson: JSON.stringify(true),
        }),
      ).toEqual({ revision: 2 });
      expect(listStoredUiPreferences(db, LOCAL_OWNER_USER_ID)).toEqual([
        {
          key: "sidebar.collapsed",
          revision: 7,
          valueJson: JSON.stringify(true),
        },
      ]);

      upsertWorkspaceName(db, "Acme Studio");
      expect(getWorkspaceSettings(db)?.name).toBe("Acme Studio");
      upsertTeamMember(db, {
        userId: "usr_member_1",
        role: "member",
        displayName: "Dana",
        handle: "dana",
      });
      updateTeamMemberSelf(db, "usr_member_1", {
        displayName: "Dana K.",
        handle: "@danak",
        onboardingCompletedAt: 5_000,
      });
      expect(
        listTeamMembers(db).map((m) => [
          m.userId,
          m.handle,
          m.onboardingCompletedAt,
        ]),
      ).toEqual([["usr_member_1", "danak", 5_000]]);

      const ownerSection = createThreadSection(db, noopNotifier, {
        name: "Sprint",
        ownerUserId: LOCAL_OWNER_USER_ID,
      });

      const memberSection = createThreadSection(db, noopNotifier, {
        name: "Sprint",
        ownerUserId: "usr_member_1",
      });

      expect(ownerSection.status).toBe("created");
      expect(memberSection.status).toBe("created");

      if (memberSection.status !== "created") return;

      expect(listThreadSections(db, "usr_member_1").map((s) => s.name)).toEqual(
        ["Pinned", "Sprint"],
      );
      expect(
        listThreadSections(db, LOCAL_OWNER_USER_ID).map((s) => s.name),
      ).toEqual(["Pinned", "Sprint"]);
      expect(
        renameThreadSection(db, noopNotifier, {
          id: memberSection.section.id,
          name: "Backlog",
          ownerUserId: LOCAL_OWNER_USER_ID,
        }),
      ).toEqual({ status: "not_found" });
      expect(
        deleteThreadSection(db, noopNotifier, {
          id: memberSection.section.id,
          ownerUserId: LOCAL_OWNER_USER_ID,
        }),
      ).toBeNull();
      expect(
        deleteThreadSection(db, noopNotifier, {
          id: memberSection.section.id,
          ownerUserId: "usr_member_1",
        })?.name,
      ).toBe("Sprint");
    });
  });
});
