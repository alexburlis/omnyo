import type { QueryClient } from "@tanstack/react-query";
import type {
  TeamMeResponse,
  TeamMembersResponse,
  UpdateTeamMeRequest,
} from "@omnyo/server-contract";

export function teamQueryPrefix() {
  return ["team"] as const;
}

export function teamMeQueryKey() {
  return ["team", "me"] as const;
}

export function teamMembersQueryKey() {
  return ["team", "members"] as const;
}

export function invalidateTeamQueries(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: teamQueryPrefix() });
}

export function invalidateTeamMe(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: teamMeQueryKey() });
}

export interface UpdateTeamMeCacheTransaction {
  optimisticMe: TeamMeResponse | undefined;
  previousMe: TeamMeResponse | undefined;
  previousMembers: TeamMembersResponse | undefined;
}

export function beginUpdateTeamMeTransaction({
  input,
  queryClient,
}: {
  input: UpdateTeamMeRequest;
  queryClient: QueryClient;
}): UpdateTeamMeCacheTransaction {
  const meKey = teamMeQueryKey();
  const membersKey = teamMembersQueryKey();
  void queryClient.cancelQueries({ queryKey: meKey });
  void queryClient.cancelQueries({ queryKey: membersKey });

  const previousMe = queryClient.getQueryData<TeamMeResponse>(meKey);

  const previousMembers =
    queryClient.getQueryData<TeamMembersResponse>(membersKey);

  const nextOnboardingCompletedAt =
    input.onboardingCompleted === true
      ? (previousMe?.onboardingCompletedAt ?? Date.now())
      : previousMe?.onboardingCompletedAt;

  const optimisticMe =
    previousMe === undefined
      ? undefined
      : {
          ...previousMe,
          ...(input.displayName === undefined
            ? {}
            : { displayName: input.displayName }),
          ...(input.handle === undefined ? {} : { handle: input.handle }),
          ...(nextOnboardingCompletedAt === undefined
            ? {}
            : { onboardingCompletedAt: nextOnboardingCompletedAt }),
        };

  if (optimisticMe !== undefined) {
    queryClient.setQueryData(meKey, optimisticMe);
  }

  if (previousMembers !== undefined && previousMe !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(membersKey, (current) =>
      current === undefined
        ? undefined
        : {
            ...current,
            members: current.members.map((member) =>
              member.userId === previousMe.userId
                ? {
                    ...member,
                    ...(input.displayName === undefined
                      ? {}
                      : { displayName: input.displayName }),
                    ...(input.handle === undefined
                      ? {}
                      : { handle: input.handle }),
                    ...(nextOnboardingCompletedAt === undefined
                      ? {}
                      : { onboardingCompletedAt: nextOnboardingCompletedAt }),
                  }
                : member,
            ),
          },
    );
  }

  return { optimisticMe, previousMe, previousMembers };
}

export function rollbackUpdateTeamMeTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: UpdateTeamMeCacheTransaction | undefined;
}): void {
  if (transaction === undefined) return;

  if (
    transaction.previousMe !== undefined &&
    transaction.optimisticMe !== undefined
  ) {
    const meKey = teamMeQueryKey();
    const current = queryClient.getQueryData<TeamMeResponse>(meKey);

    if (
      current !== undefined &&
      current.displayName === transaction.optimisticMe.displayName &&
      current.handle === transaction.optimisticMe.handle &&
      current.onboardingCompletedAt ===
        transaction.optimisticMe.onboardingCompletedAt
    ) {
      queryClient.setQueryData(meKey, transaction.previousMe);
    }
  }

  if (transaction.previousMembers !== undefined) {
    queryClient.setQueryData(
      teamMembersQueryKey(),
      transaction.previousMembers,
    );
  }
}

export function applyUpdateTeamMeResult({
  next,
  queryClient,
}: {
  next: TeamMeResponse;
  queryClient: QueryClient;
}): void {
  queryClient.setQueryData(teamMeQueryKey(), next);
  invalidateTeamQueries(queryClient);
}

export interface UpdateWorkspaceNameCacheTransaction {
  optimisticName: string;
  previousMeWorkspaceName: string | undefined;
  previousMembersWorkspaceName: string | undefined;
}

