import { type RefObject, useEffect, useRef, useState } from "react";
import { Button } from "@omnyo/shared-ui/button";
import {
  COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
  COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
  COARSE_POINTER_TEXT_SM_CLASS,
} from "@omnyo/shared-ui/coarse-pointer-sizing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { Input } from "@omnyo/shared-ui/input";
import { Skeleton } from "@omnyo/shared-ui/skeleton";
import { DiffStatsTally } from "@/components/ui/diff-stats-tally.js";
import {
  formatChangeSummary,
  renderChangeSummary,
} from "@/components/workspace/workspace-change-summary";
import {
  getNextCodeOverflowMode,
  type CodeOverflowMode,
  type CodeOverflowModeChangeHandler,
} from "@/lib/code-overflow-mode";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import type { GitDiffStats } from "../git-diff/git-diff-parsing";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";

const GIT_DIFF_SELECTOR_MENU_MIN_WIDTH = "20rem";

const GIT_DIFF_SELECTOR_MENU_MIN_WIDTH_PX = 320;

const GIT_DIFF_SELECTOR_MENU_WIDTH_STEP_PX = 32;

function latchSelectorMenuWidth(width: number): number {
  return width > GIT_DIFF_SELECTOR_MENU_MIN_WIDTH_PX ? width : 0;
}

function sameSelectorMenuWidthBucket(
  previousWidth: number,
  nextWidth: number,
): boolean {
  const prevLatched = latchSelectorMenuWidth(previousWidth);
  const nextLatched = latchSelectorMenuWidth(nextWidth);

  if (prevLatched === 0 || nextLatched === 0) {
    return prevLatched === nextLatched;
  }

  return (
    Math.floor(prevLatched / GIT_DIFF_SELECTOR_MENU_WIDTH_STEP_PX) ===
    Math.floor(nextLatched / GIT_DIFF_SELECTOR_MENU_WIDTH_STEP_PX)
  );
}

function measureContentBoxWidth(element: HTMLElement): number {
  const style = window.getComputedStyle(element);

  const paddingX =
    (Number.parseFloat(style.paddingLeft) || 0) +
    (Number.parseFloat(style.paddingRight) || 0);

  return Math.max(0, element.clientWidth - paddingX);
}

export type GitDiffDisplayMode = "unified" | "split";

export type GitDiffDisplayModeChangeHandler = (
  mode: GitDiffDisplayMode,
) => void;

export interface GitDiffSelectionOption {
  value: string;
  label: string;
  monoPrefix?: string;
}

interface GitDiffSelectorProps {
  value: string;
  options: readonly GitDiffSelectionOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  panelRef: RefObject<HTMLDivElement | null>;
}

