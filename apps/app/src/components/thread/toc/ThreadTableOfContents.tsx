import { Button } from "@omnyo/shared-ui/button";
import { INSET_FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import {
  MENU_CONTENT_BASE_CLASS,
  MENU_ITEM_BASE_CLASS,
  MENU_LABEL_BASE_CLASS,
} from "@omnyo/shared-ui/menu-styles";
import { SegmentedControl } from "@omnyo/shared-ui/segmented-control";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PromptTextMention } from "@omnyo/domain";
import type {
  ThreadConversationOutlineItem,
  ThreadConversationOutlineResponse,
  TimelineConversationAttachments,
  TimelineConversationRow,
  TimelineRow,
} from "@omnyo/server-contract";
import { useScrollOverflowState } from "@/components/thread/timeline/useScrollOverflowState";
import { useBottomAnchoredScrollActions } from "@/components/ui/bottom-anchored-scroll-body.js";
import { timelineViewportTop } from "@/components/ui/bottom-anchored-scroll-snapshot.js";
import { REVEAL_LOCAL_TIMELINE_HISTORY } from "@/components/thread/timeline/useInitialTimelineWindow";
import { revealTimelineRow } from "@/components/thread/timeline/reveal-timeline-row.js";
import { useThreadConversationOutline } from "@/hooks/queries/thread-queries";
import { useSenderThreadMetadataById } from "@/hooks/useSenderThreadMetadataById";
import { PromptMentionIcon } from "@/components/promptbox/mentions/PromptMentionIcon";
import { PROMPT_MENTION_PILL_CLASS } from "@/components/promptbox/mentions/prompt-mention-display";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS } from "@omnyo/shared-ui/hover-reveal";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import {
  HOVER_DELAY_MS,
  FLOATING_POPOVER_MOTION,
  MOTION_DURATION_MS,
  TRANSITION_FALLBACK_SLACK_MS,
} from "@omnyo/shared-ui/motion";
import { ResponsiveDrawerShell } from "@omnyo/shared-ui/responsive-overlay";
import { useThreadOutlineRequests } from "@/components/thread/toc/thread-outline-request";
import { useThreadInitialLoadRevealed } from "@/components/thread/ThreadInitialLoad";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import {
  isHumanThreadInput,
  parseAgentMessageEnvelope,
} from "@omnyo/thread-view";
import { CompactMessagePreview } from "@/components/thread/timeline/CompactMessagePreview";
import { shiftMentionsToTextRange } from "@/components/thread/timeline/ConversationMessageMentions";
import {
  useResolveThreadTitle,
  useThreadTitleDisplayText,
} from "@/components/thread/ThreadTitleMentions";

export interface TocItem {
  id: string;
  label: string;
  text?: string;
  mentions?: readonly PromptTextMention[];
  role: "user" | "assistant";
}

type TocTab = "user" | "agent";

interface ActiveItemIds {
  agent: string | null;
  user: string | null;
  position: string | null;
}

interface ThreadTableOfContentsProps {
  contextBoundarySeq: number | null;
  threadId: string;
  timelineRows: readonly TimelineRow[];
  hasOlderTimelineRows: boolean;
  loadOlderTimelineRows: () => void | Promise<void>;
}

const TOC_MIN_VISIBLE_WIDTH_PX = 56 * 16;

const TOC_BOTTOM_ACTIVE_THRESHOLD_PX = 4;

const TOC_MIN_USER_MESSAGES = 3;

const TOC_MIN_RAIL_HEIGHT_PX = 152;

const TOC_ACTIVE_UPDATE_IDLE_MS = 120;

const TOC_JUMP_MAX_PAGE_LOADS = 1000;

const TOC_OPEN_REQUEST_FRAMES = 2;

const TOC_JUMP_RENDER_FRAMES = 6;

const TOC_OUTLINE_DEFER_MS = 250;

