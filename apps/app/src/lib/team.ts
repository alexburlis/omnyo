import { useContext } from "react";
import {
  QueryClientContext,
  useMutation,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import type {
  CreateTeamInviteRequest,
  CreateTeamInviteResponse,
  CreateTeamMobileCodeResponse,
  RevokeTeamInviteRequest,
  RevokeTeamMemberRequest,
  TeamInviteSummary,
  TeamMeResponse,
  TeamMemberRemovalResponse,
  TeamMembersResponse,
  TeamWorkspaceResponse,
  UpdateTeamMeRequest,
  UpdateWorkspaceNameRequest,
} from "@omnyo/server-contract";
import { fetchWithAppSurface } from "@/lib/app-surface";
import { appQueryClient } from "@/lib/app-query-client";
import {
  useHostListRealtimeSubscription,
  useSystemRealtimeSubscription,
} from "@/hooks/useRealtimeSubscription";
import {
  EMPTY_TEAM_OPERATIONS,
  applyCreateTeamInviteResult,
  applyRevokeTeamMemberResult,
  applyUpdateTeamMeResult,
  applyUpdateTeamMemberRoleResult,
  beginCreateTeamInviteTransaction,
  beginRevokeTeamInviteTransaction,
  beginRevokeTeamMemberTransaction,
  beginUpdateTeamMeTransaction,
  beginUpdateTeamMemberRoleTransaction,
  beginUpdateWorkspaceNameTransaction,
  invalidateTeamMe,
  invalidateTeamQueries,
  markCreateTeamInviteChecking,
  markRevokeTeamMemberChecking,
  markUpdateTeamMemberRoleChecking,
  reconcileCreateTeamInvite,
  reconcileRevokeTeamMember,
  reconcileUpdateTeamMemberRole,
  rollbackCreateTeamInviteTransaction,
  rollbackRevokeTeamInviteTransaction,
  rollbackRevokeTeamMemberTransaction,
  rollbackUpdateTeamMeTransaction,
  rollbackUpdateTeamMemberRoleTransaction,
  rollbackUpdateWorkspaceNameTransaction,
  runReconciledTeamMutation,
  teamMeQueryKey,
  teamMembersQueryKey,
  teamOperationsQueryKey,
  teamQueryPrefix,
  type RevokeTeamInviteCacheTransaction,
  type TeamMemberAssignableRole,
  type TeamOperationsState,
  type UpdateTeamMeCacheTransaction,
  type UpdateWorkspaceNameCacheTransaction,
} from "@/hooks/cache-owners/team-cache-owner";

export const TEAM_CHAT_PLUGIN_ID = "team-chat";

export const TEAM_CHAT_PANEL_PATH = "chat";

export const TEAM_CHAT_ROUTE_PATH = `/plugins/${TEAM_CHAT_PLUGIN_ID}/${TEAM_CHAT_PANEL_PATH}`;

export const MEMBER_ALLOWED_SETTINGS_SECTIONS: ReadonlySet<string> = new Set([
  "appearance",
  "machines",
  "mobile",
  "team",
]);

export function isMemberAllowedSettingsSection(
  sectionId: string,
  role?: TeamMeResponse["role"],
): boolean {
  return (
    MEMBER_ALLOWED_SETTINGS_SECTIONS.has(sectionId) ||
    (role === "admin" && sectionId === "providers")
  );
}

export const DEFAULT_SOLO_TEAM_ME: TeamMeResponse = {
  userId: "local-owner",
  role: "owner",
  relayUserId: null,
  displayName: "Owner",
  handle: "owner",
  avatarUrl: null,
  githubLogin: null,
  onboardingCompletedAt: null,
  workspaceName: "Team",
  hasExecutionHost: true,
  hasTeam: false,
  connectPaired: false,
};

export { teamMeQueryKey, teamMembersQueryKey, teamQueryPrefix };

const TEAM_ERROR_COPY: Readonly<Record<string, string>> = {
  "email-unavailable":
    "Email invitations aren't set up for this workspace yet. Create an invite link instead.",
  membership_changed:
    "The team changed while you were working. Check the list and try again.",
  forbidden: "You don't have permission to do that.",
  "rate-limited": "Too many requests. Wait a minute and try again.",
};

const TEAM_AMBIGUOUS_STATUSES: ReadonlySet<number> = new Set([
  408, 502, 503, 504,
]);

const TEAM_DEFINITE_FAILURES: ReadonlySet<string> = new Set([
  "email-unavailable",
]);

const MACHINE_CODE_PATTERN = /^[a-z0-9]+(?:[-_][a-z0-9]+)*$/u;

export class TeamRequestError extends Error {
  readonly status: number | null;

  readonly code: string | null;

  readonly ambiguous: boolean;

  constructor(
    message: string,
    options: { status: number | null; code: string | null; ambiguous: boolean },
  ) {
    super(message);
    this.name = "TeamRequestError";
    this.status = options.status;
    this.code = options.code;
    this.ambiguous = options.ambiguous;
  }
}

export function isAmbiguousTeamError(error: unknown): boolean {
  return error instanceof TeamRequestError && error.ambiguous;
}

function stringField(body: object, key: string): string | null {
  const value: unknown = Reflect.get(body, key);

  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

async function teamRequestError(
  response: Response,
  fallback: string,
): Promise<TeamRequestError> {
  let code: string | null = null;
  let detail: string | null = null;

  try {
    const body: unknown = await response.json();

    if (body !== null && typeof body === "object") {
      code = stringField(body, "code");
      detail = stringField(body, "error") ?? stringField(body, "message");
    }
  } catch {}

  const known =
    (detail === null ? undefined : TEAM_ERROR_COPY[detail]) ??
    (code === null ? undefined : TEAM_ERROR_COPY[code]);

  const message =
    known ??
    (detail !== null && !MACHINE_CODE_PATTERN.test(detail)
      ? detail
      : `${fallback}. Try again.`);

  return new TeamRequestError(message, {
    status: response.status,
    code,
    ambiguous:
      TEAM_AMBIGUOUS_STATUSES.has(response.status) &&
      !(detail !== null && TEAM_DEFINITE_FAILURES.has(detail)),
  });
}

async function fetchTeamMe(): Promise<TeamMeResponse> {
  try {
    const response = await fetchWithAppSurface("/api/v1/team/me");

    if (response.status === 404) {
      return DEFAULT_SOLO_TEAM_ME;
    }

    if (!response.ok) {
      throw await teamRequestError(response, "Couldn't load your team profile");
    }

    return (await response.json()) as TeamMeResponse;
  } catch (error) {
    if (error instanceof TypeError) {
      return DEFAULT_SOLO_TEAM_ME;
    }

    throw error;
  }
}

async function requestTeamJson<T>(
  path: string,
  init: RequestInit | undefined,
  fallbackError: string,
): Promise<T> {
  const headers = new Headers(init?.headers);

  if (init?.body !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }

  let response: Response;

  try {
    response = await fetchWithAppSurface(path, {
      ...init,
      headers,
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw new TeamRequestError(
        `${fallbackError}. Check your connection and try again.`,
        { status: null, code: null, ambiguous: true },
      );
    }

    throw error;
  }

  if (!response.ok) {
    throw await teamRequestError(response, fallbackError);
  }

  return (await response.json()) as T;
}

function fetchTeamRoster(): Promise<TeamMembersResponse> {
  return requestTeamJson<TeamMembersResponse>(
    "/api/v1/team/members",
    undefined,
    "Couldn't load team members",
  );
}

function useOptionalQueryClient(): {
  client: QueryClient;
  hasProvider: boolean;
} {
  const contextClient = useContext(QueryClientContext);

  return {
    client: contextClient ?? appQueryClient,
    hasProvider: contextClient !== undefined,
  };
}

export function useTeamMe(options?: { enabled?: boolean }) {
  const { client, hasProvider } = useOptionalQueryClient();
  const enabled = hasProvider && (options?.enabled ?? true);
  useSystemRealtimeSubscription({ enabled });
  useHostListRealtimeSubscription({ enabled });

  return useQuery<TeamMeResponse>(
    {
      queryKey: teamMeQueryKey(),
      queryFn: fetchTeamMe,
      enabled,
      staleTime: 5 * 60_000,
    },
    client,
  );
}

export function useIsChatOnlyMember(): boolean {
  const { data } = useTeamMe();

  return data !== undefined && data.role !== "owner" && !data.hasExecutionHost;
}

export function useTeamMembers(options?: { enabled?: boolean }) {
  const { client, hasProvider } = useOptionalQueryClient();
  const enabled = hasProvider && (options?.enabled ?? true);
  useSystemRealtimeSubscription({ enabled });

  return useQuery<TeamMembersResponse>(
    {
      queryKey: teamMembersQueryKey(),
      queryFn: fetchTeamRoster,
      enabled,
      staleTime: 60_000,
    },
    client,
  );
}

export function useUpdateTeamMe() {
  const { client } = useOptionalQueryClient();

  return useMutation<
    TeamMeResponse,
    Error,
    UpdateTeamMeRequest,
    UpdateTeamMeCacheTransaction
  >(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        requestTeamJson<TeamMeResponse>(
          "/api/v1/team/me",
          { method: "PUT", body: JSON.stringify(input) },
          "Couldn't update your profile",
        ),
      onMutate: (input) =>
        beginUpdateTeamMeTransaction({ queryClient: client, input }),
      onError: (_error, _input, transaction) => {
        rollbackUpdateTeamMeTransaction({ queryClient: client, transaction });
      },
      onSuccess: (next) => {
        applyUpdateTeamMeResult({ queryClient: client, next });
      },
    },
    client,
  );
}

export function useUpdateWorkspaceName() {
  const { client } = useOptionalQueryClient();

  return useMutation<
    TeamWorkspaceResponse,
    Error,
    UpdateWorkspaceNameRequest,
    UpdateWorkspaceNameCacheTransaction
  >(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        requestTeamJson<TeamWorkspaceResponse>(
          "/api/v1/team/workspace",
          { method: "PUT", body: JSON.stringify(input) },
          "Couldn't update the workspace name",
        ),
      onMutate: (input) =>
        beginUpdateWorkspaceNameTransaction({
          queryClient: client,
          name: input.name,
        }),
      onError: (_error, _input, transaction) => {
        rollbackUpdateWorkspaceNameTransaction({
          queryClient: client,
          transaction,
        });
      },
      onSuccess: () => {
        invalidateTeamQueries(client);
      },
    },
    client,
  );
}

export function useTeamOperations(): TeamOperationsState {
  const { client } = useOptionalQueryClient();

  return (
    useQuery<TeamOperationsState>(
      {
        queryKey: teamOperationsQueryKey(),
        queryFn: () => EMPTY_TEAM_OPERATIONS,
        initialData: EMPTY_TEAM_OPERATIONS,
        enabled: false,
        staleTime: Number.POSITIVE_INFINITY,
        gcTime: Number.POSITIVE_INFINITY,
      },
      client,
    ).data ?? EMPTY_TEAM_OPERATIONS
  );
}

export interface CreateTeamInviteOutcome {
  invite: TeamInviteSummary;
  joinUrl: string | null;
}

export function useCreateTeamInvite() {
  const { client } = useOptionalQueryClient();

  return useMutation<CreateTeamInviteOutcome, Error, CreateTeamInviteRequest>(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        runReconciledTeamMutation<
          ReturnType<typeof beginCreateTeamInviteTransaction>,
          CreateTeamInviteOutcome
        >({
          begin: () =>
            beginCreateTeamInviteTransaction({ queryClient: client, input }),
          request: () =>
            requestTeamJson<CreateTeamInviteResponse>(
              "/api/v1/team/invites",
              { method: "POST", body: JSON.stringify(input) },
              "Couldn't create the invite",
            ),
          apply: (transaction, result) => {
            if (result.joinUrl === null) return;

            applyCreateTeamInviteResult({
              queryClient: client,
              transaction,
              result: { invite: result.invite, joinUrl: result.joinUrl },
            });
          },
          rollback: (transaction) =>
            rollbackCreateTeamInviteTransaction({
              queryClient: client,
              transaction,
            }),
          isAmbiguous: isAmbiguousTeamError,
          markChecking: (transaction) =>
            markCreateTeamInviteChecking({ queryClient: client, transaction }),
          fetchRoster: fetchTeamRoster,
          reconcile: (transaction, roster) => {
            const invite = reconcileCreateTeamInvite({
              queryClient: client,
              transaction,
              roster,
            });

            if (invite === null) {
              throw new Error("The invite wasn't created. Try again.");
            }

            return { invite, joinUrl: null };
          },
          unconfirmed: () =>
            new Error(
              "Couldn't confirm whether the invite was created. Check your connection, then look at the invite list before trying again.",
            ),
          onUnconfirmed: () => invalidateTeamQueries(client),
        }),
    },
    client,
  );
}

