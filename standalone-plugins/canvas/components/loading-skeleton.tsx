import { Skeleton } from "@omnyo/shared-ui/skeleton";

function NoteSkeleton() {
  return (
    <div className="cnv-loading-note">
      <Skeleton className="h-3 w-2/5" />
      <Skeleton className="mt-5 h-2 w-full" />
      <Skeleton className="mt-2 h-2 w-5/6" />
      <Skeleton className="mt-2 h-2 w-3/5" />
    </div>
  );
}

export function CanvasLoadingSkeleton({
  label = "board",
  variant = "board",
  rows = 3,
}: {
  label?: string;
  variant?: "board" | "overview" | "section" | "list" | "form" | "change" | "card";
  rows?: number;
}) {
  return (
    <div
      role="status"
      aria-label={`Loading ${label}`}
      aria-busy="true"
      className={`cnv-loading cnv-loading-${variant}`}
    >
      <span className="sr-only">Loading {label}…</span>
      <div aria-hidden="true">
        {variant === "list" ? (
          <div className="space-y-1">
            {Array.from({ length: rows }, (_, row) => (
              <div key={row} className="flex items-start gap-2 px-2 py-2">
                <Skeleton className="mt-0.5 size-4 shrink-0" />
                <div className="min-w-0 flex-1 space-y-2 py-1">
                  <Skeleton className={row === 1 ? "h-3 w-2/3" : "h-3 w-4/5"} />
                  <Skeleton className="h-2 w-2/5" />
                </div>
              </div>
            ))}
          </div>
        ) : variant === "form" ? (
          <div className="space-y-3 p-1">
            <Skeleton className="h-3 w-24" />
            {[0, 1, 2].map((row) => (
              <div
                key={row}
                className="flex items-center gap-3 rounded-lg border border-border p-3"
              >
                <Skeleton className="size-8 shrink-0 rounded-full" />
                <div className="flex-1 space-y-2">
                  <Skeleton className="h-3 w-2/3" />
                  <Skeleton className="h-2 w-1/2" />
                </div>
                <Skeleton className="h-7 w-16" />
              </div>
            ))}
          </div>
        ) : variant === "change" ? (
          <div className="grid gap-3">
            {[0, 1].map((side) => (
              <div key={side} className="space-y-3 rounded-lg border border-border p-3">
                <Skeleton className="h-2 w-14" />
                <Skeleton className="h-3 w-5/6" />
                <Skeleton className="h-3 w-3/5" />
              </div>
            ))}
          </div>
        ) : variant === "card" ? (
          <NoteSkeleton />
        ) : variant === "section" ? (
          <div className="cnv-loading-section-notes">
            <NoteSkeleton />
            <NoteSkeleton />
          </div>
        ) : (
          <>
            <div className="cnv-loading-toolbar">
              <Skeleton className="size-4" />
              <Skeleton className="h-3 w-28" />
              <Skeleton className="ml-auto size-6" />
              <Skeleton className="size-6" />
            </div>
            <div className="cnv-loading-boards">
              {(variant === "overview" ? [0, 1] : [0]).map((board) => (
                <div key={board} className="cnv-loading-board-frame">
                  <Skeleton className="mb-5 h-3 w-28" />
                  <div className="cnv-loading-section-notes">
                    <NoteSkeleton />
                    <NoteSkeleton />
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