function toPreviewLabel(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function formatAttachmentCountLabel(
  imageCount: number,
  fileCount: number,
): string {
  const totalCount = imageCount + fileCount;

  if (totalCount === 0) return "Message";

  if (totalCount === 1) {
    return imageCount === 1 ? "Image attachment" : "File attachment";
  }

  return `${totalCount} attachments`;
}

function toTocLabel({
  attachments,
  text,
}: {
  attachments: TimelineConversationAttachments | null;
  text: string;
}): string {
  const textLabel = toPreviewLabel(text);

  if (textLabel) return textLabel;

  if (!attachments) return "Message";

  return formatAttachmentCountLabel(
    attachments.webImages + attachments.localImages,
    attachments.localFiles,
  );
}

const timelineTocItemsByRow = new WeakMap<
  TimelineConversationRow,
  TocItem | null
>();

function getTimelineTocItem(row: TimelineConversationRow): TocItem | null {
  const cachedItem = timelineTocItemsByRow.get(row);

  if (cachedItem !== undefined) return cachedItem;

  const text = row.text;

  if (
    row.role === "user" &&
    !isHumanThreadInput({
      initiator: row.initiator,
      senderThreadId: row.senderThreadId,
      systemMessageKind: row.systemMessageKind,
      text,
    })
  ) {
    timelineTocItemsByRow.set(row, null);

    return null;
  }

  const item: TocItem = {
    id: row.id,
    label: toTocLabel({ attachments: row.attachments, text }),
    text: text.trim().length === 0 ? undefined : text,
    mentions: row.role === "user" ? row.mentions : undefined,
    role: row.role,
  };

  timelineTocItemsByRow.set(row, item);

  return item;
}

function outlineItemToTocItem(item: ThreadConversationOutlineItem): TocItem {
  const summary = item.attachmentSummary;

  return {
    id: item.id,
    label:
      item.preview ||
      (summary
        ? formatAttachmentCountLabel(summary.imageCount, summary.fileCount)
        : "Message"),
    mentions: item.mentions,
    role: item.role,
  };
}

function partitionTocItems(items: Iterable<TocItem>): {
  agentItems: TocItem[];
  userItems: TocItem[];
} {
  const userItems: TocItem[] = [];
  const agentItems: TocItem[] = [];

  for (const item of items) {
    if (item.role === "user") {
      userItems.push(item);
    } else {
      agentItems.push(item);
    }
  }

  return { agentItems, userItems };
}

function mergeLiveTocItems(
  outlineItems: readonly TocItem[],
  timelineItems: readonly TocItem[],
): TocItem[] {
  const timelineItemsById = new Map(
    timelineItems.map((item) => [item.id, item]),
  );

  const outlineItemIds = new Set(outlineItems.map((item) => item.id));

  return [
    ...outlineItems.map((item) => timelineItemsById.get(item.id) ?? item),
    ...timelineItems.filter((item) => !outlineItemIds.has(item.id)),
  ];
}

function TocThreadMention({
  threadId,
  threadTitle,
}: {
  threadId: string;
  threadTitle: string | null;
}) {
  const label = useThreadTitleDisplayText(threadTitle ?? "Agent");

  return (
    <span
      className={cn(
        PROMPT_MENTION_PILL_CLASS,
        "max-w-32 shrink-0 bg-surface-raised/50 text-foreground",
      )}
      title={`Thread: ${label}`}
    >
      <PromptMentionIcon
        resource={{ kind: "thread", threadId, label }}
        className="size-3 shrink-0 self-center text-muted-foreground"
      />
      <span className="truncate">{label}</span>
    </span>
  );
}

function TocItemPreview({
  lineClamp = "line-clamp-2",
  item,
  senderThreadMetadataById,
}: {
  lineClamp?: "line-clamp-2" | "line-clamp-3";
  item: TocItem;
  senderThreadMetadataById: ReadonlyMap<string, { title: string | null }>;
}) {
  const text = item.text ?? item.label;
  const source = parseAgentMessageEnvelope(text);

  if (source === null) {
    return (
      <CompactMessagePreview
        className={lineClamp}
        text={text}
        mentions={item.mentions}
      />
    );
  }

  const body = text.slice(source.bodyStart);

  return (
    <span className="flex min-w-0 items-start gap-1">
      <TocThreadMention
        threadId={source.senderThreadId}
        threadTitle={
          senderThreadMetadataById.get(source.senderThreadId)?.title ?? null
        }
      />
      <CompactMessagePreview
        className={cn("min-w-0", lineClamp)}
        text={body || "Message"}
        mentions={shiftMentionsToTextRange({
          mentions: item.mentions ?? [],
          rangeStart: source.bodyStart,
          rangeEnd: text.length,
        })}
      />
    </span>
  );
}

function mergeOutlineTocItems(
  outlineItems: readonly ThreadConversationOutlineItem[] | undefined,
  timelineItems: readonly TocItem[],
): TocItem[] {
  if (!outlineItems || outlineItems.length === 0) return [...timelineItems];

  return mergeLiveTocItems(
    outlineItems.map(outlineItemToTocItem),
    timelineItems,
  );
}

function useConversationTocItems({
  agentOutlineItems,
  timelineRows,
  userOutlineItems,
}: {
  agentOutlineItems: readonly ThreadConversationOutlineItem[] | undefined;
  timelineRows: readonly TimelineRow[];
  userOutlineItems: readonly ThreadConversationOutlineItem[] | undefined;
}) {
  const timelineTocItems = useMemo(
    () =>
      partitionTocItems(
        timelineRows
          .filter((row) => row.kind === "conversation")
          .flatMap((row) => {
            const item = getTimelineTocItem(row);

            return item === null ? [] : [item];
          }),
      ),
    [timelineRows],
  );

  const userItems = useMemo(
    () => mergeOutlineTocItems(userOutlineItems, timelineTocItems.userItems),
    [timelineTocItems.userItems, userOutlineItems],
  );

  const agentItems = useMemo(
    () => mergeOutlineTocItems(agentOutlineItems, timelineTocItems.agentItems),
    [agentOutlineItems, timelineTocItems.agentItems],
  );

  return { agentItems, userItems };
}

function currentOutlineItems(
  data: ThreadConversationOutlineResponse | undefined,
  contextBoundarySeq: number | null,
): readonly ThreadConversationOutlineItem[] | undefined {
  return contextBoundarySeq !== null &&
    (data?.maxSeq ?? -1) < contextBoundarySeq
    ? undefined
    : data?.items;
}

function useThreadTocLayout(rootElement: HTMLElement | null) {
  const [layout, setLayout] = useState<{
    mode: "measuring" | "rail" | "compact";
    height: number;
  }>(() => ({
    mode: typeof ResizeObserver === "undefined" ? "rail" : "measuring",
    height: 0,
  }));

  useEffect(() => {
    const host =
      rootElement?.closest<HTMLElement>("[data-scroll-overlay]") ?? null;

    if (!host || typeof ResizeObserver === "undefined") return;

    const resizeObserver = new ResizeObserver(([entry]) => {
      if (!entry) return;

      const inlineSize =
        entry.contentBoxSize[0]?.inlineSize ?? entry.contentRect.width;

      const blockSize =
        entry.contentBoxSize[0]?.blockSize ?? entry.contentRect.height;

      const mode =
        inlineSize >= TOC_MIN_VISIBLE_WIDTH_PX &&
        blockSize >= TOC_MIN_RAIL_HEIGHT_PX
          ? "rail"
          : "compact";

      setLayout((current) =>
        current.mode === mode && current.height === blockSize
          ? current
          : { mode, height: blockSize },
      );
    });

    resizeObserver.observe(host, { box: "content-box" });

    return () => resizeObserver.disconnect();
  }, [rootElement]);

  return layout;
}

function isElementRendered(element: HTMLElement): boolean {
  return (
    element.isConnected &&
    (typeof element.checkVisibility !== "function" || element.checkVisibility())
  );
}

function findTimelineRowElements(
  scrollElement: HTMLElement | null,
): HTMLElement[] {
  return scrollElement
    ? Array.from(
        scrollElement.querySelectorAll<HTMLElement>("[data-timeline-row-id]"),
      )
    : [];
}

function findTimelineRowElement(
  scrollElement: HTMLElement | null,
  rowId: string,
): HTMLElement | null {
  return (
    findTimelineRowElements(scrollElement).find(
      (row) => row.dataset.timelineRowId === rowId,
    ) ?? null
  );
}

function waitForAnimationFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === "undefined") {
      resolve();

      return;
    }

    window.requestAnimationFrame(() => resolve());
  });
}

