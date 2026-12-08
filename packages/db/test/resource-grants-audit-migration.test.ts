import { describe, expect, it } from "vitest";
import { createConnection, migrate, upsertTeamMember } from "../src/index.js";
import { dropPluginThreadWorkspaceReleases, withDb } from "./helpers/rewind.js";

describe("0180 resource grants and audit", () => {
  it("upgrades the preceding schema while preserving members and granting no implicit access", () => {
    withDb(createConnection(":memory:"), (db) => {
      migrate(db);
      upsertTeamMember(db, {
        userId: "existing_member",
        role: "member",
        displayName: "Member",
        handle: "member",
      });
      dropPluginThreadWorkspaceReleases(db);
      db.$client.exec(
        "DROP TABLE thread_comments; DROP TABLE resource_grants; DROP TABLE audit_events; ALTER TABLE team_members DROP COLUMN membership_generation; ALTER TABLE team_members DROP COLUMN removal_state; ALTER TABLE team_members DROP COLUMN relay_generation_synced;",
      );
      db.$client
        .prepare("DELETE FROM __drizzle_migrations WHERE created_at >= ?")
        .run(1796468433728);
      migrate(db);
      migrate(db);
      expect(
        db.$client
          .prepare(
            "SELECT user_id, role, membership_generation, removal_state FROM team_members",
          )
          .all(),
      ).toEqual([
        {
          user_id: "existing_member",
          role: "member",
          membership_generation: 0,
          removal_state: "active",
        },
      ]);
      expect(db.$client.prepare("SELECT * FROM resource_grants").all()).toEqual(
        [],
      );
      expect(db.$client.prepare("SELECT * FROM audit_events").all()).toEqual(
        [],
      );
      expect(db.$client.pragma("foreign_key_check")).toEqual([]);
      expect(
        db.$client
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND (tbl_name = 'audit_events' OR tbl_name = 'resource_grants') AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .all(),
      ).toEqual([
        { name: "audit_events_actor_time_idx" },
        { name: "audit_events_resource_time_idx" },
        { name: "audit_events_time_idx" },
        { name: "resource_grants_resource_idx" },
        { name: "resource_grants_subject_idx" },
      ]);
    });
  });
});
