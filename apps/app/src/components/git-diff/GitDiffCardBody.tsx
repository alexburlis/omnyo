import { DiffLoadingSkeleton } from "@/components/code/code-loading-skeletons";
import {
  type CSSProperties,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { FileContents } from "@pierre/diffs";
import type { GitDiffFileChangeKind } from "@omnyo/server-contract";
import type { ExperimentalDiffFullFileContents } from "@omnyo/plugin-sdk";
import { Button } from "@omnyo/shared-ui/button";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { DiffHost } from "@/components/code/DiffHost";
import type { DiffPresentation } from "@/components/code/code-rendering";
import {
  getWrappedImageIndex,
  ImageLightbox,
  IMAGE_TRANSPARENCY_CHECKER_STYLE,
} from "@/components/ui/image-lightbox.js";
import {
  buildFastInlineImageSources,
  buildFastLightboxImageUrl,
} from "@/lib/file-content-urls";
import { ErrorDetail } from "@/components/ui/error-detail";
import { formatErrorForDisplay } from "@/lib/http-error";
import { prefetchImageUrl } from "@/lib/image-prefetch";
import {
  formatGitDiffFileLabel,
  isPreviewableImagePath,
  isSvgGitDiffFile,
  normalizeGitDiffPath,
  type ParsedGitDiffFile,
} from "./git-diff-parsing";

export type DiffFileContentsResult =
  | { kind: "text"; file: FileContents }
  | { kind: "image"; dataUrl: string; sizeBytes: number };

export type RequestDiffFileContents = (
  path: string,
  side: "old" | "new",
) => Promise<DiffFileContentsResult | null>;

export interface DiffImageSizeStat {
  addedBytes: number | null;
  removedBytes: number | null;
}

export type GitDiffCardSvgDisplayMode = "preview" | "raw";

const GIT_DIFF_CARD_BODY_STYLE: CSSProperties = {
  contain: "layout paint style",
};

const GIT_DIFF_CARD_BODY_DEFERRED_STYLE: CSSProperties = {
  ...GIT_DIFF_CARD_BODY_STYLE,
  contentVisibility: "auto",
  containIntrinsicSize: "0 600px",
};

type DiffFileContentSource =
  | { kind: "empty"; path: string }
  | { kind: "request"; path: string; side: "old" | "new" };

interface DiffFileContentPlan {
  identity: string;
  old: DiffFileContentSource;
  new: DiffFileContentSource;
}

type DiffFileEnrichmentState =
  | { status: "idle" }
  | { status: "loading" }
  | {
      status: "ready";
      fullFileContents: ExperimentalDiffFullFileContents;
    }
  | {
      status: "ready-image";
      oldImageUrl: string | null;
      newImageUrl: string | null;
      oldSizeBytes: number | null;
      newSizeBytes: number | null;
    }
  | {
      status: "ready-svg";
      fullFileContents: ExperimentalDiffFullFileContents;
      oldImageUrl: string | null;
      newImageUrl: string | null;
    }
  | { status: "unavailable" }
  | { status: "error"; message: string };

type DiffContextExpansionStatus =
  | "unavailable"
  | "idle"
  | "prefetching"
  | "loading"
  | "ready"
  | "error";

interface DiffContextExpansionState {
  status: DiffContextExpansionStatus;
  /** The failure message while `status` is "error", otherwise null. */
  errorMessage: string | null;
  request: () => void;
}

function canExpandContextForChangeKind(
  changeKind: GitDiffFileChangeKind,
): boolean {
  return (
    changeKind === "modified" ||
    changeKind === "renamed" ||
    changeKind === "copied"
  );
}

function scheduleIdleWork(work: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(work, { timeout: 2_000 });

    return () => window.cancelIdleCallback(handle);
  }

  const handle = window.setTimeout(work, 200);

  return () => window.clearTimeout(handle);
}

