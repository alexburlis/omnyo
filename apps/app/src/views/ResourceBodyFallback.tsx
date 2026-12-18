import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { cn } from "@omnyo/shared-ui/lib/utils";

export const RESOURCE_PAGE_INLINE_INSET_CLASS =
  "px-4 @min-[22.5rem]/tools-pane:md:px-5";

export function ResourceBodyFallback() {
  return (
    <div className="@container/tools-pane h-full overflow-y-auto">
      <div
        className={cn(
          "mx-auto w-full max-w-5xl pb-4 pt-2",
          RESOURCE_PAGE_INLINE_INSET_CLASS,
        )}
      >
        <div className="space-y-2">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-24 w-full rounded-md" />
          <Skeleton className="h-24 w-full rounded-md" />
        </div>
      </div>
    </div>
  );
}