export function useRevokeTeamInvite() {
  const { client } = useOptionalQueryClient();

  return useMutation<
    { ok: true },
    Error,
    RevokeTeamInviteRequest,
    RevokeTeamInviteCacheTransaction
  >(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        requestTeamJson<{ ok: true }>(
          "/api/v1/team/invites/revoke",
          { method: "POST", body: JSON.stringify(input) },
          "Couldn't revoke the invite",
        ),
      onMutate: ({ inviteId }) =>
        beginRevokeTeamInviteTransaction({ queryClient: client, inviteId }),
      onError: (_error, _input, transaction) => {
        rollbackRevokeTeamInviteTransaction({
          queryClient: client,
          transaction,
        });
      },
      onSuccess: () => {
        invalidateTeamQueries(client);
      },
    },
    client,
  );
}

export interface UpdateTeamMemberRoleInput {
  userId: string;
  role: TeamMemberAssignableRole;
  expectedMembershipGeneration?: number;
}

export function useUpdateTeamMemberRole() {
  const { client } = useOptionalQueryClient();

  return useMutation<{ ok: true }, Error, UpdateTeamMemberRoleInput>(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        runReconciledTeamMutation<
          ReturnType<typeof beginUpdateTeamMemberRoleTransaction>,
          { ok: true }
        >({
          begin: () =>
            beginUpdateTeamMemberRoleTransaction({
              queryClient: client,
              userId: input.userId,
              role: input.role,
            }),
          request: () =>
            requestTeamJson<{ ok: true }>(
              "/api/v1/team/members/role",
              { method: "POST", body: JSON.stringify(input) },
              "Couldn't change the role",
            ),
          apply: (transaction) =>
            applyUpdateTeamMemberRoleResult({
              queryClient: client,
              transaction,
            }),
          rollback: (transaction) => {
            rollbackUpdateTeamMemberRoleTransaction({
              queryClient: client,
              transaction,
            });
            invalidateTeamQueries(client);
          },
          isAmbiguous: isAmbiguousTeamError,
          markChecking: (transaction) =>
            markUpdateTeamMemberRoleChecking({
              queryClient: client,
              transaction,
            }),
          fetchRoster: fetchTeamRoster,
          reconcile: (transaction, roster) => {
            if (
              reconcileUpdateTeamMemberRole({
                queryClient: client,
                transaction,
                roster,
              }) === "not-applied"
            ) {
              throw new Error("The role wasn't changed. Try again.");
            }

            return { ok: true };
          },
          unconfirmed: () =>
            new Error(
              "Couldn't confirm the role change. Check your connection, then look at the member list before trying again.",
            ),
          onUnconfirmed: () => invalidateTeamQueries(client),
        }),
    },
    client,
  );
}

