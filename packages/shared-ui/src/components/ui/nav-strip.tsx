import {
  Children,
  createContext,
  forwardRef,
  useCallback,
  useContext,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils";
import { Button } from "./button";
import { INSET_FOCUS_RING_CLASS } from "./focus-ring";
import {
  MOTION_DURATION_MS,
  prefersReducedMotion,
  resolveMotionEase,
} from "./motion";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

/**
 * `inline` names only the selected app, for a sidebar header. `captioned`
 * names every app under its glyph, for a phone tab bar.
 */
export type NavStripVariant = "inline" | "captioned";

/** `neutral` is news; `attention` and `failed` are work for the person. */
export type NavBadgeTone = "neutral" | "attention" | "failed";

export interface NavBadge {
  /** Leave out for a dot. */
  count?: number;
  tone?: NavBadgeTone;
}

/** `null` outside a strip, where an action stands alone. */
const NavStripVariantContext = createContext<NavStripVariant | null>(null);

/** Lets the strip know whether any place is selected, however items are nested. */
const NavStripSelectionContext = createContext<{
  hasSelection: boolean;
  addSelection: (() => () => void) | null;
}>({ hasSelection: true, addSelection: null });

const THUMB_SELECTOR = '[data-slot="nav-strip-thumb"]';

/**
 * An item may sit in a `span`, for example one that opens a context menu. The
 * span then takes the item's place in the row, so it shrinks by the same rules.
 */
const INLINE_WRAPPER_CLASS = cn(
  "[&>span]:flex [&>span]:min-w-6 [&>span]:shrink-[9999]",
  "[&>span:has([aria-selected=true])]:min-w-10 [&>span:has([aria-selected=true])]:shrink",
);

interface NavStripProps {
  label: string;
  variant?: NavStripVariant;
  /**
   * Names what the items belong to, such as the open project. The thumb slides
   * within one scope and jumps when the scope changes.
   */
  scopeKey?: string;
  /** `NavAction`s after the items, such as a launcher. */
  trailing?: ReactNode;
  className?: string;
  children: ReactNode;
}

/**
 * Switches between an app's top-level places. The arrow keys, Home and End
 * move focus without selecting, so passing over a place never opens it.
 */
export const NavStrip = forwardRef<HTMLDivElement, NavStripProps>(
  function NavStrip(
    { label, variant = "inline", scopeKey, trailing, className, children },
    ref,
  ) {
    const rootRef = useRef<HTMLDivElement>(null);
    useImperativeHandle<HTMLDivElement | null, HTMLDivElement | null>(
      ref,
      () => rootRef.current,
      [],
    );
    const [selectionCount, setSelectionCount] = useState(0);

    const addSelection = useCallback(() => {
      setSelectionCount((count) => count + 1);

      return () => setSelectionCount((count) => count - 1);
    }, []);

    const hasSelection = selectionCount > 0;

    const selection = useMemo(
      () => ({ hasSelection, addSelection }),
      [addSelection, hasSelection],
    );

    const restRef = useRef<{
      thumb: Element;
      left: number;
      scopeKey: string | undefined;
    } | null>(null);

    /**
     * The thumb belongs to the selected item, so it needs no measuring to sit
     * still. When the selection moves, the new thumb starts where the last one
     * was and travels home on the compositor.
     */
    useLayoutEffect(() => {
      const root = rootRef.current;
      const thumb = root?.querySelector(THUMB_SELECTOR) ?? null;

      if (root === null || thumb === null) {
        restRef.current = null;

        return;
      }

      const rest = restRef.current;

      if (rest?.thumb === thumb && rest.scopeKey === scopeKey) return;

      const left =
        thumb.getBoundingClientRect().left - root.getBoundingClientRect().left;

      restRef.current = { thumb, left, scopeKey };

      if (rest !== null && rest.scopeKey === scopeKey) {
        slideThumb(thumb, rest.left - left);
      }
    });

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
      const items = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[role="tab"]:not(:disabled)',
        ),
      );

      const current = items.findIndex((item) => item === event.target);

      if (current < 0) return;

      const next = nextItemIndex(event.key, current, items.length);

      if (next === null) return;

      event.preventDefault();
      items[next]?.focus();
    };

    return (
      <div
        ref={rootRef}
        data-slot="nav-strip"
        data-variant={variant}
        className={cn(
          "relative isolate flex min-w-0 items-center",
          variant === "inline" &&
            "gap-0.5 rounded-xl bg-(--rail-track) p-[3px] [--nav-strip-item-radius:calc(var(--radius-xl)-3px)]",
          variant === "captioned" &&
            "[--nav-strip-item-radius:var(--radius-xl)] [&>*]:min-w-0 [&>*]:basis-0",
          className,
        )}
      >
        <NavStripVariantContext.Provider value={variant}>
          <div
            role="tablist"
            aria-label={label}
            aria-orientation="horizontal"
            onKeyDown={handleKeyDown}
            style={captionedColumns(variant, children)}
            className={cn(
              "min-w-0",
              variant === "inline"
                ? cn("flex items-center gap-0.5", INLINE_WRAPPER_CLASS)
                : "grid auto-cols-fr grid-flow-col [&>span]:flex [&>span]:min-w-0",
            )}
          >
            <NavStripSelectionContext.Provider value={selection}>
              {children}
            </NavStripSelectionContext.Provider>
          </div>
          {trailing === undefined ? null : (
            <div
              style={captionedColumns(variant, trailing)}
              className={cn(
                "items-center",
                variant === "inline"
                  ? "ml-auto flex shrink-0 gap-0.5"
                  : "grid auto-cols-fr grid-flow-col",
              )}
            >
              {trailing}
            </div>
          )}
        </NavStripVariantContext.Provider>
      </div>
    );
  },
);

