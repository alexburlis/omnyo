import { Skeleton } from "@omnyo/shared-ui/skeleton";

function MessageRowSkeleton() {
  return (
    <div className="flex items-start gap-2.5 py-2">
      <Skeleton className="size-8 shrink-0 rounded-lg" />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex items-center gap-2">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-2.5 w-10" />
        </div>
        <Skeleton className="h-3 w-full max-w-lg" />
        <Skeleton className="h-3 w-3/5 max-w-sm" />
      </div>
    </div>
  );
}

export function MessageRowsSkeleton({
  label = "Loading messages",
  className = "",
}: {
  label?: string;
  className?: string;
}) {
  return (
    <div role="status" aria-label={label} className={className}>
      <div aria-hidden="true" className="space-y-3">
        {[0, 1, 2].map((row) => (
          <MessageRowSkeleton key={row} />
        ))}
      </div>
    </div>
  );
}

export function ThreadCardsSkeleton() {
  return (
    <div role="status" aria-label="Loading threads" className="space-y-3">
      {[0, 1].map((card) => (
        <div
          key={card}
          aria-hidden="true"
          className="rounded-xl border border-border bg-card p-4"
        >
          <div className="mb-2 flex items-center justify-between gap-3">
            <div className="flex gap-2">
              <Skeleton className="h-5 w-24" />
              <Skeleton className="h-5 w-12" />
            </div>
            <Skeleton className="h-7 w-24" />
          </div>
          <MessageRowSkeleton />
          <Skeleton className="mt-2 h-7 w-full" />
        </div>
      ))}
    </div>
  );
}

export function ConversationRowsSkeleton({
  kind,
}: {
  kind: "channels" | "dm";
}) {
  const isDm = kind === "dm";

  return (
    <div
      role="status"
      aria-label={isDm ? "Loading direct messages" : "Loading channels"}
    >
      <div aria-hidden="true" className="space-y-0.5">
        {(isDm ? [0, 1, 2] : [0, 1, 2, 3]).map((row) => (
          <div
            key={row}
            className={`flex items-center gap-2 px-2 ${isDm ? "h-8" : "h-7"}`}
          >
            {isDm ? (
              <Skeleton className="size-2 shrink-0 rounded-full" />
            ) : null}
            <Skeleton
              className={
                isDm ? "size-6 shrink-0 rounded-full" : "size-3.5 shrink-0"
              }
            />
            <Skeleton className={row % 2 === 0 ? "h-3 w-28" : "h-3 w-20"} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function PinnedMessagesSkeleton() {
  return (
    <div
      role="status"
      aria-label="Loading pinned messages"
      className="space-y-2"
    >
      {[0, 1].map((card) => (
        <div
          key={card}
          aria-hidden="true"
          className="space-y-3 rounded-xl border border-border bg-card p-3"
        >
          <div className="flex justify-between gap-3">
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-3 w-24" />
          </div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
          <div className="flex justify-end gap-2">
            <Skeleton className="h-7 w-12" />
            <Skeleton className="h-7 w-14" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function SearchResultsSkeleton() {
  return (
    <div role="status" aria-label="Searching messages" className="space-y-1.5">
      <span className="sr-only">Searching…</span>
      {[0, 1, 2].map((row) => (
        <div
          key={row}
          aria-hidden="true"
          className="space-y-2 rounded-lg border border-border p-3"
        >
          <div className="flex items-center gap-2">
            <Skeleton className="size-5 rounded-full" />
            <Skeleton className="h-3 w-20" />
            <Skeleton className="h-3 w-16" />
          </div>
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      ))}
    </div>
  );
}

export function ImportFormSkeleton({
  label = "Loading Slack importer",
}: {
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-label={label}
      className="space-y-5 rounded-xl border border-border bg-card p-5"
    >
      <div aria-hidden="true" className="space-y-5">
        <div className="space-y-2">
          <Skeleton className="h-4 w-36" />
          <Skeleton className="h-3 w-3/4" />
        </div>
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed border-border p-6">
          <Skeleton className="size-8" />
          <Skeleton className="h-3 w-40" />
          <Skeleton className="h-8 w-24" />
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {[0, 1].map((field) => (
            <div key={field} className="space-y-2">
              <Skeleton className="h-3 w-24" />
              <Skeleton className="h-8 w-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
