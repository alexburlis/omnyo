import { useQuery, useQueryClient } from "@tanstack/react-query";
import { sdk } from "@/lib/sdk";
import { OmnyoHttpError } from "@omnyo/sdk/browser";
import {
  CLAUDE_PROFILES_QUERY_KEY,
  claudeProfilesHostQueryKeyPrefix,
  claudeProfilesQueryKey,
} from "@/hooks/queries/query-keys";

type ProfilesClient = typeof sdk.providers.claudeProfiles;

export type ProfileList = Awaited<ReturnType<ProfilesClient["list"]>>;

export type ClaudeProfileSelection = Parameters<
  ProfilesClient["defaultsSet"]
>[0]["selection"];

const CLAUDE_PROFILES_STALE_TIME_MS = 5 * 60_000;

const CLAUDE_PROFILES_GC_TIME_MS = 30 * 60_000;

export function useClaudeAccounts({
  hostId,
  projectId,
  enabled,
}: {
  hostId: string | null;
  projectId?: string;
  enabled: boolean;
}) {
  const queryClient = useQueryClient();

  const normalizedProjectId = projectId?.trim() || undefined;

  const active =
    enabled && Boolean(hostId) && sdk.providers?.claudeProfiles !== undefined;

  const key = `${hostId ?? ""}:${normalizedProjectId ?? ""}`;

  const query = useQuery<ProfileList | null>({
    queryKey: claudeProfilesQueryKey(hostId, normalizedProjectId ?? ""),
    queryFn: async () => {
      if (hostId === null) return null;

      try {
        return await sdk.providers.claudeProfiles.list(
          normalizedProjectId === undefined
            ? { hostId }
            : { hostId, projectId: normalizedProjectId },
        );
      } catch (error) {
        if (error instanceof OmnyoHttpError && error.status === 404) {
          return null;
        }

        throw error;
      }
    },
    enabled: active,
    staleTime: CLAUDE_PROFILES_STALE_TIME_MS,
    gcTime: CLAUDE_PROFILES_GC_TIME_MS,
    refetchOnWindowFocus: false,
    retry: false,
    placeholderData: (previousData, previousQuery) => {
      if (!active || hostId === null) return undefined;

      if (
        previousQuery?.queryKey[0] === CLAUDE_PROFILES_QUERY_KEY &&
        previousQuery.queryKey[1] === hostId
      ) {
        return previousData;
      }

      for (const [, cached] of queryClient.getQueriesData<ProfileList | null>({
        queryKey: claudeProfilesHostQueryKeyPrefix(hostId),
      })) {
        if (cached !== undefined) {
          return cached;
        }
      }

      return undefined;
    },
  });

  return {
    data: active ? (query.data ?? null) : null,
    error: active && query.isError && query.data === undefined,
    key,
    ready: !active || query.data !== undefined || query.isError,
  };
}
