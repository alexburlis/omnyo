import { useCallback, useContext, useEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import type { PanelImperativeHandle, PanelSize } from "react-resizable-panels";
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
  const secondaryResizablePanelRef = useRef<PanelImperativeHandle>(null);
  const lastSwipeWidthRef = useRef<number | null>(null);
  const lastReportedWidthRef = useRef<number | undefined>(undefined);
  const appliedDragSequenceRef = useRef(dragCommit?.sequence ?? 0);

  const resizeToPercent = useCallback(
    (percent: number) => {
      const clamped = clampSecondaryPanelWidthPercent(
        percent,
        getMinimumSize(),
      );

      secondaryResizablePanelRef.current?.resize(`${clamped}%`);
    },
    [getMinimumSize],
  );

  const handleSecondaryPanelDragging = useCallback(
    (isDragging: boolean) => {
      setResizingPanelId(isDragging ? panelId : null);
    },
    [panelId, setResizingPanelId],
  );

  const commitResize = useCallback(() => {
    // INVARIANT: Pointer release can precede the final ResizeObserver notification.
    const size = secondaryResizablePanelRef.current?.getSize().asPercentage;

    if (size !== undefined && size > 0) {
      commitDraggedWidth({
        widthAtom,
        panelId,
        widthPercent: clampSecondaryPanelWidthPercent(size, getMinimumSize()),
      });
    }
  }, [commitDraggedWidth, getMinimumSize, panelId, widthAtom]);

  const resizeHitTargetRef = usePanelResizeSnap({
    onResize: (leadingFraction) => resizeToPercent((1 - leadingFraction) * 100),
    onDragging: handleSecondaryPanelDragging,
    onCommit: commitResize,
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
      resizeToPercent(persistedWidthPercent);

      const nextWidth =
        secondaryPanelRef.current?.getBoundingClientRect().width;

      lastReportedWidthRef.current = nextWidth;
      onPanelWidthChange(nextWidth);
    } else {
      panel.collapse();
    }
  }, [
    resizeToPercent,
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

    if (isDragCommit) return;

    if (isSecondaryPanelOpen && !renderAsDrawer && !isConversationCollapsed) {
      resizeToPercent(persistedWidthPercent);
    }
  }, [
    dragCommit,
    resizeToPercent,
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

  const handleSecondaryPanelResize = useCallback(
    ({ asPercentage: size }: PanelSize) => {
      if (
        !Number.isFinite(size) ||
        size <= 0 ||
        lastSwipeWidthRef.current === size
      ) {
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

  return {
    handleSecondaryPanelResize,
    minimumSizeRef,
    resizeHitTargetRef,
    persistedWidthPercent,
    secondaryPanelRef,
    secondaryResizablePanelRef,
  };
}
