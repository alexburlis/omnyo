import {
  ComposerControl,
  ToolbarPreferences,
  useComposerToolbar,
} from "./ComposerToolbar";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@omnyo/shared-ui/button";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { COMPOSER_TOOL_BUTTON_CLASS } from "./composer-tool-button";

type RailLayoutMode = "inline" | "extras-collapsed" | "all-collapsed";

const OVERFLOW_TRIGGER_WIDTH_PX = 28;

const RAIL_GAP_PX = 4;

function resolveRailLayoutMode({
  containerWidth,
  pinnedWidth,
  extrasWidth,
  overflowTriggerWidth,
}: {
  containerWidth: number;
  pinnedWidth: number;
  extrasWidth: number;
  overflowTriggerWidth: number;
}): RailLayoutMode {
  if (pinnedWidth <= 0) {
    return extrasWidth > containerWidth + 1 ? "extras-collapsed" : "inline";
  }

  const totalWidth =
    extrasWidth > 0 ? pinnedWidth + extrasWidth + RAIL_GAP_PX : pinnedWidth;

  if (totalWidth <= containerWidth + 1) return "inline";

  if (
    extrasWidth > 0 &&
    pinnedWidth + RAIL_GAP_PX + overflowTriggerWidth <= containerWidth + 1
  ) {
    return "extras-collapsed";
  }

  return "all-collapsed";
}

export { OverflowingComposerRailExtras as ComposerRailExtras };

