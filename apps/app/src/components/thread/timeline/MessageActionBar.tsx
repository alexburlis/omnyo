import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import { CopyButton } from "../../ui/copy-button.js";
import { Icon } from "@omnyo/shared-ui/icon";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { useMinuteNow } from "@omnyo/shared-ui/hooks/use-minute-now";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  useMeasuredWidthSource,
  useMeasuredWidthValue,
  type MeasuredWidthSource,
} from "@/lib/measured-width-source";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { MESSAGE_ACTION_SLOT_HEIGHT_CLASS } from "./UserMessageBubble.js";
import { useTimelineStepRail } from "./timeline-step-rail";
import {
  MessageActionIcon,
  MessageActionMenuItems,
  NO_MESSAGE_ACTIONS,
  type MessageAction,
} from "./message-actions.js";

interface MessageActionBarProps {
  timestamp: number;
  showTimestamp?: boolean;
  timestampAccessory?: ReactNode;
  alignment: "start" | "end";
  actions: readonly MessageAction[];
}

const DESKTOP_ACTION_WIDTH_PX = 20;

const ACTION_ROW_GAP_PX = 8;

const OVERFLOW_TRIGGER_GAP_PX = 4;

const OVERFLOW_TRIGGER_TIGHTEN_CLASS = "-ml-1";

interface MessageActionRowLayout {
  inlineCount: number;
  overflowCount: number;
}

export function computeMessageActionRowLayout({
  actionCount,
  availableWidth,
  actionWidth,
}: {
  actionCount: number;
  availableWidth: number | undefined;
  actionWidth: number;
}): MessageActionRowLayout {
  if (actionCount <= 0) {
    return { inlineCount: 0, overflowCount: 0 };
  }

  if (availableWidth === undefined) {
    return { inlineCount: actionCount, overflowCount: 0 };
  }

  const inlineCount = Math.max(
    0,
    Math.min(
      actionCount,
      Math.floor(
        (availableWidth -
          actionWidth -
          OVERFLOW_TRIGGER_GAP_PX +
          ACTION_ROW_GAP_PX) /
          (actionWidth + ACTION_ROW_GAP_PX),
      ),
    ),
  );

  return { inlineCount, overflowCount: actionCount - inlineCount };
}

export function useMeasuredWidth({
  enabled,
  resolveTarget,
}: {
  enabled: boolean;
  resolveTarget?: (node: HTMLElement) => Element | null;
}): {
  measureRef: (node: HTMLElement | null) => void;
  width: number | undefined;
} {
  const { measureRef, source } = useMeasuredWidthSource({
    enabled,
    resolveTarget,
  });

  return { measureRef, width: useMeasuredWidthValue(source) };
}

/**
 * The top-level timeline's column width. Consumers select what they derive
 * from it, so a resize does not re-render every message's action row.
 */
export const MessageColumnWidthContext =
  createContext<MeasuredWidthSource | null>(null);

const ACTION_BUTTON_CLASS = `inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground ${CONTROL_HOVER_TRANSITION} ${INSET_FOCUS_RING_CLASS} hover:text-foreground disabled:pointer-events-none disabled:[&_[data-icon-root]]:opacity-40`;

const HOVER_REVEAL_CLASS =
  "opacity-0 transition-[color,opacity] duration-(--motion-duration-fast) group-hover/message:opacity-100 message-focus-visible:opacity-100";

const ACTION_TOOLTIP_SIDE = "bottom";

const MENU_CONTENT_WIDTH_CLASS = "max-w-[min(16rem,calc(100vw-1rem))]";

const MESSAGE_TIME_CLASS =
  "shrink-0 cursor-pointer select-none whitespace-nowrap text-2xs tabular-nums text-subtle-foreground opacity-80 transition-opacity group-hover/message:opacity-100 message-focus-visible:opacity-100";

const ACTION_ROW_CLASS =
  "absolute top-0 flex min-w-max max-w-full items-center gap-2 overflow-hidden data-[menu-open]:[&_button]:opacity-100";

const BUBBLE_ALIGN_INSET_CLASS = "pr-[13px] pointer-coarse:pr-[11px]";

const BUBBLE_ALIGN_OFFSET_CLASS = "right-[13px] pointer-coarse:right-[11px]";

