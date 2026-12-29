import {
  type CSSProperties,
  type FocusEventHandler,
  type MouseEventHandler,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  horizontalListSortingStrategy,
  SortableContext,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Button } from "@omnyo/shared-ui/button";
import { Icon } from "@omnyo/shared-ui/icon";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { isHttpOrHttpsUrl } from "@/lib/in-app-browser-link-preference";
import { openUrlInExternalBrowser } from "@/lib/url-open-routing";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { truncateMenuLabel } from "@omnyo/shared-ui/menu-styles";
import { FileContextMenuItems } from "@/components/ui/file-context-menu-items";
import { TabCloseMenuItems } from "@/components/ui/tab-context-menu-items";
import { WebLinkContextMenuItems } from "@/components/ui/web-link-context-menu-items";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  OverflowFade,
  type OverflowFadeTone,
} from "@/components/ui/overflow-fade";
import { TabPill } from "@/components/ui/tab-pill";
import { useDragClickSuppression } from "@omnyo/shared-ui/use-drag-click-suppression";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  getSortableDropAnimation,
  getSortableTransition,
  usePrefersReducedMotion,
} from "@omnyo/shared-ui/motion";
import {
  MACOS_APP_REGION_NO_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
} from "@/lib/omnyo-desktop";
import type {
  SecondaryPanelRenderableTab,
  SecondaryPanelTabReorderHandler,
} from "./secondaryPanelTab";

const CHEVRON_SCROLL_STEP_PX = 140;

const TAB_STRIP_SCROLL_BUTTON_CLASS =
  "h-7 w-5 rounded-md p-0 [&_[data-icon-root]]:size-3.5 max-md:pointer-coarse:h-9 max-md:pointer-coarse:w-9 max-md:pointer-coarse:[&_[data-icon-root]]:size-5";

const EDGE_EPSILON_PX = 1;

class InertTouchSensor extends TouchSensor {
  static override setup(): () => void {
    return () => {};
  }
}

interface TabStripOverflowState {
  hasOverflow: boolean;
  canScrollLeft: boolean;
  canScrollRight: boolean;
}

const INITIAL_OVERFLOW_STATE: TabStripOverflowState = {
  hasOverflow: false,
  canScrollLeft: false,
  canScrollRight: false,
};

const LABEL_DROP_MAX_ROW_WIDTH_PX = 256;

type TabStripLabelMode = "all-labels" | "active-label" | "icons";

const NARROWER_LABEL_MODE: Record<TabStripLabelMode, TabStripLabelMode | null> =
  {
    "all-labels": "active-label",
    "active-label": "icons",
    icons: null,
  };

const WIDER_LABEL_MODE: Record<TabStripLabelMode, TabStripLabelMode | null> = {
  "all-labels": null,
  "active-label": "all-labels",
  icons: "active-label",
};

function showsTabIconOnly(
  labelMode: TabStripLabelMode,
  tab: SecondaryPanelRenderableTab,
  isActive: boolean,
): boolean {
  if (tab.leadingVisual === null || tab.leadingVisual === undefined) {
    return false;
  }

  return labelMode === "icons" || (labelMode === "active-label" && !isActive);
}

function readTrailingFreeSpace(
  strip: HTMLElement,
  row: HTMLElement | null,
  cachedPaddingRight: number | null,
): { freeSpace: number; paddingRight: number } {
  const lastItem = row?.lastElementChild ?? null;

  if (row === null || lastItem === null) {
    return { freeSpace: 0, paddingRight: cachedPaddingRight ?? 0 };
  }

  const paddingRight =
    cachedPaddingRight ??
    (Number.parseFloat(window.getComputedStyle(row).paddingRight) || 0);

  const rowRect = row.getBoundingClientRect();
  const lastRect = lastItem.getBoundingClientRect();

  return {
    freeSpace: Math.max(0, rowRect.right - paddingRight - lastRect.right),
    paddingRight,
  };
}

interface IconSlotLayout {
  pitch: number;
  viewportWidth: number;
}

