import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ResourceContextMenu } from "@/components/ui/resource-list";
import type { teamChatRpcContract } from "../contract";
import type {
  ChannelSummary,
  SearchResultItem,
  TeamProfile,
} from "../contract-shared";
import { ProfileAvatar } from "./ChannelTimeline";
import { WELL_INSET_CLASS } from "./depth";
import { getChatStore } from "./state";
import { channelDisplayName, formatClockTime } from "./types";

function HighlightedSnippet({
  text,
  tokens,
}: {
  text: string;
  tokens: readonly string[];
}) {
  const parts = useMemo(() => {
    if (tokens.length === 0 || !text) return [text];

    const escaped = tokens
      .map((t) => t.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"))
      .filter(Boolean);

    if (escaped.length === 0) return [text];
    const re = new RegExp(`(${escaped.join("|")})`, "giu");

    return text.split(re);
  }, [text, tokens]);

  const lowerSet = useMemo(
    () => new Set(tokens.map((t) => t.toLowerCase())),
    [tokens],
  );

  return (
    <>
      {parts.map((part, idx) =>
        lowerSet.has(part.toLowerCase()) ? (
          <mark
            key={idx}
            className="rounded-md bg-surface-attention px-0.5 text-foreground"
          >
            {part}
          </mark>
        ) : (
          part
        ),
      )}
    </>
  );
}

export const SearchModal = memo(function SearchModal({
  open,
  onOpenChange,
  activeChannelId = null,
  profilesById,
  channelsById,
  onSelectResult,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  activeChannelId?: string | null;
  profilesById: ReadonlyMap<string, TeamProfile>;
  channelsById?: ReadonlyMap<string, ChannelSummary>;
  onSelectResult: (
    channelId: string,
    targetMessageId: string,
    rootMessageId?: string,
  ) => void;
}) {
  const rpc = useRpc<typeof teamChatRpcContract>();
  const store = getChatStore(rpc);
  const [query, setQuery] = useState("");
  const [inThisChannel, setInThisChannel] = useState(false);
  const [includeArchived, setIncludeArchived] = useState(true);
  const [hasFile, setHasFile] = useState(false);
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [threadsOnly, setThreadsOnly] = useState(false);
  const [results, setResults] = useState<SearchResultItem[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const reqIdRef = useRef(0);

  const queryTokens = useMemo(
    () => query.trim().split(/\s+/u).filter(Boolean),
    [query],
  );

  const selectResult = useCallback(
    (item: SearchResultItem) => {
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
    },
    [onOpenChange, onSelectResult],
  );

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    setError(null);

    if (!trimmed) {
      setResults([]);
      setSelectedIndex(0);
      setLoading(false);

      return;
    }

    const filterChannelId =
      inThisChannel && activeChannelId && !activeChannelId.startsWith("optimistic_")
        ? activeChannelId
        : undefined;

    const cacheKey = JSON.stringify([
      trimmed,
      filterChannelId ?? null,
      includeArchived,
      hasFile,
      onlyPinned,
      threadsOnly,
    ]);

    const applyFilter = (items: SearchResultItem[]): SearchResultItem[] =>
      threadsOnly
        ? items.filter(
            (item) =>
              item.message.parentMessageId !== null ||
              item.message.replyCount > 0,
          )
        : items;

    const cached = store.getCachedSearchResults(cacheKey);

    if (cached !== undefined) {
      setResults(cached);
      setSelectedIndex(0);
      setLoading(false);

      return;
    }

    const localHits = store.searchLocalCachedMessages({
      query: trimmed,
      channelId: filterChannelId,
      includeArchived,
      hasFile,
      onlyPinned,
      threadsOnly,
      limit: 25,
    });

    if (localHits.length > 0) {
      setResults(localHits);
      setSelectedIndex(0);
      setLoading(false);
    } else {
      setLoading(true);
    }

    const reqId = ++reqIdRef.current;
    let cancelled = false;

    const timer = setTimeout(() => {
      void rpc
        .call(
          "search.messages",
          {
            query: trimmed,
            limit: 25,
            ...(filterChannelId ? { channelId: filterChannelId } : {}),
            includeArchived,
            ...(hasFile ? { hasFile: true } : {}),
            ...(onlyPinned ? { onlyPinned: true } : {}),
          },
          { pageLoad: true },
        )
        .then((res) => {
          if (!cancelled && reqIdRef.current === reqId) {
            const filtered = applyFilter(res.results);
            store.setCachedSearchResults(cacheKey, filtered);
            setResults(filtered);
            setSelectedIndex(0);
          }
        })
        .catch((err: unknown) => {
          if (!cancelled && reqIdRef.current === reqId) {
            setError(
              err instanceof Error ? err.message : "Could not search messages",
            );
          }
        })
        .finally(() => {
          if (!cancelled && reqIdRef.current === reqId) {
            setLoading(false);
          }
        });
    }, 40);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    activeChannelId,
    hasFile,
    inThisChannel,
    includeArchived,
    onlyPinned,
    open,
    query,
    retry,
    rpc,
    store,
    threadsOnly,
  ]);

  const clampedIndex =
    results.length > 0 ? Math.min(selectedIndex, results.length - 1) : 0;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl duration-(--motion-duration-fast)">
        <DialogHeader>
          <DialogTitle>Search messages</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="relative">
            <Icon
              name="Search"
              aria-hidden="true"
              className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-subtle-foreground"
            />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (results.length === 0) return;

                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setSelectedIndex((prev) => (prev + 1) % results.length);
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setSelectedIndex(
                    (prev) => (prev - 1 + results.length) % results.length,
                  );
                } else if (e.key === "Enter") {
                  const chosen = results[clampedIndex];

                  if (chosen) {
                    e.preventDefault();
                    selectResult(chosen);
                  }
                }
              }}
              placeholder="Search channels and direct messages…"
              aria-label="Search query"
              className={`rounded-lg border-transparent bg-surface-recessed pl-8 pr-8 pointer-coarse:pl-8 pointer-coarse:pr-8 text-xs placeholder:text-subtle-foreground focus-visible:border-ring/60 ${WELL_INSET_CLASS}`}
              autoFocus
            />
            {query.length > 0 ? (
              <button
                type="button"
                aria-label="Clear search"
                onClick={() => setQuery("")}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-muted-foreground hover:bg-state-hover hover:text-foreground"
              >
                <Icon name="X" className="size-3.5" />
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {activeChannelId && !activeChannelId.startsWith("optimistic_") ? (
              <button
                type="button"
                aria-pressed={inThisChannel}
                onClick={() => setInThisChannel((prev) => !prev)}
                className={`rounded-full px-2.5 py-0.5 transition-colors duration-(--motion-duration-fast) ${
                  inThisChannel
                    ? "bg-surface-selected font-medium text-foreground"
                    : "bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground"
                }`}
              >
                In this channel
              </button>
            ) : null}
            <button
              type="button"
              aria-pressed={includeArchived}
              onClick={() => setIncludeArchived((prev) => !prev)}
              className={`rounded-full px-2.5 py-0.5 transition-colors duration-(--motion-duration-fast) ${
                includeArchived
                  ? "bg-surface-selected font-medium text-foreground"
                  : "bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground"
              }`}
            >
              Include archived
            </button>
            <button
              type="button"
              aria-pressed={hasFile}
              onClick={() => setHasFile((prev) => !prev)}
              className={`rounded-full px-2.5 py-0.5 transition-colors duration-(--motion-duration-fast) ${
                hasFile
                  ? "bg-surface-selected font-medium text-foreground"
                  : "bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground"
              }`}
            >
              Has files
            </button>
            <button
              type="button"
              aria-pressed={onlyPinned}
              onClick={() => setOnlyPinned((prev) => !prev)}
              className={`rounded-full px-2.5 py-0.5 transition-colors duration-(--motion-duration-fast) ${
                onlyPinned
                  ? "bg-surface-selected font-medium text-foreground"
                  : "bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground"
              }`}
            >
              Pinned only
            </button>
            <button
              type="button"
              aria-pressed={threadsOnly}
              onClick={() => setThreadsOnly((prev) => !prev)}
              className={`rounded-full px-2.5 py-0.5 transition-colors duration-(--motion-duration-fast) ${
                threadsOnly
                  ? "bg-surface-selected font-medium text-foreground"
                  : "bg-surface-recessed text-muted-foreground hover:bg-state-hover hover:text-foreground"
              }`}
            >
              Threads only
            </button>
          </div>
          <div className="max-h-80 space-y-1.5 overflow-y-auto">
            {error ? (
              <div role="alert" className="flex items-center gap-2 text-xs">
                <span>{error}</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setRetry((value) => value + 1)}
                >
                  Retry
                </Button>
              </div>
            ) : null}
            {query.trim().length === 0 ? (
              <p className="py-6 text-center text-xs text-muted-foreground">
                Search messages, filenames, and threads across Team Chat.
              </p>
            ) : loading && results.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                Searching…
              </p>
            ) : results.length === 0 && !error ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                No matching messages found.
              </p>
            ) : (
              results.map((item, idx) => {
                const author = profilesById.get(item.message.authorUserId);
                const channel = channelsById?.get(item.message.channelId);

                const isThread =
                  item.message.parentMessageId !== null ||
                  item.message.replyCount > 0;

                const isSelected = idx === clampedIndex;

                return (
                  <ResourceContextMenu
                    key={item.message.id}
                    label="Search result"
                    items={[
                      {
                        label: "Jump to message",
                        icon: "ArrowUpRight",
                        onSelect: () => selectResult(item),
                      },
                      {
                        label: "Copy message snippet",
                        icon: "Copy",
                        onSelect: () => {
                          void experimental_copyToClipboard({
                            text: item.snippet,
                          });
                        },
                      },
                    ]}
                  >
                    <button
                      type="button"
                      aria-selected={isSelected}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={() => selectResult(item)}
                    className={`block w-full rounded-xl border p-2.5 text-left transition-colors duration-(--motion-duration-fast) ${
                      isSelected
                        ? "border-transparent bg-surface-selected"
                        : "border-border bg-card hover:bg-state-hover"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ProfileAvatar profile={author} size="sm" />
                        <span className="rounded-md bg-surface-recessed px-1.5 py-0.5 text-caption font-medium text-foreground">
                          {channel
                            ? `${channel.kind === "dm" ? "" : "#"}${channelDisplayName(channel, profilesById)}`
                            : item.channelKind === "dm"
                              ? (author?.displayName ?? "Direct message")
                              : `#${item.channelName}`}
                        </span>
                        <span className="truncate">
                          {author?.displayName ?? item.message.authorUserId}
                        </span>
                        {isThread ? (
                          <span className="rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">
                            Thread
                          </span>
                        ) : null}
                        {item.message.attachments.length > 0 ? (
                          <span className="rounded-md bg-surface-recessed px-1.5 py-0 text-2xs font-medium text-muted-foreground">
                            {item.message.attachments.length}{" "}
                            {item.message.attachments.length === 1
                              ? "file"
                              : "files"}
                          </span>
                        ) : null}
                      </span>
                      <span className="shrink-0 tabular-nums text-caption">
                        {formatClockTime(item.message.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm text-foreground">
                      <span className="sr-only">{item.snippet}</span>
                      <span aria-hidden="true">
                        <HighlightedSnippet
                          text={item.snippet}
                          tokens={queryTokens}
                        />
                      </span>
                    </p>
                    </button>
                  </ResourceContextMenu>
                );
              })
            )}
          </div>
          {results.length > 0 ? (
            <p className="text-caption text-muted-foreground">
              ↑↓ to navigate · Enter to jump · Esc to close
            </p>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
});