function isScrollElementNearBottom(scrollElement: HTMLElement): boolean {
  return (
    scrollElement.scrollHeight -
      scrollElement.clientHeight -
      scrollElement.scrollTop <=
    TOC_BOTTOM_ACTIVE_THRESHOLD_PX
  );
}

function findFirstVisibleItemId({
  rows,
  scrollBottom,
  scrollTop,
}: {
  rows: readonly HTMLElement[];
  scrollBottom: number;
  scrollTop: number;
}): string | null {
  let low = 0;
  let high = rows.length - 1;
  let visibleRow: HTMLElement | null = null;
  let visibleRect: DOMRect | null = null;

  while (low <= high) {
    const index = low + Math.floor((high - low) / 2);
    const row = rows[index];

    if (!row) break;
    const rect = row.getBoundingClientRect();

    if (rect.bottom <= scrollTop) {
      low = index + 1;
      continue;
    }

    visibleRow = row;
    visibleRect = rect;
    high = index - 1;
  }

  if (!visibleRow || !visibleRect || visibleRect.top >= scrollBottom) {
    return null;
  }

  return visibleRow.dataset.timelineRowId ?? null;
}

function findLastVisibleItemId({
  rows,
  scrollBottom,
  scrollTop,
}: {
  rows: readonly HTMLElement[];
  scrollBottom: number;
  scrollTop: number;
}): string | null {
  let low = 0;
  let high = rows.length - 1;
  let visibleRow: HTMLElement | null = null;
  let visibleRect: DOMRect | null = null;

  while (low <= high) {
    const index = low + Math.floor((high - low) / 2);
    const row = rows[index];

    if (!row) break;
    const rect = row.getBoundingClientRect();

    if (rect.top >= scrollBottom) {
      high = index - 1;
      continue;
    }

    visibleRow = row;
    visibleRect = rect;
    low = index + 1;
  }

  if (!visibleRow || !visibleRect || visibleRect.bottom <= scrollTop) {
    return null;
  }

  return visibleRow.dataset.timelineRowId ?? null;
}

export function findActiveItemIds({
  agentItems,
  scrollElement,
  userItems,
}: {
  agentItems: readonly TocItem[];
  scrollElement: HTMLElement | null;
  userItems: readonly TocItem[];
}): ActiveItemIds {
  if (!scrollElement || (userItems.length === 0 && agentItems.length === 0)) {
    return { agent: null, user: null, position: null };
  }

  const scrollRect = scrollElement.getBoundingClientRect();
  const scrollTop = timelineViewportTop(scrollElement, scrollRect);
  const scrollBottom = scrollRect.bottom;
  const isNearBottom = isScrollElementNearBottom(scrollElement);
  const rolesById = new Map<string, TocTab>();

  for (const item of userItems) rolesById.set(item.id, "user");

  for (const item of agentItems) rolesById.set(item.id, "agent");
  const userRows: HTMLElement[] = [];
  const agentRows: HTMLElement[] = [];
  const timelineRowElements = findTimelineRowElements(scrollElement);

  for (const row of timelineRowElements) {
    const rowId = row.dataset.timelineRowId;

    if (!rowId) continue;
    const role = rolesById.get(rowId);

    if (role === "user") {
      userRows.push(row);
    } else if (role === "agent") {
      agentRows.push(row);
    }
  }

  if (isNearBottom) {
    return {
      agent: findLastVisibleItemId({
        rows: agentRows,
        scrollBottom,
        scrollTop,
      }),
      user: findLastVisibleItemId({
        rows: userRows,
        scrollBottom,
        scrollTop,
      }),
      position: findLastVisibleItemId({
        rows: timelineRowElements,
        scrollBottom,
        scrollTop,
      }),
    };
  }

  return {
    agent: findFirstVisibleItemId({
      rows: agentRows,
      scrollBottom,
      scrollTop,
    }),
    user: findFirstVisibleItemId({
      rows: userRows,
      scrollBottom,
      scrollTop,
    }),
    position: findFirstVisibleItemId({
      rows: timelineRowElements,
      scrollBottom,
      scrollTop,
    }),
  };
}