function OverflowingComposerRailExtras({
  pinned,
  fillsRow = false,
  children,
}: {
  pinned?: ReactNode;
  fillsRow?: boolean;
  children: ReactNode;
}) {
  const hasPinnedProp =
    pinned !== undefined && pinned !== null && pinned !== false;

  const containerRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef<HTMLDivElement>(null);
  const extrasRef = useRef<HTMLDivElement>(null);
  const overflowTriggerRef = useRef<HTMLButtonElement>(null);
  const pinnedWidthRef = useRef(0);
  const extrasWidthRef = useRef(0);
  const toolbar = useComposerToolbar();
  const isCompactViewport = useIsCompactViewport();

  const compact =
    !toolbar?.arranged && isCompactViewport && toolbar?.narrow !== false;

  const [mode, setMode] = useState<RailLayoutMode>(() =>
    compact ? "all-collapsed" : "inline",
  );

  const [hasPinnedContent, setHasPinnedContent] = useState(false);
  const [localOpen, setLocalOpen] = useState(false);
  const open = toolbar?.moreOpen ?? localOpen;
  const setOpen = toolbar?.setMoreOpen ?? setLocalOpen;

  const forceMenu =
    !!toolbar &&
    (toolbar.arranged ||
      toolbar.overflowed.size > 0 ||
      toolbar.layout.more.length > 0 ||
      toolbar.layout.hidden.length > 0 ||
      toolbar.narrow ||
      open);

  const showMenu = mode !== "inline" || forceMenu;
  const [measuredFillsRow, setMeasuredFillsRow] = useState(fillsRow);

  if (measuredFillsRow !== fillsRow) {
    setMeasuredFillsRow(fillsRow);
    setMode("inline");
    setLocalOpen(false);
  }

  const measuresExtrasInHidden = mode !== "inline" && !open;

  const measuresPinnedInHidden =
    hasPinnedProp && mode === "all-collapsed" && !open;

  useLayoutEffect(() => {
    const container = containerRef.current;

    if (!container || toolbar?.arranged) return;

    const measure = () => {
      if (!hasPinnedProp) {
        pinnedWidthRef.current = 0;
      } else if (pinnedRef.current) {
        pinnedWidthRef.current = pinnedRef.current.scrollWidth;
      }

      if (extrasRef.current) {
        extrasWidthRef.current = extrasRef.current.scrollWidth;
      }

      const nextHasPinned = hasPinnedProp && pinnedWidthRef.current > 0;
      setHasPinnedContent(nextHasPinned);

      const nextMode = compact
        ? "all-collapsed"
        : resolveRailLayoutMode({
            containerWidth: container.clientWidth,
            pinnedWidth: nextHasPinned ? pinnedWidthRef.current : 0,
            extrasWidth: extrasWidthRef.current,
            overflowTriggerWidth:
              overflowTriggerRef.current?.offsetWidth ||
              OVERFLOW_TRIGGER_WIDTH_PX,
          });

      setMode(nextMode);

      if (nextMode === "inline") setLocalOpen(false);
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(container);

    if (pinnedRef.current) observer.observe(pinnedRef.current);

    if (extrasRef.current) observer.observe(extrasRef.current);

    if (overflowTriggerRef.current)
      observer.observe(overflowTriggerRef.current);

    return () => observer.disconnect();
  }, [
    compact,
    toolbar?.arranged,
    hasPinnedProp,
    measuresExtrasInHidden,
    measuresPinnedInHidden,
    mode,
  ]);

  return (
    <div
      ref={containerRef}
      data-composer-rail-extras=""
      className={
        toolbar?.arranged
          ? "contents"
          : "relative flex min-w-7 flex-1 items-center justify-end [contain:inline-size] pointer-coarse:min-w-9 max-md:pointer-coarse:min-w-10"
      }
    >
      {hasPinnedProp && mode !== "all-collapsed" ? (
        <div
          ref={pinnedRef}
          data-composer-rail-pinned=""
          className={cn(
            "flex w-max max-w-full min-w-0 shrink-0 items-center gap-1",
            hasPinnedContent && "mr-1",
            toolbar?.arranged && "contents",
          )}
        >
          {pinned}
        </div>
      ) : null}
      {mode === "inline" ? (
        <div
          ref={extrasRef}
          className={
            toolbar?.arranged
              ? "contents"
              : "flex w-max shrink-0 items-center gap-1"
          }
        >
          {children}
        </div>
      ) : null}
      {showMenu && (
        <>
          <ComposerControl name="More" required>
            <Popover open={open} onOpenChange={setOpen}>
              <PopoverTrigger asChild>
                <Button
                  ref={overflowTriggerRef}
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label="More composer controls"
                  className={cn(COMPOSER_TOOL_BUTTON_CLASS, "relative")}
                >
                  <Icon
                    name={
                      isCompactViewport && !toolbar?.arranged
                        ? "SlidersHorizontal"
                        : "MoreHorizontal"
                    }
                    className="size-4"
                  />
                  {mode === "all-collapsed" && hasPinnedContent ? (
                    <span
                      data-composer-rail-pinned-indicator=""
                      aria-hidden="true"
                      className="absolute top-1 right-1 size-1.5 rounded-full bg-foreground/60"
                    />
                  ) : null}
                </Button>
              </PopoverTrigger>
              <PopoverContent
                align="end"
                side="top"
                aria-label="Composer controls"
                onInteractOutside={(event) => {
                  if (
                    event.target instanceof Element &&
                    event.target.closest(
                      "[data-composer-control-menu],[data-omnyo-portaled-overlay],[data-persistent-drawer-content]",
                    )
                  )
                    event.preventDefault();
                }}
                className={cn(
                  "flex w-max max-h-[min(26rem,70dvh)] overflow-y-auto max-w-[min(28rem,calc(100vw-2rem))] flex-wrap items-center gap-2 p-2",
                  toolbar?.panel === "customize" &&
                    "w-72 flex-col flex-nowrap items-stretch",
                )}
              >
                {mode === "all-collapsed" ? pinned : null}
                {mode !== "inline" && children}
                {toolbar && (
                  <>
                    {toolbar.panel !== "customize" && (
                      <div className="contents" ref={toolbar.setTarget} />
                    )}
                    <ToolbarPreferences />
                  </>
                )}
              </PopoverContent>
            </Popover>
          </ComposerControl>
          {measuresExtrasInHidden ? (
            <div
              aria-hidden
              inert
              data-composer-rail-extras-measure=""
              className="pointer-events-none invisible absolute top-0 right-0 flex h-0 w-max items-center gap-1 overflow-hidden"
            >
              {measuresPinnedInHidden ? (
                <div
                  ref={pinnedRef}
                  data-composer-rail-pinned=""
                  className="flex w-max shrink-0 items-center gap-1"
                >
                  {pinned}
                </div>
              ) : null}
              <div
                ref={extrasRef}
                data-composer-rail-extras-content-measure=""
                className="flex w-max shrink-0 items-center gap-1"
              >
                {children}
              </div>
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
