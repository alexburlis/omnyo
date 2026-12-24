import "./AppPageHeader.css";
import { useOptionalPaneContext } from "@/views/thread-detail/PaneContext";
import {
  ToolbarScrollEdgeContext,
  usesToolbarScrollUnder,
} from "./useToolbarScrollEdge";
import { WindowTopRowControls } from "./WindowTopRowControls";
import { useContext, useRef, useState, type ReactNode, type Ref } from "react";
import { useComposedRefs } from "@radix-ui/react-compose-refs";
import {
  useIsSidebarFramed,
  useIsSidebarShowing,
} from "@/components/ui/sidebar.js";
import {
  COARSE_POINTER_HEADER_ICON_BUTTON_CLASS,
  COARSE_POINTER_HEADER_REDUCED_GLYPH_ICON_BUTTON_CLASS,
} from "@omnyo/shared-ui/coarse-pointer-sizing";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import {
  BROWSER_COLLAPSED_HEADER_RESERVE_CLASS,
  CHROME_ROW_CLASS,
  CHROME_ROW_HEIGHT_CLASS,
  getOmnyoDesktopInfo,
  MACOS_CHROME_CONTROL_AXIS_CLASS,
  MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS,
  MACOS_WINDOW_DRAG_CLASS,
  MACOS_WINDOW_NO_DRAG_CLASS,
  shouldReserveMacosTrafficLights,
  shouldUseMacosDesktopChrome,
} from "@/lib/omnyo-desktop";
import { useDesktopIsFullScreen } from "@/hooks/useDesktopIsFullScreen";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { scrollPageToTop } from "@/lib/page-scroll-to-top";
import {
  PageUpdatingBadge,
  PageUpdatingBar,
} from "@/components/ui/page-updating-indicator";

export const HEADER_ICON_BUTTON_CLASS = COARSE_POINTER_HEADER_ICON_BUTTON_CLASS;

export const HEADER_PANE_ACTION_ICON_BUTTON_CLASS =
  COARSE_POINTER_HEADER_REDUCED_GLYPH_ICON_BUTTON_CLASS;

export const HEADER_SEAM_CLASS = "border-b border-border-seam-vertical/60";

export const APP_PAGE_HEADER_SURFACE_CLASS = "bg-surface-scrim";

const DENSE_ROW_HEIGHT_CLASS =
  "[--omnyo-app-chrome-row-height:var(--omnyo-dense-row-height)]";

interface AppPageHeaderProps {
  center?: ReactNode;
  actions?: ReactNode;
  className?: string;
  dense?: boolean;
  surface?: "page" | "chat";
  compactPlacement?: "top" | "bottom";
  headerRef?: Ref<HTMLElement>;
  isWindowDragRegion?: boolean;
  ownsWindowTopLeft?: boolean;
}