function TocPanelContents({
  activeId,
  activeTab,
  compact,
  hasAgentMessages,
  items,
  open,
  pendingJumpId,
  senderThreadMetadataById,
  onSelectTab,
  onSelectItem,
}: {
  activeId: string | null;
  activeTab: TocTab;
  compact: boolean;
  hasAgentMessages: boolean;
  items: readonly TocItem[];
  open: boolean;
  pendingJumpId: string | null;
  senderThreadMetadataById: ReadonlyMap<string, { title: string | null }>;
  onSelectTab: (tab: TocTab) => void;
  onSelectItem: (id: string) => void;
}) {
  const {
    aboveOverflow,
    belowOverflow,
    bottomSentinelRef,
    scrollRef,
    topSentinelRef,
  } = useScrollOverflowState<HTMLDivElement>({
    enabled: open,
    measureOverflow: true,
  });

  const itemEls = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    if (!open) return;
    const container = scrollRef.current;
    const el = activeId ? itemEls.current.get(activeId) : null;

    if (!container || !el) return;
    const containerRect = container.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const pad = 32;

    if (elRect.top < containerRect.top + pad) {
      container.scrollTo({
        top: container.scrollTop - (containerRect.top + pad - elRect.top),
      });
    } else if (elRect.bottom > containerRect.bottom - pad) {
      container.scrollTo({
        top:
          container.scrollTop + (elRect.bottom - (containerRect.bottom - pad)),
      });
    }
  }, [activeId, items, open, scrollRef]);

  return (
    <>
      {hasAgentMessages ? (
        <SegmentedControl
          size="sm"
          fullWidth
          ariaLabel="Messages"
          value={activeTab}
          options={[
            { value: "agent", label: "Agent messages" },
            { value: "user", label: "Your messages" },
          ]}
          onValueChange={onSelectTab}
          className="mb-1 shrink-0"
        />
      ) : (
        <div className={MENU_LABEL_BASE_CLASS}>Your messages</div>
      )}
      <div className="relative isolate flex min-h-0 flex-col">
        <div
          ref={scrollRef}
          className={cn(
            "overflow-y-auto overflow-x-hidden",
            compact ? "max-h-[60dvh]" : "max-h-64",
          )}
        >
          <div ref={topSentinelRef} aria-hidden className="h-px w-full" />
          <ul className="flex flex-col">
            {items.map((item) => {
              const active = item.id === activeId;
              const pending = item.id === pendingJumpId;
              const copyText = item.text ?? item.label;

              return (
                <li key={item.id}>
                  <ContextMenu>
                    <ContextMenuTrigger asChild>
                      <button
                        ref={(node) => {
                          if (node) itemEls.current.set(item.id, node);
                          else itemEls.current.delete(item.id);
                        }}
                        type="button"
                        aria-current={active ? "location" : undefined}
                        aria-busy={pending}
                        onClick={() => onSelectItem(item.id)}
                        className={cn(
                          MENU_ITEM_BASE_CLASS,
                          INSET_FOCUS_RING_CLASS,
                          "w-full cursor-pointer text-left",
                          active ? "bg-state-hover" : "hover:bg-state-hover",
                        )}
                      >
                        <span
                          className={cn(
                            "min-w-0 wrap-anywhere",
                            active
                              ? "text-foreground"
                              : "text-muted-foreground",
                            pending && "motion-safe:animate-pulse",
                          )}
                        >
                          <TocItemPreview
                            item={item}
                            senderThreadMetadataById={senderThreadMetadataById}
                          />
                        </span>
                      </button>
                    </ContextMenuTrigger>
                    <ContextMenuContent
                      size="compact"
                      aria-label="Outline item options"
                    >
                      <ContextMenuItem onSelect={() => onSelectItem(item.id)}>
                        <Icon name="CornerDownRight" aria-hidden="true" />
                        Jump to message
                      </ContextMenuItem>
                      <ContextMenuItem
                        onSelect={() => {
                          void copyToClipboardWithToast(copyText, {
                            successMessage: "Copied text",
                          });
                        }}
                      >
                        <Icon name="Copy" aria-hidden="true" />
                        Copy message text
                      </ContextMenuItem>
                    </ContextMenuContent>
                  </ContextMenu>
                </li>
              );
            })}
          </ul>
          <div ref={bottomSentinelRef} aria-hidden className="h-px w-full" />
        </div>
        {aboveOverflow ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-8 bg-gradient-to-b from-popover/90 via-popover/60 to-transparent"
          />
        ) : null}
        {belowOverflow ? (
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-8 bg-gradient-to-t from-popover/90 via-popover/60 to-transparent"
          />
        ) : null}
      </div>
    </>
  );
}