const PROSE_ALIGN_INSET_CLASS = "-ml-1 pointer-coarse:-ml-1.5";

const STEP_SLOT_HEIGHT_CLASS = "h-0";

const STEP_ROW_ALIGN_CLASS = "z-20 left-auto right-0 ml-0";

const STEP_ROW_BACKDROP_INSET_PX = 16;

const STEP_ROW_BACKDROP_CLASS =
  "pl-4 [--message-action-backdrop:var(--background)] in-data-[surface-tone=sidebar]:[--message-action-backdrop:var(--sidebar)] group-hover/message:bg-[linear-gradient(to_right,transparent,var(--message-action-backdrop)_1rem)] message-focus-visible:bg-[linear-gradient(to_right,transparent,var(--message-action-backdrop)_1rem)] data-[menu-open]:bg-[linear-gradient(to_right,transparent,var(--message-action-backdrop)_1rem)]";

export const PROSE_COLUMN_INSET_CLASS = "";

export function findMessageActionTooltipCollisionBoundary(
  node: HTMLElement | null,
): HTMLElement | undefined {
  return node?.closest<HTMLElement>("[data-thread-window]") ?? undefined;
}

function DesktopMessageAction({
  action,
  className,
  collisionBoundary,
}: {
  action: MessageAction;
  className: string;
  collisionBoundary: HTMLElement | undefined;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {action.kind === "copy" ? (
          <CopyButton
            text={action.copyText ?? ""}
            imageUrl={action.copyImageUrl}
            label={action.label}
            className={className}
          />
        ) : (
          <button
            type="button"
            className={cn(ACTION_BUTTON_CLASS, className)}
            onClick={action.onSelect}
            disabled={action.disabled}
            aria-label={action.label}
          >
            <MessageActionIcon action={action} className="size-3" />
          </button>
        )}
      </TooltipTrigger>
      <TooltipContent
        side={ACTION_TOOLTIP_SIDE}
        collisionBoundary={collisionBoundary}
      >
        {action.label}
      </TooltipContent>
    </Tooltip>
  );
}

function formatMessageDay(date: Date, now: Date): string {
  if (date.toDateString() === now.toDateString()) {
    return "Today";
  }

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

export function formatShortMessageTime(timestamp: number, now: Date): string {
  const elapsed = Math.max(0, now.getTime() - timestamp);

  if (elapsed < 60_000) return "now";

  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m ago`;

  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h ago`;

  const date = new Date(timestamp);
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);

  const day =
    date.toDateString() === yesterday.toDateString()
      ? "Yesterday"
      : formatMessageDay(date, now);

  const time = date.toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });

  return `${day} - ${time}`;
}

const TIMESTAMP_WIDTH_CACHE_LIMIT = 256;

const measuredTimestampWidthCache = new Map<string, number>();

interface PendingTimestampMeasure {
  label: string;
  onMeasure: (width: number) => void;
  onMeasured: () => void;
}

const pendingTimestampMeasures = new Map<
  HTMLTimeElement,
  PendingTimestampMeasure
>();

let timestampMeasureFrameId: number | null = null;

function flushPendingTimestampMeasures(): void {
  timestampMeasureFrameId = null;
  const entries = [...pendingTimestampMeasures.entries()];
  pendingTimestampMeasures.clear();

  const measured: Array<{ entry: PendingTimestampMeasure; width: number }> = [];

  for (const [node, entry] of entries) {
    if (!node.isConnected) continue;
    const width = Math.ceil(node.getBoundingClientRect().width);
    measured.push({ entry, width });
  }

  for (const { entry, width } of measured) {
    if (width > 0) {
      if (measuredTimestampWidthCache.size >= TIMESTAMP_WIDTH_CACHE_LIMIT) {
        const oldest = measuredTimestampWidthCache.keys().next().value;

        if (oldest !== undefined) measuredTimestampWidthCache.delete(oldest);
      }

      measuredTimestampWidthCache.set(entry.label, width);
      entry.onMeasured();
    }

    entry.onMeasure(width);
  }
}

function scheduleTimestampMeasure(
  node: HTMLTimeElement,
  entry: PendingTimestampMeasure,
): () => void {
  pendingTimestampMeasures.set(node, entry);

  if (timestampMeasureFrameId === null) {
    timestampMeasureFrameId = window.requestAnimationFrame(
      flushPendingTimestampMeasures,
    );
  }

  return () => {
    pendingTimestampMeasures.delete(node);
  };
}

