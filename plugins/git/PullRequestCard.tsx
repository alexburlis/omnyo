import {
  experimental_copyToClipboard,
  UrlLink,
  type ExperimentalThreadGitMergeMethod,
  type ExperimentalThreadGitPullRequestActions,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { isContainerContextMenuTarget } from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Icon } from "@/components/ui/icon";
import {
  ResourceContextMenu,
  ResourceOverflowMenuItems,
  type ResourceOverflowMenuItem,
} from "@/components/ui/resource-list";
import { cn } from "@/lib/utils";
import {
  GIT_TONE_TEXT_CLASS,
  MERGE_METHOD_LABEL,
  type GitPullRequestModel,
} from "./model";

const MERGE_METHODS: readonly ExperimentalThreadGitMergeMethod[] = [
  "merge",
  "squash",
  "rebase",
];

const ACTION_BUTTON_CLASS =
  "h-6 px-2 text-xs font-normal [&_[data-icon-root]]:size-3";

function buildPullRequestActionItems(
  actions: ExperimentalThreadGitPullRequestActions,
): ResourceOverflowMenuItem[] {
  const { isPending, markReady, merge, convertToDraft, mergeMethod } = actions;
  const items: ResourceOverflowMenuItem[] = [];

  if (markReady !== null) {
    items.push({
      label: "Mark ready",
      disabled: isPending,
      onSelect: markReady,
    });
  } else if (merge !== null) {
    for (const method of MERGE_METHODS) {
      items.push({
        label: MERGE_METHOD_LABEL[method].long,
        icon: method === mergeMethod ? "Check" : undefined,
        disabled: isPending,
        onSelect: () => merge(method),
      });
    }
  }

  if (convertToDraft !== null) {
    if (items.length > 0) items.push({ kind: "separator" });
    items.push({
      label: "Convert to draft",
      disabled: isPending,
      onSelect: convertToDraft,
    });
  }

  return items;
}

function PullRequestAction({
  actions,
  menuItems,
}: {
  actions: ExperimentalThreadGitPullRequestActions;
  menuItems: readonly ResourceOverflowMenuItem[];
}) {
  const { isPending, markReady, merge, convertToDraft, mergeMethod } = actions;

  if (markReady !== null) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={ACTION_BUTTON_CLASS}
        onClick={markReady}
      >
        Mark ready
      </Button>
    );
  }

  if (merge === null && convertToDraft === null) return null;

  return (
    <span className="flex items-center">
      {merge !== null ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isPending}
          className={cn(ACTION_BUTTON_CLASS, "rounded-r-none border-r-0")}
          onClick={() => merge(mergeMethod)}
        >
          {MERGE_METHOD_LABEL[mergeMethod].short}
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label="More pull request actions"
            className={cn(
              ACTION_BUTTON_CLASS,
              "w-6 px-0",
              merge !== null && "rounded-l-none",
            )}
          >
            <Icon name="ChevronDown" aria-hidden="true" className="size-3" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" mobileTitle="Pull request">
          <ResourceOverflowMenuItems items={menuItems} surface="dropdown" />
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
}

export function PullRequestCard({
  pullRequest,
  actions,
}: {
  pullRequest: GitPullRequestModel;
  actions: ExperimentalThreadGitPullRequestActions | null;
}) {
  const toneClass = GIT_TONE_TEXT_CLASS[pullRequest.tone];
  const prMenuItems = actions ? buildPullRequestActionItems(actions) : [];

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: "Open pull request",
      icon: "ExternalLink",
      onSelect: () => {
        window.open(pullRequest.url, "_blank", "noopener,noreferrer");
      },
    },
    {
      label: "Copy PR URL",
      icon: "Copy",
      onSelect: () =>
        void experimental_copyToClipboard({ text: pullRequest.url }),
    },
    {
      label: `Copy #${pullRequest.number}`,
      icon: "Copy",
      onSelect: () =>
        void experimental_copyToClipboard({ text: `#${pullRequest.number}` }),
    },
    ...(prMenuItems.length > 0
      ? ([{ kind: "separator" }, ...prMenuItems] as ResourceOverflowMenuItem[])
      : []),
  ];

  return (
    <ResourceContextMenu
      label={`Pull request #${pullRequest.number}`}
      items={contextMenuItems}
      shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
    >
      <div className="flex min-w-0 items-start gap-2.5 rounded-lg border border-border bg-surface-raised px-2.5 py-2.5 shadow-card">
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-state-hover">
          <Icon
            name={pullRequest.icon}
            aria-hidden="true"
            className={cn("size-3.5", toneClass)}
          />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <UrlLink
            href={pullRequest.url}
            target="_blank"
            rel="noreferrer"
            title={pullRequest.title}
            className="min-w-0 truncate text-xs font-medium text-foreground hover:underline"
          >
            <span className="text-muted-foreground tabular-nums">
              #{pullRequest.number}
            </span>{" "}
            {pullRequest.title}
          </UrlLink>
          <span
            className={cn(
              "inline-flex h-5 w-fit items-center gap-1.5 rounded-full bg-state-hover px-2 text-xs font-medium",
              toneClass,
            )}
          >
            <span
              aria-hidden="true"
              className="size-1.5 rounded-full bg-current"
            />
            {pullRequest.statusLabel}
          </span>
        </div>
        {actions !== null ? (
          <span className="shrink-0 self-center">
            <PullRequestAction actions={actions} menuItems={prMenuItems} />
          </span>
        ) : null}
      </div>
    </ResourceContextMenu>
  );
}
