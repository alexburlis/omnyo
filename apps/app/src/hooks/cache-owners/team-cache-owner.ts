import type { QueryClient } from "@tanstack/react-query";
import type {
  CreateTeamInviteRequest,
  CreateTeamInviteResponse,
  TeamInviteSummary,
  TeamMeResponse,
  TeamMemberRemovalResponse,
  TeamMemberSummary,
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

export function teamOperationsQueryKey() {
  return ["team-operations"] as const;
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

export type TeamOperationPhase = "saving" | "checking";

export interface TeamMemberOperation {
  mutationId: number;
  kind: "role" | "remove" | "retry-removal";
  phase: TeamOperationPhase;
}

export interface TeamInviteOperation {
  mutationId: number;
  phase: TeamOperationPhase;
}

export interface TeamOperationsState {
  members: Readonly<Record<string, TeamMemberOperation>>;
  invites: Readonly<Record<string, TeamInviteOperation>>;
  inviteLinks: Readonly<Record<string, string>>;
}

export const EMPTY_TEAM_OPERATIONS: TeamOperationsState = {
  members: {},
  invites: {},
  inviteLinks: {},
};

export const OPTIMISTIC_TEAM_INVITE_ID_PREFIX = "optimistic-invite:";

const OPTIMISTIC_TEAM_INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let lastTeamMutationId = 0;

function nextTeamMutationId(): number {
  lastTeamMutationId += 1;

  return lastTeamMutationId;
}

export function isOptimisticTeamInvite(
  invite: Pick<TeamInviteSummary, "id">,
): boolean {
  return invite.id.startsWith(OPTIMISTIC_TEAM_INVITE_ID_PREFIX);
}

export function getTeamOperations(
  queryClient: QueryClient,
): TeamOperationsState {
  return (
    queryClient.getQueryData<TeamOperationsState>(teamOperationsQueryKey()) ??
    EMPTY_TEAM_OPERATIONS
  );
}

function updateTeamOperations(
  queryClient: QueryClient,
  update: (current: TeamOperationsState) => TeamOperationsState,
): void {
  queryClient.setQueryData<TeamOperationsState>(
    teamOperationsQueryKey(),
    (current) => update(current ?? EMPTY_TEAM_OPERATIONS),
  );
}

function withoutKey<Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
): Record<string, Value> {
  const next = { ...record };
  delete next[key];

  return next;
}

function setTeamMemberOperation(
  queryClient: QueryClient,
  userId: string,
  operation: TeamMemberOperation,
): void {
  updateTeamOperations(queryClient, (current) => ({
    ...current,
    members: { ...current.members, [userId]: operation },
  }));
}

function ownsTeamMemberOperation(
  queryClient: QueryClient,
  transaction: { mutationId: number; userId: string },
): boolean {
  return (
    getTeamOperations(queryClient).members[transaction.userId]?.mutationId ===
    transaction.mutationId
  );
}

function clearTeamMemberOperation(
  queryClient: QueryClient,
  transaction: { mutationId: number; userId: string },
): void {
  if (!ownsTeamMemberOperation(queryClient, transaction)) return;

  updateTeamOperations(queryClient, (current) => ({
    ...current,
    members: withoutKey(current.members, transaction.userId),
  }));
}

function markTeamMemberOperationChecking(
  queryClient: QueryClient,
  transaction: { mutationId: number; userId: string },
): boolean {
  const operation = getTeamOperations(queryClient).members[transaction.userId];

  if (operation?.mutationId !== transaction.mutationId) return false;

  setTeamMemberOperation(queryClient, transaction.userId, {
    ...operation,
    phase: "checking",
  });

  return true;
}

function findTeamMember(
  roster: TeamMembersResponse | undefined,
  userId: string,
): TeamMemberSummary | undefined {
  return roster?.members.find((member) => member.userId === userId);
}

function restoreTeamMember(
  roster: TeamMembersResponse,
  member: TeamMemberSummary,
  index: number,
): TeamMembersResponse {
  if (roster.members.some((entry) => entry.userId === member.userId)) {
    return roster;
  }

  const restored = [...roster.members];
  restored.splice(Math.min(Math.max(0, index), restored.length), 0, member);

  return { ...roster, members: restored };
}

export type TeamMemberAssignableRole = "admin" | "member";

export interface UpdateTeamMemberRoleCacheTransaction {
  mutationId: number;
  userId: string;
  optimisticRole: TeamMemberAssignableRole;
  previousRole: TeamMemberSummary["role"] | undefined;
  membershipGeneration: number | undefined;
}

export function beginUpdateTeamMemberRoleTransaction({
  queryClient,
  role,
  userId,
}: {
  queryClient: QueryClient;
  role: TeamMemberAssignableRole;
  userId: string;
}): UpdateTeamMemberRoleCacheTransaction {
  const membersKey = teamMembersQueryKey();
  void queryClient.cancelQueries({ queryKey: membersKey });

  const previous = queryClient.getQueryData<TeamMembersResponse>(membersKey);
  const previousMember = findTeamMember(previous, userId);
  const mutationId = nextTeamMutationId();

  if (previous !== undefined && previousMember !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(membersKey, {
      ...previous,
      members: previous.members.map((member) =>
        member.userId === userId ? { ...member, role } : member,
      ),
    });
  }

  setTeamMemberOperation(queryClient, userId, {
    mutationId,
    kind: "role",
    phase: "saving",
  });

  return {
    mutationId,
    userId,
    optimisticRole: role,
    previousRole: previousMember?.role,
    membershipGeneration: previousMember?.membershipGeneration,
  };
}

export function applyUpdateTeamMemberRoleResult({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: UpdateTeamMemberRoleCacheTransaction | undefined;
}): void {
  if (transaction !== undefined) {
    clearTeamMemberOperation(queryClient, transaction);
  }

  invalidateTeamQueries(queryClient);
}

export function rollbackUpdateTeamMemberRoleTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: UpdateTeamMemberRoleCacheTransaction | undefined;
}): void {
  if (transaction === undefined) return;

  const { optimisticRole, previousRole, userId } = transaction;

  if (
    previousRole !== undefined &&
    ownsTeamMemberOperation(queryClient, transaction)
  ) {
    queryClient.setQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
      (current) =>
        current === undefined
          ? undefined
          : {
              ...current,
              members: current.members.map((member) =>
                member.userId === userId && member.role === optimisticRole
                  ? { ...member, role: previousRole }
                  : member,
              ),
            },
    );
  }

  clearTeamMemberOperation(queryClient, transaction);
}

