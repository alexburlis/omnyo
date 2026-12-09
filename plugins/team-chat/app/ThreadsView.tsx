import { memo, useEffect, useState } from "react";
import { experimental_copyToClipboard, useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { isContainerContextMenuTarget } from "@/components/ui/context-menu";
import { ResourceContextMenu } from "@/components/ui/resource-list";
import type { teamChatRpcContract } from "../contract";
import type {
  ChannelSummary,
  CustomEmojiSummary,
  TeamProfile,
} from "../contract-shared";
import { ProfileAvatar } from "./ChannelTimeline";
import { ChatMarkdown } from "./ChatMarkdown";
import {
  getChatStore,
  subscribeChatRealtimeEvent,
  useMyThreads,
} from "./state";
import { channelDisplayName, formatRelativeReply } from "./types";

export const ThreadsView = memo(function ThreadsView({
  profilesById,
  channelsById,
  mentionHandles,
  customEmojisByName,
  onOpenThread,
}: {
  profilesById: ReadonlyMap<string, TeamProfile>;
  channelsById?: ReadonlyMap<string, ChannelSummary>;
  mentionHandles?: ReadonlySet<string>;
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
  onOpenThread: (channelId: string, rootMessageId: string) => void;
}) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getChatStore(rpc);
  const myThreads = useMyThreads(rpc);
  const threads = myThreads.threads;
  const [showSkeleton, setShowSkeleton] = useState(false);

  useEffect(() => {
    void store.loadMyThreads(rpc);
  }, [rpc, store]);

  useEffect(() => {
    if (!myThreads.loading || threads.length > 0) {
      setShowSkeleton(false);

      return;
    }

    const timer = window.setTimeout(() => {
      setShowSkeleton(true);
    }, 120);

    return () => {
      window.clearTimeout(timer);
    };
  }, [myThreads.loading, threads.length]);

  useEffect(
    () =>
      subscribeChatRealtimeEvent((event) => {
        if (event.type === "read.updated" || event.__handledByStore) {
          return;
        }

        void store.loadMyThreads(rpc, { silent: true, force: true });
      }),
    [rpc, store],
  );

  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-4">
      <div className="mx-auto max-w-3xl space-y-4">
        <div>
          <h1 className="text-base font-semibold">Threads</h1>
          <p className="text-xs text-muted-foreground">
            Conversations you started, replied in, or were mentioned in.
          </p>
        </div>

        {myThreads.error && !myThreads.loaded ? (
          <div role="alert" className="flex items-center gap-2 text-sm">
            <span>{myThreads.error}</span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void store.loadMyThreads(rpc)}
            >
              Retry
            </Button>
          </div>
        ) : myThreads.loading && threads.length === 0 ? (
          showSkeleton ? (
            <div className="space-y-3">
              <div className="h-24 animate-pulse rounded-xl bg-surface-recessed" />
              <div className="h-24 animate-pulse rounded-xl bg-surface-recessed" />
            </div>
          ) : null
        ) : threads.length === 0 ? (
          <p className="rounded-xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
            No active threads yet. Reply to any message to start a thread.
          </p>
        ) : (
          <div className="space-y-3">
            {threads.map((entry) => {
              const rootAuthor = profilesById.get(
                entry.rootMessage.authorUserId,
              );

              const channel = channelsById?.get(entry.channelId);

              const latestReply = entry.replies.at(-1);
              const replyCount = entry.replies.length;

              return (
                <ResourceContextMenu
                  key={entry.rootMessage.id}
                  label="Thread actions"
                  shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
                  items={[
                    {
                      label: "Open thread",
                      icon: "ArrowUpRight",
                      onSelect: () =>
                        onOpenThread(entry.channelId, entry.rootMessage.id),
                    },
                    ...(entry.rootMessage.body
                      ? [
                          {
                            label: "Copy message",
                            icon: "Copy" as const,
                            onSelect: () => {
                              void experimental_copyToClipboard({
                                text: entry.rootMessage.body,
                              });
                            },
                          },
                        ]
                      : []),
                  ]}
                >
                  <div
                    role="button"
                    tabIndex={0}
                  onMouseEnter={() =>
                    store.prefetchThread(rpc, entry.rootMessage.id)
                  }
                  onPointerDown={() =>
                    store.prefetchThread(rpc, entry.rootMessage.id)
                  }
                  onClick={() =>
                    onOpenThread(entry.channelId, entry.rootMessage.id)
                  }
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onOpenThread(entry.channelId, entry.rootMessage.id);
                    }
                  }}
                  className="cursor-pointer rounded-xl border border-border bg-card p-4 shadow-card transition-[box-shadow,border-color] duration-(--motion-duration-fast) hover:border-foreground/25 hover:shadow-card-hover"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="rounded-md bg-surface-recessed px-2 py-0.5 font-medium text-foreground">
                        {channel
                          ? `${channel.kind === "dm" ? "" : "#"}${channelDisplayName(channel, profilesById)}`
                          : entry.channelKind === "dm"
                            ? "Direct message"
                            : `#${entry.channelName}`}
                      </span>
                      <span className="text-caption text-muted-foreground">
                        {`${replyCount} ${replyCount === 1 ? "reply" : "replies"}`}
                      </span>
                      {entry.unreadCount > 0 ? (
                        <span className="rounded-full bg-destructive px-1.5 py-0.5 text-2xs font-semibold text-destructive-foreground">
                          {entry.unreadCount} new
                        </span>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onPointerDown={() =>
                        store.prefetchThread(rpc, entry.rootMessage.id)
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onOpenThread(entry.channelId, entry.rootMessage.id);
                      }}
                    >
                      Open thread
                    </Button>
                  </div>
                  <div className="mt-2.5 flex items-start gap-2.5">
                    <ProfileAvatar profile={rootAuthor} size="sm" />
                    <div className="min-w-0 flex-1 space-y-1">
                      <p className="text-xs font-medium text-foreground">
                        {rootAuthor?.displayName ??
                          entry.rootMessage.authorUserId}
                      </p>
                      {entry.rootMessage.deletedAt ? (
                        <p className="text-sm italic text-muted-foreground">
                          This message was deleted.
                        </p>
                      ) : (
                        <div className="line-clamp-3">
                          <ChatMarkdown
                            content={entry.rootMessage.body}
                            mentionHandles={mentionHandles}
                            customEmojisByName={customEmojisByName}
                          />
                        </div>
                      )}
                      {latestReply ? (
                        <p className="mt-2 rounded-lg bg-surface-recessed px-2.5 py-1.5 text-xs text-muted-foreground">
                          Latest reply (
                          {formatRelativeReply(latestReply.createdAt)}):{" "}
                          {latestReply.deletedAt
                            ? "deleted"
                            : latestReply.body.slice(0, 100)}
                        </p>
                      ) : null}
                    </div>
                  </div>
                  </div>
                </ResourceContextMenu>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});
