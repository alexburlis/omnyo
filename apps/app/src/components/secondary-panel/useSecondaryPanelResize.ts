import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
} from "react";
import { useAtomValue, useSetAtom } from "jotai";
import type { ImperativePanelHandle } from "react-resizable-panels";
import { useResizeObserver } from "usehooks-ts";
import {
  clampSecondaryPanelWidthPercent,
  DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS,
} from "./secondaryPanelSizing";
import { SecondaryPanelMinimumRefContext } from "./SecondaryPanelLayout";
import {
  commitDraggedSecondaryPanelWidthAtom,
  resizingSecondaryPanelIdAtom,
  secondaryPanelDragCommitAtom,
  SecondaryPanelWidthContext,
} from "./threadSecondaryPanelAtoms";
import { usePanelResizeSnap } from "./usePanelResizeSnap";

export type SecondaryPanelWidthChangeHandler = (
  width: number | undefined,
) => void;

type SecondaryPanelResizeHandler = (size: number) => void;

interface UseSecondaryPanelResizeArgs {
  isConversationCollapsed: boolean;
  isSecondaryPanelOpen: boolean;
  onPanelWidthChange: SecondaryPanelWidthChangeHandler;
  panelId: string;
  renderAsDrawer: boolean;
}

export function useSecondaryPanelResize({
  isConversationCollapsed,
  isSecondaryPanelOpen,
  onPanelWidthChange,
  panelId,
  renderAsDrawer,
}: UseSecondaryPanelResizeArgs) {
  const widthAtom = useContext(SecondaryPanelWidthContext);
  const persistedWidthPercent = useAtomValue(widthAtom);
  const dragCommit = useAtomValue(secondaryPanelDragCommitAtom);
  const commitDraggedWidth = useSetAtom(commitDraggedSecondaryPanelWidthAtom);
  const setResizingPanelId = useSetAtom(resizingSecondaryPanelIdAtom);
  const minimumSizeRef = useRef(DEFAULT_SECONDARY_PANEL_WIDTH_LIMITS);
  const liveMinimumSizeRef = useContext(SecondaryPanelMinimumRefContext);

  const getMinimumSize = useCallback(
    () => liveMinimumSizeRef?.current ?? minimumSizeRef.current,
    [liveMinimumSizeRef],
  );

  const secondaryPanelRef = useRef<HTMLElement>(null!);
  const secondaryResizablePanelRef = useRef<ImperativePanelHandle | null>(null);
  const lastSecondaryPanelSizeRef = useRef(persistedWidthPercent);
  const lastSwipeWidthRef = useRef<number | null>(null);
  const lastReportedWidthRef = useRef<number | undefined>(undefined);
  const appliedDragSequenceRef = useRef(dragCommit?.sequence ?? 0);

  const handleSecondaryPanelPointerResize = useCallback(
    (leadingFraction: number) => {
      secondaryResizablePanelRef.current?.resize(
        clampSecondaryPanelWidthPercent(
          (1 - leadingFraction) * 100,
          getMinimumSize(),
        ),
      );
    },
    [getMinimumSize],
  );

  const handleSecondaryPanelDragging = useCallback(
    (isDragging: boolean) => {
      setResizingPanelId(isDragging ? panelId : null);

      if (!isDragging && lastSecondaryPanelSizeRef.current > 0) {
        commitDraggedWidth({
          widthAtom,
          panelId,
          widthPercent: clampSecondaryPanelWidthPercent(
            lastSecondaryPanelSizeRef.current,
            getMinimumSize(),
          ),
        });
      }
    },
    [
      commitDraggedWidth,
      getMinimumSize,
      panelId,
      setResizingPanelId,
      widthAtom,
    ],
  );

  const resizeHitTargetRef = usePanelResizeSnap({
    onResize: handleSecondaryPanelPointerResize,
    onDragging: handleSecondaryPanelDragging,
  });

  useEffect(() => {
    return () => {
      setResizingPanelId((current) => (current === panelId ? null : current));
    };
  }, [panelId, setResizingPanelId]);

  const prevOpenRef = useRef(isSecondaryPanelOpen);
  useEffect(() => {
    if (prevOpenRef.current === isSecondaryPanelOpen) {
      return;
    }

    prevOpenRef.current = isSecondaryPanelOpen;

    const panel = secondaryResizablePanelRef.current;

    if (!panel) {
      return;
    }

    if (isSecondaryPanelOpen) {
      panel.expand(
        clampSecondaryPanelWidthPercent(
          persistedWidthPercent,
          getMinimumSize(),
        ),
      );

      const nextWidth =
        secondaryPanelRef.current?.getBoundingClientRect().width;

      lastReportedWidthRef.current = nextWidth;
      onPanelWidthChange(nextWidth);
    } else {
      panel.collapse();
    }
  }, [
    getMinimumSize,
    isSecondaryPanelOpen,
    onPanelWidthChange,
    persistedWidthPercent,
  ]);

  const appliedWidthPercentRef = useRef(persistedWidthPercent);
  useEffect(() => {
    if (appliedWidthPercentRef.current === persistedWidthPercent) {
      return;
    }

    appliedWidthPercentRef.current = persistedWidthPercent;

    const isDragCommit =
      dragCommit !== null &&
      dragCommit.sequence !== appliedDragSequenceRef.current &&
      dragCommit.widthPercent === persistedWidthPercent;

    if (dragCommit !== null) {
      appliedDragSequenceRef.current = dragCommit.sequence;
    }

    if (isDragCommit) {
      if (!isSecondaryPanelOpen) {
        lastSecondaryPanelSizeRef.current = persistedWidthPercent;
      }

      return;
    }

    lastSecondaryPanelSizeRef.current = persistedWidthPercent;

    if (isSecondaryPanelOpen && !renderAsDrawer && !isConversationCollapsed) {
      secondaryResizablePanelRef.current?.resize(
        clampSecondaryPanelWidthPercent(
          persistedWidthPercent,
          getMinimumSize(),
        ),
      );
    }
  }, [
    dragCommit,
    getMinimumSize,
    isConversationCollapsed,
    isSecondaryPanelOpen,
    persistedWidthPercent,
    renderAsDrawer,
  ]);

  useResizeObserver({
    ref: secondaryPanelRef,
    onResize: ({ width }) => {
      const nextWidth =
        width ?? secondaryPanelRef.current?.getBoundingClientRect().width;

      if (lastReportedWidthRef.current === nextWidth) {
        return;
      }

      lastReportedWidthRef.current = nextWidth;
      onPanelWidthChange(nextWidth);
    },
  });

  const handleSecondaryPanelResize = useCallback<SecondaryPanelResizeHandler>(
    (size) => {
      if (size <= 0) {
        return;
      }

      lastSecondaryPanelSizeRef.current = size;

      if (lastSwipeWidthRef.current === size) {
        return;
      }

      lastSwipeWidthRef.current = size;
      secondaryPanelRef.current?.style.setProperty(
        "--secondary-swipe-width",
        `${size}cqw`,
      );
    },
    [],
  );

  useLayoutEffect(() => {
    const panel =
      secondaryPanelRef.current?.closest<HTMLElement>("[data-panel]");

    const size = Number.parseFloat(panel?.style.flexGrow ?? "");

    if (Number.isFinite(size)) handleSecondaryPanelResize(size);
  }, [
    handleSecondaryPanelResize,
    isSecondaryPanelOpen,
    panelId,
    renderAsDrawer,
  ]);

  return {
    handleSecondaryPanelResize,
    minimumSizeRef,
    resizeHitTargetRef,
    persistedWidthPercent,
    secondaryPanelRef,
    secondaryResizablePanelRef,
  };
}
