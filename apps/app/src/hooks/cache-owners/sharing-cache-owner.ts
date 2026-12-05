import type { QueryClient } from "@tanstack/react-query";
import {
  resourcePermissionSchema,
  sharedResourceKindSchema,
  sharingRevokedSignalSchema,
  threadCommentsChangedSignalSchema,
  type ResourceAuditResponse,
  type ResourceGrantSummary,
  type ResourceGrantsResponse,
  type ResourceVisibilityResponse,
  type ThreadComment,
  type ThreadCommentsResponse,
} from "@omnyo/server-contract";
import { z } from "zod";
import {
  sidebarNavigationQueryKey,
  threadQueryKey,
  threadsQueryKey,
} from "@/hooks/queries/query-keys";

export type SharedResourceKind = z.infer<typeof sharedResourceKindSchema>;

export type ResourcePermission = z.infer<typeof resourcePermissionSchema>;

export type ThreadSharePermission = Exclude<ResourcePermission, "use">;

export type ResourceVisibilityMode = ResourceVisibilityResponse["visibility"];

export type SharingMutationPhase = "idle" | "saving" | "checking";

export type SharingGrantPendingAction =
  | "creating"
  | "updating"
  | "revoking"
  | "checking";

export type SharingCommentPendingAction =
  | "creating"
  | "updating"
  | "deleting"
  | "checking";

export interface SharingOperationsState {
  visibilityPhase: SharingMutationPhase;
  pendingGrantKeys: Record<string, SharingGrantPendingAction>;
  pendingCommentIds: Record<string, SharingCommentPendingAction>;
}

export const EMPTY_SHARING_OPERATIONS: SharingOperationsState = {
  visibilityPhase: "idle",
  pendingGrantKeys: {},
  pendingCommentIds: {},
};

export function allSharingQueryKeyPrefix() {
  return ["sharing"] as const;
}

export function sharingVisibilityQueryKey(
  resourceKind: SharedResourceKind,
  resourceId: string,
) {
  return ["sharing", "visibility", resourceKind, resourceId] as const;
}

export function sharingGrantsQueryKey(
  resourceKind: SharedResourceKind,
  resourceId: string,
) {
  return ["sharing", "grants", resourceKind, resourceId] as const;
}

export function sharingAuditQueryKey(
  resourceKind: SharedResourceKind,
  resourceId: string,
) {
  return ["sharing", "audit", resourceKind, resourceId] as const;
}

export function sharingCommentsQueryKey(threadId: string) {
  return ["sharing", "comments", threadId] as const;
}

export function sharingOperationsQueryKey(
  resourceKind: SharedResourceKind,
  resourceId: string,
) {
  return ["sharing", "operations", resourceKind, resourceId] as const;
}

export function getSharingGrantTargetKey(
  subjectType: "user" | "workspace",
  subjectId: string,
): string {
  return `${subjectType}:${subjectId}`;
}

export function getSharingGrantPendingAction(
  operations: SharingOperationsState,
  grant: Pick<ResourceGrantSummary, "id" | "subjectType" | "subjectId">,
): SharingGrantPendingAction | undefined {
  return (
    operations.pendingGrantKeys[grant.id] ??
    operations.pendingGrantKeys[
      getSharingGrantTargetKey(grant.subjectType, grant.subjectId)
    ]
  );
}

export function getSharingOperations(
  queryClient: QueryClient,
  resourceKind: SharedResourceKind,
  resourceId: string,
): SharingOperationsState {
  return (
    queryClient.getQueryData<SharingOperationsState>(
      sharingOperationsQueryKey(resourceKind, resourceId),
    ) ?? EMPTY_SHARING_OPERATIONS
  );
}

function updateSharingOperations(
  queryClient: QueryClient,
  resourceKind: SharedResourceKind,
  resourceId: string,
  update: (current: SharingOperationsState) => SharingOperationsState,
): void {
  queryClient.setQueryData<SharingOperationsState>(
    sharingOperationsQueryKey(resourceKind, resourceId),
    (current) => update(current ?? EMPTY_SHARING_OPERATIONS),
  );
}

function withoutKey<Value>(
  record: Record<string, Value>,
  key: string,
): Record<string, Value> {
  if (!(key in record)) {
    return record;
  }

  const next = { ...record };
  delete next[key];

  return next;
}

