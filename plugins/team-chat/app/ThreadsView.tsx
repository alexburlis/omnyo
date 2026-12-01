import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import {
  teamChatRpcContract,
  type ChannelSummary,
  type TeamProfile,
  type ThreadEntry,
} from "../contract";
import { subscribeChatRealtimeEvent } from "./state";
import { channelDisplayName, formatRelativeReply } from "./types";

export function ThreadsView({
  profilesById,
  channelsById,
  onOpenThread,
}: {
  profilesById: ReadonlyMap<string, TeamProfile>;
  channelsById?: ReadonlyMap<string, ChannelSummary>;
  onOpenThread: (channelId: string, rootMessageId: string) => void;
}) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const [threads, setThreads] = useState<ThreadEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const inFlightRef = useRef(false);
  const reloadQueuedRef = useRef(false);

  const load = useCallback(
    async (options?: { silent?: boolean }) => {
      if (inFlightRef.current) {
        reloadQueuedRef.current = true;

        return;
      }

      inFlightRef.current = true;

      if (!options?.silent) {
        setLoading(true);
      }

      try {
        const res = await rpc.call("threads.listMine", { limit: 40 });
        setThreads(res.threads);
      } finally {
        inFlightRef.current = false;
        setLoading(false);

        if (reloadQueuedRef.current) {
          reloadQueuedRef.current = false;
          void load({ silent: true });
        }
      }
    },
    [rpc],
  );

  useEffect(() => {
    reloadQueuedRef.current = false;
    void load();
  }, [load]);

  useEffect(
    () =>
      subscribeChatRealtimeEvent((event) => {
        if (event.type === "read.updated") {
          return;
        }

        void load({ silent: true });
      }),
    [load],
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

        {loading && threads.length === 0 ? (
          <p className="text-sm text-muted-foreground">Loading threads…</p>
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

              return (
                <div
                  key={entry.rootMessage.id}
                  className="rounded-xl border border-border bg-card p-3.5 shadow-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {channel
                          ? `${channel.kind === "dm" ? "" : "#"}${channelDisplayName(channel, profilesById)}`
                          : entry.channelKind === "dm"
                            ? "Direct message"
                            : `#${entry.channelName}`}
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
                      onClick={() =>
                        onOpenThread(entry.channelId, entry.rootMessage.id)
                      }
                    >
                      Open thread
                    </Button>
                  </div>
                  <div className="mt-2 space-y-1">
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
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