NavStrip.displayName = "NavStrip";

/** Gives every captioned place and action the same width, however many there are. */
function captionedColumns(
  variant: NavStripVariant,
  children: ReactNode,
): CSSProperties | undefined {
  return variant === "captioned"
    ? { flexGrow: Children.toArray(children).length }
    : undefined;
}

function slideThumb(thumb: Element, distance: number) {
  if (Math.abs(distance) < 1 || prefersReducedMotion()) return;

  const easing = resolveMotionEase("smooth");

  if (easing === "" || typeof thumb.animate !== "function") return;

  thumb.animate([{ translate: `${distance}px 0` }, { translate: "0 0" }], {
    duration: MOTION_DURATION_MS.base,
    easing,
  });
}

function nextItemIndex(
  key: string,
  current: number,
  count: number,
): number | null {
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (current + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (current - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return null;
  }
}

type NavControlProps = Omit<
  ComponentPropsWithoutRef<typeof Button>,
  "children" | "size" | "variant"
> & {
  /** Usually `<Icon aria-hidden="true" />`. */
  icon: ReactNode;
  label: string;
  /**
   * Waiting work. The mark is decorative, so say the same thing in
   * `aria-label`, for example "Team · 3".
   */
  badge?: NavBadge;
  /**
   * Shown on hover and focus. Defaults to the label when it is not visible.
   * `null` shows none, for example while the control is being dragged.
   */
  tooltip?: ReactNode;
  tooltipSide?: ComponentPropsWithoutRef<typeof TooltipContent>["side"];
};

const NAV_CONTROL_CLASS = cn(
  "relative shrink-0 gap-1 p-0 text-(--chrome-foreground) hover:text-foreground data-[state=open]:text-foreground",
  INSET_FOCUS_RING_CLASS,
);

const NAV_CAPTIONED_CLASS =
  "h-12 w-full min-w-0 flex-col gap-[3px] rounded-(--nav-strip-item-radius) pointer-coarse:h-12 pointer-coarse:w-full [&_[data-icon-root]]:size-5.5";

/** One place in a `NavStrip`. */
export const NavStripItem = forwardRef<
  HTMLButtonElement,
  NavControlProps & {
    selected?: boolean;
    /** Outlines a place open in another pane. Phones show one pane, so `captioned` ignores it. */
    openElsewhere?: boolean;
  }
>(
  (
    {
      icon,
      label,
      badge,
      selected = false,
      openElsewhere = false,
      tooltip,
      tooltipSide,
      className,
      ...props
    },
    ref,
  ) => {
    const variant = useContext(NavStripVariantContext);

    const { hasSelection, addSelection } = useContext(NavStripSelectionContext);

    const isInline = variant !== "captioned";
    const showsLabel = !isInline || selected;

    useLayoutEffect(
      () => (selected ? addSelection?.() : undefined),
      [addSelection, selected],
    );

    return (
      <WithTooltip
        content={tooltip === undefined && !showsLabel ? label : tooltip}
        side={tooltipSide ?? (isInline ? "bottom" : "top")}
      >
        <Button
          ref={ref}
          type="button"
          role="tab"
          aria-selected={selected}
          aria-label={label}
          tabIndex={selected || !hasSelection ? 0 : -1}
          variant="ghost"
          size="icon"
          data-slot="nav-strip-item"
          data-open-elsewhere={openElsewhere && !selected ? "" : undefined}
          className={cn(
            NAV_CONTROL_CLASS,
            isInline
              ? "h-7.5 min-w-6 rounded-(--nav-strip-item-radius) pointer-coarse:h-9"
              : NAV_CAPTIONED_CLASS,
            isInline &&
              (selected
                ? "w-auto min-w-10 shrink px-2 pointer-coarse:w-auto"
                : "w-7 shrink-[9999] pointer-coarse:w-9"),
            selected && "text-foreground hover:bg-transparent",
            isInline &&
              !selected &&
              openElsewhere &&
              "shadow-[inset_0_0_0_1px_color-mix(in_oklab,var(--ink)_15%,transparent)]",
            className,
          )}
          {...props}
        >
          {selected ? (
            <span
              aria-hidden="true"
              data-slot="nav-strip-thumb"
              className="omnyo-rim pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-(--rail-thumb) shadow-thumb"
            />
          ) : null}
          <BadgedGlyph
            icon={icon}
            badge={isInline && selected ? undefined : badge}
            filled={selected}
          />
          {showsLabel ? (
            <span
              className={cn(
                "max-w-full min-w-0 truncate",
                isInline
                  ? "text-sm leading-none"
                  : "px-0.5 text-caption leading-[13px]",
                selected ? "font-semibold" : "font-medium",
              )}
            >
              {label}
            </span>
          ) : null}
          {isInline && selected && badge !== undefined ? (
            <NavBadgeMark badge={badge} className="shrink-0" />
          ) : null}
        </Button>
      </WithTooltip>
    );
  },
);

NavStripItem.displayName = "NavStripItem";

/**
 * An icon action in navigation chrome: after a strip's items, or on its own in
 * a sidebar footer. Inside a captioned strip it shows its label too.
 */
export const NavAction = forwardRef<
  HTMLButtonElement,
  NavControlProps & {
    /** Marks the action whose page is open. */
    active?: boolean;
  }
>(
  (
    {
      icon,
      label,
      badge,
      active = false,
      tooltip,
      tooltipSide,
      className,
      ...props
    },
    ref,
  ) => {
    const variant = useContext(NavStripVariantContext);
    const isCaptioned = variant === "captioned";

    return (
      <WithTooltip
        content={tooltip === undefined && !isCaptioned ? label : tooltip}
        side={tooltipSide ?? (isCaptioned ? "top" : "bottom")}
      >
        <Button
          ref={ref}
          type="button"
          aria-label={label}
          aria-current={active ? "page" : undefined}
          variant="ghost"
          size="icon"
          data-slot="nav-action"
          className={cn(
            NAV_CONTROL_CLASS,
            variant === null && "rounded-lg",
            variant === "inline" &&
              "h-7.5 rounded-(--nav-strip-item-radius) pointer-coarse:h-9",
            isCaptioned && NAV_CAPTIONED_CLASS,
            "aria-[current=page]:bg-state-active aria-[current=page]:text-foreground",
            className,
          )}
          {...props}
        >
          <BadgedGlyph icon={icon} badge={badge} filled={active} />
          {isCaptioned ? (
            <span className="max-w-full min-w-0 truncate px-0.5 text-caption leading-[13px] font-medium">
              {label}
            </span>
          ) : null}
        </Button>
      </WithTooltip>
    );
  },
);

NavAction.displayName = "NavAction";

/**
 * Keeps the trigger in place when there is nothing to show. Dropping it would
 * mount a new button, and the old one takes keyboard focus with it.
 */
function WithTooltip({
  content,
  side,
  children,
}: {
  content: ReactNode;
  side: ComponentPropsWithoutRef<typeof TooltipContent>["side"];
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      {content === undefined || content === null ? null : (
        <TooltipContent side={side}>{content}</TooltipContent>
      )}
    </Tooltip>
  );
}

/**
 * The badge cuts its own gap out of the glyph, so it reads the same on a
 * translucent sidebar, a hovered item and the raised thumb.
 */
function BadgedGlyph({
  icon,
  badge,
  filled,
}: {
  icon: ReactNode;
  badge: NavBadge | undefined;
  filled: boolean;
}) {
  return (
    <span className="relative flex shrink-0 items-center justify-center">
      <span
        className={cn(
          "flex",
          filled &&
            "[&_[data-icon-root]]:[fill:color-mix(in_oklab,var(--ink)_18%,transparent)]",
          badge !== undefined &&
            (badge.count === undefined
              ? "[mask-image:radial-gradient(circle_at_calc(100%-1.5px)_1.5px,transparent_5px,black_5.5px)]"
              : "[mask-image:radial-gradient(circle_at_calc(100%-0.5px)_1.5px,transparent_9px,black_9.5px)]"),
        )}
      >
        {icon}
      </span>
      {badge === undefined ? null : (
        <NavBadgeMark
          badge={badge}
          className={cn(
            "absolute",
            badge.count === undefined
              ? "-top-0.5 -right-0.5"
              : "-top-1.5 left-[calc(100%-8px)]",
          )}
        />
      )}
    </span>
  );
}

const NAV_BADGE_TONE: Record<NavBadgeTone, string> = {
  neutral: "bg-(--chrome-foreground) text-background",
  attention:
    "bg-attention text-[color-mix(in_oklch,var(--attention)_20%,var(--ink))] dark:text-[color-mix(in_oklch,var(--attention)_20%,var(--canvas))]",
  failed: "bg-destructive text-destructive-foreground",
};

/**
 * The mark on its own, for a control that stands in for the strip, such as the
 * button that opens a hidden sidebar. Position it with `className`.
 */
export function NavBadgeMark({
  badge: { count, tone = "attention" },
  className,
}: {
  badge: NavBadge;
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      data-slot="nav-badge"
      data-tone={tone}
      className={cn(
        "pointer-events-none rounded-full",
        count === undefined
          ? "size-[7px]"
          : "inline-flex h-[15px] min-w-[15px] items-center justify-center px-1 text-2xs leading-none font-semibold tabular-nums",
        NAV_BADGE_TONE[tone],
        className,
      )}
    >
      {count === undefined ? null : count > 99 ? "99+" : count}
    </span>
  );
}