export function markUpdateTeamMemberRoleChecking({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: UpdateTeamMemberRoleCacheTransaction;
}): boolean {
  return markTeamMemberOperationChecking(queryClient, transaction);
}

export type TeamOperationOutcome = "applied" | "not-applied";

export function reconcileUpdateTeamMemberRole({
  queryClient,
  roster,
  transaction,
}: {
  queryClient: QueryClient;
  roster: TeamMembersResponse;
  transaction: UpdateTeamMemberRoleCacheTransaction;
}): TeamOperationOutcome {
  queryClient.setQueryData(teamMembersQueryKey(), roster);
  clearTeamMemberOperation(queryClient, transaction);

  return findTeamMember(roster, transaction.userId)?.role ===
    transaction.optimisticRole
    ? "applied"
    : "not-applied";
}

export interface RevokeTeamMemberCacheTransaction {
  mutationId: number;
  userId: string;
  retry: boolean;
  previousIndex: number;
  previousMember: TeamMemberSummary | undefined;
}

export function beginRevokeTeamMemberTransaction({
  queryClient,
  retry = false,
  userId,
}: {
  queryClient: QueryClient;
  retry?: boolean;
  userId: string;
}): RevokeTeamMemberCacheTransaction {
  const membersKey = teamMembersQueryKey();
  void queryClient.cancelQueries({ queryKey: membersKey });

  const previous = queryClient.getQueryData<TeamMembersResponse>(membersKey);

  const previousIndex =
    previous?.members.findIndex((member) => member.userId === userId) ?? -1;

  const previousMember =
    previousIndex === -1 ? undefined : previous?.members[previousIndex];

  const mutationId = nextTeamMutationId();

  if (previous !== undefined && !retry) {
    queryClient.setQueryData<TeamMembersResponse>(membersKey, {
      ...previous,
      members: previous.members.filter((member) => member.userId !== userId),
    });
  }

  setTeamMemberOperation(queryClient, userId, {
    mutationId,
    kind: retry ? "retry-removal" : "remove",
    phase: "saving",
  });

  return { mutationId, userId, retry, previousIndex, previousMember };
}

