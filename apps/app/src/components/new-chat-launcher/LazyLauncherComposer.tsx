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
      <div className="grid gap-3 md:grid-cols-2">
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="hidden h-48 rounded-xl md:block" />
      </div>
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
