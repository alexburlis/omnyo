import { and, asc, eq, isNull, ne, sql } from "drizzle-orm";
import type { DbConnection, DbTransaction } from "../connection.js";
import {
  appSettingsValues,
  hosts,
  teamMembers,
  userPreferences,
  workspaceSettings,
} from "../schema.js";

export const LOCAL_OWNER_USER_ID = "local-owner";

export interface TeamMemberRow {
  userId: string;
  relayUserId: string | null;
  membershipGeneration: number;
  removalState: "active" | "removal_pending" | "removed";
  role: "owner" | "admin" | "member";
  githubLogin: string | null;
  displayName: string;
  handle: string;
  avatarUrl: string | null;
  onboardingCompletedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export function listTeamMembers(db: DbConnection): TeamMemberRow[] {
  return db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.removalState, "active"))
    .orderBy(asc(teamMembers.createdAt), asc(teamMembers.userId))
    .all();
}

export function getTeamMember(
  db: DbConnection,
  userId: string,
): TeamMemberRow | undefined {
  return db
    .select()
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.userId, userId),
        eq(teamMembers.removalState, "active"),
      ),
    )
    .get();
}

export function getTeamMemberRemoval(
  db: DbConnection,
  userId: string,
): TeamMemberRow | undefined {
  return db
    .select()
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.userId, userId),
        ne(teamMembers.removalState, "active"),
      ),
    )
    .get();
}

export function listPendingTeamMemberRemovals(
  db: DbConnection,
): TeamMemberRow[] {
  return db
    .select()
    .from(teamMembers)
    .where(eq(teamMembers.removalState, "removal_pending"))
    .all();
}

export function beginTeamMemberRemoval(
  db: DbConnection,
  userId: string,
): TeamMemberRow | undefined {
  if (userId === LOCAL_OWNER_USER_ID) return undefined;
  db.update(teamMembers)
    .set({ removalState: "removal_pending", updatedAt: Date.now() })
    .where(
      and(
        eq(teamMembers.userId, userId),
        eq(teamMembers.removalState, "active"),
      ),
    )
    .run();

  return getTeamMemberRemoval(db, userId);
}

export function completeTeamMemberRemoval(
  db: DbConnection,
  userId: string,
  membershipGeneration: number,
): boolean {
  return (
    db
      .update(teamMembers)
      .set({ removalState: "removed", updatedAt: Date.now() })
      .where(
        and(
          eq(teamMembers.userId, userId),
          eq(teamMembers.membershipGeneration, membershipGeneration),
          eq(teamMembers.removalState, "removal_pending"),
        ),
      )
      .run().changes > 0
  );
}