function restoreQuerySnapshot<Data>(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  snapshot: Data | undefined,
): void {
  if (snapshot === undefined) {
    queryClient.removeQueries({ queryKey, exact: true });

    return;
  }

  queryClient.setQueryData(queryKey, snapshot);
}

export function deriveVisibilityFromGrants(
  grants: readonly ResourceGrantSummary[],
): ResourceVisibilityMode {
  const activeGrants = grants.filter((grant) => grant.revokedAt === null);

  if (activeGrants.some((grant) => grant.subjectType === "workspace")) {
    return "workspace";
  }

  if (activeGrants.length > 0) {
    return "restricted";
  }

  return "private";
}

function setOptimisticVisibilityMode(
  queryClient: QueryClient,
  resourceKind: SharedResourceKind,
  resourceId: string,
  grants: readonly ResourceGrantSummary[],
): void {
  const derived = deriveVisibilityFromGrants(grants);

  queryClient.setQueryData<ResourceVisibilityResponse>(
    sharingVisibilityQueryKey(resourceKind, resourceId),
    (current) => ({
      visibility: derived,
      canManage: current?.canManage ?? true,
      effectivePermission: current?.effectivePermission ?? "owner",
    }),
  );
}

export interface UpdateVisibilityTransaction {
  resourceKind: SharedResourceKind;
  resourceId: string;
  previousVisibility: ResourceVisibilityResponse | undefined;
  previousGrants: ResourceGrantsResponse | undefined;
}

export async function beginUpdateVisibilityTransaction(args: {
  queryClient: QueryClient;
  resourceKind: SharedResourceKind;
  resourceId: string;
  mode: ResourceVisibilityMode;
  workspacePermission?: ResourcePermission;
  actorUserId: string;
}): Promise<UpdateVisibilityTransaction> {
  const {
    queryClient,
    resourceKind,
    resourceId,
    mode,
    workspacePermission,
    actorUserId,
  } = args;

  const visibilityKey = sharingVisibilityQueryKey(resourceKind, resourceId);
  const grantsKey = sharingGrantsQueryKey(resourceKind, resourceId);

  await Promise.all([
    queryClient.cancelQueries({ queryKey: visibilityKey, exact: true }),
    queryClient.cancelQueries({ queryKey: grantsKey, exact: true }),
  ]);

  const previousVisibility =
    queryClient.getQueryData<ResourceVisibilityResponse>(visibilityKey);

  const previousGrants =
    queryClient.getQueryData<ResourceGrantsResponse>(grantsKey);

  const existingGrants = previousGrants?.grants ?? [];
  let nextGrants: ResourceGrantSummary[];

  if (mode === "private") {
    nextGrants = [];
  } else if (mode === "workspace") {
    const userGrants = existingGrants.filter(
      (grant) => grant.subjectType !== "workspace" && grant.revokedAt === null,
    );

    const optimisticWorkspaceGrant: ResourceGrantSummary = {
      id: "__optimistic__:workspace:default",
      resourceKind,
      resourceId,
      subjectType: "workspace",
      subjectId: "default",
      permission: workspacePermission ?? "view",
      grantedByUserId: actorUserId,
      membershipGeneration: 0,
      createdAt: Date.now(),
      revokedAt: null,
    };

    nextGrants = [...userGrants, optimisticWorkspaceGrant];
  } else {
    nextGrants = existingGrants.filter(
      (grant) => grant.subjectType !== "workspace" && grant.revokedAt === null,
    );
  }

  queryClient.setQueryData<ResourceGrantsResponse>(grantsKey, {
    grants: nextGrants,
  });

  queryClient.setQueryData<ResourceVisibilityResponse>(
    visibilityKey,
    (current) => ({
      visibility:
        mode === "restricted" ? deriveVisibilityFromGrants(nextGrants) : mode,
      canManage: current?.canManage ?? true,
      effectivePermission: current?.effectivePermission ?? "owner",
    }),
  );

  updateSharingOperations(queryClient, resourceKind, resourceId, (current) => ({
    ...current,
    visibilityPhase: "saving",
  }));

  return {
    resourceKind,
    resourceId,
    previousVisibility,
    previousGrants,
  };
}

