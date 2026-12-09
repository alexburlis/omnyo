import { Skeleton } from "@/components/ui/skeleton";
import { WORK_LIFECYCLE_STEPS } from "./copy";

export function WorkListSkeleton() {
  return (
    <div aria-hidden="true" className="space-y-5 py-1">
      {[0, 1, 2].map((group) => (
        <div key={group}>
          <div className="flex h-9 items-center gap-2 px-2">
            <Skeleton className="size-3 rounded-full" />
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-5" />
          </div>
          {[0, 1, 2].map((row) => (
            <div
              key={row}
              className="flex h-9 items-center gap-2 px-2 pointer-coarse:h-11"
            >
              <Skeleton className="size-2 shrink-0 rounded-full" />
              <Skeleton className={row === 1 ? "h-3 w-2/5" : "h-3 w-1/3"} />
              <span className="flex-1" />
              <Skeleton className="h-3 w-14" />
              <Skeleton className="hidden h-3 w-20 sm:block" />
              <Skeleton className="size-5 shrink-0 rounded-full" />
              <Skeleton className="h-3 w-8" />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

export function WorkInspectorSkeleton({ title }: { title?: string }) {
  return (
    <div className="min-h-0 border-l border-border bg-card">
      <div
        aria-hidden="true"
        className="flex h-12 items-center gap-2 border-b border-border-hairline px-4"
      >
        <Skeleton className="size-3 rounded-full" />
        <Skeleton className="h-3 w-20" />
        <span className="flex-1" />
        <Skeleton className="size-6 rounded-md" />
        <Skeleton className="size-6 rounded-md" />
      </div>
      <div className="space-y-5 p-4">
        {title ? (
          <p className="text-lg font-semibold leading-snug">{title}</p>
        ) : (
          <Skeleton aria-hidden="true" className="h-5 w-4/5" />
        )}
        <div aria-hidden="true" className="space-y-5">
          <div className="flex items-center gap-2">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="h-3 w-24" />
            <Skeleton className="h-3 w-20" />
          </div>
          <Skeleton className="h-7 w-36 rounded-md" />
          <div className="flex items-center gap-1">
            {WORK_LIFECYCLE_STEPS.map((step) => (
              <Skeleton key={step} className="h-2 flex-1 rounded-full" />
            ))}
          </div>
          <div className="flex gap-1 rounded-lg bg-muted p-1">
            {[0, 1, 2, 3].map((tab) => (
              <Skeleton key={tab} className="h-6 flex-1 rounded-md" />
            ))}
          </div>
          {[0, 1, 2].map((entry) => (
            <div key={entry} className="flex gap-3">
              <Skeleton className="size-6 shrink-0 rounded-full" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-3 w-1/2" />
                <Skeleton className="h-3 w-full" />
                <Skeleton className="h-3 w-3/4" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
