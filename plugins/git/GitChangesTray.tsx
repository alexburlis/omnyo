import { useMemo, useState, type ReactElement } from "react";
import {
  experimental_ThreadMergeBasePicker as ThreadMergeBasePicker,
  experimental_useThreadGit as useThreadGit,
  experimental_useThreadInspector as useThreadInspector,
  UrlLink,
} from "@omnyo/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { useIsCompactViewport } from "@/components/ui/hooks/use-compact-viewport";
import { Icon } from "@/components/ui/icon";
import { MetaChip } from "@/components/ui/meta-chip";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ChangeGroup } from "./ChangeGroup";
import { DiffTally } from "./DiffTally";
import { PullRequestCard } from "./PullRequestCard";
import {
  formatCount,
  pluralize,
  toGitHeaderModel,
  type GitChangeGroup,
  type GitFileRow,
  type GitSync,
  type ReadyThreadGit,
} from "./model";

function syncDescription(
  count: number,
  direction: "ahead" | "behind",
  baseBranch: string | null,
): string {
  const commits = pluralize(count, "commit", "commits");
  const base = baseBranch ?? "the base branch";

  return direction === "ahead"
    ? `${commits} on this branch that ${base} doesn’t have yet`
    : `${commits} on ${base} that this branch doesn’t have yet`;
}

function SyncChips({ sync }: { sync: GitSync }) {
  if (sync.aheadCount === 0 && sync.behindCount === 0) return null;

  return (
    <span className="flex shrink-0 items-center gap-1">
      {sync.aheadCount > 0 ? (
        <MetaChip
          icon="ArrowUp"
          label={formatCount(sync.aheadCount)}
          description={syncDescription(
            sync.aheadCount,
            "ahead",
            sync.baseBranch,
          )}
        />
      ) : null}
      {sync.behindCount > 0 ? (
        <MetaChip
          icon="ArrowDown"
          label={formatCount(sync.behindCount)}
          tone="attention"
          description={syncDescription(
            sync.behindCount,
            "behind",
            sync.baseBranch,
          )}
        />
      ) : null}
    </span>
  );
}

function groupDetail(group: GitChangeGroup, sync: GitSync): string {
  if (group.id === "committed" && sync.aheadCount > 0) {
    return `${pluralize(sync.aheadCount, "commit", "commits")} ahead of ${sync.baseBranch}`;
  }

  return formatCount(group.fileCount);
}

function CleanState({ sync }: { sync: GitSync }) {
  return (
    <div className="flex items-center gap-2.5 px-2 py-2">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-success/12 text-success-foreground">
        <Icon name="Check" aria-hidden="true" className="size-3.5" />
      </span>
      <div className="min-w-0">
        <p className="text-xs font-medium leading-5 text-foreground">
          Working tree clean
        </p>
        <p className="truncate text-xs leading-5 text-muted-foreground">
          {sync.state === "inSync"
            ? `Up to date with ${sync.baseBranch}`
            : "No uncommitted changes."}
        </p>
      </div>
    </div>
  );
}