export function applyRevokeTeamMemberResult({
  queryClient,
  result,
  transaction,
}: {
  queryClient: QueryClient;
  result: TeamMemberRemovalResponse;
  transaction: RevokeTeamMemberCacheTransaction | undefined;
}): void {
  if (transaction !== undefined) {
    const { previousIndex, previousMember, userId } = transaction;

    queryClient.setQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
      (current) => {
        if (current === undefined) return current;

        if (result.removalState === "removed") {
          return {
            ...current,
            members: current.members.filter(
              (member) => member.userId !== userId,
            ),
          };
        }

        const pending = (member: TeamMemberSummary): TeamMemberSummary => ({
          ...member,
          removalState: "removal_pending",
          membershipGeneration: result.membershipGeneration,
        });

        if (current.members.some((member) => member.userId === userId)) {
          return {
            ...current,
            members: current.members.map((member) =>
              member.userId === userId ? pending(member) : member,
            ),
          };
        }

        return previousMember === undefined
          ? current
          : restoreTeamMember(current, pending(previousMember), previousIndex);
      },
    );

    clearTeamMemberOperation(queryClient, transaction);
  }

  invalidateTeamQueries(queryClient);
}

export function rollbackRevokeTeamMemberTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: RevokeTeamMemberCacheTransaction | undefined;
}): void {
  if (transaction === undefined) return;

  const { previousIndex, previousMember } = transaction;

  if (previousMember !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
      (current) =>
        current === undefined
          ? current
          : restoreTeamMember(current, previousMember, previousIndex),
    );
  }

  clearTeamMemberOperation(queryClient, transaction);
}

export function markRevokeTeamMemberChecking({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: RevokeTeamMemberCacheTransaction;
}): boolean {
  if (!markTeamMemberOperationChecking(queryClient, transaction)) return false;

  const { previousIndex, previousMember } = transaction;

  if (previousMember !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
      (current) =>
        current === undefined
          ? current
          : restoreTeamMember(current, previousMember, previousIndex),
    );
  }

  return true;
}

export type TeamMemberRemovalOutcome =
  | "removed"
  | "removal_pending"
  | "not-applied";

export function reconcileRevokeTeamMember({
  queryClient,
  roster,
  transaction,
}: {
  queryClient: QueryClient;
  roster: TeamMembersResponse;
  transaction: RevokeTeamMemberCacheTransaction;
}): TeamMemberRemovalOutcome {
  queryClient.setQueryData(teamMembersQueryKey(), roster);
  clearTeamMemberOperation(queryClient, transaction);

  const member = findTeamMember(roster, transaction.userId);

  if (member === undefined) return "removed";

  return member.removalState === "removal_pending"
    ? "removal_pending"
    : "not-applied";
}

export interface CreateTeamInviteCacheTransaction {
  mutationId: number;
  placeholderId: string;
  knownInviteIds: readonly string[];
  input: CreateTeamInviteRequest;
}