export function MessageTimestamp({
  timestamp,
  alignment = "start",
  onMeasure,
}: {
  timestamp: number;
  alignment?: "start" | "end";
  onMeasure?: (width: number) => void;
}) {
  const now = useMinuteNow();
  const date = new Date(timestamp);
  const label = formatShortMessageTime(timestamp, new Date(now));
  const timeRef = useRef<HTMLTimeElement>(null);
  const measuredLabelRef = useRef<string | null>(null);

  useLayoutEffect(() => {
    if (onMeasure === undefined || measuredLabelRef.current === label) return;

    const cachedWidth = measuredTimestampWidthCache.get(label);

    if (cachedWidth !== undefined) {
      measuredLabelRef.current = label;
      onMeasure(cachedWidth);

      return;
    }

    const node = timeRef.current;

    if (node === null) return;

    if (
      typeof window === "undefined" ||
      typeof window.requestAnimationFrame !== "function"
    ) {
      const width = Math.ceil(node.getBoundingClientRect().width);

      if (width > 0) measuredLabelRef.current = label;
      onMeasure(width);

      return;
    }

    return scheduleTimestampMeasure(node, {
      label,
      onMeasure,
      onMeasured: () => {
        measuredLabelRef.current = label;
      },
    });
  }, [label, onMeasure]);

  const exactTime = date.toLocaleString(undefined, {
    dateStyle: "full",
    timeStyle: "long",
  });

  return (
    <Popover presentation="responsive-on-open">
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={`Sent ${exactTime}`}
              className="inline-flex shrink-0 cursor-pointer items-center leading-none"
            >
              <time
                ref={timeRef}
                dateTime={date.toISOString()}
                className={cn(
                  MESSAGE_TIME_CLASS,
                  alignment === "end" && "pr-1",
                )}
                data-message-time=""
              >
                {label}
              </time>
            </button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top">{exactTime}</TooltipContent>
      </Tooltip>
      <PopoverContent className="w-auto max-w-80 px-3 py-2 text-xs" side="top">
        {exactTime}
      </PopoverContent>
    </Popover>
  );
}