function GitDiffSelector({
  value,
  options,
  onChange,
  disabled,
  panelRef,
}: GitDiffSelectorProps) {
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [menuPanelWidthPx, setMenuPanelWidthPx] = useState(0);

  useEffect(() => {
    if (!isMenuOpen || typeof ResizeObserver === "undefined") {
      return;
    }

    const panel = panelRef.current;

    if (panel === null) {
      return;
    }

    const observer = new ResizeObserver(([entry]) => {
      const nextWidth =
        entry?.contentBoxSize?.[0]?.inlineSize ??
        entry?.contentRect?.width ??
        measureContentBoxWidth(panel);

      setMenuPanelWidthPx((previousWidth) =>
        sameSelectorMenuWidthBucket(previousWidth, nextWidth)
          ? previousWidth
          : latchSelectorMenuWidth(nextWidth),
      );
    });

    observer.observe(panel, { box: "content-box" });

    return () => observer.disconnect();
  }, [isMenuOpen, panelRef]);

  const selectedOption = options.find((option) => option.value === value);
  const selectedLabel = selectedOption?.label ?? value;
  const selectedMonoPrefix = selectedOption?.monoPrefix;

  return (
    <DropdownMenu
      open={isMenuOpen}
      onOpenChange={(open) => {
        if (open && panelRef.current !== null) {
          setMenuPanelWidthPx(
            latchSelectorMenuWidth(measureContentBoxWidth(panelRef.current)),
          );
        }

        setIsMenuOpen(open);
      }}
    >
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          className={cn(
            "h-8 w-full min-w-0 justify-between gap-2 rounded-lg border border-border bg-transparent px-2.5 font-normal max-md:pointer-coarse:h-10",
            COARSE_POINTER_TEXT_SM_CLASS,
            disabled && "opacity-60",
          )}
        >
          <span className="flex min-w-0 items-baseline gap-2">
            {selectedMonoPrefix ? (
              <span className="shrink-0 font-mono text-muted-foreground">
                {selectedMonoPrefix}
              </span>
            ) : null}
            <span className="truncate">{selectedLabel}</span>
          </span>
          <Icon
            name="ChevronDown"
            className={cn(
              COARSE_POINTER_COMPACT_ICON_SIZE_SHRINK_CLASS,
              "text-muted-foreground",
            )}
          />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="min-w-[var(--radix-dropdown-menu-trigger-width)]"
        style={{
          maxWidth: `min(var(--radix-popper-available-width), max(${GIT_DIFF_SELECTOR_MENU_MIN_WIDTH}, ${menuPanelWidthPx}px))`,
        }}
      >
        {options.map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() => onChange(option.value)}
            className="flex items-center justify-between gap-2"
          >
            <span
              className="flex min-w-0 items-baseline gap-2"
              title={
                option.monoPrefix
                  ? `${option.monoPrefix} ${option.label}`
                  : option.label
              }
            >
              {option.monoPrefix ? (
                <span className="shrink-0 font-mono text-muted-foreground">
                  {option.monoPrefix}
                </span>
              ) : null}
              <span className="truncate">{option.label}</span>
            </span>
            <Icon
              name="Check"
              className={cn(
                COARSE_POINTER_COMPACT_ICON_SIZE_CLASS,
                option.value === value ? "opacity-100" : "opacity-0",
              )}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface GitDiffFileFilterInputProps {
  value: string;
  onChange: (value: string | null) => void;
}

function GitDiffFileFilterInput({
  value,
  onChange,
}: GitDiffFileFilterInputProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const isPointerCoarse = usePointerCoarse();

  useEffect(() => {
    if (!isPointerCoarse) {
      inputRef.current?.focus();
    }
  }, [isPointerCoarse]);

  return (
    <div className="relative mt-2">
      <span className="pointer-events-none absolute inset-y-0 left-2.25 flex w-8 items-center justify-center text-muted-foreground">
        <Icon name="Filter" className="size-3.5" />
      </span>
      <Input
        ref={inputRef}
        aria-label="Filter changed files by path"
        autoCapitalize="off"
        autoCorrect="off"
        spellCheck={false}
        className={cn(
          "h-8 rounded-lg border-border pl-12 pr-8 pointer-coarse:pr-10 text-xs focus-visible:ring-0 max-md:pointer-coarse:h-10 max-md:pointer-coarse:text-base",
        )}
        placeholder="Filter files, e.g. *.md, docs/**, !*.test.ts"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onChange(null);
          }
        }}
      />
      {value ? (
        <button
          type="button"
          className={cn(
            "absolute right-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:text-foreground pointer-coarse:size-9",
            FOCUS_RING_CLASS,
          )}
          aria-label="Clear file filter"
          onClick={() => {
            onChange("");
            inputRef.current?.focus();
          }}
        >
          <Icon name="X" className={COARSE_POINTER_COMPACT_ICON_SIZE_CLASS} />
        </button>
      ) : null}
    </div>
  );
}

interface GitDiffToolbarProps {
  selectionValue: string;
  selectionOptions: readonly GitDiffSelectionOption[];
  onSelectionChange: (value: string) => void;
  isSelectorDisabled: boolean;

  stats: GitDiffStats;
  isStatsLoading: boolean;
  totalFilesCount: number;
  isTruncated: boolean;

  fileFilter: string | null;
  onFileFilterChange: (value: string | null) => void;

  areAllFilesCollapsed: boolean;
  isCollapseAllDisabled: boolean;
  onToggleAllCollapsed: () => void;

  displayMode: GitDiffDisplayMode;
  onDisplayModeChange: GitDiffDisplayModeChangeHandler;

  lineOverflowMode: CodeOverflowMode;
  onLineOverflowModeChange: CodeOverflowModeChangeHandler;
}