function measureIconSlotLayout(
  stripWidth: number,
  trailingFreeSpace: number,
  content: HTMLElement,
  scrollButtons: readonly (HTMLElement | null)[],
): IconSlotLayout | null {
  const items = Array.from(
    content.querySelectorAll<HTMLElement>(
      ":scope > [data-secondary-panel-tab]",
    ),
  );

  const [first, second] = items;

  if (first === undefined || second === undefined) {
    return null;
  }

  const pillWidth = first.offsetWidth;
  const pitch = second.offsetLeft - first.offsetLeft;

  if (
    pillWidth <= 0 ||
    pitch <= pillWidth ||
    items.some((item) => item.offsetWidth !== pillWidth)
  ) {
    return null;
  }

  const gap = pitch - pillWidth;

  const scrollButtonsWidth = scrollButtons.reduce(
    (total, button) => total + (button?.offsetWidth ?? 0),
    0,
  );

  const availableWidth = stripWidth + trailingFreeSpace - scrollButtonsWidth;

  const wholeSlots = Math.max(1, Math.floor((availableWidth + gap) / pitch));

  return { pitch, viewportWidth: wholeSlots * pitch - gap };
}

export interface SecondaryPanelTabStripProps {
  tone?: OverflowFadeTone;
  activeTabId: string | null;
  tabs: readonly SecondaryPanelRenderableTab[];
  onBeginTabDrag?: (
    tabId: string,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  onReorderTab: SecondaryPanelTabReorderHandler;
  usesDesktopChrome: boolean;
  isPanelOpen: boolean;
}

export type SecondaryPanelTabCloseScope = "self" | "others" | "right";

export function secondaryPanelTabsToClose(
  tabs: readonly SecondaryPanelRenderableTab[],
  tabId: string,
  scope: SecondaryPanelTabCloseScope,
): SecondaryPanelRenderableTab[] {
  const index = tabs.findIndex((tab) => tab.tab.id === tabId);

  if (index === -1) {
    return [];
  }

  const candidates =
    scope === "self"
      ? tabs.slice(index, index + 1)
      : scope === "right"
        ? tabs.slice(index + 1)
        : tabs.filter((tab) => tab.tab.id !== tabId);

  return candidates.filter((tab) => !tab.isPinned);
}

interface SortablePanelTabProps {
  iconOnly: boolean;
  isActive: boolean;
  activeTabRef: RefObject<HTMLDivElement | null>;
  contextMenuDisabled: boolean;
  dragDisabled: boolean;
  noDragClass: string | null;
  onCloseTabs: (tabId: string, scope: SecondaryPanelTabCloseScope) => void;
  tabs: readonly SecondaryPanelRenderableTab[];
  onBeginTabDrag?: (
    tabId: string,
    event: ReactPointerEvent<HTMLElement>,
  ) => void;
  tab: SecondaryPanelRenderableTab;
}

export function SecondaryPanelTabStrip({
  activeTabId,
  tabs,
  onBeginTabDrag,
  onReorderTab,
  usesDesktopChrome,
  isPanelOpen,
  tone = "sidebar",
}: SecondaryPanelTabStripProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const leftScrollButtonRef = useRef<HTMLButtonElement>(null);
  const rightScrollButtonRef = useRef<HTMLButtonElement>(null);

  const [overflow, setOverflow] = useState<TabStripOverflowState>(
    INITIAL_OVERFLOW_STATE,
  );

  const [labelMode, setLabelMode] = useState<TabStripLabelMode>("all-labels");
  const labelModeRef = useRef<TabStripLabelMode>("all-labels");

  const labelModeWidthsRef = useRef<Partial<Record<TabStripLabelMode, number>>>(
    {},
  );

  const labelSignature = useMemo(
    () =>
      JSON.stringify([
        activeTabId,
        tabs.map((tab) => [tab.tab.id, tab.label, tab.statusLabel]),
      ]),
    [activeTabId, tabs],
  );

  const [iconSlotLayout, setIconSlotLayout] = useState<IconSlotLayout | null>(
    null,
  );

  const iconSlotPitchRef = useRef<number | null>(null);
  const labelSignatureRef = useRef(labelSignature);
  const maxScrollLeftRef = useRef(0);
  const hasOverflowRef = useRef(false);
  const viewportWidthRef = useRef<number | null>(null);
  const scrollFrameRef = useRef<number | null>(null);
  const measureFrameRef = useRef<number | null>(null);
  const pendingResizeWidthsRef = useRef(new Map<Element, number>());

  const cachedRowPaddingRightRef = useRef<{
    row: HTMLElement;
    paddingRight: number;
  } | null>(null);

  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);

  const {
    beginDragClickSuppression,
    clearDragClickSuppressionSoon,
    consumeDragClickSuppression,
  } = useDragClickSuppression();

