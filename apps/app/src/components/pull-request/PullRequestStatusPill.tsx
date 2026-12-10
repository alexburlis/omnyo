import type { ThreadPullRequest } from "@omnyo/domain";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { getPullRequestStateDisplay } from "@/lib/pull-request-display";

export function PullRequestStateIcon({
  pullRequest,
  className,
}: {
  pullRequest: ThreadPullRequest;
  className?: string;
}) {
  const statusIcon = getPullRequestStateDisplay(pullRequest);

  return (
    <Icon
      name={statusIcon.icon}
      className={cn("size-4 shrink-0", statusIcon.className, className)}
      aria-hidden="true"
    />
  );
}
