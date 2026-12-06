import { HugeiconsIcon } from "@hugeicons/react";
import {
  KanbanIcon,
  EyeIcon,
  Task01Icon,
  GitPullRequestIcon,
  GitPullRequestDraftIcon,
  GitMergeIcon,
  Rocket01Icon,
  InboxIcon,
  GitBranchIcon,
  CheckmarkCircle02Icon,
  Alert02Icon,
  FilterHorizontalIcon,
  PreferenceHorizontalIcon,
  ArrowUpRight01Icon,
  Cancel01Icon,
  DiamondIcon,
  ViewOffSlashIcon,
} from "@hugeicons/core-free-icons";

const glyphs = {
  kanban: KanbanIcon,
  review: EyeIcon,
  progress: Task01Icon,
  pr: GitPullRequestIcon,
  draft: GitPullRequestDraftIcon,
  merge: GitMergeIcon,
  live: Rocket01Icon,
  backlog: InboxIcon,
  branch: GitBranchIcon,
  check: CheckmarkCircle02Icon,
  alert: Alert02Icon,
  filter: FilterHorizontalIcon,
  display: PreferenceHorizontalIcon,
  external: ArrowUpRight01Icon,
  close: Cancel01Icon,
  milestone: DiamondIcon,
  hidden: ViewOffSlashIcon,
};

export type WorkGlyphName = keyof typeof glyphs;

export function WorkGlyph({
  name,
  className,
}: {
  name: WorkGlyphName;
  className?: string;
}) {
  return (
    <HugeiconsIcon
      icon={glyphs[name]}
      className={className}
      aria-hidden="true"
    />
  );
}
