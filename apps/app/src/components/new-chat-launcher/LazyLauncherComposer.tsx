import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { defineSplit, SplitLoadFailure } from "@/lib/define-split";
import type { LauncherComposerProps } from "./LauncherComposer";

function LauncherComposerPlaceholder({
  retry,
  error,
}: LauncherComposerProps & { retry?: () => void; error?: Error }) {
  if (retry) return <SplitLoadFailure retry={retry} error={error} />;

  return (
    <div
      role="status"
      aria-label="Loading new chat"
      className="flex flex-col gap-3 p-4"
    >
      <Skeleton className="h-24 rounded-2xl" />
      {[8, 3].map((count) => (
        <div key={count} className="flex justify-center gap-1">
          {Array.from({ length: count }, (_, index) => (
            <Skeleton
              key={index}
              className="new-chat-tile aspect-square rounded-xl"
            />
          ))}
        </div>
      ))}
      <Skeleton className="mx-auto h-7 w-48 rounded-lg" />
    </div>
  );
}

export const LazyLauncherComposer = defineSplit<LauncherComposerProps>({
  id: "new-chat-launcher-composer",
  load: () =>
    import("./LauncherComposer").then((module) => module.LauncherComposer),
  loading: LauncherComposerPlaceholder,
  error: LauncherComposerPlaceholder,
});