export function GitDiffToolbar({
  selectionValue,
  selectionOptions,
  onSelectionChange,
  isSelectorDisabled,
  stats,
  isStatsLoading,
  totalFilesCount,
  isTruncated,
  fileFilter,
  onFileFilterChange,
  areAllFilesCollapsed,
  isCollapseAllDisabled,
  onToggleAllCollapsed,
  displayMode,
  onDisplayModeChange,
  lineOverflowMode,
  onLineOverflowModeChange,
}: GitDiffToolbarProps) {
  const rootRef = useRef<HTMLDivElement>(null);

  const changeTally = { ...stats, lineStatsComplete: true };
  const completeSummary = formatChangeSummary(changeTally);
  const truncatedFilesLabel = `${stats.filesCount}+ file${stats.filesCount === 1 ? "" : "s"}`;
  const hasShownLineChanges = stats.insertions > 0 || stats.deletions > 0;
  const isFiltering = Boolean(fileFilter?.trim());
  const filteredFilesLabel = `${stats.filesCount} of ${totalFilesCount}${isTruncated ? "+" : ""} files`;

  const fileFilterLabel =
    fileFilter === null ? "Filter files" : "Close file filter";

  const collapseAllLabel = areAllFilesCollapsed
    ? "Expand all files"
    : "Collapse all files";

  const lineOverflowLabel =
    lineOverflowMode === "wrap" ? "Disable diff line wrap" : "Wrap diff lines";

  return (
    <div ref={rootRef} className="@container/git-diff-toolbar px-4 pb-3 pt-3">
      <div
        className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2"
        data-testid="git-diff-toolbar-layout"
      >
        <div
          className="min-w-0 basis-48 grow-[999]"
          data-testid="git-diff-toolbar-selector-slot"
        >
          <GitDiffSelector
            value={selectionValue}
            options={selectionOptions}
            onChange={onSelectionChange}
            disabled={isSelectorDisabled}
            panelRef={rootRef}
          />
        </div>
        <div
          className="flex min-w-0 flex-1 basis-auto items-center gap-3 @max-[23rem]/git-diff-toolbar:flex-wrap @max-[23rem]/git-diff-toolbar:gap-y-2"
          data-testid="git-diff-toolbar-details"
        >
          <span
            className={cn(
              "min-w-0 shrink truncate pl-2.5 text-muted-foreground",
              COARSE_POINTER_TEXT_SM_CLASS,
            )}
            data-testid="git-diff-toolbar-summary"
            title={
              isFiltering
                ? `${stats.filesCount} of ${totalFilesCount}${isTruncated ? "+" : ""} changed files match the filter`
                : isTruncated
                  ? `Showing the first ${stats.filesCount} changed file${stats.filesCount === 1 ? "" : "s"}; shown slice: ${stats.insertions} insertion${stats.insertions === 1 ? "" : "s"}, ${stats.deletions} deletion${stats.deletions === 1 ? "" : "s"}`
                  : completeSummary
            }
          >
            {isStatsLoading ? (
              <Skeleton
                role="status"
                aria-label="Loading changes"
                className="inline-block h-3 w-24 rounded-sm align-middle"
              />
            ) : isFiltering ? (
              <>
                {filteredFilesLabel}
                {hasShownLineChanges ? (
                  <>
                    {" · "}
                    <DiffStatsTally
                      insertions={stats.insertions}
                      deletions={stats.deletions}
                    />
                  </>
                ) : null}
              </>
            ) : isTruncated ? (
              <>
                {truncatedFilesLabel}
                {hasShownLineChanges ? (
                  <>
                    {" · shown "}
                    <DiffStatsTally
                      insertions={stats.insertions}
                      deletions={stats.deletions}
                    />
                  </>
                ) : null}
              </>
            ) : (
              renderChangeSummary(changeTally)
            )}
          </span>
          <div
            className="ml-auto flex min-w-0 shrink-0 items-center justify-end gap-1"
            data-testid="git-diff-toolbar-actions"
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
                    "text-muted-foreground",
                  )}
                  onClick={() =>
                    onFileFilterChange(fileFilter === null ? "" : null)
                  }
                  aria-label={fileFilterLabel}
                  aria-pressed={fileFilter !== null}
                >
                  <Icon name="Filter" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{fileFilterLabel}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
                    "text-muted-foreground",
                  )}
                  onClick={onToggleAllCollapsed}
                  disabled={isCollapseAllDisabled}
                  aria-label={collapseAllLabel}
                >
                  {areAllFilesCollapsed ? (
                    <Icon name="ChevronsDown" />
                  ) : (
                    <Icon name="ChevronsUp" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>{collapseAllLabel}</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn(
                    COARSE_POINTER_COMPACT_ICON_BUTTON_CLASS,
                    "text-muted-foreground",
                  )}
                  onClick={() =>
                    onLineOverflowModeChange(
                      getNextCodeOverflowMode(lineOverflowMode),
                    )
                  }
                  aria-label={lineOverflowLabel}
                  aria-pressed={lineOverflowMode === "wrap"}
                >
                  <Icon name="TextWrap" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{lineOverflowLabel}</TooltipContent>
            </Tooltip>
            <SegmentedControl
              value={displayMode}
              onValueChange={onDisplayModeChange}
              size="sm"
              ariaLabel="Diff view mode"
              options={[
                {
                  value: "unified",
                  label: null,
                  icon: "Rows2",
                  ariaLabel: "Stacked diff view",
                  title: "Stacked diff view",
                },
                {
                  value: "split",
                  label: null,
                  icon: "Columns2",
                  ariaLabel: "Split diff view",
                  title: "Split diff view",
                },
              ]}
            />
          </div>
        </div>
      </div>
      {fileFilter !== null ? (
        <GitDiffFileFilterInput
          value={fileFilter}
          onChange={onFileFilterChange}
        />
      ) : null}
    </div>
  );
}