function useTeamMemberRemoval(retry: boolean) {
  const { client } = useOptionalQueryClient();

  return useMutation<TeamMemberRemovalResponse, Error, RevokeTeamMemberRequest>(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        runReconciledTeamMutation<
          ReturnType<typeof beginRevokeTeamMemberTransaction>,
          TeamMemberRemovalResponse
        >({
          begin: () =>
            beginRevokeTeamMemberTransaction({
              queryClient: client,
              userId: input.userId,
              retry,
            }),
          request: () =>
            requestTeamJson<TeamMemberRemovalResponse>(
              "/api/v1/team/members/revoke",
              { method: "POST", body: JSON.stringify(input) },
              "Couldn't remove the member",
            ),
          apply: (transaction, result) =>
            applyRevokeTeamMemberResult({
              queryClient: client,
              transaction,
              result,
            }),
          rollback: (transaction) => {
            rollbackRevokeTeamMemberTransaction({
              queryClient: client,
              transaction,
            });
            invalidateTeamQueries(client);
          },
          isAmbiguous: isAmbiguousTeamError,
          markChecking: (transaction) =>
            markRevokeTeamMemberChecking({ queryClient: client, transaction }),
          fetchRoster: fetchTeamRoster,
          reconcile: (transaction, roster) => {
            const outcome = reconcileRevokeTeamMember({
              queryClient: client,
              transaction,
              roster,
            });

            if (outcome === "not-applied") {
              throw new Error("The member wasn't removed. Try again.");
            }

            const generation =
              roster.members.find((member) => member.userId === input.userId)
                ?.membershipGeneration ??
              transaction.previousMember?.membershipGeneration ??
              0;

            return {
              ok: true,
              removalState: outcome,
              membershipGeneration: generation,
            };
          },
          unconfirmed: () =>
            new Error(
              "Couldn't confirm the removal. Check your connection, then look at the member list before trying again.",
            ),
          onUnconfirmed: () => invalidateTeamQueries(client),
        }),
    },
    client,
  );
}

export function useRevokeTeamMember() {
  return useTeamMemberRemoval(false);
}

export function useRetryTeamMemberRemoval() {
  return useTeamMemberRemoval(true);
}

export function useCreateTeamMobileCode() {
  const { client } = useOptionalQueryClient();

  return useMutation<CreateTeamMobileCodeResponse, Error, void>(
    {
      meta: { showErrorToast: false },
      mutationFn: () =>
        requestTeamJson<CreateTeamMobileCodeResponse>(
          "/api/v1/team/mobile-code",
          { method: "POST" },
          "Couldn't create a mobile pairing code",
        ),
      onSuccess: () => {
        invalidateTeamMe(client);
      },
    },
    client,
  );
}