function clearTeamInviteOperation(
  queryClient: QueryClient,
  transaction: CreateTeamInviteCacheTransaction,
): void {
  updateTeamOperations(queryClient, (current) =>
    current.invites[transaction.placeholderId]?.mutationId ===
    transaction.mutationId
      ? {
          ...current,
          invites: withoutKey(current.invites, transaction.placeholderId),
        }
      : current,
  );
}

function withoutPlaceholderInvite(
  roster: TeamMembersResponse,
  placeholderId: string,
): TeamMembersResponse {
  return roster.invites.some((invite) => invite.id === placeholderId)
    ? {
        ...roster,
        invites: roster.invites.filter((invite) => invite.id !== placeholderId),
      }
    : roster;
}

export function beginCreateTeamInviteTransaction({
  input,
  now = Date.now(),
  queryClient,
}: {
  input: CreateTeamInviteRequest;
  now?: number;
  queryClient: QueryClient;
}): CreateTeamInviteCacheTransaction {
  const membersKey = teamMembersQueryKey();
  void queryClient.cancelQueries({ queryKey: membersKey });

  const previous = queryClient.getQueryData<TeamMembersResponse>(membersKey);
  const mutationId = nextTeamMutationId();
  const placeholderId = `${OPTIMISTIC_TEAM_INVITE_ID_PREFIX}${mutationId}`;
  const expectedEmail = input.expectedEmail ?? null;

  if (previous !== undefined) {
    const placeholder: TeamInviteSummary = {
      id: placeholderId,
      expectedGithubLogin: input.expectedGithubLogin ?? null,
      expectedEmail,
      role: input.role ?? "member",
      deliveryStatus: expectedEmail === null ? "not-requested" : "pending",
      note: input.note ?? null,
      createdAt: now,
      expiresAt: now + OPTIMISTIC_TEAM_INVITE_TTL_MS,
      acceptedAt: null,
      acceptedByUserId: null,
      acceptedByHandle: null,
      revokedAt: null,
      joinUrl: null,
    };

    queryClient.setQueryData<TeamMembersResponse>(membersKey, {
      ...previous,
      invites: [placeholder, ...previous.invites],
    });
  }

  updateTeamOperations(queryClient, (current) => ({
    ...current,
    invites: {
      ...current.invites,
      [placeholderId]: { mutationId, phase: "saving" },
    },
  }));

  return {
    mutationId,
    placeholderId,
    knownInviteIds: previous?.invites.map((invite) => invite.id) ?? [],
    input,
  };
}

function rememberTeamInviteLink(
  queryClient: QueryClient,
  inviteId: string,
  joinUrl: string,
): void {
  updateTeamOperations(queryClient, (current) => ({
    ...current,
    inviteLinks: { ...current.inviteLinks, [inviteId]: joinUrl },
  }));
}

export function applyCreateTeamInviteResult({
  queryClient,
  result,
  transaction,
}: {
  queryClient: QueryClient;
  result: CreateTeamInviteResponse;
  transaction: CreateTeamInviteCacheTransaction | undefined;
}): void {
  rememberTeamInviteLink(queryClient, result.invite.id, result.joinUrl);

  if (transaction !== undefined) {
    queryClient.setQueryData<TeamMembersResponse>(
      teamMembersQueryKey(),
      (current) => {
        if (current === undefined) return current;

        const settled = withoutPlaceholderInvite(
          current,
          transaction.placeholderId,
        );

        if (settled.invites.some((invite) => invite.id === result.invite.id)) {
          return settled;
        }

        const index = current.invites.findIndex(
          (invite) => invite.id === transaction.placeholderId,
        );

        const invites = [...settled.invites];
        invites.splice(Math.max(0, index), 0, result.invite);

        return { ...settled, invites };
      },
    );

    clearTeamInviteOperation(queryClient, transaction);
  }

  invalidateTeamQueries(queryClient);
}