export function applyUpdateVisibilityResult(
  queryClient: QueryClient,
  transaction: UpdateVisibilityTransaction,
  visibility: ResourceVisibilityResponse,
): void {
  queryClient.setQueryData<ResourceVisibilityResponse>(
    sharingVisibilityQueryKey(transaction.resourceKind, transaction.resourceId),
    visibility,
  );
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (current) => ({
      ...current,
      visibilityPhase: "idle",
    }),
  );
  void queryClient.invalidateQueries({
    queryKey: sharingGrantsQueryKey(
      transaction.resourceKind,
      transaction.resourceId,
    ),
    exact: true,
  });
  void queryClient.invalidateQueries({
    queryKey: sharingAuditQueryKey(
      transaction.resourceKind,
      transaction.resourceId,
    ),
    exact: true,
  });
}

export function markVisibilityChecking(
  queryClient: QueryClient,
  transaction: UpdateVisibilityTransaction,
): void {
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (current) => ({
      ...current,
      visibilityPhase: "checking",
    }),
  );
}

export function clearVisibilityChecking(
  queryClient: QueryClient,
  transaction: UpdateVisibilityTransaction,
): void {
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (current) => ({
      ...current,
      visibilityPhase: "idle",
    }),
  );
}

export function rollbackUpdateVisibilityTransaction(
  queryClient: QueryClient,
  transaction: UpdateVisibilityTransaction,
): void {
  restoreQuerySnapshot(
    queryClient,
    sharingVisibilityQueryKey(transaction.resourceKind, transaction.resourceId),
    transaction.previousVisibility,
  );
  restoreQuerySnapshot(
    queryClient,
    sharingGrantsQueryKey(transaction.resourceKind, transaction.resourceId),
    transaction.previousGrants,
  );
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (current) => ({
      ...current,
      visibilityPhase: "idle",
    }),
  );
}

export interface GrantTransaction {
  resourceKind: SharedResourceKind;
  resourceId: string;
  operationKey: string;
  optimisticGrantId: string;
  previousGrants: ResourceGrantsResponse | undefined;
  previousVisibility: ResourceVisibilityResponse | undefined;
}

export async function beginCreateGrantTransaction(args: {
  queryClient: QueryClient;
  resourceKind: SharedResourceKind;
  resourceId: string;
  subjectType: "user" | "workspace";
  subjectId: string;
  permission: ResourcePermission;
  membershipGeneration: number;
  actorUserId: string;
}): Promise<GrantTransaction> {
  const {
    queryClient,
    resourceKind,
    resourceId,
    subjectType,
    subjectId,
    permission,
    membershipGeneration,
    actorUserId,
  } = args;

  const grantsKey = sharingGrantsQueryKey(resourceKind, resourceId);
  const visibilityKey = sharingVisibilityQueryKey(resourceKind, resourceId);

  await Promise.all([
    queryClient.cancelQueries({ queryKey: grantsKey, exact: true }),
    queryClient.cancelQueries({ queryKey: visibilityKey, exact: true }),
  ]);

  const previousGrants =
    queryClient.getQueryData<ResourceGrantsResponse>(grantsKey);

  const previousVisibility =
    queryClient.getQueryData<ResourceVisibilityResponse>(visibilityKey);

  const operationKey = getSharingGrantTargetKey(subjectType, subjectId);
  const optimisticGrantId = `__optimistic__:${operationKey}`;

  const optimisticGrant: ResourceGrantSummary = {
    id: optimisticGrantId,
    resourceKind,
    resourceId,
    subjectType,
    subjectId,
    permission,
    grantedByUserId: actorUserId,
    membershipGeneration,
    createdAt: Date.now(),
    revokedAt: null,
  };

  const existing = previousGrants?.grants ?? [];

  const filtered = existing.filter(
    (grant) =>
      !(
        grant.subjectType === subjectType &&
        grant.subjectId === subjectId &&
        grant.revokedAt === null
      ),
  );

  const nextGrants = [...filtered, optimisticGrant];

  queryClient.setQueryData<ResourceGrantsResponse>(grantsKey, {
    grants: nextGrants,
  });
  setOptimisticVisibilityMode(
    queryClient,
    resourceKind,
    resourceId,
    nextGrants,
  );
  updateSharingOperations(queryClient, resourceKind, resourceId, (current) => ({
    ...current,
    pendingGrantKeys: {
      ...current.pendingGrantKeys,
      [operationKey]: "creating",
    },
  }));

  return {
    resourceKind,
    resourceId,
    operationKey,
    optimisticGrantId,
    previousGrants,
    previousVisibility,
  };
}

