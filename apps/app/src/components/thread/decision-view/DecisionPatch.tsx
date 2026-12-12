import { useMemo, type ReactNode } from "react";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  normalizeParsedDiffFile,
  parseGitDiffFiles,
  type ParsedGitDiffFile,
} from "@/components/git-diff/git-diff-parsing";
import { GitDiffCard } from "@/components/git-diff/GitDiffCard";
import type { DiffPresentation } from "@/components/code/code-rendering";

const UNIFIED_DIFF_PRESENTATION: DiffPresentation = {
  view: "unified",
  overflow: "scroll",
  showLineNumbers: true,
};

export interface DecisionPatchProps {
  patchText: string;
  workspaceRootPath?: string;
  className?: string;
  children: ReactNode;
}

export function parseDecisionPatch(patchText: string): ParsedGitDiffFile[] {
  return parseGitDiffFiles(patchText).map(normalizeParsedDiffFile);
}

export function DecisionPatch({
  patchText,
  workspaceRootPath,
  className,
  children,
}: DecisionPatchProps) {
  const files = useMemo(() => parseDecisionPatch(patchText), [patchText]);

  if (files.length === 0) return children;

  return (
    <div
      data-decision-diff-viewer="rich"
      className={cn("flex min-w-0 flex-col gap-2.5", className)}
    >
      {files.map((fileDiff, index) => (
        <GitDiffCard
          key={`${fileDiff.name}:${index}`}
          fileDiff={fileDiff}
          patchText={files.length === 1 ? patchText : undefined}
          presentation={UNIFIED_DIFF_PRESENTATION}
          filePathRoot={workspaceRootPath}
          cardClassName="overflow-hidden rounded-xl border border-(--material-line) bg-background"
        />
      ))}
    </div>
  );
}
