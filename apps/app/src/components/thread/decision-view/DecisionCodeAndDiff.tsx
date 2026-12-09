import { useMemo } from "react";
import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import type { TimelineFileChange, TimelineRow } from "@omnyo/server-contract";
import { GitDiffCard } from "@/components/git-diff/GitDiffCard";
import type { DiffPresentation } from "@/components/code/code-rendering";
import { TimelineFileDiffBlock } from "@/components/thread/timeline/TimelineFileDiffBlock";
import { highlightCommand } from "@/components/thread/timeline/TimelineCodeBlock";
import { CopyButton } from "@/components/ui/copy-button";
import { highlightMarkdownCode } from "@/components/ui/markdown-code-highlight";
import "@/components/ui/markdown-code-highlight.css";
import { cn } from "@omnyo/shared-ui/lib/utils";

const UNIFIED_DIFF_PRESENTATION: DiffPresentation = {
  view: "unified",
  overflow: "scroll",
  showLineNumbers: true,
};

export function looksLikeUnifiedDiff(text: string): boolean {
  const lines = text.split("\n");

  if (
    lines.some(
      (line) =>
        line.startsWith("diff --git ") ||
        /^@@\s+-\d+(?:,\d+)?\s+\+\d+(?:,\d+)?\s+@@/u.test(line),
    )
  ) {
    return true;
  }

  let diffLines = 0;

  for (const line of lines) {
    if (
      (line.startsWith("+") && !line.startsWith("+++")) ||
      (line.startsWith("-") && !line.startsWith("---"))
    ) {
      diffLines += 1;
    }
  }

  return diffLines >= 2;
}

export function detectCodeOrDiffLanguage(text: string): string | null {
  const trimmed = text.trim();

  if (trimmed === "") return null;

  if (looksLikeUnifiedDiff(trimmed)) return "diff";

  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    try {
      JSON.parse(trimmed);

      return "json";
    } catch {
      void trimmed;
    }
  }

  if (trimmed.startsWith("$ ") || trimmed.startsWith("#!/")) return "shell";

  if (
    /^\s*(?:import\s+.+\s+from\s+|export\s+(?:default\s+|const\s+|function\s+|type\s+|interface\s+)|interface\s+\w+|type\s+\w+\s*=|const\s+\w+|let\s+\w+|function\s+\w+)/mu.test(
      trimmed,
    )
  ) {
    return "ts";
  }

  if (
    /^\s*(?:def\s+\w+\(|class\s+\w+.*:|from\s+\w+\s+import\s+)/mu.test(trimmed)
  ) {
    return "python";
  }

  if (
    /^\s*(?:fn\s+\w+|pub\s+(?:fn|struct|enum)|impl\s+|use\s+\w+::)/mu.test(
      trimmed,
    )
  ) {
    return "rust";
  }

  if (
    /^\s*(?:SELECT|INSERT|UPDATE|DELETE|CREATE\s+TABLE|ALTER\s+TABLE)\b/iu.test(
      trimmed,
    )
  ) {
    return "sql";
  }

  return null;
}

function normalizeParsedDiffFile(file: FileDiffMetadata): FileDiffMetadata {
  const oldPath = file.prevName;
  const newPath = file.name;

  if (
    typeof oldPath === "string" &&
    oldPath.startsWith("a/") &&
    newPath.startsWith("b/")
  ) {
    const strippedOld = oldPath.slice(2);
    const strippedNew = newPath.slice(2);

    if (strippedOld === strippedNew) {
      return {
        ...file,
        name: strippedNew,
        prevName: undefined,
        type: "change",
      };
    }

    return {
      ...file,
      name: strippedNew,
      prevName: strippedOld,
    };
  }

  return file;
}

export function tryParseUnifiedDiffFiles(
  patchText: string,
): FileDiffMetadata[] | null {
  if (
    !patchText.includes("@@ ") ||
    (!patchText.includes("+++ ") && !patchText.includes("diff --git "))
  ) {
    return null;
  }

  try {
    const parsed = parsePatchFiles(patchText);

    const files = parsed
      .flatMap((entry) => entry.files)
      .map(normalizeParsedDiffFile);

    return files.length > 0 ? files : null;
  } catch {
    return null;
  }
}

export function selectFileChangeTimelineItems(
  rows: readonly TimelineRow[],
  itemId: string,
): TimelineFileChange[] {
  const exact: TimelineFileChange[] = [];
  const waiting: TimelineFileChange[] = [];

  const visit = (source: readonly TimelineRow[]) => {
    for (const row of source) {
      if (row.kind === "work" && row.workKind === "file-change") {
        if (row.callId === itemId) exact.push(row.change);
        else if (row.approvalStatus === "waiting_for_approval") {
          waiting.push(row.change);
        }
      }

      if (row.kind === "turn" && row.children !== null) visit(row.children);
    }
  };

  visit(rows);

  return exact.length > 0 ? exact : waiting;
}

export function DecisionHighlightedCode({
  code,
  language,
  label,
  className,
  showCopy = true,
  commandPrompt = false,
}: {
  code: string;
  language: string | null;
  label?: string;
  className?: string;
  showCopy?: boolean;
  commandPrompt?: boolean;
}) {
  const html = useMemo(() => {
    if (code.length > 128_000) return null;

    if (language === "shell" || language === "command") {
      return highlightCommand(code);
    }

    return highlightMarkdownCode({ code, language });
  }, [code, language]);

  return (
    <div
      data-decision-code-block={language ?? "plain"}
      className={cn(
        "min-w-0 max-w-full overflow-hidden rounded-xl border border-(--material-line) bg-surface-raised",
        className,
      )}
    >
      {label || showCopy ? (
        <div className="flex min-h-7 items-center justify-between gap-2 border-b border-border-hairline px-3 py-1">
          <span className="truncate font-mono text-[11px] text-muted-foreground">
            {label ?? language ?? "code"}
          </span>
          {showCopy ? <CopyButton text={code} label="Copy code" /> : null}
        </div>
      ) : null}
      <pre className="omnyo-code-highlight max-w-full overflow-x-auto px-3 py-2.5 font-mono text-xs leading-relaxed text-foreground">
        {commandPrompt ? (
          <span
            aria-hidden="true"
            className="mr-1.5 select-none text-subtle-foreground"
          >
            $
          </span>
        ) : null}
        {html === null ? (
          <code className="whitespace-pre">{code}</code>
        ) : (
          <code
            className={cn(
              "whitespace-pre",
              language ? `language-${language}` : "",
            )}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </pre>
    </div>
  );
}

export function DecisionDiffViewer({
  patchText,
  workspaceRootPath,
  className,
}: {
  patchText: string;
  workspaceRootPath?: string;
  className?: string;
}) {
  const files = useMemo(() => tryParseUnifiedDiffFiles(patchText), [patchText]);

  if (files !== null) {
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

  return (
    <DecisionHighlightedCode
      code={patchText}
      language="diff"
      label="diff"
      className={className}
    />
  );
}

export function DecisionFileChangesDiffList({
  changes,
  workspaceRootPath,
}: {
  changes: readonly TimelineFileChange[];
  workspaceRootPath?: string;
}) {
  if (changes.length === 0) return null;

  return (
    <div data-decision-file-diffs="" className="flex min-w-0 flex-col gap-2.5">
      {changes.map((change, index) => (
        <TimelineFileDiffBlock
          key={`${change.path}:${index}`}
          change={change}
          workspaceRootPath={workspaceRootPath}
        />
      ))}
    </div>
  );
}