export function applyCreateGrantResult(
  queryClient: QueryClient,
  transaction: GrantTransaction,
  grant: ResourceGrantSummary,
): void {
  const grantsKey = sharingGrantsQueryKey(
    transaction.resourceKind,
    transaction.resourceId,
  );

  const current =
    queryClient.getQueryData<ResourceGrantsResponse>(grantsKey)?.grants ?? [];

  const nextGrants = [
    ...current.filter(
      (item) =>
        item.id !== transaction.optimisticGrantId &&
        item.id !== grant.id &&
        !(
          item.subjectType === grant.subjectType &&
          item.subjectId === grant.subjectId &&
          item.revokedAt === null
        ),
    ),
    grant,
  ];

  queryClient.setQueryData<ResourceGrantsResponse>(grantsKey, {
    grants: nextGrants,
  });
  setOptimisticVisibilityMode(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    nextGrants,
  );
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (state) => ({
      ...state,
      pendingGrantKeys: withoutKey(
        state.pendingGrantKeys,
        transaction.operationKey,
      ),
    }),
  );
  void queryClient.invalidateQueries({
    queryKey: sharingAuditQueryKey(
      transaction.resourceKind,
      transaction.resourceId,
    ),
    exact: true,
  });
}

export async function beginUpdateGrantTransaction(args: {
  queryClient: QueryClient;
  resourceKind: SharedResourceKind;
  resourceId: string;
  grantId: string;
  permission: ResourcePermission;
}): Promise<GrantTransaction> {
  const { queryClient, resourceKind, resourceId, grantId, permission } = args;
  const grantsKey = sharingGrantsQueryKey(resourceKind, resourceId);
  const visibilityKey = sharingVisibilityQueryKey(resourceKind, resourceId);

  await Promise.all([
    queryClient.cancelQueries({ queryKey: grantsKey, exact: true }),
    queryClient.cancelQueries({ queryKey: visibilityKey, exact: true }),
  ]);

  const previousGrants =
    queryClient.getQueryData<ResourceGrantsResponse>(grantsKey);

  const previousVisibility =
    queryClient.getQueryData<ResourceVisibilityResponse>(visibilityKey);

  const nextGrants = (previousGrants?.grants ?? []).map((grant) =>
    grant.id === grantId ? { ...grant, permission } : grant,
  );

  queryClient.setQueryData<ResourceGrantsResponse>(grantsKey, {
    grants: nextGrants,
  });
  updateSharingOperations(queryClient, resourceKind, resourceId, (current) => ({
    ...current,
    pendingGrantKeys: {
      ...current.pendingGrantKeys,
      [grantId]: "updating",
    },
  }));

  return {
    resourceKind,
    resourceId,
    operationKey: grantId,
    optimisticGrantId: grantId,
    previousGrants,
    previousVisibility,
  };
}

export function applyUpdateGrantResult(
  queryClient: QueryClient,
  transaction: GrantTransaction,
  grant: ResourceGrantSummary,
): void {
  const grantsKey = sharingGrantsQueryKey(
    transaction.resourceKind,
    transaction.resourceId,
  );

  const current =
    queryClient.getQueryData<ResourceGrantsResponse>(grantsKey)?.grants ?? [];

  const nextGrants = current.map((item) =>
    item.id === grant.id ? grant : item,
  );

  queryClient.setQueryData<ResourceGrantsResponse>(grantsKey, {
    grants: nextGrants,
  });
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (state) => ({
      ...state,
      pendingGrantKeys: withoutKey(
        state.pendingGrantKeys,
        transaction.operationKey,
      ),
    }),
  );
  void queryClient.invalidateQueries({
    queryKey: sharingAuditQueryKey(
      transaction.resourceKind,
      transaction.resourceId,
    ),
    exact: true,
  });
}

