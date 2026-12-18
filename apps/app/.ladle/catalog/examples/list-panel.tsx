import { useRef, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { EmptyState } from "@omnyo/shared-ui/empty-state";
import { ListRow } from "@omnyo/shared-ui/list-row";
import { LoadError } from "@omnyo/shared-ui/load-error";
import { SearchField } from "@omnyo/shared-ui/search-field";
import { SectionHeader } from "@omnyo/shared-ui/section-header";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { StatusDot } from "@omnyo/shared-ui/status-row";

export function ListPanelExample({
  chats,
  load = "ready",
  defaultQuery = "",
  onRetry,
}: {
  chats: readonly { id: string; title: string; running: boolean }[];
  load?: "loading" | "error" | "ready";
  defaultQuery?: string;
  onRetry?: () => void;
}) {
  const [query, setQuery] = useState(defaultQuery);
  const [filter, setFilter] = useState<"all" | "running">("all");
  const [selectedId, setSelectedId] = useState(chats[0]?.id);
  const searchRef = useRef<HTMLInputElement>(null);

  const visible = chats.filter(
    (chat) =>
      (filter === "all" || chat.running) &&
      chat.title.toLowerCase().includes(query.trim().toLowerCase()),
  );

  const clearFilters = () => {
    setQuery("");
    setFilter("all");
    searchRef.current?.focus();
  };

  return (
    <div className="flex max-h-80 w-full max-w-90 flex-col gap-1">
      <SearchField
        ref={searchRef}
        aria-label="Search chats"
        placeholder="Search chats"
        value={query}
        onValueChange={setQuery}
        busy={load === "loading"}
        clearOnEscape
      />
      <SectionHeader
        title="Chats"
        count={load === "ready" ? visible.length : undefined}
        actions={
          <SegmentedControl
            ariaLabel="Show"
            size="sm"
            value={filter}
            onValueChange={setFilter}
            options={[
              { value: "all", label: "All" },
              { value: "running", label: "Running" },
            ]}
          />
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {load === "loading" ? (
          <div role="status" aria-label="Loading chats">
            {["w-40", "w-28", "w-36", "w-24"].map((width) => (
              <div key={width} className="flex h-7 items-center gap-2 px-2">
                <Skeleton className="size-2 rounded-full" />
                <Skeleton className={`h-3 ${width}`} />
              </div>
            ))}
          </div>
        ) : load === "error" ? (
          <LoadError
            title="Could not load chats"
            message="Mac Studio did not answer. Check that it is online, then retry."
            onRetry={
              onRetry &&
              (() => {
                // INVARIANT: Retry goes away while loading, so focus moves to the search field first.
                searchRef.current?.focus();
                onRetry();
              })
            }
          />
        ) : chats.length === 0 ? (
          <EmptyState
            icon="MessageSquare"
            message="No chats yet. Chats you start here show up in this list."
            className="px-2 py-3"
          />
        ) : visible.length === 0 ? (
          <div className="flex flex-col items-start gap-2 px-2 py-3">
            <EmptyState icon="Search" message="No chats match." />
            <Button variant="outline" size="sm" onClick={clearFilters}>
              Clear filters
            </Button>
          </div>
        ) : (
          <div>
            {visible.map((chat) => (
              <ListRow
                key={chat.id}
                selected={chat.id === selectedId}
                onClick={() => setSelectedId(chat.id)}
              >
                <StatusDot
                  tone={chat.running ? "active" : "neutral"}
                  label={chat.running ? "Running" : "Idle"}
                />
                <span className="min-w-0 flex-1 truncate">{chat.title}</span>
              </ListRow>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