export function MessageActionBar({
  timestamp,
  showTimestamp = true,
  timestampAccessory,
  alignment,
  actions,
}: MessageActionBarProps) {
  const isPointerCoarse = usePointerCoarse();
  const rowActions = isPointerCoarse ? NO_MESSAGE_ACTIONS : actions;

  const [collisionBoundary, setCollisionBoundary] = useState<
    HTMLElement | undefined
  >();

  const stepRail = useTimelineStepRail();

  const isStepHeadWithWork =
    alignment === "start" && stepRail?.role === "head" && stepRail.hasWork;

  const floatsOverStepWork = !isPointerCoarse && isStepHeadWithWork;

  const sharedColumn = useContext(MessageColumnWidthContext);

  const { measureRef, source: slotSource } = useMeasuredWidthSource({
    enabled: rowActions.length > 0,
  });

  const [timeWidth, setTimeWidth] = useState(0);
  const hasTimestampAccessory = Boolean(timestampAccessory);

  const { measureRef: accessoryMeasureRef, width: accessoryWidth = 0 } =
    useMeasuredWidth({ enabled: hasTimestampAccessory });

  const reservedWidth =
    (floatsOverStepWork ? STEP_ROW_BACKDROP_INSET_PX : 0) +
    (showTimestamp && timeWidth > 0 ? timeWidth + ACTION_ROW_GAP_PX : 0) +
    (hasTimestampAccessory && accessoryWidth > 0
      ? accessoryWidth + ACTION_ROW_GAP_PX
      : 0);

  const subscribeSlotWidth = useCallback(
    (listener: () => void) => {
      let unsubscribeColumn: (() => void) | null = null;

      const syncColumnSubscription = () => {
        if (slotSource.read() === undefined) {
          if (unsubscribeColumn === null && sharedColumn !== null) {
            unsubscribeColumn = sharedColumn.subscribe(listener);
          }
        } else if (unsubscribeColumn !== null) {
          unsubscribeColumn();
          unsubscribeColumn = null;
        }
      };

      syncColumnSubscription();

      const unsubscribeSlot = slotSource.subscribe(() => {
        syncColumnSubscription();
        listener();
      });

      return () => {
        unsubscribeSlot();
        unsubscribeColumn?.();
      };
    },
    [sharedColumn, slotSource],
  );

  const actionCount = rowActions.length;

  const selectInlineCount = () => {
    const measuredSlotWidth = slotSource.read();

    const slotWidth =
      measuredSlotWidth !== undefined
        ? measuredSlotWidth
        : sharedColumn?.read();

    return computeMessageActionRowLayout({
      actionCount,
      availableWidth:
        slotWidth === undefined ? undefined : slotWidth - reservedWidth,
      actionWidth: DESKTOP_ACTION_WIDTH_PX,
    }).inlineCount;
  };

  /**
   * Subscribe to the inline action count, not the raw width, so a window or
   * pane resize re-renders the row only when an action moves into or out of
   * the overflow menu.
   */
  const inlineCount = useSyncExternalStore(
    subscribeSlotWidth,
    selectInlineCount,
    selectInlineCount,
  );

  const [isMenuOpen, setIsMenuOpen] = useState(false);

  const slotRef = useCallback(
    (node: HTMLDivElement | null) => {
      measureRef(node);
      setCollisionBoundary(findMessageActionTooltipCollisionBoundary(node));
    },
    [measureRef],
  );

  const menuActions = rowActions.slice(inlineCount);

  if (!showTimestamp && !hasTimestampAccessory && rowActions.length === 0) {
    if (!isPointerCoarse || isStepHeadWithWork) return null;

    return <div aria-hidden className={MESSAGE_ACTION_SLOT_HEIGHT_CLASS} />;
  }

  const timeLeads = alignment === "start" && !floatsOverStepWork;

  const rowClass = cn(
    ACTION_ROW_CLASS,
    alignment === "end"
      ? BUBBLE_ALIGN_OFFSET_CLASS
      : cn(
          "left-0",
          (!timeLeads || (!showTimestamp && !hasTimestampAccessory)) &&
            PROSE_ALIGN_INSET_CLASS,
        ),
    floatsOverStepWork && cn(STEP_ROW_ALIGN_CLASS, STEP_ROW_BACKDROP_CLASS),
  );

  const messageTime = showTimestamp ? (
    <MessageTimestamp
      timestamp={timestamp}
      alignment={alignment}
      onMeasure={setTimeWidth}
    />
  ) : null;

  const accessory = hasTimestampAccessory ? (
    <span ref={accessoryMeasureRef} className="inline-flex shrink-0">
      {timestampAccessory}
    </span>
  ) : null;

  const slotClass = cn(
    "relative w-full",
    alignment === "end" && BUBBLE_ALIGN_INSET_CLASS,
  );

  return (
    <div
      ref={slotRef}
      className={cn(
        slotClass,
        floatsOverStepWork
          ? STEP_SLOT_HEIGHT_CLASS
          : MESSAGE_ACTION_SLOT_HEIGHT_CLASS,
      )}
    >
      <div className={rowClass} data-menu-open={isMenuOpen ? "" : undefined}>
        {timeLeads ? messageTime : null}
        {timeLeads ? accessory : null}
        {rowActions.slice(0, inlineCount).map((action) => (
          <DesktopMessageAction
            key={action.key ?? action.label}
            action={action}
            className={HOVER_REVEAL_CLASS}
            collisionBoundary={collisionBoundary}
          />
        ))}
        {menuActions.length > 0 ? (
          <DropdownMenu onOpenChange={setIsMenuOpen}>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className={cn(
                  ACTION_BUTTON_CLASS,
                  HOVER_REVEAL_CLASS,
                  inlineCount > 0 && OVERFLOW_TRIGGER_TIGHTEN_CLASS,
                  "data-[state=open]:text-foreground data-[state=open]:opacity-100",
                )}
                aria-label="Message actions"
                data-no-sidebar-swipe=""
              >
                <Icon name="MoreHorizontal" className="size-3" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align={alignment === "end" ? "end" : "start"}
              mobileTitle="Message actions"
              className={MENU_CONTENT_WIDTH_CLASS}
            >
              <MessageActionMenuItems actions={menuActions} />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {timeLeads ? null : accessory}
        {timeLeads ? null : messageTime}
      </div>
    </div>
  );
}