export function ensureLocalOwnerTeamMember(
  db: DbConnection,
  defaults?: {
    relayUserId?: string | null;
    githubLogin?: string | null;
    displayName?: string;
    handle?: string;
    avatarUrl?: string | null;
  },
): TeamMemberRow {
  const existing = getTeamMember(db, LOCAL_OWNER_USER_ID);
  const now = Date.now();

  if (existing !== undefined) {
    const relayChanged =
      defaults?.relayUserId !== undefined &&
      defaults.relayUserId !== existing.relayUserId;

    const githubChanged =
      defaults?.githubLogin !== undefined &&
      defaults.githubLogin !== existing.githubLogin;

    const avatarChanged =
      defaults?.avatarUrl !== undefined &&
      defaults.avatarUrl !== existing.avatarUrl;

    if (relayChanged || githubChanged || avatarChanged) {
      db.update(teamMembers)
        .set({
          ...(relayChanged ? { relayUserId: defaults.relayUserId } : {}),
          ...(githubChanged ? { githubLogin: defaults.githubLogin } : {}),
          ...(avatarChanged ? { avatarUrl: defaults.avatarUrl } : {}),
          updatedAt: now,
        })
        .where(eq(teamMembers.userId, LOCAL_OWNER_USER_ID))
        .run();

      return getTeamMember(db, LOCAL_OWNER_USER_ID)!;
    }

    return existing;
  }

  const row: TeamMemberRow = {
    userId: LOCAL_OWNER_USER_ID,
    relayUserId: defaults?.relayUserId ?? null,
    membershipGeneration: 0,
    removalState: "active",
    role: "owner",
    githubLogin: defaults?.githubLogin ?? null,
    displayName: defaults?.displayName?.trim() || "Owner",
    handle: defaults?.handle?.trim() || "owner",
    avatarUrl: defaults?.avatarUrl ?? null,
    onboardingCompletedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  db.insert(teamMembers).values(row).onConflictDoNothing().run();

  return getTeamMember(db, LOCAL_OWNER_USER_ID) ?? row;
}

export function upsertTeamMember(
  db: DbConnection,
  input: {
    userId: string;
    relayUserId?: string | null;
    membershipGeneration?: number;
    role: "owner" | "admin" | "member";
    githubLogin?: string | null;
    displayName: string;
    handle: string;
    avatarUrl?: string | null;
    onboardingCompletedAt?: number | null;
  },
): TeamMemberRow {
  if (input.userId === LOCAL_OWNER_USER_ID && input.role !== "owner") {
    throw new Error("The local owner identifier is reserved for the owner");
  }

  if (getTeamMemberRemoval(db, input.userId))
    throw new Error("Membership is revoked");
  const now = Date.now();

  const membershipGeneration =
    input.membershipGeneration ??
    getTeamMember(db, input.userId)?.membershipGeneration ??
    nextMembershipGeneration(db);

  if (!Number.isSafeInteger(membershipGeneration) || membershipGeneration < 0) {
    throw new Error("Membership generation must be a nonnegative safe integer");
  }

  db.insert(teamMembers)
    .values({
      userId: input.userId,
      membershipGeneration,
      relayUserId: input.relayUserId ?? input.userId,
      role: input.role,
      githubLogin: input.githubLogin ?? null,
      displayName: input.displayName,
      handle: input.handle,
      avatarUrl: input.avatarUrl ?? null,
      onboardingCompletedAt: input.onboardingCompletedAt ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: teamMembers.userId,
      set: {
        ...(input.relayUserId === undefined
          ? {}
          : { relayUserId: input.relayUserId }),
        membershipGeneration,
        role: input.role,
        ...(input.githubLogin === undefined
          ? {}
          : { githubLogin: input.githubLogin }),
        displayName: input.displayName,
        handle: input.handle,
        ...(input.avatarUrl === undefined
          ? {}
          : { avatarUrl: input.avatarUrl }),
        ...(input.onboardingCompletedAt === undefined
          ? {}
          : { onboardingCompletedAt: input.onboardingCompletedAt }),
        updatedAt: now,
      },
    })
    .run();

  return getTeamMember(db, input.userId)!;
}

export function updateTeamMemberSelf(
  db: DbConnection,
  userId: string,
  input: {
    displayName?: string;
    handle?: string;
    onboardingCompletedAt?: number | null;
  },
): TeamMemberRow | undefined {
  const now = Date.now();
  const patch: Partial<typeof teamMembers.$inferInsert> = { updatedAt: now };

  if (input.displayName !== undefined) {
    patch.displayName = input.displayName.trim() || "Member";
  }

  if (input.handle !== undefined) {
    patch.handle = input.handle.trim().replace(/^@+/u, "").toLowerCase();
  }

  if (input.onboardingCompletedAt !== undefined) {
    patch.onboardingCompletedAt = input.onboardingCompletedAt;
  }

  db.update(teamMembers).set(patch).where(eq(teamMembers.userId, userId)).run();

  return getTeamMember(db, userId);
}

export function deleteTeamMember(db: DbConnection, userId: string): boolean {
  if (userId === LOCAL_OWNER_USER_ID) return false;

  return (
    db.delete(teamMembers).where(eq(teamMembers.userId, userId)).run().changes >
    0
  );
}

export function syncRelayTeamRoster(
  db: DbConnection,
  relayMembers: ReadonlyArray<{
    userId: string;
    role: "owner" | "admin" | "member";
    joinedAt?: number;
    membershipGeneration?: number;
    githubLogin: string | null;
    displayName: string;
    handle: string;
    avatarUrl: string | null;
  }>,
): TeamMemberRow[] {
  const now = Date.now();

  return db.transaction((tx) => {
    const activeNonOwnerIds: string[] = [];

    for (const member of relayMembers) {
      if (member.userId === LOCAL_OWNER_USER_ID && member.role !== "owner") {
        throw new Error("The local owner identifier is reserved for the owner");
      }

      const generation = member.membershipGeneration ?? member.joinedAt;

      if (
        generation !== undefined &&
        (!Number.isSafeInteger(generation) || generation < 0)
      ) {
        throw new Error(
          "Membership generation must be a nonnegative safe integer",
        );
      }

      if (member.role === "owner") {
        const existing = tx
          .select()
          .from(teamMembers)
          .where(eq(teamMembers.userId, LOCAL_OWNER_USER_ID))
          .get();

        if (existing === undefined) {
          tx.insert(teamMembers)
            .values({
              userId: LOCAL_OWNER_USER_ID,
              relayUserId: member.userId,
              membershipGeneration: member.joinedAt ?? 0,
              role: "owner",
              githubLogin: member.githubLogin,
              displayName: member.displayName,
              handle: member.handle,
              avatarUrl: member.avatarUrl,
              onboardingCompletedAt: null,
              createdAt: now,
              updatedAt: now,
            })
            .run();
        } else {
          tx.update(teamMembers)
            .set({
              relayUserId: member.userId,
              githubLogin: member.githubLogin ?? existing.githubLogin,
              displayName:
                existing.displayName === "Owner"
                  ? member.displayName
                  : existing.displayName,
              handle:
                existing.handle === "owner" ? member.handle : existing.handle,
              avatarUrl: member.avatarUrl ?? existing.avatarUrl,
              updatedAt: now,
            })
            .where(eq(teamMembers.userId, LOCAL_OWNER_USER_ID))
            .run();
        }

        continue;
      }

      const current = tx
        .select()
        .from(teamMembers)
        .where(eq(teamMembers.userId, member.userId))
        .get();

      activeNonOwnerIds.push(member.userId);

      if (
        current &&
        (current.removalState === "removal_pending" ||
          (current.removalState === "removed" &&
            (generation === undefined ||
              generation <= current.membershipGeneration)) ||
          (current.relayGenerationSynced &&
            generation !== undefined &&
            generation < current.membershipGeneration))
      )
        continue;
      tx.insert(teamMembers)
        .values({
          userId: member.userId,
          relayUserId: member.userId,
          relayGenerationSynced: generation !== undefined,
          membershipGeneration:
            generation ??
            current?.membershipGeneration ??
            nextMembershipGeneration(tx),
          role: member.role,
          githubLogin: member.githubLogin,
          displayName: member.displayName,
          handle: member.handle,
          avatarUrl: member.avatarUrl,
          onboardingCompletedAt: null,
          createdAt: now,
          updatedAt: now,
        })
        .onConflictDoUpdate({
          target: teamMembers.userId,
          set: {
            relayUserId: member.userId,
            removalState: "active",
            ...(generation === undefined
              ? {}
              : {
                  membershipGeneration: generation,
                  relayGenerationSynced: true,
                }),
            role: member.role,
            githubLogin: member.githubLogin,
            displayName: member.displayName,
            handle: member.handle,
            avatarUrl: member.avatarUrl,
            updatedAt: now,
          },
        })
        .run();
    }

    const existingMembers = tx
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(
        and(
          ne(teamMembers.userId, LOCAL_OWNER_USER_ID),
          eq(teamMembers.removalState, "active"),
        ),
      )
      .all();

    const activeSet = new Set(activeNonOwnerIds);

    for (const row of existingMembers) {
      if (!activeSet.has(row.userId)) {
        tx.update(teamMembers)
          .set({ removalState: "removed", updatedAt: now })
          .where(eq(teamMembers.userId, row.userId))
          .run();
      }
    }

    return tx
      .select()
      .from(teamMembers)
      .where(eq(teamMembers.removalState, "active"))
      .orderBy(asc(teamMembers.createdAt), asc(teamMembers.userId))
      .all();
  });
}

export function getWorkspaceSettings(db: DbConnection):
  | {
      id: string;
      name: string;
      createdAt: number;
      updatedAt: number;
    }
  | undefined {
  return db
    .select()
    .from(workspaceSettings)
    .where(eq(workspaceSettings.id, "default"))
    .get();
}

export function upsertWorkspaceName(
  db: DbConnection,
  name: string,
): {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
} {
  const now = Date.now();
  const trimmed = name.trim().slice(0, 80) || "Team Workspace";

  db.insert(workspaceSettings)
    .values({ id: "default", name: trimmed, createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: workspaceSettings.id,
      set: { name: trimmed, updatedAt: now },
    })
    .run();

  return getWorkspaceSettings(db)!;
}

export function getUserPreferences(
  db: DbConnection,
  userId: string,
):
  | {
      userId: string;
      defaultThreadMachineId: string | null;
      lastUsedMachineId: string | null;
      updatedAt: number;
    }
  | undefined {
  return db
    .select()
    .from(userPreferences)
    .where(eq(userPreferences.userId, userId))
    .get();
}

export function upsertUserPreferences(
  db: DbConnection,
  userId: string,
  input: {
    defaultThreadMachineId?: string | null;
    lastUsedMachineId?: string | null;
  },
): void {
  const now = Date.now();
  const existing = getUserPreferences(db, userId);

  db.insert(userPreferences)
    .values({
      userId,
      defaultThreadMachineId: input.defaultThreadMachineId ?? null,
      lastUsedMachineId: input.lastUsedMachineId ?? null,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: userPreferences.userId,
      set: {
        defaultThreadMachineId:
          input.defaultThreadMachineId !== undefined
            ? input.defaultThreadMachineId
            : (existing?.defaultThreadMachineId ?? null),
        lastUsedMachineId:
          input.lastUsedMachineId !== undefined
            ? input.lastUsedMachineId
            : (existing?.lastUsedMachineId ?? null),
        updatedAt: now,
      },
    })
    .run();
}

export function userHasExecutionHost(
  db: DbConnection,
  userId: string,
): boolean {
  return (
    db
      .select({ id: hosts.id })
      .from(hosts)
      .where(
        and(
          eq(hosts.ownerUserId, userId),
          eq(hosts.executionEnabled, 1),
          isNull(hosts.destroyedAt),
          ne(hosts.phase, "destroyed"),
        ),
      )
      .get() !== undefined
  );
}

export function hasNonOwnerTeamMembers(db: DbConnection): boolean {
  return (
    db.get<{ present: number } | undefined>(
      sql`SELECT 1 AS present FROM team_members WHERE user_id <> ${LOCAL_OWNER_USER_ID} AND removal_state = 'active' LIMIT 1`,
    ) !== undefined
  );
}

export function getMembershipGeneration(
  db: DbConnection | DbTransaction,
  userId: string,
): number | undefined {
  return db
    .select({ generation: teamMembers.membershipGeneration })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.userId, userId),
        eq(teamMembers.removalState, "active"),
      ),
    )
    .get()?.generation;
}

function nextMembershipGeneration(db: DbConnection | DbTransaction): number {
  const key = "teamMembershipGenerationCounter";
  const now = Date.now();

  const row = db
    .insert(appSettingsValues)
    .values({ key, value: String(now), updatedAt: now })
    .onConflictDoUpdate({
      target: appSettingsValues.key,
      set: {
        value: sql`CAST(MAX(CAST(${appSettingsValues.value} AS INTEGER) + 1, ${now}) AS TEXT)`,
        updatedAt: now,
      },
    })
    .returning({ value: appSettingsValues.value })
    .get();

  return Number(row.value);
}
