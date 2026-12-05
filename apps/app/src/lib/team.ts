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
  TeamMeResponse,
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
  applyUpdateTeamMeResult,
  beginRevokeTeamInviteTransaction,
  beginRevokeTeamMemberTransaction,
  beginUpdateTeamMeTransaction,
  beginUpdateWorkspaceNameTransaction,
  invalidateTeamMe,
  invalidateTeamQueries,
  rollbackRevokeTeamInviteTransaction,
  rollbackRevokeTeamMemberTransaction,
  rollbackUpdateTeamMeTransaction,
  rollbackUpdateWorkspaceNameTransaction,
  teamMeQueryKey,
  teamMembersQueryKey,
  teamQueryPrefix,
  type RevokeTeamInviteCacheTransaction,
  type RevokeTeamMemberCacheTransaction,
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

async function parseErrorMessage(
  response: Response,
  fallback: string,
): Promise<string> {
  try {
    const body = (await response.json()) as {
      error?: unknown;
      message?: unknown;
    };

    if (typeof body.error === "string" && body.error.trim().length > 0) {
      return body.error;
    }

    if (typeof body.message === "string" && body.message.trim().length > 0) {
      return body.message;
    }
  } catch {}

  return `${fallback} (HTTP ${response.status})`;
}

async function fetchTeamMe(): Promise<TeamMeResponse> {
  try {
    const response = await fetchWithAppSurface("/api/v1/team/me");

    if (response.status === 404) {
      return DEFAULT_SOLO_TEAM_ME;
    }

    if (!response.ok) {
      throw new Error(
        await parseErrorMessage(response, "Failed to load team profile"),
      );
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

  const response = await fetchWithAppSurface(path, {
    ...init,
    headers,
  });

  if (!response.ok) {
    throw new Error(await parseErrorMessage(response, fallbackError));
  }

  return (await response.json()) as T;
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
      queryFn: () =>
        requestTeamJson<TeamMembersResponse>(
          "/api/v1/team/members",
          undefined,
          "Failed to load team members",
        ),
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
          "Failed to update profile",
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
          "Failed to update workspace name",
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

export function useCreateTeamInvite() {
  const { client } = useOptionalQueryClient();

  return useMutation<CreateTeamInviteResponse, Error, CreateTeamInviteRequest>(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        requestTeamJson<CreateTeamInviteResponse>(
          "/api/v1/team/invites",
          { method: "POST", body: JSON.stringify(input) },
          "Failed to create invite",
        ),
      onSuccess: () => {
        invalidateTeamQueries(client);
      },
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
          "Failed to revoke invite",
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

export function useUpdateTeamMemberRole() {
  const { client } = useOptionalQueryClient();

  return useMutation(
    {
      mutationFn: (input: { userId: string; role: "admin" | "member" }) =>
        requestTeamJson<{ ok: true }>(
          "/api/v1/team/members/role",
          { method: "POST", body: JSON.stringify(input) },
          "Could not change member role",
        ),
      onSuccess: () => invalidateTeamQueries(client),
    },
    client,
  );
}

export function useRevokeTeamMember() {
  const { client } = useOptionalQueryClient();

  return useMutation<
    { ok: true },
    Error,
    RevokeTeamMemberRequest,
    RevokeTeamMemberCacheTransaction
  >(
    {
      meta: { showErrorToast: false },
      mutationFn: (input) =>
        requestTeamJson<{ ok: true }>(
          "/api/v1/team/members/revoke",
          { method: "POST", body: JSON.stringify(input) },
          "Failed to remove member",
        ),
      onMutate: ({ userId }) =>
        beginRevokeTeamMemberTransaction({ queryClient: client, userId }),
      onError: (_error, _input, transaction) => {
        rollbackRevokeTeamMemberTransaction({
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

export function useCreateTeamMobileCode() {
  const { client } = useOptionalQueryClient();

  return useMutation<CreateTeamMobileCodeResponse, Error, void>(
    {
      meta: { showErrorToast: false },
      mutationFn: () =>
        requestTeamJson<CreateTeamMobileCodeResponse>(
          "/api/v1/team/mobile-code",
          { method: "POST" },
          "Failed to generate mobile pairing code",
        ),
      onSuccess: () => {
        invalidateTeamMe(client);
      },
    },
    client,
  );
}