export async function beginRevokeGrantTransaction(args: {
  queryClient: QueryClient;
  resourceKind: SharedResourceKind;
  resourceId: string;
  grantId: string;
}): Promise<GrantTransaction> {
  const { queryClient, resourceKind, resourceId, grantId } = args;
  const grantsKey = sharingGrantsQueryKey(resourceKind, resourceId);
  const visibilityKey = sharingVisibilityQueryKey(resourceKind, resourceId);

  await Promise.all([
    queryClient.cancelQueries({ queryKey: grantsKey, exact: true }),
    queryClient.cancelQueries({ queryKey: visibilityKey, exact: true }),
  ]);

  const previousGrants =
    queryClient.getQueryData<ResourceGrantsResponse>(grantsKey);

  const previousVisibility =
    queryClient.getQueryData<ResourceVisibilityResponse>(visibilityKey);

  const nextGrants = (previousGrants?.grants ?? []).filter(
    (grant) => grant.id !== grantId,
  );

  queryClient.setQueryData<ResourceGrantsResponse>(grantsKey, {
    grants: nextGrants,
  });
  setOptimisticVisibilityMode(
    queryClient,
    resourceKind,
    resourceId,
    nextGrants,
  );
  updateSharingOperations(queryClient, resourceKind, resourceId, (current) => ({
    ...current,
    pendingGrantKeys: {
      ...current.pendingGrantKeys,
      [grantId]: "revoking",
    },
  }));

  return {
    resourceKind,
    resourceId,
    operationKey: grantId,
    optimisticGrantId: grantId,
    previousGrants,
    previousVisibility,
  };
}

export function applyRevokeGrantResult(
  queryClient: QueryClient,
  transaction: GrantTransaction,
): void {
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (state) => ({
      ...state,
      pendingGrantKeys: withoutKey(
        state.pendingGrantKeys,
        transaction.operationKey,
      ),
    }),
  );
  void queryClient.invalidateQueries({
    queryKey: sharingVisibilityQueryKey(
      transaction.resourceKind,
      transaction.resourceId,
    ),
    exact: true,
  });
  void queryClient.invalidateQueries({
    queryKey: sharingAuditQueryKey(
      transaction.resourceKind,
      transaction.resourceId,
    ),
    exact: true,
  });
}

export function markGrantChecking(
  queryClient: QueryClient,
  transaction: GrantTransaction,
): void {
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (state) => ({
      ...state,
      pendingGrantKeys: {
        ...state.pendingGrantKeys,
        [transaction.operationKey]: "checking",
      },
    }),
  );
}

export function clearGrantChecking(
  queryClient: QueryClient,
  transaction: GrantTransaction,
): void {
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (state) => ({
      ...state,
      pendingGrantKeys: withoutKey(
        state.pendingGrantKeys,
        transaction.operationKey,
      ),
    }),
  );
}

export function rollbackGrantTransaction(
  queryClient: QueryClient,
  transaction: GrantTransaction,
): void {
  restoreQuerySnapshot(
    queryClient,
    sharingGrantsQueryKey(transaction.resourceKind, transaction.resourceId),
    transaction.previousGrants,
  );
  restoreQuerySnapshot(
    queryClient,
    sharingVisibilityQueryKey(transaction.resourceKind, transaction.resourceId),
    transaction.previousVisibility,
  );
  updateSharingOperations(
    queryClient,
    transaction.resourceKind,
    transaction.resourceId,
    (state) => ({
      ...state,
      pendingGrantKeys: withoutKey(
        state.pendingGrantKeys,
        transaction.operationKey,
      ),
    }),
  );
}

export interface ThreadCommentTransaction {
  threadId: string;
  commentId: string;
  previousComments: ThreadCommentsResponse | undefined;
}

export async function beginCreateCommentTransaction(args: {
  queryClient: QueryClient;
  threadId: string;
  commentId: string;
  kind: ThreadComment["kind"];
  authorUserId: string;
  body: string;
  anchorMessageId?: string | null;
  now?: number;
}): Promise<ThreadCommentTransaction> {
  const {
    queryClient,
    threadId,
    commentId,
    kind,
    authorUserId,
    body,
    anchorMessageId = null,
    now = Date.now(),
  } = args;

  const commentsKey = sharingCommentsQueryKey(threadId);

  await queryClient.cancelQueries({ queryKey: commentsKey, exact: true });

  const previousComments =
    queryClient.getQueryData<ThreadCommentsResponse>(commentsKey);

  const optimisticComment: ThreadComment = {
    kind,
    id: commentId,
    threadId,
    authorUserId,
    anchorMessageId,
    body: body.trim(),
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  };

  queryClient.setQueryData<ThreadCommentsResponse>(commentsKey, {
    comments: [...(previousComments?.comments ?? []), optimisticComment],
  });
  updateSharingOperations(queryClient, "thread", threadId, (current) => ({
    ...current,
    pendingCommentIds: {
      ...current.pendingCommentIds,
      [commentId]: "creating",
    },
  }));

  return {
    threadId,
    commentId,
    previousComments,
  };
}

