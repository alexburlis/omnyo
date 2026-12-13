import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useAtom, useStore } from "jotai";
import {
  DiffReview,
  type DraftSelection,
} from "@/components/git-diff/DiffReview";
import { DiffReviewLine } from "@/components/git-diff/diff-review-selection";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { DiffFileEntry, DiffPatchEntry } from "@omnyo/server-contract";
import type { DiffPresentation } from "@/components/code/code-rendering";
import type { WorkspaceDiffTarget } from "@omnyo/domain";
import type { RequestDiffFileContents } from "@/components/git-diff/GitDiffCardBody";
import {
  type DiffPatchState,
  type LoadDiffPatchPath,
  type RetryDiffPatchPath,
  useEnvironmentDiffPatches,
} from "@/hooks/queries/use-environment-diff-patches";
import { EmptyStateBlock } from "@omnyo/shared-ui/empty-state";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { DiffFileCard } from "./DiffFileCard";
import {
  diffFileCardStateAtomFamily,
  estimateCardHeight,
  resolveCardCollapsed,
  resolveDiffFileCardInitialState,
  useDiffFileCardCollapsedStates,
} from "./diffFilesStore";
import { filterDiffFilesByPath } from "./gitDiffPanelHelpers";

const DIFF_FILES_OVERSCAN = 4;

const DIFF_FILES_GAP_PX = 8;

interface DiffFilesPanelProps {
  empty: ReactNode;
  environmentId: string;
  mergeBaseRef: string | null;
  target: WorkspaceDiffTarget;
  diffIdentity: string;
  files: DiffFileEntry[];
  fileFilter: string;
  initialPatches: DiffPatchEntry[];
  filesUpdatedAt: number;
  presentation: DiffPresentation;
  filePathRoot?: string | null;
  isPanelOpen: boolean;
  isPlaceholderData?: boolean;
  scrollToPath?: string | null;
  onScrolledToPath?: () => void;
  onOpenFileInEditor?: (path: string) => void;
  onOpenFilePreview?: (path: string) => void;
  onRequestFileContents?: RequestDiffFileContents;
  onSelectionAddToChat?: (text: string) => void;
}

export function DiffFilesPanel({
  empty,
  environmentId,
  target,
  mergeBaseRef,
  diffIdentity,
  files,
  fileFilter,
  initialPatches,
  filesUpdatedAt,
  presentation,
  filePathRoot,
  isPanelOpen,
  isPlaceholderData,
  scrollToPath,
  onScrolledToPath,
  onOpenFileInEditor,
  onOpenFilePreview,
  onRequestFileContents,
  onSelectionAddToChat,
}: DiffFilesPanelProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const draft = useRef<DraftSelection>(null);
  const [canDraft, setCanDraft] = useState(false);
  const store = useStore();

  const {
    requestPaths,
    getPatchState,
    retry,
    loadPath,
    seedInitialPatches,
    prunePaths,
  } = useEnvironmentDiffPatches(environmentId, { target });

  useEffect(() => {
    if (initialPatches.length > 0) {
      seedInitialPatches(initialPatches);
    }
  }, [seedInitialPatches, initialPatches, filesUpdatedAt]);

  useEffect(() => {
    prunePaths(files.map((file) => file.path));
  }, [files, prunePaths]);

  const visibleFiles = useMemo(
    () => filterDiffFilesByPath(files, fileFilter),
    [files, fileFilter],
  );

  const collapsedByPath = useDiffFileCardCollapsedStates(
    diffIdentity,
    visibleFiles,
    files.length,
  );

  const isCardCollapsed = (entry: DiffFileEntry) =>
    collapsedByPath.get(entry.path) ?? false;

  const virtualizer = useVirtualizer({
    count: visibleFiles.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const entry = visibleFiles[index];

      if (!entry) {
        return 0;
      }

      return (
        estimateCardHeight({ entry, collapsed: isCardCollapsed(entry) }) +
        DIFF_FILES_GAP_PX
      );
    },
    getItemKey: (index) => {
      const entry = visibleFiles[index];

      if (!entry) {
        return index;
      }

      return `${isCardCollapsed(entry) ? "collapsed" : "expanded"}:${entry.path}`;
    },
    overscan: DIFF_FILES_OVERSCAN,
  });

  const virtualItems = virtualizer.getVirtualItems();

  const { startIndex, endIndex } = virtualizer.range ?? {
    startIndex: 0,
    endIndex: -1,
  };

  const { visiblePaths, overscanPaths } = useMemo(() => {
    const visible: string[] = [];
    const overscan: string[] = [];

    for (const item of virtualItems) {
      const entry = visibleFiles[item.index];

      if (!entry || entry.loadMode !== "auto") {
        continue;
      }

      if (item.index >= startIndex && item.index <= endIndex) {
        visible.push(entry.path);
      } else {
        overscan.push(entry.path);
      }
    }

    return { visiblePaths: visible, overscanPaths: overscan };
  }, [virtualItems, visibleFiles, startIndex, endIndex]);

  const visibleKey = visiblePaths.join("\n");
  const overscanKey = overscanPaths.join("\n");
  useEffect(() => {
    if (!isPanelOpen) {
      return;
    }

    requestPaths({ visible: visiblePaths, overscan: overscanPaths });
    // oxlint-disable-next-line react/exhaustive-deps
  }, [isPanelOpen, requestPaths, visibleKey, overscanKey, filesUpdatedAt]);

  useEffect(() => {
    if (!scrollToPath || isPlaceholderData) {
      return;
    }

    const index = visibleFiles.findIndex((file) => file.path === scrollToPath);

    if (index < 0) {
      return;
    }

    virtualizer.scrollToIndex(index, { align: "start" });
    onScrolledToPath?.();
  }, [
    scrollToPath,
    visibleFiles,
    isPlaceholderData,
    virtualizer,
    onScrolledToPath,
  ]);

  const review =
    isPanelOpen && !isPlaceholderData ? (
      <DiffReview
        ref={draft}
        onReady={setCanDraft}
        environmentId={environmentId}
        target={target}
        files={files}
        mergeBaseRef={mergeBaseRef}
        filesUpdatedAt={filesUpdatedAt}
        jump={(path) => {
          const index = visibleFiles.findIndex((file) => file.path === path);

          if (index < 0) return false;
          store.set(diffFileCardStateAtomFamily({ diffIdentity, path }), {
            collapsed: false,
          });
          virtualizer.scrollToIndex(index, { align: "start" });

          if (getPatchState(path).status === "idle") loadPath(path);
          requestAnimationFrame(() => {
            const row = scrollRef.current?.querySelector<HTMLElement>(
              '[data-index="' + index + '"]',
            );

            if (row?.dataset.path === path) row.focus({ preventScroll: true });
          });

          return true;
        }}
      />
    ) : null;

  if (files.length === 0)
    return (
      <>
        {review}
        {empty}
      </>
    );

  if (visibleFiles.length === 0) {
    return (
      <>
        {review}
        <div className={cn(PANEL_SCROLL_SLOT_CLASS, "px-4 pb-3")}>
          <EmptyStateBlock
            icon="Search"
            title={`No changed files match “${fileFilter.trim()}”`}
            description={`${files.length.toLocaleString()} ${files.length === 1 ? "file has" : "files have"} changes. Clear or change the filter to see them.`}
            className="py-14"
          />
        </div>
      </>
    );
  }

  return (
    <>
      {review}
      <div ref={scrollRef} className={cn(PANEL_SCROLL_SLOT_CLASS, "px-4 pb-3")}>
        <div
          className="relative w-full"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualItems.map((item) => {
            const entry = visibleFiles[item.index];

            if (!entry) {
              return null;
            }

            return (
              <div
                key={entry.path}
                data-index={item.index}
                data-path={entry.path}
                tabIndex={-1}
                ref={virtualizer.measureElement}
                className="absolute left-0 w-full"
                style={{
                  top: item.start,
                  paddingBottom: DIFF_FILES_GAP_PX,
                }}
              >
                <DiffReviewLine.Provider
                  value={
                    canDraft && review
                      ? (range) =>
                          draft.current?.open(
                            entry,
                            range,
                            getPatchState(entry.path),
                          )
                      : undefined
                  }
                >
                  <DiffFileRow
                    entry={entry}
                    diffIdentity={diffIdentity}
                    fileCount={files.length}
                    presentation={presentation}
                    filePathRoot={filePathRoot}
                    patchState={getPatchState(entry.path)}
                    loadPath={loadPath}
                    retry={retry}
                    onOpenFileInEditor={onOpenFileInEditor}
                    onOpenFilePreview={onOpenFilePreview}
                    onRequestFileContents={onRequestFileContents}
                    onSelectionAddToChat={onSelectionAddToChat}
                  />
                </DiffReviewLine.Provider>
              </div>
            );
          })}
        </div>
      </div>
    </>
  );
}

