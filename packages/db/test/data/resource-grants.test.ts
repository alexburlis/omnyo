import { describe, expect, it } from "vitest";
import {
  createResourceGrant,
  beginTeamMemberRemoval,
  completeTeamMemberRemoval,
  listPendingTeamMemberRemovals,
  getResourceGrant,
  updateResourceGrantPermission,
  ensureLocalOwnerTeamMember,
  getTeamMember,
  deleteTeamMember,
  getMembershipGeneration,
  listActiveResourceGrants,
  listResourceGrantsForSubject,
  revokeResourceGrant,
  revokeResourceGrantsForSubject,
  syncRelayTeamRoster,
  upsertTeamMember,
} from "../../src/index.js";
import { createMigratedConnection } from "../helpers/migrated-connection.js";
import { withDb } from "../helpers/rewind.js";

const grant = {
  resourceKind: "thread",
  resourceId: "thread_a",
  subjectType: "user",
  subjectId: "member_a",
  permission: "view",
  grantedByUserId: "local-owner",
  membershipGeneration: 1,
} as const;

describe("resource grants", () => {
  it("isolates resources, subjects and membership generations and preserves revocations", () => {
    withDb(createMigratedConnection(), (db) => {
      const first = createResourceGrant(db, { ...grant, createdAt: 1 });

      const second = createResourceGrant(db, {
        ...grant,
        membershipGeneration: 2,
      });

      createResourceGrant(db, { ...grant, resourceId: "thread_b" });

      const workspace = createResourceGrant(db, {
        ...grant,
        subjectType: "workspace",
        subjectId: "default",
        membershipGeneration: 0,
      });

      expect(listActiveResourceGrants(db, grant).map((row) => row.id)).toEqual([
        first.id,
      ]);

      expect(
        revokeResourceGrant(db, { id: second.id, membershipGeneration: 1 }),
      ).toBe(false);

      expect(
        revokeResourceGrant(db, {
          id: first.id,
          membershipGeneration: 1,
          revokedAt: 10,
        }),
      ).toBe(true);

      expect(
        revokeResourceGrant(db, {
          id: first.id,
          membershipGeneration: 1,
          revokedAt: 20,
        }),
      ).toBe(false);

      expect(
        db.$client
          .prepare("SELECT revoked_at FROM resource_grants WHERE id = ?")
          .get(first.id),
      ).toEqual({ revoked_at: 10 });

      expect(listActiveResourceGrants(db, grant)).toEqual([]);
      expect(
        listResourceGrantsForSubject(db, {
          subjectType: "user",
          subjectId: "member_a",
          membershipGeneration: 2,
          resourceKind: "thread",
        }).map((row) => row.id),
      ).toEqual([second.id]);
      expect(
        listResourceGrantsForSubject(db, {
          subjectType: "user",
          subjectId: "member_a",
          membershipGeneration: 2,
          resourceKind: "project",
        }),
      ).toEqual([]);
      expect(
        listActiveResourceGrants(db, { ...grant, membershipGeneration: 2 }).map(
          (row) => row.id,
        ),
      ).toEqual([second.id]);

      expect(
        listActiveResourceGrants(db, {
          resourceKind: "thread",
          resourceId: "thread_a",
          membershipGeneration: 0,
        }).map((row) => row.id),
      ).toEqual([workspace.id]);

      expect(
        revokeResourceGrantsForSubject(db, {
          subjectType: "user",
          subjectId: "member_a",
          membershipGeneration: 1,
        }),
      ).toBe(1);

      expect(
        listActiveResourceGrants(db, { ...grant, membershipGeneration: 2 }),
      ).toHaveLength(1);

      expect(() =>
        createResourceGrant(db, { ...grant, membershipGeneration: -1 }),
      ).toThrow();
      expect(() =>
        createResourceGrant(db, {
          ...grant,
          subjectType: "workspace",
          membershipGeneration: 1,
        }),
      ).toThrow("generation zero");
    });
  });

  it("updates only active grants in the matching generation and keeps revoked rows readable", () => {
    withDb(createMigratedConnection(), (db) => {
      const row = createResourceGrant(db, grant);
      const id = row.id;
      expect(getResourceGrant(db, id)).toEqual(row);
      expect(
        updateResourceGrantPermission(db, {
          id,
          membershipGeneration: 2,
          permission: "edit",
        }),
      ).toBeUndefined();
      expect(getResourceGrant(db, id)?.permission).toBe("view");
      expect(
        updateResourceGrantPermission(db, {
          id,
          membershipGeneration: 1,
          permission: "comment",
        })?.permission,
      ).toBe("comment");
      expect(
        revokeResourceGrant(db, { id, membershipGeneration: 1, revokedAt: 10 }),
      ).toBe(true);
      expect(
        updateResourceGrantPermission(db, {
          id,
          membershipGeneration: 1,
          permission: "edit",
        }),
      ).toBeUndefined();
      expect(getResourceGrant(db, id)).toMatchObject({
        permission: "comment",
        revokedAt: 10,
      });
    });
  });

  it("uses distinct generations after rejoin while retaining grants for workspace members", () => {
    withDb(createMigratedConnection(), (db) => {
      const member = {
        userId: "member_a",
        role: "admin",
        displayName: "Member",
        handle: "member",
      } as const;

      const first = upsertTeamMember(db, member);

      expect(upsertTeamMember(db, member).membershipGeneration).toBe(
        first.membershipGeneration,
      );

      createResourceGrant(db, {
        ...grant,
        membershipGeneration: first.membershipGeneration,
      });

      const workspace = createResourceGrant(db, {
        ...grant,
        subjectType: "workspace",
        subjectId: "default",
        membershipGeneration: 0,
      });

      expect(deleteTeamMember(db, member.userId)).toBe(true);

      const second = upsertTeamMember(db, member);

      expect(second.membershipGeneration).toBeGreaterThan(
        first.membershipGeneration,
      );

      expect(getMembershipGeneration(db, member.userId)).toBe(
        second.membershipGeneration,
      );

      expect(
        listActiveResourceGrants(db, {
          ...grant,
          membershipGeneration: second.membershipGeneration,
        }),
      ).toEqual([]);

      expect(
        listActiveResourceGrants(db, {
          resourceKind: "thread",
          resourceId: "thread_a",
          membershipGeneration: 0,
        }).map((row) => row.id),
      ).toEqual([workspace.id]);
    });
  });

  it("uses relay join generations and preserves administrator roles during roster sync", () => {
    withDb(createMigratedConnection(), (db) => {
      const member = {
        userId: "relay_member",
        role: "admin",
        joinedAt: 123,
        displayName: "Member",
        handle: "member",
        avatarUrl: null,
        githubLogin: null,
      } as const;

      upsertTeamMember(db, { ...member, membershipGeneration: 800 });
      expect(syncRelayTeamRoster(db, [member])[0]).toMatchObject({
        role: "admin",
        membershipGeneration: 123,
      });

      expect(syncRelayTeamRoster(db, [member])[0]?.membershipGeneration).toBe(
        123,
      );
      expect(() =>
        syncRelayTeamRoster(db, [{ ...member, joinedAt: -1 }]),
      ).toThrow();
      expect(getMembershipGeneration(db, member.userId)).toBe(123);

      syncRelayTeamRoster(db, []);

      expect(
        syncRelayTeamRoster(db, [{ ...member, joinedAt: 456 }])[0]
          ?.membershipGeneration,
      ).toBe(456);
    });
  });
  it("retains pending removals across stale snapshots and admits only a newer confirmed membership", () => {
    withDb(createMigratedConnection(), (db) => {
      const member = {
        userId: "member_a",
        role: "member",
        joinedAt: 10,
        membershipGeneration: 20,
        githubLogin: null,
        avatarUrl: null,
        displayName: "Member",
        handle: "member",
      } as const;

      syncRelayTeamRoster(db, [member]);
      beginTeamMemberRemoval(db, member.userId);
      expect(getTeamMember(db, member.userId)).toBeUndefined();
      expect(syncRelayTeamRoster(db, [])).toEqual([]);
      expect(syncRelayTeamRoster(db, [member])).toEqual([]);
      expect(listPendingTeamMemberRemovals(db)).toMatchObject([
        { membershipGeneration: 20 },
      ]);
      expect(completeTeamMemberRemoval(db, member.userId, 10)).toBe(false);
      expect(completeTeamMemberRemoval(db, member.userId, 20)).toBe(true);
      expect(syncRelayTeamRoster(db, [member])).toEqual([]);
      expect(
        syncRelayTeamRoster(db, [{ ...member, membershipGeneration: 21 }]),
      ).toMatchObject([{ membershipGeneration: 21 }]);
      expect(syncRelayTeamRoster(db, [member])).toMatchObject([
        { membershipGeneration: 21 },
      ]);
    });
  });
  it("rejects non-owner use of the reserved owner identifier without changing membership", () => {
    withDb(createMigratedConnection(), (db) => {
      const owner = ensureLocalOwnerTeamMember(db);

      const member = {
        userId: "local-owner",
        role: "admin",
        displayName: "Member",
        handle: "member",
      } as const;

      expect(() => upsertTeamMember(db, member)).toThrow("reserved");
      expect(() =>
        syncRelayTeamRoster(db, [
          { ...member, joinedAt: 1, avatarUrl: null, githubLogin: null },
        ]),
      ).toThrow("reserved");
      expect(getTeamMember(db, owner.userId)).toEqual(owner);
    });
  });
});
