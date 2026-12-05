import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { createDeferredPromise } from "@omnyo/test-helpers";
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
  getSharingGrantPendingAction,
  getSharingOperations,
  handleThreadSharingPluginSignal,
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
  sharingVisibilityQueryKey,
  type ResourceGrantsResponse,
  type ResourceVisibilityResponse,
  type ThreadComment,
  type ThreadCommentsResponse,
} from "./sharing-cache-owner";
import {
  sidebarNavigationQueryKey,
  threadQueryKey,
  threadsQueryKey,
} from "@/hooks/queries/query-keys";

function createTestQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
}

describe("sharing-cache-owner", () => {
  it("optimistically updates visibility and rolls back cleanly on definite failure", async () => {
    const queryClient = createTestQueryClient();

    const initialVisibility: ResourceVisibilityResponse = {
      visibility: "private",
      canManage: true,
      effectivePermission: "owner",
    };

    const initialGrants: ResourceGrantsResponse = { grants: [] };

    queryClient.setQueryData(
      sharingVisibilityQueryKey("thread", "thr_1"),
      initialVisibility,
    );
    queryClient.setQueryData(
      sharingGrantsQueryKey("thread", "thr_1"),
      initialGrants,
    );

    const tx = await beginUpdateVisibilityTransaction({
      queryClient,
      resourceKind: "thread",
      resourceId: "thr_1",
      mode: "workspace",
      workspacePermission: "comment",
      actorUserId: "usr_owner",
    });

    expect(
      queryClient.getQueryData<ResourceVisibilityResponse>(
        sharingVisibilityQueryKey("thread", "thr_1"),
      ),
    ).toEqual({
      visibility: "workspace",
      canManage: true,
      effectivePermission: "owner",
    });
    expect(
      queryClient.getQueryData<ResourceGrantsResponse>(
        sharingGrantsQueryKey("thread", "thr_1"),
      )?.grants,
    ).toHaveLength(1);
    expect(
      getSharingOperations(queryClient, "thread", "thr_1").visibilityPhase,
    ).toBe("saving");

    rollbackUpdateVisibilityTransaction(queryClient, tx);

    expect(
      queryClient.getQueryData(sharingVisibilityQueryKey("thread", "thr_1")),
    ).toEqual(initialVisibility);
    expect(
      queryClient.getQueryData(sharingGrantsQueryKey("thread", "thr_1")),
    ).toEqual(initialGrants);
    expect(getSharingOperations(queryClient, "thread", "thr_1")).toEqual(
      EMPTY_SHARING_OPERATIONS,
    );
  });

  it("transitions visibility to checking state during ambiguous failure reconciliation", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData<ResourceVisibilityResponse>(
      sharingVisibilityQueryKey("thread", "thr_1"),
      {
        visibility: "private",
        canManage: true,
        effectivePermission: "owner",
      },
    );
    queryClient.setQueryData<ResourceGrantsResponse>(
      sharingGrantsQueryKey("thread", "thr_1"),
      { grants: [] },
    );

    const reconcileDeferred = createDeferredPromise<void>();

    const outcomePromise = runReconciledSharingMutation({
      begin: () =>
        beginUpdateVisibilityTransaction({
          queryClient,
          resourceKind: "thread",
          resourceId: "thr_1",
          mode: "workspace",
          workspacePermission: "view",
          actorUserId: "usr_owner",
        }),
      execute: () => Promise.reject(new TypeError("Failed to fetch")),
      apply: (result: ResourceVisibilityResponse, tx) =>
        applyUpdateVisibilityResult(queryClient, tx, result),
      rollback: (tx) => rollbackUpdateVisibilityTransaction(queryClient, tx),
      markChecking: (tx) => markVisibilityChecking(queryClient, tx),
      clearChecking: (tx) => clearVisibilityChecking(queryClient, tx),
      reconcile: async () => {
        await reconcileDeferred.promise;
        queryClient.setQueryData<ResourceVisibilityResponse>(
          sharingVisibilityQueryKey("thread", "thr_1"),
          {
            visibility: "workspace",
            canManage: true,
            effectivePermission: "owner",
          },
        );
      },
      isAmbiguousError: (error) => error instanceof TypeError,
    });

    await vi.waitFor(() => {
      expect(
        getSharingOperations(queryClient, "thread", "thr_1").visibilityPhase,
      ).toBe("checking");
    });

    reconcileDeferred.resolve();
    const outcome = await outcomePromise;
    expect(outcome.outcome).toBe("reconciled");
    expect(
      getSharingOperations(queryClient, "thread", "thr_1").visibilityPhase,
    ).toBe("idle");
    expect(
      queryClient.getQueryData<ResourceVisibilityResponse>(
        sharingVisibilityQueryKey("thread", "thr_1"),
      )?.visibility,
    ).toBe("workspace");
  });

  it("optimistically creates, updates, and revokes grants and syncs visibility", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData<ResourceVisibilityResponse>(
      sharingVisibilityQueryKey("thread", "thr_1"),
      {
        visibility: "private",
        canManage: true,
        effectivePermission: "owner",
      },
    );
    queryClient.setQueryData<ResourceGrantsResponse>(
      sharingGrantsQueryKey("thread", "thr_1"),
      { grants: [] },
    );

    const createTx = await beginCreateGrantTransaction({
      queryClient,
      resourceKind: "thread",
      resourceId: "thr_1",
      subjectType: "user",
      subjectId: "usr_teammate",
      permission: "comment",
      membershipGeneration: 2,
      actorUserId: "usr_owner",
    });

    const optimisticGrants =
      queryClient.getQueryData<ResourceGrantsResponse>(
        sharingGrantsQueryKey("thread", "thr_1"),
      )?.grants ?? [];

    expect(optimisticGrants).toHaveLength(1);
    expect(optimisticGrants[0]).toMatchObject({
      subjectType: "user",
      subjectId: "usr_teammate",
      permission: "comment",
    });
    expect(
      getSharingGrantPendingAction(
        getSharingOperations(queryClient, "thread", "thr_1"),
        optimisticGrants[0]!,
      ),
    ).toBe("creating");
    expect(
      queryClient.getQueryData<ResourceVisibilityResponse>(
        sharingVisibilityQueryKey("thread", "thr_1"),
      )?.visibility,
    ).toBe("restricted");

    applyCreateGrantResult(queryClient, createTx, {
      id: "gr_real",
      resourceKind: "thread",
      resourceId: "thr_1",
      subjectType: "user",
      subjectId: "usr_teammate",
      permission: "comment",
      grantedByUserId: "usr_owner",
      membershipGeneration: 2,
      createdAt: 1000,
      revokedAt: null,
    });

    const savedGrants =
      queryClient.getQueryData<ResourceGrantsResponse>(
        sharingGrantsQueryKey("thread", "thr_1"),
      )?.grants ?? [];

    expect(savedGrants).toHaveLength(1);
    expect(savedGrants[0]?.id).toBe("gr_real");
    expect(
      getSharingGrantPendingAction(
        getSharingOperations(queryClient, "thread", "thr_1"),
        savedGrants[0]!,
      ),
    ).toBeUndefined();

    const updateTx = await beginUpdateGrantTransaction({
      queryClient,
      resourceKind: "thread",
      resourceId: "thr_1",
      grantId: "gr_real",
      permission: "edit",
    });

    expect(
      queryClient.getQueryData<ResourceGrantsResponse>(
        sharingGrantsQueryKey("thread", "thr_1"),
      )?.grants[0]?.permission,
    ).toBe("edit");
    applyUpdateGrantResult(queryClient, updateTx, {
      id: "gr_real",
      resourceKind: "thread",
      resourceId: "thr_1",
      subjectType: "user",
      subjectId: "usr_teammate",
      permission: "edit",
      grantedByUserId: "usr_owner",
      membershipGeneration: 2,
      createdAt: 1000,
      revokedAt: null,
    });

    const revokeTx = await beginRevokeGrantTransaction({
      queryClient,
      resourceKind: "thread",
      resourceId: "thr_1",
      grantId: "gr_real",
    });

    expect(
      queryClient.getQueryData<ResourceGrantsResponse>(
        sharingGrantsQueryKey("thread", "thr_1"),
      )?.grants,
    ).toEqual([]);
    expect(
      queryClient.getQueryData<ResourceVisibilityResponse>(
        sharingVisibilityQueryKey("thread", "thr_1"),
      )?.visibility,
    ).toBe("private");

    rollbackGrantTransaction(queryClient, revokeTx);
    expect(
      queryClient.getQueryData<ResourceGrantsResponse>(
        sharingGrantsQueryKey("thread", "thr_1"),
      )?.grants,
    ).toHaveLength(1);

    const revokeTx2 = await beginRevokeGrantTransaction({
      queryClient,
      resourceKind: "thread",
      resourceId: "thr_1",
      grantId: "gr_real",
    });

    applyRevokeGrantResult(queryClient, revokeTx2);
    expect(
      queryClient.getQueryData<ResourceGrantsResponse>(
        sharingGrantsQueryKey("thread", "thr_1"),
      )?.grants,
    ).toEqual([]);
  });

  it("handles optimistic comment create, edit, delete, checking state, and rollback", async () => {
    const queryClient = createTestQueryClient();
    queryClient.setQueryData<ThreadCommentsResponse>(
      sharingCommentsQueryKey("thr_1"),
      { comments: [] },
    );

    const createTx = await beginCreateCommentTransaction({
      queryClient,
      threadId: "thr_1",
      commentId: "cmt_local_1",
      kind: "comment",
      authorUserId: "usr_commenter",
      body: "Looks good",
      now: 2000,
    });

    expect(
      queryClient.getQueryData<ThreadCommentsResponse>(
        sharingCommentsQueryKey("thr_1"),
      )?.comments,
    ).toEqual([
      {
        kind: "comment",
        id: "cmt_local_1",
        threadId: "thr_1",
        authorUserId: "usr_commenter",
        anchorMessageId: null,
        body: "Looks good",
        createdAt: 2000,
        updatedAt: 2000,
        deletedAt: null,
      },
    ]);
    expect(
      getSharingOperations(queryClient, "thread", "thr_1").pendingCommentIds[
        "cmt_local_1"
      ],
    ).toBe("creating");

    markCommentChecking(queryClient, createTx);
    expect(
      getSharingOperations(queryClient, "thread", "thr_1").pendingCommentIds[
        "cmt_local_1"
      ],
    ).toBe("checking");
    clearCommentChecking(queryClient, createTx);
    expect(
      getSharingOperations(queryClient, "thread", "thr_1").pendingCommentIds[
        "cmt_local_1"
      ],
    ).toBeUndefined();

    const savedComment: ThreadComment = {
      kind: "comment",
      id: "cmt_local_1",
      threadId: "thr_1",
      authorUserId: "usr_commenter",
      anchorMessageId: null,
      body: "Looks good",
      createdAt: 2050,
      updatedAt: 2050,
      deletedAt: null,
    };

    applyCreateCommentResult(queryClient, createTx, savedComment);

    const editTx = await beginUpdateCommentTransaction({
      queryClient,
      threadId: "thr_1",
      commentId: "cmt_local_1",
      body: "Updated note",
      now: 3000,
    });

    expect(
      queryClient.getQueryData<ThreadCommentsResponse>(
        sharingCommentsQueryKey("thr_1"),
      )?.comments[0]?.body,
    ).toBe("Updated note");

    rollbackCommentTransaction(queryClient, editTx);
    expect(
      queryClient.getQueryData<ThreadCommentsResponse>(
        sharingCommentsQueryKey("thr_1"),
      )?.comments[0]?.body,
    ).toBe("Looks good");

    const editTx2 = await beginUpdateCommentTransaction({
      queryClient,
      threadId: "thr_1",
      commentId: "cmt_local_1",
      body: "Updated note",
      now: 3000,
    });

    applyUpdateCommentResult(queryClient, editTx2, {
      ...savedComment,
      body: "Updated note",
      updatedAt: 3000,
    });

    const deleteTx = await beginDeleteCommentTransaction({
      queryClient,
      threadId: "thr_1",
      commentId: "cmt_local_1",
    });

    expect(
      queryClient.getQueryData<ThreadCommentsResponse>(
        sharingCommentsQueryKey("thr_1"),
      )?.comments,
    ).toEqual([]);
    applyDeleteCommentResult(queryClient, deleteTx);
  });

  it("handles markGrantChecking and clears cleanly when reconciliation finishes", async () => {
    const queryClient = createTestQueryClient();

    const tx = await beginCreateGrantTransaction({
      queryClient,
      resourceKind: "thread",
      resourceId: "thr_1",
      subjectType: "user",
      subjectId: "usr_2",
      permission: "view",
      membershipGeneration: 1,
      actorUserId: "usr_1",
    });

    markGrantChecking(queryClient, tx);
    expect(
      getSharingOperations(queryClient, "thread", "thr_1").pendingGrantKeys[
        "user:usr_2"
      ],
    ).toBe("checking");
    clearGrantChecking(queryClient, tx);
    expect(
      getSharingOperations(queryClient, "thread", "thr_1").pendingGrantKeys[
        "user:usr_2"
      ],
    ).toBeUndefined();
  });

  it("invalidates relevant sharing and thread queries on thread-sharing plugin signals", () => {
    const queryClient = createTestQueryClient();
    const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");

    expect(
      handleThreadSharingPluginSignal(queryClient, {
        type: "plugin-signal",
        pluginId: "thread-sharing",
        channel: "comments-changed",
        payload: { threadId: "thr_9" },
      }),
    ).toBe(true);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: sharingCommentsQueryKey("thr_9"),
      exact: true,
    });

    invalidateSpy.mockClear();

    expect(
      handleThreadSharingPluginSignal(queryClient, {
        type: "plugin-signal",
        pluginId: "thread-sharing",
        channel: "access-revoked",
        payload: { resourceKind: "thread", resourceId: "thr_9" },
      }),
    ).toBe(true);
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: sharingVisibilityQueryKey("thread", "thr_9"),
      exact: true,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: sharingGrantsQueryKey("thread", "thr_9"),
      exact: true,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: sharingAuditQueryKey("thread", "thr_9"),
      exact: true,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: threadQueryKey("thr_9"),
      exact: true,
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: threadsQueryKey(),
    });
    expect(invalidateSpy).toHaveBeenCalledWith({
      queryKey: sidebarNavigationQueryKey(),
    });

    expect(
      handleThreadSharingPluginSignal(queryClient, {
        pluginId: "other-plugin",
        channel: "foo",
        payload: {},
      }),
    ).toBe(false);
  });
});