function ChangesPopover({
  git,
  trigger,
}: {
  git: ReadyThreadGit;
  trigger: ReactElement;
}) {
  const model = useMemo(() => toGitHeaderModel(git), [git]);
  const [open, setOpen] = useState(false);
  const { commit } = git;

  const openFile = (file: GitFileRow) => {
    setOpen(false);
    git.openFile({ path: file.path, source: file.source });
  };

  const openDiffPanel = () => {
    setOpen(false);
    git.openDiffPanel();
  };

  const runCommit = (run: () => void) => {
    setOpen(false);
    run();
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="start"
        side="top"
        mobileTitle="Changes"
        className="flex w-96 max-w-[calc(100vw-1.5rem)] flex-col p-0"
      >
        <div className="flex min-w-0 items-center gap-2 border-b border-border/70 px-3 py-2 text-xs">
          <Icon
            name="GitBranch"
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span
            className="min-w-0 truncate font-medium text-foreground"
            title={model.branchLabel}
          >
            {model.branchLabel}
          </span>
          <span className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground">
            <SyncChips sync={model.sync} />
            {model.sync.baseBranch === null ? null : <span>into</span>}
            <ThreadMergeBasePicker align="end" />
          </span>
        </div>
        <div className="max-h-[min(60vh,22rem)] min-h-0 overflow-y-auto p-1.5">
          {model.pullRequest === null ? null : (
            <div className="px-0.5 pb-1.5">
              <PullRequestCard
                pullRequest={model.pullRequest}
                actions={git.pullRequestActions}
              />
            </div>
          )}
          {model.tree === "clean" ? <CleanState sync={model.sync} /> : null}
          {model.groups.map((group) => (
            <ChangeGroup
              key={group.id}
              group={group}
              detail={groupDetail(group, model.sync)}
              onOpenFile={openFile}
              onOpenDiffPanel={openDiffPanel}
            />
          ))}
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-border/70 px-2 py-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2 text-xs"
            onClick={openDiffPanel}
          >
            <Icon name="FileDiff" aria-hidden="true" className="size-3.5" />
            Review all changes
          </Button>
          {commit === null ? null : (
            <Button
              type="button"
              size="sm"
              className="h-7 px-3 text-xs"
              onClick={() => runCommit(commit)}
            >
              Ask chat to commit…
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function openPullRequest(git: ReadyThreadGit) {
  return git.pullRequest?.state === "open" || git.pullRequest?.state === "draft"
    ? git.pullRequest
    : null;
}

function ReadyGitTray({ git }: { git: ReadyThreadGit }) {
  const { commit, workingTree } = git;
  const pullRequest = openPullRequest(git);

  return (
    <div
      data-git-changes-tray=""
      className="flex min-h-[38px] w-full min-w-0 basis-full flex-wrap items-center gap-x-1 gap-y-0 border-b border-border-hairline pl-2 pr-2.5"
    >
      <ChangesPopover
        git={git}
        trigger={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="min-w-0 gap-1.5 px-2 font-normal text-muted-foreground hover:text-foreground"
          >
            <span className="truncate">
              {pluralize(workingTree.fileCount, "file", "files")} changed
            </span>
            <DiffTally
              tally={{
                insertions: workingTree.insertions,
                deletions: workingTree.deletions,
                complete: workingTree.lineStatsComplete,
              }}
            />
          </Button>
        }
      />
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="font-normal text-muted-foreground hover:text-foreground"
          aria-keyshortcuts="Meta+D"
          onClick={git.openDiffPanel}
        >
          View changes
        </Button>
        {pullRequest !== null ? (
          <Button
            asChild
            size="sm"
            variant="ghost"
            className="font-normal text-muted-foreground hover:text-foreground"
          >
            <UrlLink href={pullRequest.url} target="_blank" rel="noreferrer">
              View PR #{pullRequest.number}
            </UrlLink>
          </Button>
        ) : commit === null ? null : (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="font-normal text-muted-foreground hover:text-foreground"
            onClick={commit}
          >
            Ask chat to commit
          </Button>
        )}
      </div>
    </div>
  );
}

function ReadyGitChip({ git }: { git: ReadyThreadGit }) {
  const { workingTree } = git;
  const pullRequest = openPullRequest(git);

  return (
    <ChangesPopover
      git={git}
      trigger={
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-git-changes-chip=""
          className="h-7 min-w-0 gap-1.5 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
        >
          {workingTree.fileCount > 0 ? (
            <>
              <span className="truncate">
                {pluralize(workingTree.fileCount, "file", "files")}
              </span>
              <DiffTally
                tally={{
                  insertions: workingTree.insertions,
                  deletions: workingTree.deletions,
                  complete: workingTree.lineStatsComplete,
                }}
              />
            </>
          ) : (
            <span className="truncate">PR #{pullRequest?.number}</span>
          )}
        </Button>
      }
    />
  );
}

function useVisibleGit(): ReadyThreadGit | null {
  const git = useThreadGit();
  const { open, activeTab } = useThreadInspector();

  if (git?.status !== "ready" || (open && activeTab === "thread-info")) {
    return null;
  }

  return git.workingTree.fileCount === 0 && openPullRequest(git) === null
    ? null
    : git;
}

export function GitChangesTray() {
  const git = useVisibleGit();
  const compact = useIsCompactViewport();

  return git === null || !compact ? null : <ReadyGitTray git={git} />;
}

export function GitChangesChip() {
  const git = useVisibleGit();
  const compact = useIsCompactViewport();

  return git === null || compact ? null : <ReadyGitChip git={git} />;
}
