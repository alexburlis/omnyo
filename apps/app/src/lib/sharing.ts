import { useContext, useEffect } from "react";
import {
  QueryClientContext,
  useMutation,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import {
  sharingRevokedSignalSchema,
  threadCommentsChangedSignalSchema,
  type ContinueThreadInOwnChatRequest,
  type ResourceAuditResponse,
  type ResourceGrantSummary,
  type ResourceGrantsResponse,
  type ResourceVisibilityResponse,
  type TeamMemberSummary,
  type ThreadComment,
  type ThreadCommentsResponse,
  type ThreadResponse,
} from "@omnyo/server-contract";
import { apiClient } from "@/lib/api-server";
import { formatErrorWithCode } from "@omnyo/domain";
import {
  asHttpError,
  getHttpErrorCode,
  getHttpErrorMessage,
} from "@/lib/http-error";
import { createRandomUuid } from "@/lib/random-uuid";
import { appQueryClient } from "@/lib/app-query-client";
import { useTeamMe } from "@/lib/team";
import { wsManager } from "@/lib/ws";
import {
  sidebarNavigationQueryKey,
  threadQueryKey,
  threadsQueryKey,
} from "@/hooks/queries/query-keys";
import {
  applyCreateCommentResult,
  applyCreateGrantResult,
  applyDeleteCommentResult,
  applyRevokeGrantResult,
  applyUpdateCommentResult,
  applyUpdateGrantResult,
  applyUpdateVisibilityResult,
  beginCreateCommentTransaction,
  beginCreateGrantTransaction,
  beginDeleteCommentTransaction,
  beginRevokeGrantTransaction,
  beginUpdateCommentTransaction,
  beginUpdateGrantTransaction,
  beginUpdateVisibilityTransaction,
  clearCommentChecking,
  clearGrantChecking,
  clearVisibilityChecking,
  EMPTY_SHARING_OPERATIONS,
  handleSharingTeamChanged,
  handleThreadSharingPluginSignal,
  invalidateResourceSharingQueries,
  markCommentChecking,
  markGrantChecking,
  markVisibilityChecking,
  rollbackCommentTransaction,
  rollbackGrantTransaction,
  rollbackUpdateVisibilityTransaction,
  runReconciledSharingMutation,
  sharingAuditQueryKey,
  sharingCommentsQueryKey,
  sharingGrantsQueryKey,
  sharingOperationsQueryKey,
  sharingVisibilityQueryKey,
  type ResourcePermission,
  type ResourceVisibilityMode,
  type SharedResourceKind,
  type SharingOperationsState,
} from "@/hooks/cache-owners/sharing-cache-owner";

const SHARING_ERROR_MESSAGES: Record<string, string> = {
  membership_changed:
    "Your team roster changed while saving. Check the list and try again.",
  grant_changed:
    "Sharing settings changed elsewhere. Check the list and try again.",
  comment_changed: "This comment changed elsewhere. Refresh and try again.",
  comment_conflict:
    "That comment already exists or collided. Refresh and try again.",
  forbidden: "You don't have permission to do that.",
  not_found: "That shared item is no longer available.",
  invalid_anchor: "The referenced message is no longer available.",
  continuation_context_too_large:
    "This conversation is too large to continue in a new chat.",
  invalid_request: "Request could not be completed.",
};

const SHARING_AMBIGUOUS_STATUSES: ReadonlySet<number> = new Set([
  408, 502, 503, 504,
]);

export class SharingRequestError extends Error {
  status: number;
  code: string | null;
  ambiguous: boolean;

  constructor(
    message: string,
    options: { status: number; code?: string | null; ambiguous?: boolean },
  ) {
    super(message);
    this.name = "SharingRequestError";
    this.status = options.status;
    this.code = options.code ?? null;
    this.ambiguous = options.ambiguous ?? false;
  }
}

export function isAmbiguousSharingError(error: unknown): boolean {
  if (error instanceof SharingRequestError) {
    return error.ambiguous;
  }

  if (error instanceof TypeError) {
    return true;
  }

  if (error instanceof DOMException && error.name === "AbortError") {
    return true;
  }

  const httpError = asHttpError(error);

  if (httpError) {
    return SHARING_AMBIGUOUS_STATUSES.has(httpError.status);
  }

  return false;
}

export function getSharingErrorMessage(
  error: unknown,
  fallback = "Sharing request failed [sharing_error]. Try again.",
): string {
  if (error instanceof SharingRequestError) {
    if (error.ambiguous) {
      return "We could not confirm whether this change saved. Refreshed current status [sharing_status_ambiguous].";
    }

    if (error.code && SHARING_ERROR_MESSAGES[error.code]) {
      return formatErrorWithCode(
        SHARING_ERROR_MESSAGES[error.code]!,
        error.code,
      );
    }

    return formatErrorWithCode(error.message || fallback, error.code);
  }

  const httpError = asHttpError(error);

  if (httpError !== null) {
    if (isAmbiguousSharingError(httpError)) {
      return formatErrorWithCode(
        "Connection interrupted while checking status.",
        getHttpErrorCode(httpError),
      );
    }

    const msg = getHttpErrorMessage(httpError) ?? fallback;

    return formatErrorWithCode(msg, getHttpErrorCode(httpError));
  }

  if (error instanceof Error && error.message.trim().length > 0) {
    if (isAmbiguousSharingError(error)) {
      return "Connection interrupted while checking status [sharing_interrupted].";
    }

    return formatErrorWithCode(error.message, getHttpErrorCode(error));
  }

  return fallback;
}

function shouldRetrySharingQuery(
  failureCount: number,
  error: unknown,
): boolean {
  if (error instanceof SharingRequestError && !error.ambiguous) {
    return false;
  }

  const httpError = asHttpError(error);

  if (httpError && httpError.status >= 400 && httpError.status < 500) {
    return false;
  }

  return failureCount < 1;
}

async function readSharingError(
  response: Response,
): Promise<SharingRequestError> {
  const payload = (await response.json().catch(() => null)) as {
    error?: string;
    code?: string;
    message?: string;
  } | null;

  const code =
    typeof payload?.error === "string"
      ? payload.error
      : typeof payload?.code === "string"
        ? payload.code
        : null;

  const serverMessage =
    typeof payload?.message === "string" && payload.message.trim().length > 0
      ? payload.message
      : null;

  const message =
    (code && SHARING_ERROR_MESSAGES[code]) ||
    serverMessage ||
    `Request failed (${response.status})`;

  return new SharingRequestError(message, {
    status: response.status,
    code,
    ambiguous: SHARING_AMBIGUOUS_STATUSES.has(response.status),
  });
}

async function parseSharingJson<T>(response: Response): Promise<T> {
  if (!response.ok) {
    throw await readSharingError(response);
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

export async function fetchResourceVisibility(
  resourceKind: SharedResourceKind,
  resourceId: string,
): Promise<ResourceVisibilityResponse> {
  const response = await apiClient.grants[":kind"][":id"].visibility.$get({
    param: { kind: resourceKind, id: resourceId },
  });

  return parseSharingJson<ResourceVisibilityResponse>(response);
}

export async function fetchResourceGrants(
  resourceKind: SharedResourceKind,
  resourceId: string,
): Promise<ResourceGrantsResponse> {
  const response = await apiClient.grants[":kind"][":id"].$get({
    param: { kind: resourceKind, id: resourceId },
  });

  return parseSharingJson<ResourceGrantsResponse>(response);
}

export async function fetchResourceAudit(
  resourceKind: SharedResourceKind,
  resourceId: string,
  options?: { limit?: number; beforeCreatedAt?: number },
): Promise<ResourceAuditResponse> {
  const response = await apiClient.grants[":kind"][":id"].audit.$get({
    param: { kind: resourceKind, id: resourceId },
    query: {
      ...(options?.limit !== undefined ? { limit: options.limit } : {}),
      ...(options?.beforeCreatedAt !== undefined
        ? { beforeCreatedAt: options.beforeCreatedAt }
        : {}),
    },
  });

  return parseSharingJson<ResourceAuditResponse>(response);
}

export async function fetchThreadComments(
  threadId: string,
): Promise<ThreadCommentsResponse> {
  const response = await apiClient.threads[":id"].comments.$get({
    param: { id: threadId },
  });

  return parseSharingJson<ThreadCommentsResponse>(response);
}

export function useResourceVisibility(
  resourceKind: SharedResourceKind,
  resourceId: string,
  options?: { enabled?: boolean },
) {
  const { client, hasProvider } = useOptionalQueryClient();
  const teamMe = useTeamMe({ enabled: hasProvider }).data;

  const enabled =
    hasProvider &&
    resourceId.length > 0 &&
    (options?.enabled ?? Boolean(teamMe?.hasTeam));

  return useQuery<ResourceVisibilityResponse>(
    {
      queryKey: sharingVisibilityQueryKey(resourceKind, resourceId),
      queryFn: () => fetchResourceVisibility(resourceKind, resourceId),
      enabled,
      retry: shouldRetrySharingQuery,
      staleTime: 30_000,
    },
    client,
  );
}

export function useResourceGrants(
  resourceKind: SharedResourceKind,
  resourceId: string,
  options?: { enabled?: boolean },
) {
  const { client, hasProvider } = useOptionalQueryClient();
  const teamMe = useTeamMe({ enabled: hasProvider }).data;

  const enabled =
    hasProvider &&
    resourceId.length > 0 &&
    (options?.enabled ?? Boolean(teamMe?.hasTeam));

  return useQuery<ResourceGrantsResponse>(
    {
      queryKey: sharingGrantsQueryKey(resourceKind, resourceId),
      queryFn: () => fetchResourceGrants(resourceKind, resourceId),
      enabled,
      retry: shouldRetrySharingQuery,
      staleTime: 30_000,
    },
    client,
  );
}

export function useResourceAudit(
  resourceKind: SharedResourceKind,
  resourceId: string,
  options?: { enabled?: boolean; limit?: number },
) {
  const { client, hasProvider } = useOptionalQueryClient();

  const enabled =
    hasProvider && resourceId.length > 0 && (options?.enabled ?? false);

  return useQuery<ResourceAuditResponse>(
    {
      queryKey: sharingAuditQueryKey(resourceKind, resourceId),
      queryFn: () =>
        fetchResourceAudit(resourceKind, resourceId, {
          limit: options?.limit ?? 30,
        }),
      enabled,
      retry: shouldRetrySharingQuery,
      staleTime: 15_000,
    },
    client,
  );
}

export function useThreadComments(
  threadId: string,
  options?: { enabled?: boolean },
) {
  const { client, hasProvider } = useOptionalQueryClient();
  const teamMe = useTeamMe({ enabled: hasProvider }).data;

  const enabled =
    hasProvider &&
    threadId.length > 0 &&
    (options?.enabled ?? Boolean(teamMe?.hasTeam));

  return useQuery<ThreadCommentsResponse>(
    {
      queryKey: sharingCommentsQueryKey(threadId),
      queryFn: () => fetchThreadComments(threadId),
      enabled,
      retry: shouldRetrySharingQuery,
      staleTime: 15_000,
    },
    client,
  );
}

export function useSharingOperations(
  resourceKind: SharedResourceKind,
  resourceId: string,
): SharingOperationsState {
  const { client } = useOptionalQueryClient();

  return (
    useQuery<SharingOperationsState>(
      {
        queryKey: sharingOperationsQueryKey(resourceKind, resourceId),
        queryFn: () => EMPTY_SHARING_OPERATIONS,
        initialData: EMPTY_SHARING_OPERATIONS,
        enabled: false,
        staleTime: Number.POSITIVE_INFINITY,
        gcTime: Number.POSITIVE_INFINITY,
      },
      client,
    ).data ?? EMPTY_SHARING_OPERATIONS
  );
}

export function useSharingRealtimeSignals(args: {
  resourceKind: SharedResourceKind;
  resourceId: string;
  enabled?: boolean;
}): void {
  const { resourceKind, resourceId, enabled = true } = args;
  const { client, hasProvider } = useOptionalQueryClient();

  useEffect(() => {
    if (!hasProvider || !enabled || resourceId.length === 0) {
      return;
    }

    const unsubscribeSignal = wsManager.onPluginSignal((signal) => {
      const revoked = sharingRevokedSignalSchema.safeParse(signal);

      if (
        revoked.success &&
        revoked.data.payload.resourceKind === resourceKind &&
        revoked.data.payload.resourceId === resourceId
      ) {
        handleThreadSharingPluginSignal(client, signal);

        return;
      }

      const commentsChanged =
        threadCommentsChangedSignalSchema.safeParse(signal);

      if (
        commentsChanged.success &&
        resourceKind === "thread" &&
        commentsChanged.data.payload.threadId === resourceId
      ) {
        handleThreadSharingPluginSignal(client, signal);
      }
    });

    const handleTeamChanged = () => {
      handleSharingTeamChanged(client);
    };

    window.addEventListener("omnyo:team-changed", handleTeamChanged);

    return () => {
      unsubscribeSignal();
      window.removeEventListener("omnyo:team-changed", handleTeamChanged);
    };
  }, [client, enabled, hasProvider, resourceId, resourceKind]);
}

async function reconcileResourceVisibilityAndGrants(
  queryClient: QueryClient,
  resourceKind: SharedResourceKind,
  resourceId: string,
): Promise<void> {
  const [visibility, grants] = await Promise.all([
    fetchResourceVisibility(resourceKind, resourceId),
    fetchResourceGrants(resourceKind, resourceId),
  ]);

  queryClient.setQueryData(
    sharingVisibilityQueryKey(resourceKind, resourceId),
    visibility,
  );
  queryClient.setQueryData(
    sharingGrantsQueryKey(resourceKind, resourceId),
    grants,
  );
  void invalidateResourceSharingQueries(queryClient, resourceKind, resourceId);
}

export interface UpdateVisibilityInput {
  mode: ResourceVisibilityMode;
  workspacePermission?: ResourcePermission;
  actorUserId?: string;
}

export function useUpdateResourceVisibility(args: {
  resourceKind: SharedResourceKind;
  resourceId: string;
}) {
  const { resourceKind, resourceId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<
    ResourceVisibilityResponse | null,
    unknown,
    UpdateVisibilityInput
  >(
    {
      mutationFn: async (input) => {
        const currentGrantsSnapshot =
          client.getQueryData<ResourceGrantsResponse>(
            sharingGrantsQueryKey(resourceKind, resourceId),
          )?.grants ?? [];

        const outcome = await runReconciledSharingMutation({
          begin: () =>
            beginUpdateVisibilityTransaction({
              queryClient: client,
              resourceKind,
              resourceId,
              mode: input.mode,
              workspacePermission: input.workspacePermission,
              actorUserId: input.actorUserId ?? "",
            }),
          execute: async () => {
            if (input.mode === "private") {
              const response = await apiClient.grants[":kind"][
                ":id"
              ].visibility.$put({
                param: { kind: resourceKind, id: resourceId },
                json: { visibility: "private" },
              });

              return parseSharingJson<ResourceVisibilityResponse>(response);
            }

            if (input.mode === "workspace") {
              const response = await apiClient.grants[":kind"][
                ":id"
              ].visibility.$put({
                param: { kind: resourceKind, id: resourceId },
                json: {
                  visibility: "workspace",
                  permission: input.workspacePermission ?? "view",
                },
              });

              return parseSharingJson<ResourceVisibilityResponse>(response);
            }

            const workspaceGrants = currentGrantsSnapshot.filter(
              (grant) =>
                grant.subjectType === "workspace" && grant.revokedAt === null,
            );

            for (const workspaceGrant of workspaceGrants) {
              const deleteResponse = await apiClient.grants[":kind"][":id"][
                ":grantId"
              ].$delete({
                param: {
                  kind: resourceKind,
                  id: resourceId,
                  grantId: workspaceGrant.id,
                },
                query: {
                  expectedMembershipGeneration:
                    workspaceGrant.membershipGeneration,
                },
              });

              await parseSharingJson<{ ok: true }>(deleteResponse);
            }

            return fetchResourceVisibility(resourceKind, resourceId);
          },
          apply: (result, tx) =>
            applyUpdateVisibilityResult(client, tx, result),
          rollback: (tx) => rollbackUpdateVisibilityTransaction(client, tx),
          markChecking: (tx) => markVisibilityChecking(client, tx),
          clearChecking: (tx) => clearVisibilityChecking(client, tx),
          reconcile: () =>
            reconcileResourceVisibilityAndGrants(
              client,
              resourceKind,
              resourceId,
            ),
          isAmbiguousError: isAmbiguousSharingError,
        });

        return outcome.outcome === "applied" ? outcome.result : null;
      },
    },
    client,
  );
}

export interface CreateGrantInput {
  subjectType: "user" | "workspace";
  subjectId: string;
  permission: ResourcePermission;
  expectedMembershipGeneration: number;
  actorUserId?: string;
}

export function useCreateResourceGrant(args: {
  resourceKind: SharedResourceKind;
  resourceId: string;
}) {
  const { resourceKind, resourceId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<ResourceGrantSummary | null, unknown, CreateGrantInput>(
    {
      mutationFn: async (input) => {
        const outcome = await runReconciledSharingMutation({
          begin: () =>
            beginCreateGrantTransaction({
              queryClient: client,
              resourceKind,
              resourceId,
              subjectType: input.subjectType,
              subjectId: input.subjectId,
              permission: input.permission,
              membershipGeneration: input.expectedMembershipGeneration,
              actorUserId: input.actorUserId ?? "",
            }),
          execute: async () => {
            const json =
              input.subjectType === "workspace"
                ? {
                    subjectType: "workspace" as const,
                    subjectId: "default" as const,
                    permission: input.permission,
                  }
                : {
                    subjectType: "user" as const,
                    subjectId: input.subjectId,
                    expectedMembershipGeneration:
                      input.expectedMembershipGeneration,
                    permission: input.permission,
                  };

            const response = await apiClient.grants[":kind"][":id"].$post({
              param: { kind: resourceKind, id: resourceId },
              json,
            });

            const payload = await parseSharingJson<{
              grant: ResourceGrantSummary;
            }>(response);

            return payload.grant;
          },
          apply: (grant, tx) => applyCreateGrantResult(client, tx, grant),
          rollback: (tx) => rollbackGrantTransaction(client, tx),
          markChecking: (tx) => markGrantChecking(client, tx),
          clearChecking: (tx) => clearGrantChecking(client, tx),
          reconcile: () =>
            reconcileResourceVisibilityAndGrants(
              client,
              resourceKind,
              resourceId,
            ),
          isAmbiguousError: isAmbiguousSharingError,
        });

        return outcome.outcome === "applied" ? outcome.result : null;
      },
    },
    client,
  );
}

export interface UpdateGrantInput {
  grantId: string;
  permission: ResourcePermission;
  expectedMembershipGeneration: number;
}

export function useUpdateResourceGrant(args: {
  resourceKind: SharedResourceKind;
  resourceId: string;
}) {
  const { resourceKind, resourceId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<ResourceGrantSummary | null, unknown, UpdateGrantInput>(
    {
      mutationFn: async (input) => {
        const outcome = await runReconciledSharingMutation({
          begin: () =>
            beginUpdateGrantTransaction({
              queryClient: client,
              resourceKind,
              resourceId,
              grantId: input.grantId,
              permission: input.permission,
            }),
          execute: async () => {
            const response = await apiClient.grants[":kind"][":id"][
              ":grantId"
            ].$patch({
              param: {
                kind: resourceKind,
                id: resourceId,
                grantId: input.grantId,
              },
              json: {
                permission: input.permission,
                expectedMembershipGeneration:
                  input.expectedMembershipGeneration,
              },
            });

            const payload = await parseSharingJson<{
              grant: ResourceGrantSummary;
            }>(response);

            return payload.grant;
          },
          apply: (grant, tx) => applyUpdateGrantResult(client, tx, grant),
          rollback: (tx) => rollbackGrantTransaction(client, tx),
          markChecking: (tx) => markGrantChecking(client, tx),
          clearChecking: (tx) => clearGrantChecking(client, tx),
          reconcile: () =>
            reconcileResourceVisibilityAndGrants(
              client,
              resourceKind,
              resourceId,
            ),
          isAmbiguousError: isAmbiguousSharingError,
        });

        return outcome.outcome === "applied" ? outcome.result : null;
      },
    },
    client,
  );
}

export interface RevokeGrantInput {
  grantId: string;
  expectedMembershipGeneration: number;
}

export function useRevokeResourceGrant(args: {
  resourceKind: SharedResourceKind;
  resourceId: string;
}) {
  const { resourceKind, resourceId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<{ ok: true } | null, unknown, RevokeGrantInput>(
    {
      mutationFn: async (input) => {
        const outcome = await runReconciledSharingMutation({
          begin: () =>
            beginRevokeGrantTransaction({
              queryClient: client,
              resourceKind,
              resourceId,
              grantId: input.grantId,
            }),
          execute: async () => {
            const response = await apiClient.grants[":kind"][":id"][
              ":grantId"
            ].$delete({
              param: {
                kind: resourceKind,
                id: resourceId,
                grantId: input.grantId,
              },
              query: {
                expectedMembershipGeneration:
                  input.expectedMembershipGeneration,
              },
            });

            return parseSharingJson<{ ok: true }>(response);
          },
          apply: (_result, tx) => applyRevokeGrantResult(client, tx),
          rollback: (tx) => rollbackGrantTransaction(client, tx),
          markChecking: (tx) => markGrantChecking(client, tx),
          clearChecking: (tx) => clearGrantChecking(client, tx),
          reconcile: () =>
            reconcileResourceVisibilityAndGrants(
              client,
              resourceKind,
              resourceId,
            ),
          isAmbiguousError: isAmbiguousSharingError,
        });

        return outcome.outcome === "applied" ? outcome.result : null;
      },
    },
    client,
  );
}

async function reconcileThreadComments(
  queryClient: QueryClient,
  threadId: string,
): Promise<void> {
  const latest = await fetchThreadComments(threadId);
  queryClient.setQueryData(sharingCommentsQueryKey(threadId), latest);
}

export interface CreateThreadCommentInput {
  id?: string;
  body: string;
  kind?: ThreadComment["kind"];
  anchorMessageId?: string | null;
  authorUserId?: string;
}

export function useCreateThreadComment(args: { threadId: string }) {
  const { threadId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<ThreadComment | null, unknown, CreateThreadCommentInput>(
    {
      mutationFn: async (input) => {
        const commentId = input.id ?? createRandomUuid();
        const kind = input.kind ?? "comment";
        const body = input.body.trim();

        const outcome = await runReconciledSharingMutation({
          begin: () =>
            beginCreateCommentTransaction({
              queryClient: client,
              threadId,
              commentId,
              kind,
              authorUserId: input.authorUserId ?? "",
              body,
              anchorMessageId: input.anchorMessageId ?? null,
            }),
          execute: async () => {
            const json = {
              id: commentId,
              body,
              ...(input.anchorMessageId !== undefined
                ? { anchorMessageId: input.anchorMessageId }
                : {}),
            };

            const response =
              kind === "reply"
                ? await apiClient.threads[":id"].replies.$post({
                    param: { id: threadId },
                    json,
                  })
                : await apiClient.threads[":id"].comments.$post({
                    param: { id: threadId },
                    json,
                  });

            const payload = await parseSharingJson<{ comment: ThreadComment }>(
              response,
            );

            return payload.comment;
          },
          apply: (comment, tx) => applyCreateCommentResult(client, tx, comment),
          rollback: (tx) => rollbackCommentTransaction(client, tx),
          markChecking: (tx) => markCommentChecking(client, tx),
          clearChecking: (tx) => clearCommentChecking(client, tx),
          reconcile: () => reconcileThreadComments(client, threadId),
          isAmbiguousError: isAmbiguousSharingError,
        });

        return outcome.outcome === "applied" ? outcome.result : null;
      },
    },
    client,
  );
}

export interface UpdateThreadCommentInput {
  commentId: string;
  body: string;
}

export function useUpdateThreadComment(args: { threadId: string }) {
  const { threadId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<ThreadComment | null, unknown, UpdateThreadCommentInput>(
    {
      mutationFn: async (input) => {
        const body = input.body.trim();

        const outcome = await runReconciledSharingMutation({
          begin: () =>
            beginUpdateCommentTransaction({
              queryClient: client,
              threadId,
              commentId: input.commentId,
              body,
            }),
          execute: async () => {
            const response = await apiClient.threads[":id"].comments[
              ":commentId"
            ].$patch({
              param: { id: threadId, commentId: input.commentId },
              json: { body },
            });

            const payload = await parseSharingJson<{ comment: ThreadComment }>(
              response,
            );

            return payload.comment;
          },
          apply: (comment, tx) => applyUpdateCommentResult(client, tx, comment),
          rollback: (tx) => rollbackCommentTransaction(client, tx),
          markChecking: (tx) => markCommentChecking(client, tx),
          clearChecking: (tx) => clearCommentChecking(client, tx),
          reconcile: () => reconcileThreadComments(client, threadId),
          isAmbiguousError: isAmbiguousSharingError,
        });

        return outcome.outcome === "applied" ? outcome.result : null;
      },
    },
    client,
  );
}

export interface DeleteThreadCommentInput {
  commentId: string;
}

export function useDeleteThreadComment(args: { threadId: string }) {
  const { threadId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<{ ok: true } | null, unknown, DeleteThreadCommentInput>(
    {
      mutationFn: async (input) => {
        const outcome = await runReconciledSharingMutation({
          begin: () =>
            beginDeleteCommentTransaction({
              queryClient: client,
              threadId,
              commentId: input.commentId,
            }),
          execute: async () => {
            const response = await apiClient.threads[":id"].comments[
              ":commentId"
            ].$delete({
              param: { id: threadId, commentId: input.commentId },
            });

            return parseSharingJson<{ ok: true }>(response);
          },
          apply: (_result, tx) => applyDeleteCommentResult(client, tx),
          rollback: (tx) => rollbackCommentTransaction(client, tx),
          markChecking: (tx) => markCommentChecking(client, tx),
          clearChecking: (tx) => clearCommentChecking(client, tx),
          reconcile: () => reconcileThreadComments(client, threadId),
          isAmbiguousError: isAmbiguousSharingError,
        });

        return outcome.outcome === "applied" ? outcome.result : null;
      },
    },
    client,
  );
}

export function useContinueInOwnChat(args: { threadId: string }) {
  const { threadId } = args;
  const { client } = useOptionalQueryClient();

  return useMutation<ThreadResponse, unknown, ContinueThreadInOwnChatRequest>(
    {
      mutationFn: async (request) => {
        const response = await apiClient.threads[":id"][
          "continue-in-my-own-chat"
        ].$post({
          param: { id: threadId },
          json: request,
        });

        return parseSharingJson<ThreadResponse>(response);
      },
      onSuccess: (response) => {
        client.setQueryData(threadQueryKey(response.id), response);
        void client.invalidateQueries({ queryKey: threadsQueryKey() });
        void client.invalidateQueries({
          queryKey: sidebarNavigationQueryKey(),
        });
      },
    },
    client,
  );
}

export function resolveTeamMemberDisplay(
  member: TeamMemberSummary | undefined,
  fallbackUserId: string,
): {
  name: string;
  secondaryLabel: string | null;
  initials: string;
  avatarUrl: string | null;
} {
  const name =
    member?.displayName?.trim() ||
    (member?.handle ? `@${member.handle}` : fallbackUserId);

  const secondaryLabel =
    member?.displayName && member?.handle ? `@${member.handle}` : null;

  const source = name.replace(/^@/, "").trim();
  const parts = source.split(/\s+/).filter(Boolean);

  const initials =
    parts.length >= 2
      ? `${parts[0]![0]!}${parts[parts.length - 1]![0]!}`.toUpperCase()
      : source.slice(0, 2).toUpperCase() || "?";

  return {
    name,
    secondaryLabel,
    initials,
    avatarUrl: member?.avatarUrl ?? null,
  };
}
