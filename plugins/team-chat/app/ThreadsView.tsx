import { memo, useEffect, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import type { teamChatRpcContract } from "../contract";
import type { ChannelSummary, TeamProfile } from "../contract-shared";
import { ProfileAvatar } from "./ChannelTimeline";
import {
  getChatStore,
  subscribeChatRealtimeEvent,
  useMyThreads,
} from "./state";
import { channelDisplayName, formatRelativeReply } from "./types";

export const ThreadsView = memo(function ThreadsView({
  profilesById,
  channelsById,
  onOpenThread,
}: {
  profilesById: ReadonlyMap<string, TeamProfile>;
  channelsById?: ReadonlyMap<string, ChannelSummary>;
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

        {myThreads.loading && threads.length === 0 ? (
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
                <div
                  key={entry.rootMessage.id}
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
                  className="cursor-pointer rounded-xl border border-border bg-card p-3.5 shadow-xs transition-colors hover:border-foreground/30 hover:bg-state-hover/40"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <span className="rounded border border-border bg-surface-recessed px-1.5 py-0.5 font-medium text-foreground">
                        {channel
                          ? `${channel.kind === "dm" ? "" : "#"}${channelDisplayName(channel, profilesById)}`
                          : entry.channelKind === "dm"
                            ? "Direct message"
                            : `#${entry.channelName}`}
                      </span>
                      <span className="text-[11px] text-muted-foreground">
                        {replyCount} {replyCount === 1 ? "reply" : "replies"}
                      </span>
                      {entry.unreadCount > 0 ? (
                        <span className="rounded-full bg-destructive px-1.5 py-0.5 text-[10px] font-semibold text-destructive-foreground">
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
                      <p className="line-clamp-2 text-sm text-foreground">
                        {entry.rootMessage.deletedAt
                          ? "This message was deleted."
                          : entry.rootMessage.body}
                      </p>
                      {latestReply ? (
                        <p className="text-xs text-muted-foreground">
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
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});