const PANEL_SCROLL_SLOT_CLASS =
  "min-h-0 flex-1 overflow-x-hidden overflow-y-auto";

interface DiffFileRowProps {
  entry: DiffFileEntry;
  diffIdentity: string;
  fileCount: number;
  presentation: DiffPresentation;
  filePathRoot?: string | null;
  patchState: DiffPatchState;
  loadPath: LoadDiffPatchPath;
  retry: RetryDiffPatchPath;
  onOpenFileInEditor?: (path: string) => void;
  onOpenFilePreview?: (path: string) => void;
  onRequestFileContents?: RequestDiffFileContents;
  onSelectionAddToChat?: (text: string) => void;
}

function DiffFileRow({
  entry,
  diffIdentity,
  fileCount,
  presentation,
  filePathRoot,
  patchState,
  loadPath,
  retry,
  onOpenFileInEditor,
  onOpenFilePreview,
  onRequestFileContents,
  onSelectionAddToChat,
}: DiffFileRowProps) {
  const stateAtom = useMemo(
    () => diffFileCardStateAtomFamily({ diffIdentity, path: entry.path }),
    [diffIdentity, entry.path],
  );

  const [cardState, setCardState] = useAtom(stateAtom);
  const collapsed = resolveCardCollapsed(cardState, entry, fileCount);

  const handleToggleCollapsed = useCallback(() => {
    setCardState((previous) => {
      const current =
        previous ?? resolveDiffFileCardInitialState({ entry, fileCount });

      return { ...current, collapsed: !current.collapsed };
    });
  }, [entry, fileCount, setCardState]);

  const handleLoadPatch = useCallback(() => {
    loadPath(entry.path);
  }, [entry.path, loadPath]);

  const handleRetry = useCallback(() => {
    retry(entry.path);
  }, [entry.path, retry]);

  return (
    <DiffFileCard
      entry={entry}
      presentation={presentation}
      filePathRoot={filePathRoot}
      isCollapsed={collapsed}
      onToggleCollapsed={handleToggleCollapsed}
      patchState={patchState}
      onLoadPatch={handleLoadPatch}
      onRetry={handleRetry}
      onOpenFileInEditor={onOpenFileInEditor}
      onOpenFilePreview={onOpenFilePreview}
      onRequestFileContents={onRequestFileContents}
      onSelectionAddToChat={onSelectionAddToChat}
    />
  );
}
