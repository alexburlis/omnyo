import { useEffect, useState } from "react";
import { useRpc } from "@omnyo/plugin-sdk/app";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  teamChatRpcContract,
  type ChannelSummary,
  type SearchResultItem,
  type TeamProfile,
} from "../contract";
import { channelDisplayName, formatClockTime } from "./types";

export function SearchModal({
  open,
  onOpenChange,
  profilesById,
  channelsById,
  onSelectResult,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  profilesById: ReadonlyMap<string, TeamProfile>;
  channelsById?: ReadonlyMap<string, ChannelSummary>;
  onSelectResult: (
    channelId: string,
    targetMessageId: string,
    rootMessageId?: string,
  ) => void;
}) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const [query, setQuery] = useState("");
  const [includeArchived, setIncludeArchived] = useState(true);
  const [hasFile, setHasFile] = useState(false);
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();

    if (!trimmed) {
      setResults([]);

      return;
    }

    let cancelled = false;
    setLoading(true);

    const timer = setTimeout(() => {
      void rpc
        .call("search.messages", {
          query: trimmed,
          limit: 25,
          includeArchived,
          ...(hasFile ? { hasFile: true } : {}),
          ...(onlyPinned ? { onlyPinned: true } : {}),
        })
        .then((res) => {
          if (!cancelled) setResults(res.results);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 150);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hasFile, includeArchived, onlyPinned, open, query, rpc]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Search messages</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search channels and direct messages…"
            aria-label="Search query"
            autoFocus
          />
          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
              />
              Include archived
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={hasFile}
                onChange={(e) => setHasFile(e.target.checked)}
              />
              Has file
            </label>
            <label className="flex cursor-pointer items-center gap-1.5">
              <input
                type="checkbox"
                checked={onlyPinned}
                onChange={(e) => setOnlyPinned(e.target.checked)}
              />
              Pinned only
            </label>
          </div>
          <div className="max-h-80 space-y-1.5 overflow-y-auto">
            {loading ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                Searching…
              </p>
            ) : query.trim().length > 0 && results.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No matching messages found.
              </p>
            ) : (
              results.map((item) => {
                const author = profilesById.get(item.message.authorUserId);
                const channel = channelsById?.get(item.message.channelId);

                return (
                  <button
                    key={item.message.id}
                    type="button"
                    onClick={() => {
                      if (item.message.parentMessageId) {
                        onSelectResult(
                          item.message.channelId,
                          item.message.id,
                          item.message.parentMessageId,
                        );
                      } else {
                        onSelectResult(item.message.channelId, item.message.id);
                      }

                      onOpenChange(false);
                    }}
                    className="block w-full rounded-lg border border-border p-2.5 text-left hover:bg-state-hover"
                  >
                    <div className="flex items-center justify-between text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">
                        {channel
                          ? `${channel.kind === "dm" ? "" : "#"}${channelDisplayName(channel, profilesById)}`
                          : item.channelKind === "dm"
                            ? (author?.displayName ?? "Direct message")
                            : `#${item.channelName}`}
                      </span>
                      <span>{formatClockTime(item.message.createdAt)}</span>
                    </div>
                    <p className="mt-1 text-sm text-foreground">
                      {item.snippet}
                    </p>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