export function AppPageHeader({
  center,
  actions,
  className,
  dense = false,
  surface = "page",
  compactPlacement = "top",
  headerRef,
  isWindowDragRegion = true,
  ownsWindowTopLeft = true,
}: AppPageHeaderProps) {
  const isSidebarShowing = useIsSidebarShowing();
  const sharesWindowTitleRow = !useIsSidebarFramed();
  const isCompactViewport = useIsCompactViewport();
  const paneContext = useOptionalPaneContext();
  const isWorkspacePaneHeader = paneContext !== null && !isCompactViewport;

  const localHeaderRef = useRef<HTMLElement>(null);
  const toolbarScrolled = useContext(ToolbarScrollEdgeContext);

  const denseRow =
    dense &&
    !sharesWindowTitleRow &&
    !isCompactViewport &&
    !isWorkspacePaneHeader;

  const chatHeader = surface === "chat" && !isCompactViewport;
  const bottomBar = isCompactViewport && compactPlacement === "bottom";
  const scrollUnder = !bottomBar && usesToolbarScrollUnder(isCompactViewport);

  const composedHeaderRef = useComposedRefs(headerRef, localHeaderRef);

  const handleScrollToTop = () => {
    if (localHeaderRef.current) scrollPageToTop(localHeaderRef.current);
  };

  const [desktopInfo] = useState(getOmnyoDesktopInfo);
  const desktopWindowState = { isFullScreen: useDesktopIsFullScreen() };
  const usesDesktopChrome = shouldUseMacosDesktopChrome(desktopInfo);

  const reserveMacosTrafficLights = shouldReserveMacosTrafficLights({
    desktopInfo,
    windowState: desktopWindowState,
  });

  const showsPaneTopControls =
    ownsWindowTopLeft && !isCompactViewport && !isSidebarShowing;

  const windowTopLeftReserveClassName =
    ownsWindowTopLeft && (isCompactViewport || !isSidebarShowing)
      ? reserveMacosTrafficLights
        ? MACOS_COLLAPSED_TOP_LEFT_RESERVE_CLASS
        : isCompactViewport && BROWSER_COLLAPSED_HEADER_RESERVE_CLASS
      : false;

  return (
    <header
      ref={composedHeaderRef}
      data-app-page-header=""
      data-dense-row={denseRow ? "" : undefined}
      data-compact-bottom-bar={bottomBar ? "" : undefined}
      data-type-scale="chrome"
      data-scroll-under={scrollUnder ? "" : undefined}
      data-scrolled={scrollUnder && toolbarScrolled ? "" : undefined}
      onClick={
        isCompactViewport
          ? (event) => {
              if (
                event.defaultPrevented ||
                !(event.target instanceof Element) ||
                event.target.closest(
                  'button, a, input, textarea, select, [role="button"], [role="link"], [contenteditable]:not([contenteditable="false"])',
                )
              ) {
                return;
              }

              handleScrollToTop();
            }
          : undefined
      }
      className={cn(
        CHROME_ROW_HEIGHT_CLASS,
        denseRow && DENSE_ROW_HEIGHT_CLASS,
        isWorkspacePaneHeader && "h-12 [--omnyo-app-chrome-row-height:3rem]",
        isCompactViewport &&
          !scrollUnder &&
          !bottomBar && [HEADER_SEAM_CLASS, APP_PAGE_HEADER_SURFACE_CLASS],
        !isCompactViewport &&
          (chatHeader ? "chat-page-header" : "bg-background"),
        bottomBar && "order-last bg-background",
        scrollUnder && "z-30",
        scrollUnder &&
          toolbarScrolled &&
          "border-b-[0.5px] border-border-hairline bg-[color-mix(in_oklab,var(--canvas)_80%,transparent)] backdrop-blur-[20px] backdrop-saturate-[180%]",
        "@container/page-header relative shrink-0 select-none",
        isWorkspacePaneHeader ? "px-2" : "px-4",
        usesDesktopChrome && isWindowDragRegion && MACOS_WINDOW_DRAG_CLASS,
        className,
      )}
    >
      {isCompactViewport ? (
        <button
          type="button"
          aria-label="Scroll to top"
          className={cn("absolute inset-0", INSET_FOCUS_RING_CLASS)}
          onClick={handleScrollToTop}
        />
      ) : null}
      {isCompactViewport || chatHeader ? null : (
        <div
          aria-hidden="true"
          data-page-header-fade=""
          className="pointer-events-none absolute inset-x-0 top-full z-10 h-4 bg-linear-to-b from-background to-transparent"
        />
      )}
      <div
        data-testid="app-page-header-content-row"
        className={cn(
          CHROME_ROW_CLASS,
          "relative z-10",
          isWorkspacePaneHeader ? "gap-0.5" : "gap-1 md:gap-2",
          isCompactViewport && "pointer-events-none",
          usesDesktopChrome &&
            sharesWindowTitleRow &&
            MACOS_CHROME_CONTROL_AXIS_CLASS,
          windowTopLeftReserveClassName,
          isCompactViewport &&
            ownsWindowTopLeft &&
            "[html[data-native-tab-leading=pair]_&]:pl-[88px]",
        )}
      >
        {showsPaneTopControls ? (
          <WindowTopRowControls placement="pane-header" />
        ) : null}
        {center ? (
          <div
            data-app-page-header-center=""
            className={cn(
              "-my-1 -ml-2 flex flex-1 items-center overflow-hidden py-1 pl-2 pr-1",
              // INVARIANT: a pane title keeps room for a readable name; the actions beside it clip or fold into "..." first.
              isWorkspacePaneHeader
                ? "min-w-16 @[20rem]/page-header:min-w-28 @[480px]/page-header:min-w-44"
                : "min-w-16 @[480px]/page-header:min-w-44",
            )}
          >
            <div className="pointer-events-auto flex min-w-0 flex-1 items-center gap-2">
              {center}
            </div>
          </div>
        ) : (
          <div className="min-w-0 flex-1" />
        )}
        <PageUpdatingBadge />
        {actions ? (
          <div
            className={cn(
              "pointer-events-auto flex min-w-0 shrink items-center gap-1",
              usesDesktopChrome && MACOS_WINDOW_NO_DRAG_CLASS,
            )}
          >
            {actions}
          </div>
        ) : null}
      </div>
      <PageUpdatingBar />
    </header>
  );
}