export function applyCreateCommentResult(
  queryClient: QueryClient,
  transaction: ThreadCommentTransaction,
  comment: ThreadComment,
): void {
  const commentsKey = sharingCommentsQueryKey(transaction.threadId);

  const existing =
    queryClient.getQueryData<ThreadCommentsResponse>(commentsKey)?.comments ??
    [];

  const hasEntry = existing.some((item) => item.id === comment.id);

  const nextComments = hasEntry
    ? existing.map((item) => (item.id === comment.id ? comment : item))
    : [...existing, comment];

  queryClient.setQueryData<ThreadCommentsResponse>(commentsKey, {
    comments: nextComments,
  });
  updateSharingOperations(
    queryClient,
    "thread",
    transaction.threadId,
    (state) => ({
      ...state,
      pendingCommentIds: withoutKey(
        state.pendingCommentIds,
        transaction.commentId,
      ),
    }),
  );
}

export async function beginUpdateCommentTransaction(args: {
  queryClient: QueryClient;
  threadId: string;
  commentId: string;
  body: string;
  now?: number;
}): Promise<ThreadCommentTransaction> {
  const { queryClient, threadId, commentId, body, now = Date.now() } = args;
  const commentsKey = sharingCommentsQueryKey(threadId);

  await queryClient.cancelQueries({ queryKey: commentsKey, exact: true });

  const previousComments =
    queryClient.getQueryData<ThreadCommentsResponse>(commentsKey);

  queryClient.setQueryData<ThreadCommentsResponse>(commentsKey, {
    comments: (previousComments?.comments ?? []).map((item) =>
      item.id === commentId
        ? { ...item, body: body.trim(), updatedAt: now }
        : item,
    ),
  });
  updateSharingOperations(queryClient, "thread", threadId, (current) => ({
    ...current,
    pendingCommentIds: {
      ...current.pendingCommentIds,
      [commentId]: "updating",
    },
  }));

  return {
    threadId,
    commentId,
    previousComments,
  };
}

export function applyUpdateCommentResult(
  queryClient: QueryClient,
  transaction: ThreadCommentTransaction,
  comment: ThreadComment,
): void {
  const commentsKey = sharingCommentsQueryKey(transaction.threadId);

  const existing =
    queryClient.getQueryData<ThreadCommentsResponse>(commentsKey)?.comments ??
    [];

  queryClient.setQueryData<ThreadCommentsResponse>(commentsKey, {
    comments: existing.map((item) => (item.id === comment.id ? comment : item)),
  });
  updateSharingOperations(
    queryClient,
    "thread",
    transaction.threadId,
    (state) => ({
      ...state,
      pendingCommentIds: withoutKey(
        state.pendingCommentIds,
        transaction.commentId,
      ),
    }),
  );
}

export async function beginDeleteCommentTransaction(args: {
  queryClient: QueryClient;
  threadId: string;
  commentId: string;
}): Promise<ThreadCommentTransaction> {
  const { queryClient, threadId, commentId } = args;
  const commentsKey = sharingCommentsQueryKey(threadId);

  await queryClient.cancelQueries({ queryKey: commentsKey, exact: true });

  const previousComments =
    queryClient.getQueryData<ThreadCommentsResponse>(commentsKey);

  queryClient.setQueryData<ThreadCommentsResponse>(commentsKey, {
    comments: (previousComments?.comments ?? []).filter(
      (item) => item.id !== commentId,
    ),
  });
  updateSharingOperations(queryClient, "thread", threadId, (current) => ({
    ...current,
    pendingCommentIds: {
      ...current.pendingCommentIds,
      [commentId]: "deleting",
    },
  }));

  return {
    threadId,
    commentId,
    previousComments,
  };
}

export function applyDeleteCommentResult(
  queryClient: QueryClient,
  transaction: ThreadCommentTransaction,
): void {
  updateSharingOperations(
    queryClient,
    "thread",
    transaction.threadId,
    (state) => ({
      ...state,
      pendingCommentIds: withoutKey(
        state.pendingCommentIds,
        transaction.commentId,
      ),
    }),
  );
}