function PromptScrubber({
  items,
  boundary,
  currentId,
  pending,
  onSelect,
  outlineOpen,
  onCloseOutline,
  senderThreadMetadataById,
}: {
  items: readonly TocItem[];
  boundary: Element | undefined;
  currentId: string | null;
  pending: boolean;
  onSelect: (id: string) => void;
  outlineOpen: boolean;
  onCloseOutline: () => void;
  senderThreadMetadataById: ReadonlyMap<string, { title: string | null }>;
}) {
  const resolveMentionLabel = useResolveThreadTitle();
  const rail = useRef<HTMLDivElement>(null);
  const drag = useRef<number | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);

  const indexes = useMemo(
    () => new Map(items.map((item, index) => [item.id, index])),
    [items],
  );

  const current = currentId === null ? undefined : indexes.get(currentId);
  const preview = previewId === null ? undefined : indexes.get(previewId);
  const index = preview ?? current ?? 0;
  const item = items[index]!;
  const showing = preview !== undefined && !outlineOpen;

  const position = (i: number, radius: number) =>
    `clamp(0px, calc(${((i + 0.5) / items.length) * 100}% - ${radius}px), calc(100% - ${radius * 2}px))`;

  const dismiss = () => {
    drag.current = null;
    setPreviewId(null);
  };

  const show = (next: number) => {
    if (outlineOpen) onCloseOutline();
    setPreviewId(items[Math.max(0, Math.min(next, items.length - 1))]!.id);
  };

  const commit = () => {
    dismiss();

    if (previewId === null || preview !== undefined) onSelect(item.id);
  };

  const point = (y: number) => {
    const bounds = rail.current?.getBoundingClientRect();

    if (!bounds?.height) return;
    show(Math.floor(((y - bounds.top) / bounds.height) * items.length));
  };

  const step = useEffectEvent((delta: number) => show(index + delta));
  useEffect(() => {
    const element = rail.current;

    if (!element) return;

    const wheel = (event: WheelEvent) => {
      if (!event.deltaY || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      step(Math.sign(event.deltaY));
    };

    element.addEventListener("wheel", wheel, { passive: false });

    return () => element.removeEventListener("wheel", wheel);
  }, []);

  const ordinal = `Prompt ${index + 1} of ${items.length}`;

  return (
    <div
      ref={rail}
      role="slider"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Chat position"
      aria-description="Use the arrow keys to preview prompts, Enter to jump, or Escape to cancel."
      aria-valuemin={1}
      aria-valuemax={items.length}
      aria-valuenow={index + 1}
      aria-valuetext={`${ordinal}. ${resolveMentionLabel(item.label).slice(0, 160)}`}
      aria-busy={pending}
      className={cn(
        "relative h-full w-9 cursor-ns-resize touch-none select-none rounded-lg",
        INSET_FOCUS_RING_CLASS,
      )}
      onPointerDown={(event) => {
        if (event.button !== 0 || drag.current !== null) return;
        drag.current = event.pointerId;
        event.currentTarget.setPointerCapture(event.pointerId);

        if (!showing || event.pointerType === "touch") point(event.clientY);
      }}
      onPointerMove={(event) => {
        if (
          drag.current !== null
            ? drag.current !== event.pointerId
            : event.pointerType === "touch" || event.buttons !== 0
        )
          return;
        point(event.clientY);
      }}
      onPointerUp={(event) => {
        if (drag.current !== event.pointerId) return;
        commit();
      }}
      onLostPointerCapture={(event) => {
        if (drag.current === event.pointerId) dismiss();
      }}
      onPointerCancel={(event) => {
        if (drag.current === event.pointerId) dismiss();
      }}
      onPointerLeave={() => {
        if (drag.current === null) dismiss();
      }}
      onFocus={(event) => {
        if (drag.current === null && event.target.matches(":focus-visible"))
          show(index);
      }}
      onBlur={dismiss}
      onKeyDown={(event) => {
        if (event.metaKey || event.ctrlKey || event.altKey) return;

        switch (event.key) {
          case "ArrowUp":
          case "ArrowLeft":
            show(index - 1);
            break;
          case "ArrowDown":
          case "ArrowRight":
            show(index + 1);
            break;
          case "PageUp":
            show(index - 10);
            break;
          case "PageDown":
            show(index + 10);
            break;
          case "Home":
            show(0);
            break;
          case "End":
            show(items.length - 1);
            break;
          case "Enter":
          case " ":
            commit();
            break;
          case "Escape":
            if (!showing) return;
            dismiss();
            break;
          default:
            return;
        }

        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <span
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-y-0 forced-colors:border-l",
          showing
            ? "right-3.25 w-1.75 bg-[repeating-linear-gradient(to_bottom,currentColor_0_1px,transparent_1px_8px)] text-foreground/25"
            : "right-3.75 w-0.75 rounded-full bg-foreground/13",
        )}
      />
      {current !== undefined && (
        <span
          aria-hidden
          className={cn(
            "pointer-events-none absolute right-3.75 h-7 w-0.75 rounded-full bg-muted-foreground forced-colors:bg-[CanvasText] forced-colors:forced-color-adjust-none",
            pending && "motion-safe:animate-pulse",
          )}
          style={{ top: position(current, 14) }}
        />
      )}
      <Tooltip
        open={showing}
        onOpenChange={(next) => {
          if (!next && drag.current === null) dismiss();
        }}
        delayDuration={HOVER_DELAY_MS.immediate}
        disableHoverableContent
      >
        <TooltipTrigger asChild>
          <span
            aria-hidden
            className="pointer-events-none absolute right-3 h-2.25 w-4"
            style={{ top: position(index, 4.5) }}
          >
            {showing && (
              <span className="absolute right-0 size-2.25 rounded-full bg-foreground ring-3 ring-background forced-colors:forced-color-adjust-none forced-colors:bg-[CanvasText]" />
            )}
          </span>
        </TooltipTrigger>
        <TooltipContent
          side="left"
          updatePositionStrategy="always"
          collisionBoundary={boundary}
          className="pointer-events-none w-max max-w-62 rounded-xl px-3 py-2.25 text-sm leading-4.5 text-pretty"
        >
          <span className="mb-1 block text-caption leading-3.5 text-muted-foreground tabular-nums">
            {ordinal}
          </span>
          <TocItemPreview
            lineClamp="line-clamp-3"
            item={item}
            senderThreadMetadataById={senderThreadMetadataById}
          />
        </TooltipContent>
      </Tooltip>
    </div>
  );
}