  const dragDisabled = tabs.length < 2;

  const mouseSensor = useSensor(MouseSensor, {
    activationConstraint: { distance: 4 },
  });

  const touchSensor = useSensor(
    isPanelOpen && !dragDisabled ? TouchSensor : InertTouchSensor,
    { activationConstraint: { delay: 200, tolerance: 6 } },
  );

  const sensors = useSensors(mouseSensor, touchSensor);
  const reducedMotion = usePrefersReducedMotion();

  const dropAnimation = useMemo(
    () => getSortableDropAnimation(reducedMotion),
    [reducedMotion],
  );

  const tabIds = useMemo(() => tabs.map((tab) => tab.tab.id), [tabs]);

  const draggingTab =
    draggingTabId === null
      ? null
      : (tabs.find((tab) => tab.tab.id === draggingTabId) ?? null);

  const applyEdgeFlags = useCallback((scrollLeftOverride?: number) => {
    const viewport = viewportRef.current;

    if (viewport === null) {
      return;
    }

    const maxScrollLeft = maxScrollLeftRef.current;
    const hasOverflow = hasOverflowRef.current;
    const isScrollable = hasOverflow && maxScrollLeft > EDGE_EPSILON_PX;
    const scrollLeft = scrollLeftOverride ?? viewport.scrollLeft;
    const canScrollLeft = isScrollable && scrollLeft > EDGE_EPSILON_PX;

    const canScrollRight =
      isScrollable && scrollLeft < maxScrollLeft - EDGE_EPSILON_PX;

    setOverflow((prev) =>
      prev.hasOverflow === hasOverflow &&
      prev.canScrollLeft === canScrollLeft &&
      prev.canScrollRight === canScrollRight
        ? prev
        : { hasOverflow, canScrollLeft, canScrollRight },
    );
  }, []);

  const measureCapacity = useCallback(
    (entryWidths?: ReadonlyMap<Element, number>) => {
      const strip = stripRef.current;
      const viewport = viewportRef.current;
      const content = contentRef.current;

      if (strip === null || viewport === null || content === null) {
        return;
      }

      const row = strip.parentElement;
      const mode = labelModeRef.current;

      const stripWidth = entryWidths?.get(strip) ?? strip.clientWidth;

      const rowWidth =
        row === null
          ? Number.POSITIVE_INFINITY
          : (entryWidths?.get(row) ?? row.clientWidth);

      const contentScrollWidth = content.scrollWidth;
      const hasOverflow = contentScrollWidth > stripWidth + EDGE_EPSILON_PX;
      const viewportWidth = entryWidths?.get(viewport) ?? viewport.clientWidth;
      const viewportScrollWidth = hasOverflow ? viewport.scrollWidth : 0;

      const currentScrollLeft = viewport.scrollLeft;
      const widerMode = WIDER_LABEL_MODE[mode];

      const needsTrailingSpace =
        (hasOverflow && mode === "icons") ||
        (rowWidth < LABEL_DROP_MAX_ROW_WIDTH_PX &&
          contentScrollWidth <= stripWidth + EDGE_EPSILON_PX &&
          widerMode !== null);

      let trailingFreeSpace = 0;

      if (needsTrailingSpace) {
        const cachedPadding =
          row !== null && cachedRowPaddingRightRef.current?.row === row
            ? cachedRowPaddingRightRef.current.paddingRight
            : null;

        const measured = readTrailingFreeSpace(strip, row, cachedPadding);
        trailingFreeSpace = measured.freeSpace;

        if (row !== null) {
          cachedRowPaddingRightRef.current = {
            row,
            paddingRight: measured.paddingRight,
          };
        }
      }

      const nextIconSlotLayout =
        hasOverflow && mode === "icons"
          ? measureIconSlotLayout(stripWidth, trailingFreeSpace, content, [
              leftScrollButtonRef.current,
              rightScrollButtonRef.current,
            ])
          : null;

      const effectiveViewportWidth =
        nextIconSlotLayout?.viewportWidth ?? viewportWidth;

      const effectiveMaxScrollLeft = hasOverflow
        ? Math.max(0, viewportScrollWidth - effectiveViewportWidth)
        : 0;

      const overflowStarted = !hasOverflowRef.current && hasOverflow;
      let nextScrollLeft = currentScrollLeft;
      const activeTabElement = activeTabRef.current;

      if (
        activeTabElement !== null &&
        ((viewportWidthRef.current !== null &&
          viewportWidthRef.current !== effectiveViewportWidth) ||
          overflowStarted)
      ) {
        const activeLeft = activeTabElement.offsetLeft - content.offsetLeft;
        const activeRight = activeLeft + activeTabElement.offsetWidth;

        if (activeLeft < currentScrollLeft) {
          nextScrollLeft = Math.max(0, activeLeft);
        } else if (activeRight > currentScrollLeft + effectiveViewportWidth) {
          nextScrollLeft = Math.min(
            effectiveMaxScrollLeft,
            activeRight - effectiveViewportWidth,
          );
        }
      }

      labelModeWidthsRef.current[mode] = contentScrollWidth;

      let nextLabelMode: TabStripLabelMode | null = null;

      if (rowWidth >= LABEL_DROP_MAX_ROW_WIDTH_PX) {
        if (mode !== "all-labels") {
          nextLabelMode = "all-labels";
        }
      } else if (contentScrollWidth > stripWidth + EDGE_EPSILON_PX) {
        nextLabelMode = NARROWER_LABEL_MODE[mode];
      } else if (widerMode !== null) {
        const widerRequiredWidth = labelModeWidthsRef.current[widerMode];

        const availableWidth = stripWidth + trailingFreeSpace - EDGE_EPSILON_PX;

        if (
          widerRequiredWidth === undefined ||
          widerRequiredWidth <= availableWidth
        ) {
          nextLabelMode = widerMode;
        }
      }

      hasOverflowRef.current = hasOverflow;
      maxScrollLeftRef.current = effectiveMaxScrollLeft;
      viewportWidthRef.current = effectiveViewportWidth;

      if (nextScrollLeft !== currentScrollLeft) {
        viewport.scrollLeft = nextScrollLeft;
      }

      iconSlotPitchRef.current = nextIconSlotLayout?.pitch ?? null;
      setIconSlotLayout((prev) =>
        prev?.pitch === nextIconSlotLayout?.pitch &&
        prev?.viewportWidth === nextIconSlotLayout?.viewportWidth
          ? prev
          : nextIconSlotLayout,
      );
      applyEdgeFlags(nextScrollLeft);

      if (nextLabelMode !== null && nextLabelMode !== mode) {
        setLabelMode(nextLabelMode);
      }
    },
    [applyEdgeFlags],
  );

