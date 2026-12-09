import { useMemo } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { suggestThreadGroupName, type ThreadListEntry } from "@omnyo/domain";
import type { PluginThreadGroupActions } from "@omnyo/plugin-sdk";
import type { ThreadGroupResponse } from "@omnyo/server-contract";
import { appToast } from "@/components/ui/app-toast";
import {
  findSidebarNavigationThreadPlaceholder,
  getCachedSidebarNavigationThreads,
} from "@/hooks/cache-owners/query-cache";
import {
  readCachedThreadGroups,
  updateCachedThreadGroups,
} from "@/hooks/cache-owners/sidebar-group-cache-owner";
import {
  applyThreadMetadataBatchResult,
  beginThreadMetadataBatchTransaction,
  rollbackThreadMetadataBatchTransaction,
} from "@/hooks/cache-owners/thread-state-cache-owner";
import { setChatSelection } from "@/lib/chat-selection";
import { createRandomUuid } from "@/lib/random-uuid";
import { sdk } from "@/lib/sdk";

function errorDescription(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function chatCount(count: number): string {
  return `${count} chat${count === 1 ? "" : "s"}`;
}

function dismissToast(id: string | number | undefined): void {
  if (id !== undefined && typeof appToast.dismiss === "function") {
    appToast.dismiss(id);
  }
}

function updateCachedGroups(
  queryClient: QueryClient,
  update: (groups: ThreadGroupResponse[]) => ThreadGroupResponse[],
): void {
  updateCachedThreadGroups(queryClient, update);
}

function groupableChats(
  queryClient: QueryClient,
  threadIds: readonly string[],
): ThreadListEntry[] {
  const chats = threadIds.flatMap((threadId) => {
    const chat = findSidebarNavigationThreadPlaceholder(queryClient, threadId);

    return chat !== undefined &&
      chat.parentThreadId === null &&
      chat.archivedAt === null
      ? [chat]
      : [];
  });

  const projectId = chats[0]?.projectId;

  return chats.filter((chat) => chat.projectId === projectId);
}

export function createThreadGroupActions(
  queryClient: QueryClient,
): PluginThreadGroupActions {
  const inFlightCreates = new Map<string, Promise<ThreadGroupResponse>>();
  const resolvedIds = new Map<string, string>();

  const resolveGroupId = async (groupId: string): Promise<string> => {
    const mapped = resolvedIds.get(groupId);

    if (mapped) return mapped;
    const pending = inFlightCreates.get(groupId);

    if (!pending) return groupId;
    const created = await pending;

    return created.id;
  };

  const startCreateGroup = (
    name: string,
    threadIds: readonly string[],
    onUndo: (groupId: string) => void,
  ) => {
    const projectId =
      findSidebarNavigationThreadPlaceholder(queryClient, threadIds[0] ?? "")
        ?.projectId ?? "";

    const optimisticId = `optimistic-group-${createRandomUuid()}`;
    const now = Date.now();

    const optimisticGroup: ThreadGroupResponse = {
      id: optimisticId,
      projectId,
      name,
      createdAt: now,
      updatedAt: now,
    };

    updateCachedGroups(queryClient, (groups) => [...groups, optimisticGroup]);

    const transaction = beginThreadMetadataBatchTransaction({
      queryClient,
      updates: threadIds.map((threadId) => ({
        threadId,
        groupId: optimisticId,
      })),
    });

    const createPromise = sdk.threadGroups
      .create({
        name,
        threadIds: [...threadIds],
      })
      .then((created) => {
        resolvedIds.set(optimisticId, created.group.id);

        const existing = readCachedThreadGroups(queryClient).find(
          (entry) => entry.id === optimisticId,
        );

        if (!existing) {
          transaction.releasePendingPatches();

          return created;
        }

        const resolvedGroup: ThreadGroupResponse = {
          ...created.group,
          name: existing.name,
        };

        updateCachedGroups(queryClient, (groups) => {
          const withoutDuplicate = groups.filter(
            (entry) => entry.id !== resolvedGroup.id,
          );

          if (withoutDuplicate.some((entry) => entry.id === optimisticId)) {
            return withoutDuplicate.map((entry) =>
              entry.id === optimisticId ? resolvedGroup : entry,
            );
          }

          return [...withoutDuplicate, resolvedGroup];
        });

        const commitTransaction = beginThreadMetadataBatchTransaction({
          queryClient,
          updates: created.threadIds.map((threadId) => ({
            threadId,
            groupId: resolvedGroup.id,
          })),
        });

        commitTransaction.releasePendingPatches();
        transaction.releasePendingPatches();

        return { ...created, group: resolvedGroup };
      })
      .catch((error: unknown) => {
        rollbackThreadMetadataBatchTransaction({ queryClient, transaction });
        transaction.releasePendingPatches();
        updateCachedGroups(queryClient, (groups) =>
          groups.filter((entry) => entry.id !== optimisticId),
        );
        throw error;
      })
      .finally(() => {
        inFlightCreates.delete(optimisticId);
      });

    const createdGroupPromise = createPromise.then((created) => created.group);
    createdGroupPromise.catch(() => {});
    inFlightCreates.set(optimisticId, createdGroupPromise);

    const complete = createPromise.then((created) => {
      onUndo(created.group.id);

      return created;
    });

    return { optimisticId, complete };
  };

  const removeGroup = async (groupId: string) => {
    const group =
      readCachedThreadGroups(queryClient).find(
        (entry) =>
          entry.id === groupId || entry.id === resolvedIds.get(groupId),
      ) ?? null;

    const memberIds = getCachedSidebarNavigationThreads(queryClient)
      .filter(
        (chat) =>
          chat.groupId === groupId || (group && chat.groupId === group.id),
      )
      .map((chat) => chat.id);

    const targetGroupId = group?.id ?? groupId;

    updateCachedGroups(queryClient, (groups) =>
      groups.filter(
        (entry) => entry.id !== targetGroupId && entry.id !== groupId,
      ),
    );

    const transaction = beginThreadMetadataBatchTransaction({
      queryClient,
      updates: memberIds.map((threadId) => ({ threadId, groupId: null })),
    });

    const restore = () => {
      rollbackThreadMetadataBatchTransaction({ queryClient, transaction });

      if (group) {
        updateCachedGroups(queryClient, (groups) =>
          groups.some((entry) => entry.id === group.id)
            ? groups
            : [...groups, group],
        );
      }
    };

    try {
      const actualId = await resolveGroupId(targetGroupId);
      await sdk.threadGroups.delete({ id: actualId });
    } catch (error) {
      restore();
      throw error;
    } finally {
      transaction.releasePendingPatches();
    }

    return { group, memberIds };
  };

  const showUndoFailure = (title: string) => (error: unknown) => {
    appToast.error(title, { description: errorDescription(error) });
  };

  return {
    async group(threadIds) {
      const members = groupableChats(queryClient, threadIds);

      if (members.length === 0) {
        if (threadIds.length > 0) {
          appToast.warning("Couldn't group these chats", {
            description: "Sub-chats stay with the chat they belong to.",
          });
        }

        return null;
      }

      const memberIds = members.map((chat) => chat.id);

      const name = suggestThreadGroupName(
        members.map((chat) => chat.title ?? chat.titleFallback ?? ""),
      );

      let targetUndoId = "";
      let toastId: string | number | undefined;

      const { optimisticId, complete } = startCreateGroup(
        name,
        memberIds,
        (createdGroupId) => {
          targetUndoId = createdGroupId;
        },
      );

      targetUndoId = optimisticId;
      setChatSelection([]);

      const leftOut = threadIds.length - memberIds.length;

      toastId = appToast.success(
        `Grouped ${chatCount(memberIds.length)} as “${name}”`,
        {
          ...(leftOut > 0
            ? {
                description: `Left out ${chatCount(leftOut)} from another project or under another chat.`,
              }
            : {}),
          undo: () =>
            void removeGroup(targetUndoId).catch(
              showUndoFailure("Couldn't undo the group"),
            ),
        },
      );

      try {
        const created = await complete;

        return created.group.id;
      } catch (error) {
        dismissToast(toastId);
        appToast.error("Couldn't group chats", {
          description: errorDescription(error),
        });
        throw error;
      }
    },

    async rename(groupId, name) {
      const trimmed = name.trim();

      const previous = readCachedThreadGroups(queryClient).find(
        (group) =>
          group.id === groupId || group.id === resolvedIds.get(groupId),
      );

      if (trimmed.length === 0 || previous?.name === trimmed) return;

      const targetId = previous?.id ?? groupId;

      updateCachedGroups(queryClient, (groups) =>
        groups.map((group) =>
          group.id === targetId ? { ...group, name: trimmed } : group,
        ),
      );

      try {
        const actualId = await resolveGroupId(targetId);
        await sdk.threadGroups.update({ id: actualId, name: trimmed });
      } catch (error) {
        if (previous) {
          updateCachedGroups(queryClient, (groups) =>
            groups.map((group) =>
              group.id === targetId || group.id === resolvedIds.get(targetId)
                ? { ...group, name: previous.name }
                : group,
            ),
          );
        }

        appToast.error("Couldn't rename the group", {
          description: errorDescription(error),
        });
        throw error;
      }
    },

    async ungroup(groupId) {
      const existingGroup =
        readCachedThreadGroups(queryClient).find(
          (entry) =>
            entry.id === groupId || entry.id === resolvedIds.get(groupId),
        ) ?? null;

      const existingMemberIds = getCachedSidebarNavigationThreads(queryClient)
        .filter(
          (chat) =>
            chat.groupId === groupId ||
            (existingGroup && chat.groupId === existingGroup.id),
        )
        .map((chat) => chat.id);

      const pendingDelete = removeGroup(groupId);

      const toastId = appToast.success(
        existingGroup ? `Ungrouped “${existingGroup.name}”` : "Ungrouped",
        {
          ...(existingGroup && existingMemberIds.length > 0
            ? {
                undo: () =>
                  void startCreateGroup(
                    existingGroup.name,
                    existingMemberIds,
                    () => {},
                  ).complete.catch(
                    showUndoFailure("Couldn't restore the group"),
                  ),
              }
            : {}),
        },
      );

      try {
        await pendingDelete;
      } catch (error) {
        dismissToast(toastId);
        appToast.error("Couldn't ungroup", {
          description: errorDescription(error),
        });
        throw error;
      }
    },

    async move(threadId, groupId) {
      const transaction = beginThreadMetadataBatchTransaction({
        queryClient,
        updates: [{ threadId, groupId }],
      });

      try {
        const targetGroupId =
          groupId === null ? null : await resolveGroupId(groupId);

        const thread = await sdk.threads.update({
          threadId,
          groupId: targetGroupId,
        });

        applyThreadMetadataBatchResult({ queryClient, threads: [thread] });
      } catch (error) {
        rollbackThreadMetadataBatchTransaction({ queryClient, transaction });
        appToast.error("Couldn't move the chat", {
          description: errorDescription(error),
        });
        throw error;
      } finally {
        transaction.releasePendingPatches();
      }
    },
  };
}

export function useThreadGroupActions(): PluginThreadGroupActions {
  const queryClient = useQueryClient();

  return useMemo(() => createThreadGroupActions(queryClient), [queryClient]);
}
