import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import type { ImperativePanelHandle } from "react-resizable-panels";
import { useResizeObserver } from "usehooks-ts";
import { useLatestRef } from "@/hooks/useLatestRef";
import {
  clampSecondaryPanelWidthPercent,
  useSecondaryPanelMinimum,
} from "./secondaryPanelSizing";
import {
  commitDraggedSecondaryPanelWidthAtom,
  resizingSecondaryPanelIdAtom,
  secondaryPanelDragCommitAtom,
  secondaryPanelWidthPercentAtom,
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
  const persistedWidthPercent = useAtomValue(secondaryPanelWidthPercentAtom);
  const dragCommit = useAtomValue(secondaryPanelDragCommitAtom);
  const commitDraggedWidth = useSetAtom(commitDraggedSecondaryPanelWidthAtom);
  const setResizingPanelId = useSetAtom(resizingSecondaryPanelIdAtom);
  const minimumSize = useSecondaryPanelMinimum();
  const minimumSizeRef = useLatestRef(minimumSize);
  const secondaryPanelRef = useRef<HTMLElement>(null!);
  const secondaryResizablePanelRef = useRef<ImperativePanelHandle | null>(null);
  const lastSecondaryPanelSizeRef = useRef(persistedWidthPercent);
  const appliedDragSequenceRef = useRef(dragCommit?.sequence ?? 0);

  const handleSecondaryPanelPointerResize = useCallback(
    (leadingFraction: number) => {
      secondaryResizablePanelRef.current?.resize(
        clampSecondaryPanelWidthPercent(
          (1 - leadingFraction) * 100,
          minimumSizeRef.current,
        ),
      );
    },
    [minimumSizeRef],
  );

  const handleSecondaryPanelDragging = useCallback(
    (isDragging: boolean) => {
      setResizingPanelId(isDragging ? panelId : null);

      if (!isDragging && lastSecondaryPanelSizeRef.current > 0) {
        commitDraggedWidth({
          panelId,
          widthPercent: clampSecondaryPanelWidthPercent(
            lastSecondaryPanelSizeRef.current,
            minimumSizeRef.current,
          ),
        });
      }
    },
    [commitDraggedWidth, minimumSizeRef, panelId, setResizingPanelId],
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
          lastSecondaryPanelSizeRef.current,
          minimumSizeRef.current,
        ),
      );
      onPanelWidthChange(
        secondaryPanelRef.current?.getBoundingClientRect().width,
      );
    } else {
      panel.collapse();
    }
  }, [isSecondaryPanelOpen, minimumSizeRef, onPanelWidthChange]);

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
          minimumSizeRef.current,
        ),
      );
    }
  }, [
    dragCommit,
    isConversationCollapsed,
    isSecondaryPanelOpen,
    minimumSizeRef,
    persistedWidthPercent,
    renderAsDrawer,
  ]);

  useResizeObserver({
    ref: secondaryPanelRef,
    onResize: ({ width }) => {
      onPanelWidthChange(
        width ?? secondaryPanelRef.current?.getBoundingClientRect().width,
      );
    },
  });

  const handleSecondaryPanelResize = useCallback<SecondaryPanelResizeHandler>(
    (size) => {
      if (size <= 0) {
        return;
      }

      lastSecondaryPanelSizeRef.current = size;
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
    resizeHitTargetRef,
    persistedWidthPercent,
    secondaryPanelRef,
    secondaryResizablePanelRef,
  };
}