export function ThreadTableOfContents({
  contextBoundarySeq,
  threadId,
  timelineRows,
  hasOlderTimelineRows,
  loadOlderTimelineRows,
}: ThreadTableOfContentsProps) {
  const initialLoadRevealed = useThreadInitialLoadRevealed();
  const bottomAnchor = useBottomAnchoredScrollActions();
  const [rootElement, setRootElement] = useState<HTMLElement | null>(null);
  const { mode, height } = useThreadTocLayout(rootElement);
  const railVisible = mode === "rail";
  const [open, setOpen] = useState(false);
  const [panelWasOpen, setPanelWasOpen] = useState(false);
  const [panelClosing, setPanelClosing] = useState(false);

  if (panelWasOpen !== open) {
    setPanelWasOpen(open);
    setPanelClosing(!open);
  }

  useEffect(() => {
    if (!panelClosing) return;

    const id = window.setTimeout(
      () => setPanelClosing(false),
      MOTION_DURATION_MS.fast + TRANSITION_FALLBACK_SLACK_MS,
    );

    return () => window.clearTimeout(id);
  }, [panelClosing]);

  const [tab, setTab] = useState<TocTab>("user");
  const outlineTriggerRef = useRef<HTMLButtonElement>(null);
  const [hoveredThreadId, setHoveredThreadId] = useState<string | null>(null);

  const [deferredOutlineThreadId, setDeferredOutlineThreadId] = useState<
    string | null
  >(null);

  const railHovered = hoveredThreadId === threadId;
  const outlineDeferredReady = deferredOutlineThreadId === threadId;
  const outlineVisible = railVisible || open;

  useEffect(() => {
    if (
      !initialLoadRevealed ||
      !railVisible ||
      timelineRows.length === 0 ||
      open ||
      railHovered ||
      outlineDeferredReady
    ) {
      return;
    }

    const timer = window.setTimeout(
      () => setDeferredOutlineThreadId(threadId),
      TOC_OUTLINE_DEFER_MS,
    );

    return () => window.clearTimeout(timer);
  }, [
    initialLoadRevealed,
    open,
    outlineDeferredReady,
    railHovered,
    railVisible,
    threadId,
    timelineRows.length,
  ]);

  const outlineEnabled =
    initialLoadRevealed &&
    outlineVisible &&
    timelineRows.length > 0 &&
    (open || (railVisible && (railHovered || outlineDeferredReady)));

  const userOutlineQuery = useThreadConversationOutline(threadId, "user", {
    enabled: outlineEnabled,
  });

  const agentOutlineQuery = useThreadConversationOutline(
    threadId,
    "assistant",
    { enabled: outlineEnabled && open && tab === "agent" },
  );

  const senderThreadMetadataById = useSenderThreadMetadataById();

  const { agentItems, userItems } = useConversationTocItems({
    agentOutlineItems: currentOutlineItems(
      agentOutlineQuery.data,
      contextBoundarySeq,
    ),
    timelineRows,
    userOutlineItems: currentOutlineItems(
      userOutlineQuery.data,
      contextBoundarySeq,
    ),
  });

  const [activeUserId, setActiveUserId] = useState<string | null>(null);
  const [activeAgentId, setActiveAgentId] = useState<string | null>(null);

  const [activePositionRowId, setActivePositionRowId] = useState<string | null>(
    null,
  );

  const [pendingJumpId, setPendingJumpId] = useState<string | null>(null);

  const activeIdsRef = useRef<ActiveItemIds>({
    agent: null,
    user: null,
    position: null,
  });

  const hasAgentMessages = agentItems.length > 0;
  const activeTab = tab === "agent" && hasAgentMessages ? "agent" : "user";
  const items = activeTab === "user" ? userItems : agentItems;
  const activeId = activeTab === "user" ? activeUserId : activeAgentId;

  const userSectionByRowId = useMemo(() => {
    const userIds = new Set(userItems.map((item) => item.id));
    const firstUserRow = timelineRows.find((row) => userIds.has(row.id));

    const firstUserIndex = firstUserRow
      ? userItems.findIndex((item) => item.id === firstUserRow.id)
      : userItems.length;

    let userId = userItems[firstUserIndex - 1]?.id ?? null;
    const sections = new Map<string, string>();

    for (const row of timelineRows) {
      if (userIds.has(row.id)) userId = row.id;

      if (userId !== null) sections.set(row.id, userId);
    }

    return sections;
  }, [timelineRows, userItems]);

  const positionUserId =
    (activePositionRowId === null
      ? null
      : userSectionByRowId.get(activePositionRowId)) ?? activeUserId;

  const hasOlderRef = useRef(hasOlderTimelineRows);
  hasOlderRef.current = hasOlderTimelineRows;
  const loadOlderRef = useRef(loadOlderTimelineRows);
  loadOlderRef.current = loadOlderTimelineRows;
  const jumpGeneration = useRef(0);
  const mountedRef = useRef(true);
  const openRequestFrameRef = useRef<number | null>(null);

  const cancelOpenRequest = useCallback(() => {
    if (openRequestFrameRef.current === null) return;
    window.cancelAnimationFrame(openRequestFrameRef.current);
    openRequestFrameRef.current = null;
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    jumpGeneration.current++;
    setPendingJumpId(null);

    return () => {
      mountedRef.current = false;
      cancelOpenRequest();
    };
  }, [cancelOpenRequest, threadId]);

  const hasLoadedItems = userItems.length > 0 || agentItems.length > 0;

  const compact =
    mode === "compact" ||
    (railVisible && userItems.length < TOC_MIN_USER_MESSAGES && hasLoadedItems);

  const panelAvailable = compact
    ? hasLoadedItems || hasOlderTimelineRows
    : railVisible && userItems.length >= TOC_MIN_USER_MESSAGES;

  const pendingOpenRequestRef = useRef(false);

  const startOpenRequest = () => {
    cancelOpenRequest();
    let framesLeft = TOC_OPEN_REQUEST_FRAMES;

    const step = () => {
      framesLeft -= 1;

      if (framesLeft > 0) {
        openRequestFrameRef.current = window.requestAnimationFrame(step);

        return;
      }

      openRequestFrameRef.current = null;
      setOpen(true);
      outlineTriggerRef.current?.focus();
    };

    openRequestFrameRef.current = window.requestAnimationFrame(step);
  };

  useThreadOutlineRequests(threadId, () => {
    if (mode === "measuring") {
      pendingOpenRequestRef.current = true;

      return;
    }

    if (rootElement === null || !isElementRendered(rootElement)) return;
    startOpenRequest();
  });

  useEffect(() => {
    if (!pendingOpenRequestRef.current || mode === "measuring") return;

    if (!panelAvailable) {
      pendingOpenRequestRef.current = false;

      return;
    }

    if (rootElement === null || !isElementRendered(rootElement)) return;
    pendingOpenRequestRef.current = false;
    startOpenRequest();
  });

  useEffect(() => {
    if (!open || compact || !railVisible || rootElement === null) return;

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && rootElement.contains(event.target)) {
        return;
      }

      setOpen(false);
    };

    document.addEventListener("pointerdown", closeOnOutsidePointer);

    return () => {
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
    };
  }, [compact, railVisible, open, rootElement]);

  const tocItemsRef = useRef({ agentItems, userItems });
  tocItemsRef.current = { agentItems, userItems };
  const scheduleActiveItemsUpdateRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!outlineVisible || !initialLoadRevealed) {
      scheduleActiveItemsUpdateRef.current = null;

      return;
    }

    const scrollElement = bottomAnchor?.getScrollElement();

    if (!scrollElement) {
      scheduleActiveItemsUpdateRef.current = null;

      return;
    }

    const publishActiveItems = (nextActiveIds: ActiveItemIds) => {
      const currentActiveIds = activeIdsRef.current;

      if (nextActiveIds.user !== currentActiveIds.user) {
        setActiveUserId(nextActiveIds.user);
      }

      if (nextActiveIds.agent !== currentActiveIds.agent) {
        setActiveAgentId(nextActiveIds.agent);
      }

      if (nextActiveIds.position !== currentActiveIds.position) {
        setActivePositionRowId(nextActiveIds.position);
      }

      activeIdsRef.current = nextActiveIds;
    };

    const updateActiveItems = () => {
      const currentItems = tocItemsRef.current;
      publishActiveItems(
        findActiveItemIds({
          agentItems: currentItems.agentItems,
          scrollElement,
          userItems: currentItems.userItems,
        }),
      );
    };

    let updateTimeout: number | null = null;

    const scheduleActiveItemsUpdate = () => {
      if (updateTimeout !== null) {
        window.clearTimeout(updateTimeout);
      }

      updateTimeout = window.setTimeout(() => {
        updateTimeout = null;
        updateActiveItems();
      }, TOC_ACTIVE_UPDATE_IDLE_MS);
    };

    scheduleActiveItemsUpdateRef.current = scheduleActiveItemsUpdate;
    scheduleActiveItemsUpdate();
    scrollElement.addEventListener("scroll", scheduleActiveItemsUpdate, {
      passive: true,
    });

    const resizeObserver =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(scheduleActiveItemsUpdate);

    resizeObserver?.observe(scrollElement);

    return () => {
      scheduleActiveItemsUpdateRef.current = null;
      scrollElement.removeEventListener("scroll", scheduleActiveItemsUpdate);
      resizeObserver?.disconnect();

      if (updateTimeout !== null) {
        window.clearTimeout(updateTimeout);
      }
    };
  }, [bottomAnchor, initialLoadRevealed, outlineVisible]);

  useEffect(() => {
    if (!outlineVisible || !initialLoadRevealed) return;
    scheduleActiveItemsUpdateRef.current?.();
  }, [agentItems, initialLoadRevealed, outlineVisible, userItems]);

  const handleSelect = useCallback(
    async (id: string) => {
      const getScrollElement = () => bottomAnchor?.getScrollElement() ?? null;

      const scrollToRow = (element: HTMLElement) => {
        revealTimelineRow(element, bottomAnchor);
      };

      const generation = ++jumpGeneration.current;

      const isCurrent = () =>
        mountedRef.current && jumpGeneration.current === generation;

      let row = findTimelineRowElement(getScrollElement(), id);

      if (row) {
        setPendingJumpId(null);
        scrollToRow(row);

        return;
      }

      setPendingJumpId(id);

      const waitForRenderedRow = async () => {
        for (let frame = 0; frame < TOC_JUMP_RENDER_FRAMES; frame++) {
          await waitForAnimationFrame();

          if (!isCurrent()) return null;
          const renderedRow = findTimelineRowElement(getScrollElement(), id);

          if (renderedRow) return renderedRow;
        }

        return null;
      };

      try {
        // INVARIANT: The outline can precede the first paint of older local rows.
        const viewport = getScrollElement();

        if (viewport?.querySelector("[data-initial-history-pending]")) {
          viewport.dispatchEvent(new Event(REVEAL_LOCAL_TIMELINE_HISTORY));
        }

        if (timelineRows.some((timelineRow) => timelineRow.id === id)) {
          row = await waitForRenderedRow();

          if (!isCurrent()) return;
        }

        let loads = 0;

        while (!row && hasOlderRef.current && loads < TOC_JUMP_MAX_PAGE_LOADS) {
          loads += 1;

          try {
            await Promise.resolve(loadOlderRef.current());
          } catch {
            break;
          }

          if (!isCurrent()) return;
          row = await waitForRenderedRow();

          if (!isCurrent()) return;
        }

        if (!row) row = findTimelineRowElement(getScrollElement(), id);

        if (row) scrollToRow(row);
      } finally {
        if (isCurrent()) setPendingJumpId(null);
      }
    },
    [bottomAnchor, timelineRows],
  );

  if (!panelAvailable) {
    return <span ref={setRootElement} aria-hidden className="hidden" />;
  }

  const panel = (
    <TocPanelContents
      activeId={activeId}
      activeTab={activeTab}
      compact={compact}
      hasAgentMessages={hasAgentMessages}
      items={items}
      open={open}
      pendingJumpId={pendingJumpId}
      senderThreadMetadataById={senderThreadMetadataById}
      onSelectTab={setTab}
      onSelectItem={(id) => {
        if (compact) setOpen(false);
        void handleSelect(id);
      }}
    />
  );

  if (compact) {
    return (
      <div ref={setRootElement} data-thread-toc="compact">
        <ResponsiveDrawerShell
          open={open}
          onOpenChange={setOpen}
          srLabel="Thread table of contents"
        >
          <div className="px-3 pb-3">{panel}</div>
        </ResponsiveDrawerShell>
      </div>
    );
  }

  return (
    <div
      ref={setRootElement}
      data-thread-toc="rail"
      className="relative -mr-3 w-9"
      style={{ height: height - 12 }}
      onMouseEnter={() => setHoveredThreadId(threadId)}
      onMouseLeave={(event) => {
        if (event.currentTarget.contains(document.activeElement)) return;
        setOpen(false);
      }}
      onBlurCapture={(event) => {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        ) {
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        setOpen(false);
        outlineTriggerRef.current?.focus();
      }}
    >
      <div className="relative h-full">
        <PromptScrubber
          key={threadId}
          items={userItems}
          boundary={rootElement?.closest("[data-scroll-overlay]") ?? undefined}
          currentId={positionUserId}
          pending={pendingJumpId !== null}
          onSelect={handleSelect}
          outlineOpen={open}
          onCloseOutline={() => setOpen(false)}
          senderThreadMetadataById={senderThreadMetadataById}
        />
        <Button
          variant="ghost"
          size="icon"
          ref={outlineTriggerRef}
          type="button"
          aria-label="Thread table of contents"
          aria-expanded={open}
          aria-controls={`thread-toc-panel-${threadId}`}
          onClick={() => setOpen((current) => !current)}
          className={cn(
            "absolute right-full bottom-0 flex text-muted-foreground",
            !open && [
              "opacity-0 hover:opacity-100 focus-visible:opacity-100",
              HOVER_REVEAL_NO_HOVER_VISIBLE_CLASS,
            ],
          )}
        >
          <Icon name="MoreHorizontal" aria-hidden />
        </Button>

        {open || panelClosing ? (
          <div
            id={`thread-toc-panel-${threadId}`}
            data-state={open ? "open" : "closed"}
            data-side="left"
            className={cn(
              "pointer-events-auto absolute right-full bottom-7 flex max-h-[calc(100%-1.75rem)] w-[18.25rem] flex-col max-w-[calc(100vw-3rem)] origin-bottom-right pr-1 data-[state=closed]:pointer-events-none",
              FLOATING_POPOVER_MOTION,
            )}
          >
            <div
              className={cn(MENU_CONTENT_BASE_CLASS, "flex min-h-0 flex-col")}
            >
              {panel}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