export function rollbackCreateTeamInviteTransaction({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: CreateTeamInviteCacheTransaction | undefined;
}): void {
  if (transaction === undefined) return;

  queryClient.setQueryData<TeamMembersResponse>(
    teamMembersQueryKey(),
    (current) =>
      current === undefined
        ? current
        : withoutPlaceholderInvite(current, transaction.placeholderId),
  );

  clearTeamInviteOperation(queryClient, transaction);
}

export function markCreateTeamInviteChecking({
  queryClient,
  transaction,
}: {
  queryClient: QueryClient;
  transaction: CreateTeamInviteCacheTransaction;
}): boolean {
  const operation =
    getTeamOperations(queryClient).invites[transaction.placeholderId];

  if (operation?.mutationId !== transaction.mutationId) return false;

  updateTeamOperations(queryClient, (current) => ({
    ...current,
    invites: {
      ...current.invites,
      [transaction.placeholderId]: { ...operation, phase: "checking" },
    },
  }));

  return true;
}

function normalizedInviteTarget(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export function reconcileCreateTeamInvite({
  queryClient,
  roster,
  transaction,
}: {
  queryClient: QueryClient;
  roster: TeamMembersResponse;
  transaction: CreateTeamInviteCacheTransaction;
}): TeamInviteSummary | null {
  queryClient.setQueryData(teamMembersQueryKey(), roster);
  clearTeamInviteOperation(queryClient, transaction);

  const known = new Set(transaction.knownInviteIds);
  const { input } = transaction;

  return (
    roster.invites.find(
      (invite) =>
        !known.has(invite.id) &&
        invite.revokedAt === null &&
        invite.acceptedAt === null &&
        normalizedInviteTarget(invite.expectedEmail) ===
          normalizedInviteTarget(input.expectedEmail) &&
        normalizedInviteTarget(invite.expectedGithubLogin) ===
          normalizedInviteTarget(input.expectedGithubLogin) &&
        (invite.role ?? "member") === (input.role ?? "member"),
    ) ?? null
  );
}

export const TEAM_RECONCILE_RETRY_DELAYS_MS: readonly number[] = [
  0, 1500, 4000,
];

export interface ReconciledTeamMutation<Transaction, Result> {
  begin: () => Transaction;
  request: (transaction: Transaction) => Promise<Result>;
  apply: (transaction: Transaction, result: Result) => void;
  rollback: (transaction: Transaction) => void;
  isAmbiguous: (error: unknown) => boolean;
  markChecking: (transaction: Transaction) => boolean;
  fetchRoster: () => Promise<TeamMembersResponse>;
  reconcile: (transaction: Transaction, roster: TeamMembersResponse) => Result;
  unconfirmed: () => Error;
  onUnconfirmed: () => void;
  retryDelaysMs?: readonly number[];
  wait?: (ms: number) => Promise<void>;
}

function waitFor(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function runReconciledTeamMutation<Transaction, Result>({
  apply,
  begin,
  fetchRoster,
  isAmbiguous,
  markChecking,
  onUnconfirmed,
  reconcile,
  request,
  retryDelaysMs = TEAM_RECONCILE_RETRY_DELAYS_MS,
  rollback,
  unconfirmed,
  wait = waitFor,
}: ReconciledTeamMutation<Transaction, Result>): Promise<Result> {
  const transaction = begin();

  try {
    const result = await request(transaction);
    apply(transaction, result);

    return result;
  } catch (error) {
    if (!isAmbiguous(error) || !markChecking(transaction)) {
      rollback(transaction);

      throw error;
    }
  }

  for (const delayMs of retryDelaysMs) {
    if (delayMs > 0) await wait(delayMs);

    let roster: TeamMembersResponse;

    try {
      roster = await fetchRoster();
    } catch {
      continue;
    }

    return reconcile(transaction, roster);
  }

  rollback(transaction);
  onUnconfirmed();

  throw unconfirmed();
}