export function beginUpdateWorkspaceNameTransaction({
  name,
  queryClient,
}: {
  name: string;
  queryClient: QueryClient;
}): UpdateWorkspaceNameCacheTransaction {
  const meKey = teamMeQueryKey();
  const membersKey = teamMembersQueryKey();
  void queryClient.cancelQueries({ queryKey: meKey });
  void queryClient.cancelQueries({ queryKey: membersKey });

  const previousMe = queryClient.getQueryData<TeamMeResponse>(meKey);

  const previousMembers =
    queryClient.getQueryData<TeamMembersResponse>(membersKey);

  if (previousMe !== undefined) {
    queryClient.setQueryData<TeamMeResponse>(meKey, {
      ...previousMe,
      workspaceName: name,
    });
  }

  if (previousMembers !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(membersKey, {
      ...previousMembers,
      workspaceName: name,
    });
  }

  return {
    optimisticName: name,
    previousMeWorkspaceName: previousMe?.workspaceName,
    previousMembersWorkspaceName: previousMembers?.workspaceName,
  };
}

export function rollbackUpdateWorkspaceNameTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: UpdateWorkspaceNameCacheTransaction | undefined;
}): void {
  if (transaction === undefined) return;

  if (transaction.previousMeWorkspaceName !== undefined) {
    const previousName = transaction.previousMeWorkspaceName;
    queryClient.setQueryData<TeamMeResponse>(teamMeQueryKey(), (current) =>
      current && current.workspaceName === transaction.optimisticName
        ? { ...current, workspaceName: previousName }
        : current,
    );
  }

  if (transaction.previousMembersWorkspaceName !== undefined) {
    const previousName = transaction.previousMembersWorkspaceName;
    queryClient.setQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
      (current) =>
        current && current.workspaceName === transaction.optimisticName
          ? { ...current, workspaceName: previousName }
          : current,
    );
  }
}

export interface RevokeTeamInviteCacheTransaction {
  inviteId: string;
  optimisticRevokedAt: number;
  previousRevokedAt: number | null | undefined;
}

export function beginRevokeTeamInviteTransaction({
  inviteId,
  queryClient,
}: {
  inviteId: string;
  queryClient: QueryClient;
}): RevokeTeamInviteCacheTransaction {
  const membersKey = teamMembersQueryKey();
  void queryClient.cancelQueries({ queryKey: membersKey });

  const previous = queryClient.getQueryData<TeamMembersResponse>(membersKey);

  const previousRevokedAt = previous?.invites.find(
    (invite) => invite.id === inviteId,
  )?.revokedAt;

  const optimisticRevokedAt = Date.now();

  if (previous !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(membersKey, {
      ...previous,
      invites: previous.invites.map((invite) =>
        invite.id === inviteId
          ? { ...invite, revokedAt: optimisticRevokedAt }
          : invite,
      ),
    });
  }

  return { inviteId, optimisticRevokedAt, previousRevokedAt };
}

export function rollbackRevokeTeamInviteTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: RevokeTeamInviteCacheTransaction | undefined;
}): void {
  if (
    transaction === undefined ||
    transaction.previousRevokedAt === undefined
  ) {
    return;
  }

  const { inviteId, optimisticRevokedAt, previousRevokedAt } = transaction;

  queryClient.setQueryData<TeamMembersResponse>(
    teamMembersQueryKey(),
    (current) =>
      current === undefined
        ? undefined
        : {
            ...current,
            invites: current.invites.map((invite) =>
              invite.id === inviteId && invite.revokedAt === optimisticRevokedAt
                ? { ...invite, revokedAt: previousRevokedAt }
                : invite,
            ),
          },
  );
}

export interface RevokeTeamMemberCacheTransaction {
  previousIndex: number;
  previousMember: TeamMembersResponse["members"][number] | undefined;
}

export function beginRevokeTeamMemberTransaction({
  queryClient,
  userId,
}: {
  queryClient: QueryClient;
  userId: string;
}): RevokeTeamMemberCacheTransaction {
  const membersKey = teamMembersQueryKey();
  void queryClient.cancelQueries({ queryKey: membersKey });

  const previous = queryClient.getQueryData<TeamMembersResponse>(membersKey);

  const previousIndex =
    previous?.members.findIndex((member) => member.userId === userId) ?? -1;

  const previousMember =
    previousIndex === -1 ? undefined : previous?.members[previousIndex];

  if (previous !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(membersKey, {
      ...previous,
      members: previous.members.filter((member) => member.userId !== userId),
    });
  }

  return { previousIndex, previousMember };
}

export function rollbackRevokeTeamMemberTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: RevokeTeamMemberCacheTransaction | undefined;
}): void {
  const previousMember = transaction?.previousMember;

  if (transaction === undefined || previousMember === undefined) return;

  queryClient.setQueryData<TeamMembersResponse>(
    teamMembersQueryKey(),
    (current) => {
      if (current === undefined) return current;

      if (
        current.members.some(
          (member) => member.userId === previousMember.userId,
        )
      ) {
        return current;
      }

      const restored = [...current.members];
      restored.splice(
        Math.min(Math.max(0, transaction.previousIndex), restored.length),
        0,
        previousMember,
      );

      return { ...current, members: restored };
    },
  );
}