export function markCommentChecking(
  queryClient: QueryClient,
  transaction: ThreadCommentTransaction,
): void {
  updateSharingOperations(
    queryClient,
    "thread",
    transaction.threadId,
    (state) => ({
      ...state,
      pendingCommentIds: {
        ...state.pendingCommentIds,
        [transaction.commentId]: "checking",
      },
    }),
  );
}

export function clearCommentChecking(
  queryClient: QueryClient,
  transaction: ThreadCommentTransaction,
): void {
  updateSharingOperations(
    queryClient,
    "thread",
    transaction.threadId,
    (state) => ({
      ...state,
      pendingCommentIds: withoutKey(
        state.pendingCommentIds,
        transaction.commentId,
      ),
    }),
  );
}

export function rollbackCommentTransaction(
  queryClient: QueryClient,
  transaction: ThreadCommentTransaction,
): void {
  restoreQuerySnapshot(
    queryClient,
    sharingCommentsQueryKey(transaction.threadId),
    transaction.previousComments,
  );
  updateSharingOperations(
    queryClient,
    "thread",
    transaction.threadId,
    (state) => ({
      ...state,
      pendingCommentIds: withoutKey(
        state.pendingCommentIds,
        transaction.commentId,
      ),
    }),
  );
}

export async function runReconciledSharingMutation<Transaction, Result>(args: {
  begin: () => Promise<Transaction>;
  execute: () => Promise<Result>;
  apply: (result: Result, transaction: Transaction) => void;
  rollback: (transaction: Transaction) => void;
  markChecking: (transaction: Transaction) => void;
  clearChecking: (transaction: Transaction) => void;
  reconcile: (transaction: Transaction) => Promise<void>;
  isAmbiguousError: (error: unknown) => boolean;
}): Promise<
  | { outcome: "applied"; result: Result }
  | { outcome: "reconciled"; error: unknown }
> {
  const transaction = await args.begin();

  try {
    const result = await args.execute();
    args.apply(result, transaction);

    return { outcome: "applied", result };
  } catch (error) {
    if (!args.isAmbiguousError(error)) {
      args.rollback(transaction);
      throw error;
    }

    args.markChecking(transaction);

    try {
      await args.reconcile(transaction);
      args.clearChecking(transaction);

      return { outcome: "reconciled", error };
    } catch (reconcileError) {
      args.rollback(transaction);
      throw reconcileError;
    }
  }
}

export function invalidateResourceSharingQueries(
  queryClient: QueryClient,
  resourceKind: SharedResourceKind,
  resourceId: string,
): Promise<void[]> {
  return Promise.all([
    queryClient.invalidateQueries({
      queryKey: sharingVisibilityQueryKey(resourceKind, resourceId),
      exact: true,
    }),
    queryClient.invalidateQueries({
      queryKey: sharingGrantsQueryKey(resourceKind, resourceId),
      exact: true,
    }),
    queryClient.invalidateQueries({
      queryKey: sharingAuditQueryKey(resourceKind, resourceId),
      exact: true,
    }),
  ]);
}

export function handleThreadSharingPluginSignal(
  queryClient: QueryClient,
  signal: unknown,
): boolean {
  const revoked = sharingRevokedSignalSchema.safeParse(signal);

  if (revoked.success) {
    const { resourceKind, resourceId } = revoked.data.payload;
    void invalidateResourceSharingQueries(
      queryClient,
      resourceKind,
      resourceId,
    );

    if (resourceKind === "thread") {
      void queryClient.invalidateQueries({
        queryKey: threadQueryKey(resourceId),
        exact: true,
      });
      void queryClient.invalidateQueries({ queryKey: threadsQueryKey() });
      void queryClient.invalidateQueries({
        queryKey: sidebarNavigationQueryKey(),
      });
    }

    return true;
  }

  const commentsChanged = threadCommentsChangedSignalSchema.safeParse(signal);

  if (commentsChanged.success) {
    const { threadId } = commentsChanged.data.payload;
    void queryClient.invalidateQueries({
      queryKey: sharingCommentsQueryKey(threadId),
      exact: true,
    });

    return true;
  }

  return false;
}

export function handleSharingTeamChanged(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({
    queryKey: ["sharing", "visibility"],
  });
  void queryClient.invalidateQueries({
    queryKey: ["sharing", "grants"],
  });
}

export type {
  ResourceAuditResponse,
  ResourceGrantSummary,
  ResourceGrantsResponse,
  ResourceVisibilityResponse,
  ThreadComment,
  ThreadCommentsResponse,
};
