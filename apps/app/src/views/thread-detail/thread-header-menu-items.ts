import type {
  ExperimentalThreadGit,
  PluginSidebarPullRequest,
  PluginThreadActionsInlineItem,
} from "@omnyo/plugin-sdk";
import type { ThreadPromptParentThreadSection } from "@/components/promptbox/banner/ThreadPromptContextBanner";
import { requestThreadOutline } from "@/components/thread/toc/thread-outline-request";

export const THREAD_HEADER_CHANGES_GROUP = "00_changes";

export const THREAD_HEADER_ACTIONS_GROUP = "0_header";

/** Sorts after every thread action group, so pane rows close the menu. */
export const PANE_MENU_GROUP = "\uffff_pane";

export type ReadyThreadHeaderGit = Extract<
  ExperimentalThreadGit,
  { status: "ready" }
>;

export interface ThreadHeaderExecutionHost {
  name: string;
  connected: boolean;
}

export interface ThreadHeaderLineageDestination {
  href: string;
  title: string;
}

function formatDiffSummaryDetail(
  fileCount: number,
  insertions: number,
  deletions: number,
): string {
  const filesLabel = `${fileCount} ${fileCount === 1 ? "file" : "files"}`;
  const parts: string[] = [];

  if (insertions > 0) parts.push(`+${insertions.toLocaleString()}`);

  if (deletions > 0) parts.push(`\u2212${deletions.toLocaleString()}`);

  return parts.length > 0 ? `${filesLabel} · ${parts.join(" ")}` : filesLabel;
}

function pullRequestMenuIcon(state: PluginSidebarPullRequest["state"]) {
  switch (state) {
    case "draft":
      return "GitPullRequestDraft" as const;
    case "merged":
      return "GitMerge" as const;
    case "closed":
      return "GitPullRequestClosed" as const;
    case "open":
    default:
      return "GitPullRequest" as const;
  }
}

export function buildThreadHeaderMenuItems({
  threadId,
  isCompactViewport,
  executionHost,
  git = null,
  lineageSource,
  lineageDestinations,
  navigate,
  requestShare,
  responsiveItems,
  paneItems,
}: {
  threadId: string;
  isCompactViewport: boolean;
  executionHost: ThreadHeaderExecutionHost | null;
  git?: ReadyThreadHeaderGit | null;
  lineageSource: ThreadPromptParentThreadSection | null;
  lineageDestinations: readonly ThreadHeaderLineageDestination[];
  navigate: (href: string) => void;
  requestShare?: () => void;
  responsiveItems: readonly PluginThreadActionsInlineItem[];
  /** The pane menu's rows; their group sorts after every thread group. */
  paneItems: readonly PluginThreadActionsInlineItem[];
}): PluginThreadActionsInlineItem[] {
  const items: PluginThreadActionsInlineItem[] = [];

  if (isCompactViewport && git !== null) {
    const workingCount = git.workingTree.fileCount;
    const comparisonChanges = git.comparison?.changes ?? null;

    const activeSummary =
      workingCount > 0 ? git.workingTree : comparisonChanges;

    const fileCount = activeSummary?.fileCount ?? 0;
    const aheadCount = git.comparison?.aheadCount ?? 0;

    if (fileCount > 0 || aheadCount > 0) {
      const detail =
        activeSummary && fileCount > 0
          ? formatDiffSummaryDetail(
              fileCount,
              activeSummary.insertions,
              activeSummary.deletions,
            )
          : `${aheadCount} ${aheadCount === 1 ? "commit" : "commits"} ahead`;

      items.push({
        key: "thread/review-changes",
        group: THREAD_HEADER_CHANGES_GROUP,
        action: {
          icon: "FileDiff",
          label: "Review changes",
          detail,
          run: () => {
            git.openDiffPanel();
          },
        },
      });
    }

    if (workingCount > 0 && git.commit !== null) {
      const commitFn = git.commit;
      items.push({
        key: "thread/commit-changes",
        group: THREAD_HEADER_CHANGES_GROUP,
        action: {
          icon: "GitCommit",
          label: "Commit changes…",
          detail: `${workingCount} modified`,
          run: () => {
            commitFn();
          },
        },
      });
    }

    if (git.pullRequest !== null) {
      const pr = git.pullRequest;
      items.push({
        key: "thread/open-pr",
        group: THREAD_HEADER_CHANGES_GROUP,
        action: {
          icon: pullRequestMenuIcon(pr.state),
          label: `Open PR #${pr.number}`,
          detail: pr.state,
          run: () => {
            window.open(pr.url, "_blank", "noopener,noreferrer");
          },
        },
      });
    }
  }

  if (isCompactViewport && executionHost !== null) {
    items.push({
      key: "thread/execution-host",
      group: THREAD_HEADER_ACTIONS_GROUP,
      action: {
        icon: "Laptop",
        label: `Runs on ${executionHost.name}`,
        detail: executionHost.connected ? "Connected" : "Disconnected",
        disabled: true,
        run: () => {},
      },
    });
  }

  items.push({
    key: "thread/outline",
    group: THREAD_HEADER_ACTIONS_GROUP,
    action: {
      icon: "ListView",
      label: "Jump to message…",
      run: () => {
        requestThreadOutline(threadId);
      },
    },
  });

  if (requestShare !== undefined) {
    items.push({
      key: "thread/share",
      group: THREAD_HEADER_ACTIONS_GROUP,
      action: {
        icon: "Share",
        label: "Share chat…",
        run: requestShare,
      },
    });
  }

  if (isCompactViewport) {
    items.push(
      ...buildLineageMenuItems(lineageSource, lineageDestinations, navigate),
    );
  }

  items.push(...responsiveItems, ...paneItems);

  return items;
}

function buildLineageMenuItems(
  source: ThreadPromptParentThreadSection | null,
  destinations: readonly ThreadHeaderLineageDestination[],
  navigate: (href: string) => void,
): PluginThreadActionsInlineItem[] {
  const items: PluginThreadActionsInlineItem[] = [];

  if (source?.relationship === "handoff") {
    items.push({
      key: "thread/continued-from",
      group: THREAD_HEADER_ACTIONS_GROUP,
      action: {
        icon: "ArrowTurnBackward",
        label: "Continued from",
        detail: source.parentThreadTitle,
        run: () => navigate(source.href),
      },
    });
  }

  const [destination] = destinations;

  if (destination === undefined) return items;

  items.push({
    key: "thread/continued-in",
    group: THREAD_HEADER_ACTIONS_GROUP,
    action:
      destinations.length === 1
        ? {
            icon: "ArrowTurnForward",
            label: "Continued in",
            detail: destination.title,
            run: () => navigate(destination.href),
          }
        : {
            icon: "ArrowTurnForward",
            label: "Continued in",
            detail: `${destinations.length} chats`,
            choices: {
              heading: "Continued in",
              items: destinations.map(({ href, title }) => ({
                id: href,
                label: title,
              })),
            },
            run: ({ value }) => {
              if (value !== undefined) navigate(value);
            },
          },
  });

  return items;
}