function buildDiffFileContentPlan(
  fileDiff: ParsedGitDiffFile,
  changeKind: GitDiffFileChangeKind,
  patchText: string | undefined,
): DiffFileContentPlan {
  const currentPath = normalizeGitDiffPath(fileDiff.name) ?? fileDiff.name;
  const previousPath = normalizeGitDiffPath(fileDiff.prevName) ?? currentPath;

  const oldSource: DiffFileContentSource =
    changeKind === "added"
      ? { kind: "empty", path: currentPath }
      : {
          kind: "request",
          path: changeKind === "renamed" ? previousPath : currentPath,
          side: "old",
        };

  const newSource: DiffFileContentSource =
    changeKind === "deleted"
      ? { kind: "empty", path: currentPath }
      : { kind: "request", path: currentPath, side: "new" };

  const hunkIdentity = fileDiff.hunks
    .map(
      (hunk) =>
        `${hunk.hunkSpecs ?? ""}:${hunk.additionStart}:${hunk.additionCount}:${hunk.deletionStart}:${hunk.deletionCount}`,
    )
    .join("|");

  return {
    identity: [
      changeKind,
      describeDiffFileContentSource(oldSource),
      describeDiffFileContentSource(newSource),
      hunkIdentity,
      patchText ?? "",
      fileDiff.deletionLines.join(""),
      fileDiff.additionLines.join(""),
    ].join(":"),
    old: oldSource,
    new: newSource,
  };
}

function describeDiffFileContentSource(source: DiffFileContentSource): string {
  return source.kind === "empty"
    ? `empty:${source.path}`
    : `request:${source.side}:${source.path}`;
}

function resolveDiffFileContentSource(
  source: DiffFileContentSource,
  fetcher: RequestDiffFileContents,
): Promise<DiffFileContentsResult | null> {
  if (source.kind === "empty") {
    return Promise.resolve({
      kind: "text",
      file: { name: source.path, contents: "" },
    });
  }

  return fetcher(source.path, source.side);
}

function toDiffFullFileContents(
  oldFile: FileContents,
  newFile: FileContents,
): ExperimentalDiffFullFileContents {
  return {
    old: { path: oldFile.name, content: oldFile.contents },
    new: { path: newFile.name, content: newFile.contents },
  };
}

function isImagePreviewCard(
  fileDiff: ParsedGitDiffFile,
  onRequestFileContents: RequestDiffFileContents | undefined,
): boolean {
  return (
    fileDiff.hunks.length === 0 &&
    fileDiff.type !== "rename-pure" &&
    onRequestFileContents !== undefined &&
    isPreviewableImagePath(fileDiff.name)
  );
}

function isSvgPreviewCard(
  fileDiff: ParsedGitDiffFile,
  onRequestFileContents: RequestDiffFileContents | undefined,
): boolean {
  return (
    fileDiff.type !== "rename-pure" &&
    onRequestFileContents !== undefined &&
    isSvgGitDiffFile(fileDiff)
  );
}