  useLayoutEffect(() => {
    labelModeRef.current = labelMode;

    if (labelSignatureRef.current !== labelSignature) {
      labelSignatureRef.current = labelSignature;
      labelModeWidthsRef.current = {};

      if (labelMode !== "all-labels") {
        setLabelMode("all-labels");

        return;
      }
    }

    measureCapacity();
  }, [labelMode, labelSignature, measureCapacity]);

  useEffect(() => {
    const viewport = viewportRef.current;

    if (viewport === null) {
      return;
    }

    const handleScroll = () => {
      if (scrollFrameRef.current !== null) {
        return;
      }

      scrollFrameRef.current = window.requestAnimationFrame(() => {
        scrollFrameRef.current = null;
        applyEdgeFlags();
      });
    };

    viewport.addEventListener("scroll", handleScroll, { passive: true });
    const pendingResizeWidths = pendingResizeWidthsRef.current;

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const inlineSize =
          entry.borderBoxSize?.[0]?.inlineSize ?? entry.contentRect?.width;

        if (typeof inlineSize === "number") {
          pendingResizeWidths.set(entry.target, inlineSize);
        }
      }

      if (measureFrameRef.current !== null) {
        return;
      }

      measureFrameRef.current = window.requestAnimationFrame(() => {
        measureFrameRef.current = null;
        cachedRowPaddingRightRef.current = null;

        const widths =
          pendingResizeWidths.size > 0
            ? new Map(pendingResizeWidths)
            : undefined;

        pendingResizeWidths.clear();
        measureCapacity(widths);
      });
    });

    if (stripRef.current !== null) {
      resizeObserver.observe(stripRef.current);

      if (stripRef.current.parentElement !== null) {
        resizeObserver.observe(stripRef.current.parentElement);
      }
    }

    resizeObserver.observe(viewport);

    for (const button of [
      leftScrollButtonRef.current,
      rightScrollButtonRef.current,
    ]) {
      if (button !== null) {
        resizeObserver.observe(button);
      }
    }

    if (contentRef.current !== null) {
      resizeObserver.observe(contentRef.current);
    }

    return () => {
      viewport.removeEventListener("scroll", handleScroll);
      resizeObserver.disconnect();

      if (scrollFrameRef.current !== null) {
        window.cancelAnimationFrame(scrollFrameRef.current);
        scrollFrameRef.current = null;
      }

      if (measureFrameRef.current !== null) {
        window.cancelAnimationFrame(measureFrameRef.current);
        measureFrameRef.current = null;
      }

      pendingResizeWidths.clear();
    };
  }, [applyEdgeFlags, measureCapacity]);

  useEffect(() => {
    void document.fonts?.ready?.then(() => measureCapacity());
  }, [measureCapacity]);

  useLayoutEffect(() => {
    const activeTabElement = activeTabRef.current;

    if (activeTabElement === null) {
      return;
    }

    activeTabElement.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeTabId]);

  useLayoutEffect(() => {
    const focusedElement = document.activeElement;

    const activeTabButton =
      activeTabRef.current?.querySelector<HTMLButtonElement>("button") ?? null;

    if (
      !overflow.canScrollLeft &&
      focusedElement === leftScrollButtonRef.current
    ) {
      (overflow.canScrollRight
        ? rightScrollButtonRef.current
        : activeTabButton
      )?.focus();

      return;
    }

    if (
      !overflow.canScrollRight &&
      focusedElement === rightScrollButtonRef.current
    ) {
      (overflow.canScrollLeft
        ? leftScrollButtonRef.current
        : activeTabButton
      )?.focus();
    }
  }, [overflow.canScrollLeft, overflow.canScrollRight]);

  useEffect(() => {
    const viewport = viewportRef.current;

    if (viewport === null) {
      return;
    }

    let pendingSlotDelta = 0;

    const handleWheel = (event: WheelEvent) => {
      if (
        event.deltaY === 0 ||
        Math.abs(event.deltaX) >= Math.abs(event.deltaY)
      ) {
        return;
      }

      const maxScrollLeft = maxScrollLeftRef.current;

      if (maxScrollLeft <= EDGE_EPSILON_PX) {
        return;
      }

      const { scrollLeft } = viewport;

      const canScrollInWheelDirection =
        event.deltaY > 0
          ? scrollLeft < maxScrollLeft - EDGE_EPSILON_PX
          : scrollLeft > EDGE_EPSILON_PX;

      if (!canScrollInWheelDirection) {
        pendingSlotDelta = 0;

        return;
      }

      event.preventDefault();

      const pitch = iconSlotPitchRef.current;

      if (pitch !== null) {
        pendingSlotDelta =
          Math.sign(pendingSlotDelta) === -Math.sign(event.deltaY)
            ? event.deltaY
            : pendingSlotDelta + event.deltaY;

        if (Math.abs(pendingSlotDelta) < pitch / 2) {
          return;
        }

        const direction = Math.sign(pendingSlotDelta);

        pendingSlotDelta = 0;
        viewport.scrollLeft = Math.min(
          maxScrollLeft,
          Math.max(
            0,
            Math.round(scrollLeft / pitch) * pitch + direction * pitch,
          ),
        );

        return;
      }

      viewport.scrollLeft = Math.min(
        maxScrollLeft,
        Math.max(0, scrollLeft + event.deltaY),
      );
    };

    viewport.addEventListener("wheel", handleWheel, { passive: false });

    return () => {
      viewport.removeEventListener("wheel", handleWheel);
    };
  }, []);

  const scrollByStep = useCallback((direction: -1 | 1) => {
    viewportRef.current?.scrollBy({
      left: direction * (iconSlotPitchRef.current ?? CHEVRON_SCROLL_STEP_PX),
      behavior: "instant",
    });
  }, []);

  const handleDragStart = useCallback(
    (event: DragStartEvent) => {
      setDraggingTabId(String(event.active.id));
      beginDragClickSuppression();
    },
    [beginDragClickSuppression],
  );

  const handleDragCancel = useCallback(() => {
    setDraggingTabId(null);
    clearDragClickSuppressionSoon();
  }, [clearDragClickSuppressionSoon]);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      setDraggingTabId(null);
      clearDragClickSuppressionSoon();

      if (!event.over) {
        return;
      }

      const activeTabId = String(event.active.id);
      const overTabId = String(event.over.id);

      if (activeTabId === overTabId) {
        return;
      }

      onReorderTab({ activeTabId, overTabId });
    },
    [clearDragClickSuppressionSoon, onReorderTab],
  );

  const handleTabFocus = useCallback<FocusEventHandler<HTMLDivElement>>(
    (event) => {
      const { target } = event;

      if (
        !(target instanceof HTMLElement) ||
        !target.matches(":focus-visible")
      ) {
        return;
      }

      const tabElement = target.closest("[data-secondary-panel-tab]");

      if (tabElement === null) {
        return;
      }

      tabElement.scrollIntoView({ inline: "nearest", block: "nearest" });
      applyEdgeFlags();
    },
    [applyEdgeFlags],
  );

  const handleClickCapture = useCallback<MouseEventHandler<HTMLDivElement>>(
    (event) => {
      if (!consumeDragClickSuppression()) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
    },
    [consumeDragClickSuppression],
  );

  const isCompactViewport = useIsCompactViewport();

  const handleCloseTabs = useCallback(
    (tabId: string, scope: SecondaryPanelTabCloseScope) => {
      const tabsToClose = secondaryPanelTabsToClose(tabs, tabId, scope);

      const closesActiveTab = tabsToClose.some(
        (tab) => tab.tab.id === activeTabId,
      );

      if (scope !== "self" && closesActiveTab) {
        tabs.find((tab) => tab.tab.id === tabId)?.onSelect();
      }

      for (const tab of tabsToClose) {
        tab.onClose();
      }
    },
    [activeTabId, tabs],
  );

  const noDragClass = usesDesktopChrome ? MACOS_WINDOW_NO_DRAG_CLASS : null;

  const chevronNoDragClass = usesDesktopChrome
    ? MACOS_APP_REGION_NO_DRAG_CLASS
    : null;

  const reservesScrollSlots = overflow.canScrollLeft || overflow.canScrollRight;
  const snapsToIconSlots = iconSlotLayout !== null && draggingTabId === null;

  const dndTabs = useMemo(
    () => (
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragCancel={handleDragCancel}
        onDragEnd={handleDragEnd}
      >
        <SortableContext
          items={tabIds}
          strategy={horizontalListSortingStrategy}
        >
          {tabs.map((tab) => (
            <SortablePanelTab
              key={tab.tab.id}
              activeTabRef={activeTabRef}
              contextMenuDisabled={isCompactViewport}
              dragDisabled={dragDisabled}
              iconOnly={showsTabIconOnly(
                labelMode,
                tab,
                tab.tab.id === activeTabId,
              )}
              isActive={tab.tab.id === activeTabId}
              noDragClass={noDragClass}
              onBeginTabDrag={onBeginTabDrag}
              onCloseTabs={handleCloseTabs}
              tab={tab}
              tabs={tabs}
            />
          ))}
        </SortableContext>
        {createPortal(
          <DragOverlay dropAnimation={dropAnimation}>
            {draggingTab === null ? null : (
              <PanelTab
                iconOnly={showsTabIconOnly(
                  labelMode,
                  draggingTab,
                  draggingTab.tab.id === activeTabId,
                )}
                isActive={draggingTab.tab.id === activeTabId}
                tab={draggingTab}
              />
            )}
          </DragOverlay>,
          document.body,
        )}
      </DndContext>
    ),
    [
      sensors,
      handleDragStart,
      handleDragCancel,
      handleDragEnd,
      tabIds,
      tabs,
      dragDisabled,
      isCompactViewport,
      noDragClass,
      onBeginTabDrag,
      handleCloseTabs,
      draggingTab,
      activeTabId,
      dropAnimation,
      labelMode,
    ],
  );

  return (
    <div
      ref={stripRef}
      data-testid="secondary-panel-tab-strip"
      className="group relative flex min-w-0 items-center [&_[data-tab-pill-close]]:text-subtle-foreground [&_[data-tab-pill-close]:hover]:text-foreground [&_[data-tab-pill-close]_[data-icon-root]]:size-3"
    >
      <TabStripScrollButton
        tone={tone}
        buttonRef={leftScrollButtonRef}
        direction="left"
        canScroll={overflow.canScrollLeft}
        reservesSlot={reservesScrollSlots}
        className={chevronNoDragClass}
        onClick={() => scrollByStep(-1)}
      />
      <div
        data-secondary-panel-tab-scroll-region
        className="relative min-w-0"
        style={
          iconSlotLayout === null
            ? undefined
            : { width: iconSlotLayout.viewportWidth }
        }
      >
        <OverflowFade
          placement="left"
          tone={tone}
          className={cn(
            "z-10",
            overflow.canScrollLeft && iconSlotLayout === null
              ? "opacity-100"
              : "opacity-0",
          )}
        />
        <OverflowFade
          placement="right"
          tone={tone}
          className={cn(
            "z-10",
            overflow.canScrollRight && iconSlotLayout === null
              ? "opacity-100"
              : "opacity-0",
          )}
        />
        <div
          ref={viewportRef}
          onClickCapture={handleClickCapture}
          className={cn(
            "no-scrollbar min-w-0 overflow-x-auto overflow-y-hidden",
            snapsToIconSlots && "snap-x snap-mandatory",
            usesDesktopChrome && MACOS_APP_REGION_NO_DRAG_CLASS,
          )}
        >
          <div
            ref={contentRef}
            data-secondary-panel-tab-content
            onFocus={handleTabFocus}
            className={cn(
              "flex w-max items-center gap-1 [&_button]:ring-inset",
              snapsToIconSlots && "[&>*]:snap-start",
            )}
          >
            {dndTabs}
          </div>
        </div>
      </div>
      <TabStripScrollButton
        tone={tone}
        buttonRef={rightScrollButtonRef}
        direction="right"
        canScroll={overflow.canScrollRight}
        reservesSlot={reservesScrollSlots}
        className={chevronNoDragClass}
        onClick={() => scrollByStep(1)}
      />
    </div>
  );
}