function svgTextToDataUrl(contents: string): string | null {
  const trimmedContents = contents.trim();

  if (trimmedContents.length === 0) return null;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmedContents)}`;
}

interface UseGitDiffCardBodyArgs {
  fileDiff: ParsedGitDiffFile;
  changeKind: GitDiffFileChangeKind;
  onRequestFileContents: RequestDiffFileContents | undefined;
  patchText?: string;
}

interface GitDiffCardBodyState {
  enrichment: DiffFileEnrichmentState;
  fileDiff: ParsedGitDiffFile;
  fileDiffLabel: string;
  isImageCard: boolean;
  isSvgPreviewCard: boolean;
  shouldGateDeletedDiff: boolean;
  loadDeletedDiff: () => void;
  imageSizeStat: DiffImageSizeStat | null;
  contextExpansion: DiffContextExpansionState;
  fullFileContents: ExperimentalDiffFullFileContents | null;
  patchText: string | undefined;
}

type GitDiffCardMachineState = {
  deletedDiffLoaded: boolean;
  enrichment: DiffFileEnrichmentState;
  requestedByUser: boolean;
  autoRequested: boolean;
  fetchEpoch: number;
};

type GitDiffCardMachineAction =
  | { type: "reset" }
  | { type: "load-deleted-diff" }
  | { type: "prefetch-requested"; needsContentsToRender: boolean }
  | { type: "user-requested"; needsContentsToRender: boolean }
  | { type: "fetch-started" }
  | { type: "fetch-resolved"; enrichment: DiffFileEnrichmentState }
  | { type: "fetch-failed"; message: string }
  | { type: "fetch-cancelled" };

const INITIAL_GIT_DIFF_CARD_STATE: GitDiffCardMachineState = {
  deletedDiffLoaded: false,
  enrichment: { status: "idle" },
  requestedByUser: false,
  autoRequested: false,
  fetchEpoch: 0,
};

function gitDiffCardReducer(
  state: GitDiffCardMachineState,
  action: GitDiffCardMachineAction,
): GitDiffCardMachineState {
  switch (action.type) {
    case "reset":
      if (
        !state.deletedDiffLoaded &&
        state.enrichment.status === "idle" &&
        !state.requestedByUser &&
        !state.autoRequested &&
        state.fetchEpoch === 0
      ) {
        return state;
      }

      return INITIAL_GIT_DIFF_CARD_STATE;

    case "load-deleted-diff":
      if (state.deletedDiffLoaded) {
        return state;
      }

      return { ...state, deletedDiffLoaded: true };

    case "prefetch-requested":
      if (
        state.enrichment.status !== "idle" ||
        state.autoRequested ||
        state.fetchEpoch > 0
      ) {
        return state;
      }

      return {
        ...state,
        autoRequested: true,
        fetchEpoch: action.needsContentsToRender ? state.fetchEpoch : 1,
      };

    case "user-requested":
      switch (state.enrichment.status) {
        case "ready":
        case "ready-image":
        case "ready-svg":
        case "unavailable":
          return state;
        case "loading":
          return state.requestedByUser
            ? state
            : { ...state, requestedByUser: true };
        case "error":
          return {
            ...state,
            enrichment: { status: "idle" },
            requestedByUser: true,
            fetchEpoch: state.fetchEpoch + 1,
          };
        case "idle":
          return {
            ...state,
            requestedByUser: true,
            fetchEpoch: state.fetchEpoch > 0 ? state.fetchEpoch : 1,
          };
      }

    case "fetch-started":
      if (state.enrichment.status !== "idle") {
        return state;
      }

      return { ...state, enrichment: { status: "loading" } };

    case "fetch-resolved":
      if (state.enrichment.status !== "loading") {
        return state;
      }

      return { ...state, enrichment: action.enrichment };

    case "fetch-failed":
      if (state.enrichment.status !== "loading") {
        return state;
      }

      return {
        ...state,
        enrichment: { status: "error", message: action.message },
      };

    case "fetch-cancelled":
      if (state.enrichment.status !== "loading") {
        return state;
      }

      return { ...state, enrichment: { status: "idle" } };
  }
}

export function useGitDiffCardBody({
  fileDiff,
  changeKind,
  onRequestFileContents,
  patchText,
}: UseGitDiffCardBodyArgs): GitDiffCardBodyState {
  const isDeletedFile = changeKind === "deleted";
  const isImageCard = isImagePreviewCard(fileDiff, onRequestFileContents);
  const isSvgCard = isSvgPreviewCard(fileDiff, onRequestFileContents);

  const fileDiffLabel = useMemo(
    () => formatGitDiffFileLabel(fileDiff),
    [fileDiff],
  );

  const fileContentPlan = useMemo(
    () => buildDiffFileContentPlan(fileDiff, changeKind, patchText),
    [fileDiff, changeKind, patchText],
  );

  const fetcherRef = useRef(onRequestFileContents);
  useEffect(() => {
    fetcherRef.current = onRequestFileContents;
  });

  const [state, dispatch] = useReducer(
    gitDiffCardReducer,
    INITIAL_GIT_DIFF_CARD_STATE,
  );

  const completedOrActiveFetchKeyRef = useRef<string | null>(null);
  const isPointerCoarse = usePointerCoarse();
  useEffect(() => {
    completedOrActiveFetchKeyRef.current = null;
    dispatch({ type: "reset" });
  }, [fileContentPlan.identity, isImageCard, isSvgCard]);

  const shouldGateDeletedDiff =
    isDeletedFile && !isImageCard && !isSvgCard && !state.deletedDiffLoaded;

  const needsContentsToRender = isImageCard || isSvgCard;

  const canExpandContext =
    !needsContentsToRender &&
    onRequestFileContents !== undefined &&
    patchText !== undefined &&
    fileDiff.hunks.length > 0 &&
    canExpandContextForChangeKind(changeKind);

  const shouldFetchContents =
    !shouldGateDeletedDiff &&
    (needsContentsToRender || (canExpandContext && state.fetchEpoch > 0));

  useEffect(() => {
    if (
      isPointerCoarse ||
      shouldGateDeletedDiff ||
      !canExpandContext ||
      state.fetchEpoch > 0
    ) {
      return;
    }

    return scheduleIdleWork(() => {
      dispatch({ type: "prefetch-requested", needsContentsToRender });
    });
  }, [
    canExpandContext,
    isPointerCoarse,
    needsContentsToRender,
    shouldGateDeletedDiff,
    state.fetchEpoch,
  ]);

  const activeFetchEpoch =
    needsContentsToRender && state.fetchEpoch === 0 ? 0 : state.fetchEpoch;

  const fetchKey = `${fileContentPlan.identity}\0${String(isImageCard)}\0${String(isSvgCard)}\0${activeFetchEpoch}`;

  useEffect(() => {
    if (
      !shouldFetchContents ||
      completedOrActiveFetchKeyRef.current === fetchKey
    ) {
      return;
    }

    const fetcher = fetcherRef.current;

    if (!fetcher) return;

    let cancelled = false;
    let settled = false;
    completedOrActiveFetchKeyRef.current = fetchKey;
    dispatch({ type: "fetch-started" });

    void Promise.all([
      resolveDiffFileContentSource(fileContentPlan.old, fetcher),
      resolveDiffFileContentSource(fileContentPlan.new, fetcher),
    ])
      .then(([oldResult, newResult]) => {
        if (cancelled) return;
        settled = true;
        const oldImage = oldResult?.kind === "image" ? oldResult : null;
        const newImage = newResult?.kind === "image" ? newResult : null;

        if (oldImage !== null || newImage !== null) {
          dispatch({
            type: "fetch-resolved",
            enrichment: {
              status: "ready-image",
              oldImageUrl: oldImage?.dataUrl ?? null,
              newImageUrl: newImage?.dataUrl ?? null,
              oldSizeBytes: oldImage?.sizeBytes ?? null,
              newSizeBytes: newImage?.sizeBytes ?? null,
            },
          });

          return;
        }

        if (oldResult?.kind !== "text" || newResult?.kind !== "text") {
          dispatch({
            type: "fetch-resolved",
            enrichment: { status: "unavailable" },
          });

          return;
        }

        const fullFileContents = toDiffFullFileContents(
          oldResult.file,
          newResult.file,
        );

        if (isSvgCard) {
          dispatch({
            type: "fetch-resolved",
            enrichment: {
              status: "ready-svg",
              fullFileContents,
              oldImageUrl: svgTextToDataUrl(oldResult.file.contents),
              newImageUrl: svgTextToDataUrl(newResult.file.contents),
            },
          });

          return;
        }

        dispatch({
          type: "fetch-resolved",
          enrichment: {
            status: "ready",
            fullFileContents,
          },
        });
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        settled = true;

        dispatch({
          type: "fetch-failed",
          message: formatErrorForDisplay(cause, "No error message returned."),
        });
      });

    return () => {
      cancelled = true;

      if (!settled && completedOrActiveFetchKeyRef.current === fetchKey) {
        completedOrActiveFetchKeyRef.current = null;
        dispatch({ type: "fetch-cancelled" });
      }
    };
  }, [fetchKey, fileContentPlan, isSvgCard, shouldFetchContents]);

  const requestContextExpansion = useCallback(() => {
    dispatch({ type: "user-requested", needsContentsToRender });
  }, [needsContentsToRender]);

  const enrichmentState = state.enrichment;

  const contextExpansionStatus = getDiffContextExpansionStatus({
    canExpandContext,
    contextRequested: state.fetchEpoch > 0,
    enrichmentStatus: state.enrichment.status,
    isPrefetchedAutomatically: !isPointerCoarse,
    isRequestedByUser: state.requestedByUser,
  });

  const contextExpansion = useMemo<DiffContextExpansionState>(
    () => ({
      status: contextExpansionStatus,
      errorMessage:
        contextExpansionStatus === "error" && enrichmentState.status === "error"
          ? enrichmentState.message
          : null,
      request: requestContextExpansion,
    }),
    [contextExpansionStatus, enrichmentState, requestContextExpansion],
  );

  const fullFileContents =
    state.enrichment.status === "ready" ||
    state.enrichment.status === "ready-svg"
      ? state.enrichment.fullFileContents
      : null;

  const loadDeletedDiff = useCallback(() => {
    dispatch({ type: "load-deleted-diff" });
  }, []);

  const imageSizeStat =
    isImageCard && state.enrichment.status === "ready-image"
      ? getGitDiffCardImageSizeStat(state.enrichment, changeKind)
      : null;

  return {
    enrichment: state.enrichment,
    fileDiff,
    fileDiffLabel,
    isImageCard,
    isSvgPreviewCard: isSvgCard,
    shouldGateDeletedDiff,
    loadDeletedDiff,
    imageSizeStat,
    contextExpansion,
    fullFileContents,
    patchText,
  };
}

function getDiffContextExpansionStatus({
  canExpandContext,
  contextRequested,
  enrichmentStatus,
  isPrefetchedAutomatically,
  isRequestedByUser,
}: {
  canExpandContext: boolean;
  contextRequested: boolean;
  enrichmentStatus: DiffFileEnrichmentState["status"];
  isPrefetchedAutomatically: boolean;
  isRequestedByUser: boolean;
}): DiffContextExpansionStatus {
  if (!canExpandContext) return "unavailable";
  const loadingStatus = isRequestedByUser ? "loading" : "prefetching";

  switch (enrichmentStatus) {
    case "idle":
      if (contextRequested) return loadingStatus;

      return isPrefetchedAutomatically ? "prefetching" : "idle";
    case "loading":
      return loadingStatus;
    case "ready":
      return "ready";
    case "error":
      return "error";
    case "ready-image":
    case "ready-svg":
    case "unavailable":
      return "unavailable";
    default: {
      const _exhaustive: never = enrichmentStatus;

      return _exhaustive;
    }
  }
}

interface GitDiffCardImageSide {
  url: string;
  caption: string | null;
}

function buildGitDiffCardImageSides(
  oldImageUrl: string | null,
  newImageUrl: string | null,
): GitDiffCardImageSide[] {
  const showSideLabels = oldImageUrl !== null && newImageUrl !== null;
  const sides: GitDiffCardImageSide[] = [];

  if (oldImageUrl !== null) {
    sides.push({ url: oldImageUrl, caption: showSideLabels ? "Old" : null });
  }

  if (newImageUrl !== null) {
    sides.push({ url: newImageUrl, caption: showSideLabels ? "New" : null });
  }

  return sides;
}

function getGitDiffCardImageAlt(
  fileDiffLabel: string,
  side: GitDiffCardImageSide,
): string {
  return side.caption === null
    ? fileDiffLabel
    : `${fileDiffLabel} (${side.caption.toLowerCase()})`;
}

interface GitDiffCardImageBodyProps {
  enrichment: DiffFileEnrichmentState;
  fileDiffLabel: string;
  fitToFrame?: boolean;
}

export interface GitDiffCardImagePreview {
  oldImageUrl: string | null;
  newImageUrl: string | null;
}

function getGitDiffCardImageUrls(
  enrichment: DiffFileEnrichmentState,
): GitDiffCardImagePreview | null {
  if (
    enrichment.status !== "ready-image" &&
    enrichment.status !== "ready-svg"
  ) {
    return null;
  }

  return {
    oldImageUrl: enrichment.oldImageUrl,
    newImageUrl: enrichment.newImageUrl,
  };
}

export function getGitDiffCardImageSizeStat(
  preview: {
    oldSizeBytes: number | null;
    newSizeBytes: number | null;
  },
  changeKind: GitDiffFileChangeKind,
): DiffImageSizeStat | null {
  const addedBytes = changeKind === "deleted" ? null : preview.newSizeBytes;
  const removedBytes = changeKind === "added" ? null : preview.oldSizeBytes;

  if (addedBytes === null && removedBytes === null) return null;

  return { addedBytes, removedBytes };
}

interface GitDiffCardImagePreviewBodyProps {
  preview: GitDiffCardImagePreview;
  fileDiffLabel: string;
  fitToFrame?: boolean;
}

export function GitDiffCardImagePreviewBody({
  preview,
  fileDiffLabel,
  fitToFrame = false,
}: GitDiffCardImagePreviewBodyProps) {
  const [expandedImageIndex, setExpandedImageIndex] = useState<number | null>(
    null,
  );

  const imageSides = buildGitDiffCardImageSides(
    preview.oldImageUrl,
    preview.newImageUrl,
  );

  if (imageSides.length === 0) {
    return (
      <div className="px-3 py-3 text-xs text-muted-foreground">
        No preview available for this image.
      </div>
    );
  }

  const expandedImageSide =
    expandedImageIndex === null ? undefined : imageSides[expandedImageIndex];

  const stepExpandedImage = (direction: "previous" | "next") => {
    setExpandedImageIndex((currentIndex) =>
      currentIndex === null
        ? null
        : getWrappedImageIndex({
            currentIndex,
            direction,
            itemCount: imageSides.length,
          }),
    );
  };

  return (
    <>
      <div className="@container/diff-preview min-w-0">
        <div
          className={
            fitToFrame
              ? imageSides.length > 1
                ? "grid grid-cols-1 gap-3 px-3 py-3 @min-[32rem]/diff-preview:grid-cols-2"
                : "grid grid-cols-1 gap-3 px-3 py-3"
              : "flex flex-col items-start gap-3 px-3 py-3 @min-[32rem]/diff-preview:flex-row"
          }
        >
          {imageSides.map((side, index) => {
            const fast = buildFastInlineImageSources(side.url, "card");
            const lightboxSrc = buildFastLightboxImageUrl(side.url);

            return (
              <figure key={side.url} className="min-w-0 max-w-full">
                <button
                  type="button"
                  className={
                    fitToFrame
                      ? "flex h-64 w-full cursor-zoom-in items-center justify-center rounded-md border border-border bg-surface-recessed p-3"
                      : "block max-w-full cursor-zoom-in"
                  }
                  onPointerEnter={
                    fast ? () => prefetchImageUrl(lightboxSrc) : undefined
                  }
                  onPointerDown={
                    fast ? () => prefetchImageUrl(lightboxSrc) : undefined
                  }
                  onClick={() => setExpandedImageIndex(index)}
                >
                  <img
                    src={fast?.src ?? side.url}
                    srcSet={fast?.srcSet}
                    alt={getGitDiffCardImageAlt(fileDiffLabel, side)}
                    decoding="async"
                    style={IMAGE_TRANSPARENCY_CHECKER_STYLE}
                    className={
                      fitToFrame
                        ? "block h-full w-full object-contain"
                        : "block max-h-80 max-w-full rounded-md border border-border object-contain"
                    }
                  />
                </button>
                {side.caption !== null ? (
                  <figcaption className="mt-1 text-xs text-muted-foreground">
                    {side.caption}
                  </figcaption>
                ) : null}
              </figure>
            );
          })}
        </div>
      </div>
      <ImageLightbox
        title={`${fileDiffLabel} image preview`}
        imageSrc={
          expandedImageSide
            ? buildFastLightboxImageUrl(expandedImageSide.url)
            : null
        }
        fullResolutionSrc={expandedImageSide?.url ?? null}
        imageAlt={
          expandedImageSide
            ? getGitDiffCardImageAlt(fileDiffLabel, expandedImageSide)
            : fileDiffLabel
        }
        hasMultipleImages={imageSides.length > 1}
        onPrevious={() => stepExpandedImage("previous")}
        onNext={() => stepExpandedImage("next")}
        onClose={() => setExpandedImageIndex(null)}
      />
    </>
  );
}

function GitDiffCardImageBody({
  enrichment,
  fileDiffLabel,
  fitToFrame = false,
}: GitDiffCardImageBodyProps) {
  if (enrichment.status === "idle" || enrichment.status === "loading") {
    return <DiffLoadingSkeleton />;
  }

  if (enrichment.status === "error") {
    return (
      <div role="alert" className="space-y-1.5 px-3 py-3 text-xs">
        <p className="text-destructive-text">
          Couldn’t load this image’s preview.
        </p>
        <ErrorDetail text={enrichment.message} />
      </div>
    );
  }

  const preview = getGitDiffCardImageUrls(enrichment);

  if (preview === null) {
    return (
      <div className="px-3 py-3 text-xs text-muted-foreground">
        No preview available for this image.
      </div>
    );
  }

  return (
    <GitDiffCardImagePreviewBody
      preview={preview}
      fileDiffLabel={fileDiffLabel}
      fitToFrame={fitToFrame}
    />
  );
}

interface GitDiffCardSvgBodyProps {
  displayMode: GitDiffCardSvgDisplayMode;
  enrichment: DiffFileEnrichmentState;
  fileDiff: ParsedGitDiffFile;
  fileDiffLabel: string;
  patchText: string | undefined;
  fullFileContents: ExperimentalDiffFullFileContents | null;
  presentation: DiffPresentation;
  onSelectionAddToChat?: (text: string) => void;
}

function GitDiffCardSvgBody({
  displayMode,
  enrichment,
  fileDiff,
  fileDiffLabel,
  patchText,
  fullFileContents,
  presentation,
  onSelectionAddToChat,
}: GitDiffCardSvgBodyProps) {
  return displayMode === "preview" ? (
    <GitDiffCardImageBody
      enrichment={enrichment}
      fileDiffLabel={fileDiffLabel}
      fitToFrame
    />
  ) : (
    <DiffHost
      file={fileDiff}
      patchText={patchText}
      fullFileContents={fullFileContents}
      {...presentation}
      onSelectionAddToChat={onSelectionAddToChat}
    />
  );
}

interface GitDiffCardBodyProps {
  state: GitDiffCardBodyState;
  presentation: DiffPresentation;
  svgDisplayMode: GitDiffCardSvgDisplayMode;
  reservesCollapseGutter: boolean;
  defersOffscreenRendering: boolean;
  onSelectionAddToChat?: (text: string) => void;
}

export function GitDiffCardBody({
  state,
  presentation,
  svgDisplayMode,
  reservesCollapseGutter,
  defersOffscreenRendering,
  onSelectionAddToChat,
}: GitDiffCardBodyProps) {
  const {
    enrichment,
    fileDiff,
    fileDiffLabel,
    isImageCard,
    isSvgPreviewCard,
    shouldGateDeletedDiff,
    loadDeletedDiff,
    contextExpansion,
    fullFileContents,
    patchText,
  } = state;

  return (
    <div
      className="overflow-hidden rounded-b-2xl bg-background"
      style={
        defersOffscreenRendering
          ? GIT_DIFF_CARD_BODY_DEFERRED_STYLE
          : GIT_DIFF_CARD_BODY_STYLE
      }
    >
      {shouldGateDeletedDiff ? (
        <div className="flex items-center py-3 pl-2 pr-3 text-xs text-muted-foreground">
          {reservesCollapseGutter ? (
            <span aria-hidden className="w-8 shrink-0" />
          ) : null}
          <span className="pl-[1ch]">
            <span>This file was deleted.</span>{" "}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs underline underline-offset-4 hover:underline"
              onClick={loadDeletedDiff}
            >
              Load diff
            </Button>
          </span>
        </div>
      ) : isImageCard ? (
        <GitDiffCardImageBody
          enrichment={enrichment}
          fileDiffLabel={fileDiffLabel}
        />
      ) : isSvgPreviewCard ? (
        <GitDiffCardSvgBody
          displayMode={svgDisplayMode}
          enrichment={enrichment}
          fileDiff={fileDiff}
          fileDiffLabel={fileDiffLabel}
          patchText={patchText}
          fullFileContents={fullFileContents}
          presentation={presentation}
          onSelectionAddToChat={onSelectionAddToChat}
        />
      ) : (
        <>
          <DiffHost
            file={fileDiff}
            patchText={patchText}
            fullFileContents={fullFileContents}
            {...presentation}
            onSelectionAddToChat={onSelectionAddToChat}
          />
          <GitDiffCardContextExpansionFooter
            contextExpansion={contextExpansion}
            reservesCollapseGutter={reservesCollapseGutter}
          />
        </>
      )}
    </div>
  );
}

interface GitDiffCardContextExpansionFooterProps {
  contextExpansion: DiffContextExpansionState;
  reservesCollapseGutter: boolean;
}

function GitDiffCardContextExpansionFooter({
  contextExpansion,
  reservesCollapseGutter,
}: GitDiffCardContextExpansionFooterProps) {
  const { status, errorMessage, request } = contextExpansion;

  if (
    status === "unavailable" ||
    status === "ready" ||
    status === "prefetching"
  ) {
    return null;
  }

  if (status === "error") {
    return (
      <div
        role="alert"
        className="flex items-start py-2 pl-2 pr-3 text-xs text-muted-foreground"
      >
        {reservesCollapseGutter ? (
          <span aria-hidden className="w-8 shrink-0" />
        ) : null}
        <div className="min-w-0 flex-1 space-y-1.5 pl-[1ch]">
          <p>
            <span className="text-destructive-text">
              Couldn&apos;t load surrounding context.
            </span>{" "}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs underline underline-offset-4 hover:underline"
              onClick={request}
            >
              Retry
            </Button>
          </p>
          {errorMessage === null ? null : <ErrorDetail text={errorMessage} />}
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center py-2 pl-2 pr-3 text-xs text-muted-foreground">
      {reservesCollapseGutter ? (
        <span aria-hidden className="w-8 shrink-0" />
      ) : null}
      <span className="pl-[1ch]">
        {status === "loading" ? (
          <span role="status">Loading context…</span>
        ) : (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0 text-xs underline underline-offset-4 hover:underline"
            onClick={request}
          >
            Expand context
          </Button>
        )}
      </span>
    </div>
  );
}