function SortablePanelTab({
  activeTabRef,
  contextMenuDisabled,
  dragDisabled,
  iconOnly,
  isActive,
  noDragClass,
  onBeginTabDrag,
  onCloseTabs,
  tab,
  tabs,
}: SortablePanelTabProps) {
  const { isDragging, listeners, setNodeRef, transform, transition } =
    useSortable({
      id: tab.tab.id,
      disabled: dragDisabled,
      transition: getSortableTransition(usePrefersReducedMotion()),
    });

  const { onPointerDown: sortablePointerDown, ...sortableListeners } =
    listeners ?? {};

  const setTabRef = useCallback(
    (element: HTMLDivElement | null) => {
      setNodeRef(element);

      if (isActive) {
        activeTabRef.current = element;
      }
    },
    [activeTabRef, isActive, setNodeRef],
  );

  const style = useMemo<CSSProperties>(
    () => ({
      transform: CSS.Translate.toString(transform),
      transition,
    }),
    [transform, transition],
  );

  const tabId = tab.tab.id;

  const canCloseSelf =
    secondaryPanelTabsToClose(tabs, tabId, "self").length > 0;

  const canCloseOthers =
    secondaryPanelTabsToClose(tabs, tabId, "others").length > 0;

  const canCloseRight =
    secondaryPanelTabsToClose(tabs, tabId, "right").length > 0;

  const browserUrl = tab.tab.kind === "browser" ? tab.tab.url.trim() : "";

  const filePath =
    tab.tab.kind === "workspace-file-preview" ||
    tab.tab.kind === "host-file-preview" ||
    tab.tab.kind === "thread-storage-file-preview" ||
    tab.tab.kind === "attachment-file-preview"
      ? tab.tab.path
      : null;

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger asChild disabled={contextMenuDisabled}>
        <div
          ref={setTabRef}
          data-secondary-panel-tab
          style={style}
          title={iconOnly ? panelTabTitle(tab) : undefined}
          className={cn("shrink-0", isDragging && "opacity-40", noDragClass)}
          onPointerDown={(event) => {
            onBeginTabDrag?.(tabId, event);
            sortablePointerDown?.(event);
          }}
          onAuxClick={(event) => {
            if (event.button !== 1 || !iconOnly || isActive || tab.isPinned) {
              return;
            }

            event.preventDefault();
            event.stopPropagation();
            tab.onClose();
          }}
          {...sortableListeners}
        >
          <PanelTab tab={tab} isActive={isActive} iconOnly={iconOnly} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        size="default"
        aria-label={truncateMenuLabel(`${tab.label} tab actions`)}
      >
        {browserUrl.length > 0 ? (
          <WebLinkContextMenuItems
            url={browserUrl}
            onOpenExternal={
              isHttpOrHttpsUrl(browserUrl)
                ? () => openUrlInExternalBrowser(browserUrl)
                : () => {}
            }
            copyLabel="Copy URL"
            onCopyUrl={() => {
              void copyToClipboardWithToast(browserUrl, {
                successMessage: "URL copied",
                errorMessage: "Failed to copy URL",
              });
            }}
            showOpenInAppBrowser={false}
            showPreferenceSubmenu={false}
          />
        ) : filePath !== null ? (
          <FileContextMenuItems
            path={filePath}
            showCopyFileName={false}
            separatorAfter
          />
        ) : null}
        {browserUrl.length > 0 ? (
          <TabCloseMenuItems
            separatorBefore
            insetOthersAndRight
            canCloseSelf={canCloseSelf}
            canCloseOthers={canCloseOthers}
            canCloseRight={canCloseRight}
            onCloseSelf={() => onCloseTabs(tabId, "self")}
            onCloseOthers={() => onCloseTabs(tabId, "others")}
            onCloseRight={() => onCloseTabs(tabId, "right")}
          />
        ) : (
          <TabCloseMenuItems
            insetOthersAndRight
            canCloseSelf={canCloseSelf}
            canCloseOthers={canCloseOthers}
            canCloseRight={canCloseRight}
            onCloseSelf={() => onCloseTabs(tabId, "self")}
            onCloseOthers={() => onCloseTabs(tabId, "others")}
            onCloseRight={() => onCloseTabs(tabId, "right")}
          />
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

interface TabStripScrollButtonProps {
  tone: OverflowFadeTone;
  buttonRef: RefObject<HTMLButtonElement | null>;
  direction: "left" | "right";
  canScroll: boolean;
  reservesSlot: boolean;
  className: string | null;
  onClick: () => void;
}

function TabStripScrollButton({
  tone,
  buttonRef,
  direction,
  canScroll,
  reservesSlot,
  className,
  onClick,
}: TabStripScrollButtonProps) {
  const label = direction === "left" ? "Scroll tabs left" : "Scroll tabs right";

  return (
    <Button
      ref={buttonRef}
      type="button"
      variant="ghost"
      size="sm"
      tabIndex={canScroll ? 0 : -1}
      aria-hidden={!canScroll}
      aria-label={label}
      onClick={onClick}
      className={cn(
        "z-20 shrink-0 text-subtle-foreground shadow-none hover:bg-surface-raised-solid hover:text-foreground",
        tone === "background"
          ? "bg-background focus-visible:bg-background"
          : "bg-sidebar focus-visible:bg-sidebar",
        reservesSlot
          ? TAB_STRIP_SCROLL_BUTTON_CLASS
          : "h-7 w-0 overflow-hidden p-0 max-md:pointer-coarse:h-9",
        "transition-[color,background-color,border-color,outline-color,text-decoration-color,fill,stroke,scale,opacity]",
        canScroll
          ? "pointer-events-auto opacity-100"
          : "pointer-events-none opacity-0",
        className,
      )}
    >
      <Icon name={direction === "left" ? "ChevronLeft" : "ChevronRight"} />
    </Button>
  );
}

function panelTabTitle(tab: SecondaryPanelRenderableTab): string {
  return tab.statusLabel === null
    ? tab.label
    : `${tab.label} (${tab.statusLabel})`;
}

function PanelTab({
  tab,
  isActive,
  iconOnly,
}: {
  tab: SecondaryPanelRenderableTab;
  isActive: boolean;
  iconOnly: boolean;
}) {
  const title = panelTabTitle(tab);

  return (
    <TabPill
      label={tab.label}
      ariaLabel={iconOnly ? title : undefined}
      iconOnly={iconOnly}
      leadingVisual={tab.leadingVisual}
      secondaryLabel={
        iconOnly || tab.statusLabel === null ? null : `(${tab.statusLabel})`
      }
      title={title}
      isActive={isActive}
      onSelect={tab.onSelect}
      labelMaxWidthClass="max-w-[160px]"
      enlargeCloseTargetOnCoarsePointer={
        tab.tab.kind === "workspace-file-preview" ||
        tab.tab.kind === "host-file-preview" ||
        tab.tab.kind === "thread-storage-file-preview" ||
        tab.tab.kind === "attachment-file-preview"
      }
      closeAction={
        tab.isPinned || (iconOnly && !isActive)
          ? null
          : {
              onClose: tab.onClose,
              closeLabel: `Close ${tab.label}`,
            }
      }
    />
  );
}
