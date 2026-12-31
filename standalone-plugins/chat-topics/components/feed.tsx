import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type {
  ComponentPropsWithRef,
  KeyboardEvent,
  MouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
  RefObject,
} from "react";
import { ProposalActions, ProposalChecks } from "./decision-field.tsx";
import { toast as sonnerToast } from "sonner";
import {
  experimental_Icon as Icon,
  experimental_ProjectIcon as ProjectIcon,
  experimental_useAppNavigate,
  experimental_useSidebarThreadSplit,
  experimental_useWindowOpenItems,
  useComposer,
  useSidebarThreadShortcut,
} from "@omnyo/plugin-sdk/app";
import type {
  ExperimentalAppOpenIntent,
  PluginSidebarThread,
  PluginSidebarThreadSplit,
  PluginThreadActionsInlineItem,
} from "@omnyo/plugin-sdk/app";
import { useChatSelected } from "./chat-selection.tsx";
import { NeedsYouAction, RetryAllButton } from "./needs-you.tsx";
import { sidebarSubtitle } from "../lib/subtitle.ts";
import { rowLine, upcomingLabel } from "../lib/feed.ts";
import { useGlanceCards } from "../lib/glance.ts";
import { openIntentFromClick } from "../lib/list-memory.ts";
import {
  INBOX_GROUP_LABEL,
  inboxGroupOf,
  inboxGroups,
  inboxGroupLayout,
  type InboxMemberLayout,
  type InboxGroupKey,
} from "../lib/inbox-groups.ts";
import { chatTapOptions } from "../lib/chat-tap.ts";
import { useThreadPrefetchHandlers } from "../lib/thread-prefetch.ts";
import { setRunningExpanded, useRunningExpanded } from "../lib/feed-store.ts";
import {
  SHELF_SECTION,
  buildTree,
  groupThreadOf,
  chatMarker,
  type ChatMarker,
  hasOwnActivity,
  subchatStatus,
  isStopping,
  rootAttention,
  showsUnread,
  threadActivityAt,
  type ChatNode,
  type ChatTree,
} from "../lib/grouping.ts";
import {
  UNDO_TOAST_MS,
  VIEW_LABEL,
  archiveRequest,
  bulkArchive,
  busyRoots,
  cancelWaitId,
  cardActionLine,
  chainsBehindPending,
  cardKind,
  cardSummary,
  dateInputValue,
  happenedWaitId,
  keyCommand,
  leavesInbox,
  moveLabel,
  affectedChatChoices,
  failureSubtitle,
  needsYouSubtitle,
  offersUndo,
  predictAct,
  restoreThreadRows,
  predictRetry,
  openTarget,
  pickedDate,
  primaryIntent,
  proposalOf,
  primaryLabel,
  replyTarget,
  reportRequest,
  runEntry,
  waitChoices,
  waitRequest,
  waitingChip,
  waitingSubtitle,
  waitingLabel,
  waitingIn,
  waitingLane,
  waitingNextAt,
  waitingRowCopy,
  waitingWhisper,
  WAITING_LANES,
  WAITING_LANE_LABEL,
  type ChoiceItem,
  type WaitingLane,
  type InboxWaitingRow,
  type InboxActRequest,
  type InboxSnapshot,
  type InboxCard,
  type InboxCommand,
  type InboxEntry,
  type InboxPrimary,
  type InboxRun,
  type KeyResult,
  type WaitChoice,
  inboxAssessment,
  inboxSection,
  readyToArchive,
  rowMark,
  type RowMark,
  shelvedOnly,
  runningProgress,
  runningStep,
  type RunningProgress,
} from "../lib/inbox.ts";
import {
  buildInboxFeedItems,
  feedItemKey,
  feedItemSection,
  feedStatusRow,
  itemActivityAt,
  itemThreadId,
  isHiddenByCoworker,
  type FeedItem as Item,
  type FeedSection as Section,
} from "../lib/inbox-feed-model.ts";
import {
  arrangeInbox,
  cardChanges,
  recentlyChanged,
  revealAbove,
  sameStatusOrder,
  shownCards,
  orderInboxStatusRows,
  writeInboxStatusOrder,
  type InboxFocus,
  type InboxLayout,
} from "../lib/inbox-layout.ts";
import { setLocalInboxStatusOrder, useSyncedInboxStatusOrder } from "../lib/use-inbox-sync.ts";
import { usePinnedSectionedOrder, type OrderFreeze } from "../lib/use-order-freeze.ts";
import { familyChildCount } from "../lib/subagents.ts";
import type { Tag } from "../lib/tags.ts";
import {
  createInboxFlights,
  deriveActiveOverlay,
  transitionToast,
  undoAfter,
  type FeedOverlay as Overlay,
  type ToastState,
} from "../lib/inbox-store.ts";
import { useInbox, type InboxOutcome } from "../lib/use-inbox.ts";
import { ChatActionsMenu, ChatRowMenu } from "./chat-actions.tsx";
import { RenameAlert, useInlineTitleEdit } from "./title-edit.tsx";
import { ListMotion } from "./list-motion.tsx";
import { SectionToggle } from "./section-toggle.tsx";
import { ProjectOrbit, syncStatusSpinClock } from "./chat-spinner.tsx";
import {
  DOT_LABEL,
  StateDot,
  AgentBadge,
  ChatRowMarker,
  chatRowLabel,
  nodeDot,
  type DotKind,
} from "./state-dot.tsx";
import { tagMenuItems } from "./tags.tsx";
import {
  RemoteMachineIcon,
  RowAgeSlot,
  RowChip,
  RowRail,
  RowTrailing,
  RunContext,
  SubChatToggle,
} from "./row-rail.tsx";
import { ThreadUsage } from "./thread-usage.tsx";
import type { TaskUsage } from "../lib/use-task-usage.ts";
import { ContinuationMark } from "./continuation-mark.tsx";
import { useSectionDrag } from "./section-drag.ts";
import { useShelfDrag, type ShelfDrag } from "./shelf-drag.ts";
import { inShelfOrder, withHeldShelf, type ShelfSlot } from "../lib/shelf-order.ts";
import type { ShelfReorder } from "../lib/use-shelf-reorder.ts";
import {
  INBOX_SECTION_LABEL,
  moveInboxGroup,
  useInboxSections,
  type InboxFoldKey,
  type InboxSectionKey,
} from "../lib/inbox-order.ts";
import { useScrolledPast } from "../lib/scrolled-past.ts";
import { useSubchatExpansion } from "../lib/subchat-expansion.ts";
import {
  DEFAULT_ROW_HEIGHT,
  SECTION_VIRTUALIZE_OVERSCAN,
  SECTION_VIRTUALIZE_THRESHOLD,
  computeSectionWindow,
  sectionWindowSegmentsEqual,
  type SectionWindowItem,
  type SectionWindowSegment,
} from "./feed-window.ts";

const COMPOSER_WAIT_MS = 3000;

const MOVE_TOAST_ID = "chat-topics-inbox-move";

const INSTANT_TOAST_CLASS = "omnyo-instant-toast";

const EMPTY_GROUP: Readonly<Record<InboxGroupKey, string>> = {
  need: "Nothing needs you right now",
  failed: "No failed chats",
  run: "Nothing is running",
  open: "No open chats",
  waiting: "Nothing is waiting",
  shelf: "The Shelf is empty",
};

const ACTIVE_INBOX_GROUPS: ReadonlySet<InboxGroupKey> = new Set(["need", "failed", "run", "open"]);

const FEED_SECTION: Readonly<Record<InboxSectionKey, string>> = {
  need: "inbox",
  failed: "failed",
  finished: "finished",
  ready: "ready",
  run: "run",
  waiting: "waiting",
  shelf: "shelf",
};

const EVENT_MAX = 60;

const ARRIVE_MS = 600;

function formatFailedOutcomeNotice(
  outcome: Extract<InboxOutcome, { kind: "failed" }> | undefined,
): string {
  const code = outcome?.code?.trim() || "inbox_action_failed";
  const base = outcome?.message?.trim() || "Couldn't complete that action. Try again.";

  return base.includes(`[${code}]`) ? base : `${base} [${code}]`;
}

const CHANGED_TEXT = "This card just changed. Check it and try again.";

const NO_CHANGES: ReadonlyMap<string, number> = new Map();

const CHAINED_COMMANDS: ReadonlySet<InboxCommand> = new Set(["open", "reply", "shelf"]);

const NO_ENTRIES: readonly InboxEntry[] = [];

const STATE_DOT: Readonly<Record<InboxEntry["state"], DotKind>> = {
  "needs-you": "need",
  failed: "failed",
  blocked: "blk",
  finished: "done",
  working: "run",
  waiting: "que",
  resting: "idle",
  archive: "done",
};

const INBOX_MENU_GROUP = "0_inbox";

const MENU_ACTIONS: Readonly<
  Record<"wait" | "reply", { label: string; icon: string; command: InboxCommand }>
> = {
  wait: { label: "Wait", icon: "Clock", command: "wait" },
  reply: { label: "Reply", icon: "MessageSquare", command: "reply" },
};

const PRIMARY_ICON: Readonly<Record<InboxPrimary["kind"], string>> = {
  answer: "MessageQuestion",
  "accept-proposal": "Check",
  ok: "Check",
  reply: "MessageSquare",
  archive: "Archive",
  "your-call": "CircleQuestion",
  "problem-chooser": "CircleQuestion",
  resume: "Play",
  "keep-waiting": "Clock",
  "remind-later": "Clock",
  "continue-with-result": "ArrowTurnForward",
  "archive-runs": "Archive",
  "resume-all-at-reset": "Play",
};

interface Cursor {
  section: Section;
  threadId: string;
}

interface FeedContext {
  usage: TaskUsage;
  tree: ChatTree;
  memberItems: ReadonlyMap<string, Item>;
  expanded: ReadonlySet<string>;
  toggleSubchats: (id: string) => void;
  now: number;
  touch: boolean;
  cursorKey: string | null;
  activeThreadId: string | null;
  openThreadIds: ReadonlySet<string>;
  pending: ReadonlySet<string>;
  changes: ReadonlyMap<string, number>;
  justFinished: ReadonlySet<string>;
  overlay: Overlay | null;
  threads: readonly PluginSidebarThread[];
  byId: ReadonlyMap<string, PluginSidebarThread>;
  projectNames: ReadonlyMap<string, string>;
  tags: readonly Tag[];
  tagOf: (threadId: string) => Tag | null;
  pickTag: (threadId: string, tagId: string | null) => void;
  open: (item: Item, split: boolean | ExperimentalAppOpenIntent) => void;
  primary: (item: Item, focused: boolean) => void;
  decide: (item: Item, choice: "approve" | "deny") => void;
  command: (name: InboxCommand, item: Item, focused: boolean) => void;
  pick: (choice: ChoiceItem, item: Item) => void;
  pickWait: (item: Item, card: InboxCard, choice: WaitChoice) => void;
  submitDate: (item: Item, card: InboxCard, value: string) => void;
  submitEvent: (item: Item, card: InboxCard, value: string) => void;
  stop: (item: Item) => void;
  retry: (item: Item, targetThreadId: string) => void;
  member: (item: Item, run: InboxRun) => void;
  openThread: (threadId: string, split?: boolean | ExperimentalAppOpenIntent) => void;
  prefetchThread: (threadId: string) => void;
  shelfDrag: ShelfDrag;
  shelfRoots: ReadonlySet<string>;
  peekedWaitKey: string | null;
  toggleWaitPeek: (item: Item) => void;
  stepOf: (entry: InboxEntry) => string | null;
  setRowPinned: (rowKey: string, source: string, pinned: boolean) => void;
}

const keyOf = feedItemKey;

function needsYou(item: Item): boolean {
  return !item.nested && inboxGroupOf(feedItemSection(item)) === "need";
}

function isFailedFeedItem(item: Item): boolean {
  return !item.nested && feedItemSection(item) === "failed";
}

function needsYouLine(item: Item): string | null {
  const { entry } = item;

  return feedItemSection(item) === "failed" ? failureSubtitle(entry) : needsYouSubtitle(entry);
}

function trailingMark(item: Item, dot: DotKind): RowMark | null {
  const mark = rowMark(dot, item.entry);

  return needsYou(item) && mark !== "failed" ? null : mark;
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

export { openIntentFromClick };

export function openFromClick(
  event: MouseEvent<Element>,
  open: (split: boolean, openIntent: ExperimentalAppOpenIntent) => void,
) {
  const intent = openIntentFromClick(event);

  if (intent === null) return;

  event.preventDefault();
  open(intent === "beside", intent);
}

function isInlinePeekWaitItem(item: Item): boolean {
  return item.section === "waiting" && !item.nested && itemThreadId(item) === item.entry.threadId;
}

const ROW_CLICK_EXCLUDED =
  "a, button, input, textarea, select, form, [role]:not([role='status']), [contenteditable], .ctf-card-body, .ctf-wait-peek";

const ROW_POINTER_EXCLUDED =
  "a, button, input, textarea, select, [role='button'], [contenteditable], .ctf-card-body, .ctf-wait-peek";

function beginSurfaceSplitDrag(
  event: ReactPointerEvent<HTMLDivElement>,
  editing: boolean,
  onPointerDown: PluginSidebarThreadSplit["splitProps"]["onPointerDown"],
) {
  if (editing || onPointerDown === undefined) return;

  const target = event.target;

  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;

  const excluded = target.closest(ROW_POINTER_EXCLUDED);

  if (excluded !== null && event.currentTarget.contains(excluded)) return;

  onPointerDown(event);
}

function openRowFromClick(
  event: MouseEvent<HTMLDivElement>,
  open: (split: boolean, openIntent: ExperimentalAppOpenIntent) => void,
) {
  const target = event.target;

  if (!(target instanceof Element) || !event.currentTarget.contains(target)) return;

  const excluded = target.closest(ROW_CLICK_EXCLUDED);

  if (excluded !== null && event.currentTarget.contains(excluded)) return;

  if (!(window.getSelection()?.isCollapsed ?? true)) return;

  openFromClick(event, open);
}

const EDITABLE = "input, textarea, select, [contenteditable], [data-sidebar-rename-editor]";

function FocusComposer({ threadId, onDone }: { threadId: string; onDone: () => void }) {
  const composer = useComposer();
  const ready = composer.scope.kind === "thread" && composer.scope.threadId === threadId;

  useEffect(() => {
    if (!ready) return;

    const frame = requestAnimationFrame(() => {
      if (!document.activeElement?.closest(EDITABLE)) composer.focus();
      onDone();
    });

    return () => cancelAnimationFrame(frame);
  }, [ready, composer, onDone]);

  useEffect(() => {
    const timer = setTimeout(onDone, COMPOSER_WAIT_MS);

    return () => clearTimeout(timer);
  }, [onDone]);

  return null;
}

const FINISH_MARK_MS = 1_800;

const WAIT_PULSE_PERIOD_MS = 2_400;

const STATUS_ORDER_DEBOUNCE_MS = 500;

const ALL_INBOX_SECTIONS: readonly InboxSectionKey[] = [
  "need",
  "failed",
  "run",
  "finished",
  "ready",
  "waiting",
  "shelf",
];

function useJustFinished(entries: readonly InboxEntry[]) {
  const working = useRef(new Set<string>());
  const [finished, setFinished] = useState<ReadonlySet<string>>(() => new Set());

  useLayoutEffect(() => {
    const next = new Set<string>();
    const completed = new Set<string>();

    for (const { threadId, state } of entries) {
      if (state === "working") next.add(threadId);
      else if (state === "finished" && working.current.has(threadId)) completed.add(threadId);
    }

    working.current = next;

    if (completed.size > 0) setFinished((previous) => new Set([...previous, ...completed]));
  }, [entries]);

  useEffect(() => {
    if (finished.size === 0) return;
    const timer = setTimeout(() => setFinished(new Set()), FINISH_MARK_MS);

    return () => clearTimeout(timer);
  }, [finished]);

  return finished;
}

interface RowProjectProps {
  agentLaunched?: boolean;
  marker: ChatMarker;
  entry: InboxEntry;
  mark: RowMark | null;
  context: FeedContext;
}

function RowProject({ agentLaunched, entry, mark, marker, context }: RowProjectProps) {
  return (
    <span className="ctf-row-project" aria-hidden>
      <ProjectIcon projectId={entry.projectId} className="ctf-row-project-icon" />
      {mark === "run" ? (
        <ProjectOrbit />
      ) : entry.state === "finished" && context.justFinished.has(entry.threadId) ? (
        <svg
          className="ctf-orbit-done"
          viewBox="0 0 18 18"
          style={{ animationDuration: `${FINISH_MARK_MS}ms` }}
        >
          <path d="M4.6 9.1 7.7 12.2 13.8 5.7" pathLength="1" />
        </svg>
      ) : null}
      {marker !== "unread" && <ChatRowMarker marker={marker} />}
      {agentLaunched && <AgentBadge />}
    </span>
  );
}

interface ThreadMenuProps {
  thread: PluginSidebarThread | undefined;
  tag: Tag | null;
  context: FeedContext;
  onOpenChange: (open: boolean) => void;
  onRename?: () => void;
  extra?: readonly PluginThreadActionsInlineItem[];
  children: ReactNode;
}

function ThreadMenu({
  thread,
  tag,
  context,
  onOpenChange,
  onRename,
  extra = [],
  children,
}: ThreadMenuProps) {
  if (thread === undefined) return children;
  const pickTag = (tagId: string | null) => context.pickTag(thread.id, tagId);

  return (
    <ChatRowMenu
      thread={thread}
      inline={[...extra, ...tagMenuItems(context.tags, tag, pickTag)]}
      onOpenChange={onOpenChange}
      onRename={onRename}
    >
      {children}
    </ChatRowMenu>
  );
}

function retryRowButton(
  item: Item,
  targetThreadId: string,
  title: string,
  context: FeedContext,
): ReactNode {
  const disabled = context.pending.has(item.entry.threadId) || context.pending.has(targetThreadId);

  return (
    <button
      type="button"
      className="ct-retry-button"
      aria-label={`Continue ${title}`}
      title="Continue now"
      disabled={disabled}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        context.retry(item, targetThreadId);
      }}
    >
      <Icon name="RotateCcw" className="size-3.5" aria-hidden />
    </button>
  );
}

function failedTarget(item: Item): string {
  return item.entry.card?.failure?.threadId ?? itemThreadId(item);
}

function needsYouRowButton(item: Item, title: string, context: FeedContext): ReactNode {
  if (feedItemSection(item) === "failed" && !item.entry.incident) {
    const targetThreadId = failedTarget(item);

    return (
      <NeedsYouAction
        kind="retry"
        title={title}
        disabled={context.pending.has(item.entry.threadId) || context.pending.has(targetThreadId)}
        onAct={() => context.retry(item, targetThreadId)}
      />
    );
  }

  return null;
}

function RowMenu({
  thread,
  tag,
  context,
  onOpenChange,
  onRename,
  extra = [],
  lead = null,
  meta = null,
  action = null,
}: Omit<ThreadMenuProps, "children"> & {
  lead?: ReactNode;
  meta?: ReactNode;
  action?: ReactNode;
}) {
  if (thread === undefined) return null;
  const node = context.tree.nodes.get(thread.id);

  const tagItems = [
    ...extra,
    ...tagMenuItems(context.tags, tag, (tagId) => context.pickTag(thread.id, tagId)),
  ];

  return (
    <RowRail
      lead={lead}
      meta={meta}
      action={action}
      kids={
        node === undefined || node.children.length === 0 ? null : (
          <SubChatToggle
            count={node.children.length}
            earlier={node.children.filter((child) => child.continuation).length}
            expanded={context.expanded.has(thread.id)}
            title={thread.displayTitle}
            onToggle={() => context.toggleSubchats(thread.id)}
          />
        )
      }
      menu={
        <ChatActionsMenu
          thread={thread}
          inline={tagItems}
          onOpenChange={onOpenChange}
          onRename={onRename}
        />
      }
    />
  );
}

function SubChats({
  threadId,
  pinKey,
  context,
}: {
  threadId: string;
  pinKey: string;
  context: FeedContext;
}) {
  const node = context.tree.nodes.get(threadId);

  if (node === undefined || node.children.length === 0 || !context.expanded.has(threadId))
    return null;

  const isRenderable = (child: ChatNode) =>
    context.memberItems.has(child.thread.id) || context.byId.has(child.thread.id);

  const earlier = node.children.filter((child) => child.continuation && isRenderable(child));

  return (
    <div className="ctf-kids-list">
      {node.children.map((child) => {
        const thread = context.byId.get(child.thread.id);
        const item = context.memberItems.get(child.thread.id);

        const row =
          item !== undefined ? (
            <MemoFeedMember item={item} pinKey={pinKey} context={context} />
          ) : thread === undefined ? null : (
            <KidRow node={child} thread={thread} pinKey={pinKey} context={context} />
          );

        if (row === null) return null;

        return (
          <div key={child.thread.id} className="ctf-kid-branch">
            {child === earlier[0] ? (
              <p className="ctf-kids-divider" data-continuation-divider="">
                <span>Earlier chats ({earlier.length})</span>
              </p>
            ) : null}
            {row}
          </div>
        );
      })}
    </div>
  );
}

function SubchatMark({
  thread,
  node,
  coordination,
  dot,
  label,
  marker,
  alsoWorking = false,
}: {
  thread: PluginSidebarThread | undefined;
  node: ChatNode | undefined;
  coordination: ReturnType<typeof subchatStatus>;
  dot: DotKind;
  label: string;
  marker: ChatMarker;
  alsoWorking?: boolean;
}) {
  const agents = node ? familyChildCount(node) : 0;

  return (
    <>
      {coordination?.kind === "parent" ? (
        <Icon name="Clock" aria-hidden className="ctf-parent-clock" />
      ) : (
        <StateDot
          thread={thread}
          kind={
            coordination?.kind === "helping"
              ? "run"
              : coordination?.kind === "children"
                ? "idle"
                : dot
          }
          label={coordination?.text ?? label}
          agents={agents}
        />
      )}
      {alsoWorking ? <StateDot thread={thread} kind="run" label="Working" agents={agents} /> : null}
      <ChatRowMarker marker={marker} />
      {thread?.experimental_agentLaunched && <AgentBadge />}
    </>
  );
}

interface KidRowProps {
  node: ChatNode;
  thread: PluginSidebarThread;
  pinKey: string;
  context: FeedContext;
}

function KidRow({ node, thread, pinKey, context }: KidRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);

  const active = context.activeThreadId === thread.id;
  const openInPane = !active && context.openThreadIds.has(thread.id);
  const selected = useChatSelected(thread.id);
  const coordination = subchatStatus(node);
  const dot = nodeDot(node);
  const alsoWorking = !coordination && node.state !== "run" && hasOwnActivity(node.thread);
  const unread = !alsoWorking && showsUnread(node);
  const marker = chatMarker(thread, dot === "run" && node.own === "run", unread);
  const line = rowLine(node);
  const why = line.reason === null ? line.verb : `${line.verb}: ${line.reason}`;
  const tag = context.tagOf(thread.id);
  const tagItems = tagMenuItems(context.tags, tag, (tagId) => context.pickTag(thread.id, tagId));
  const titleEdit = useInlineTitleEdit(thread);
  const rename = context.touch ? undefined : titleEdit.start;
  const { splitProps } = experimental_useSidebarThreadSplit(thread.id);
  const { setRowPinned } = context;

  useEffect(() => {
    if (!menuOpen) return;
    const source = `${thread.id}:menu`;
    setRowPinned(pinKey, source, true);

    return () => setRowPinned(pinKey, source, false);
  }, [setRowPinned, pinKey, thread.id, menuOpen]);

  useEffect(() => {
    if (!titleEdit.isEditing) return;
    const source = `${thread.id}:edit`;
    setRowPinned(pinKey, source, true);

    return () => setRowPinned(pinKey, source, false);
  }, [setRowPinned, pinKey, thread.id, titleEdit.isEditing]);

  const prefetchHandlers = useThreadPrefetchHandlers({
    threadId: thread.id,
    disabled: titleEdit.isEditing,
    prefetch: context.prefetchThread,
  });

  return (
    <>
      <ChatRowMenu thread={thread} inline={tagItems} onOpenChange={setMenuOpen} onRename={rename}>
        <div
          className="ct-kid-row ctf-kid-row"
          data-coordination={coordination?.kind}
          data-state={node.state}
          data-unread={unread}
          data-working={dot === "run" || undefined}
          data-active={active}
          data-open-in-pane={openInPane ? "" : undefined}
          data-menu-open={menuOpen}
          data-continuation={node.continuation ? "earlier" : undefined}
        >
          <a
            href={thread.href}
            className="ctf-kid"
            data-feed-item=""
            data-sidebar-thread-id={thread.id}
            data-chat-selection-id={titleEdit.isEditing ? undefined : thread.id}
            data-chat-selected={selected || undefined}
            data-unread={unread}
            aria-label={
              marker !== null || selected || thread.experimental_agentLaunched
                ? chatRowLabel(
                    thread.displayTitle,
                    marker,
                    selected,
                    thread.experimental_agentLaunched,
                  )
                : undefined
            }
            aria-description={
              marker !== null || thread.experimental_agentLaunched ? why : undefined
            }
            data-active={active}
            aria-current={active ? "page" : undefined}
            onPointerEnter={prefetchHandlers.onPointerEnter}
            onPointerLeave={prefetchHandlers.onPointerLeave}
            onPointerDown={(event) => {
              if (!titleEdit.isEditing) splitProps.onPointerDown?.(event);
              prefetchHandlers.onPointerDown(event);
            }}
            onFocus={prefetchHandlers.onFocus}
            onClick={(event) =>
              openFromClick(event, (_split, openIntent) =>
                context.openThread(thread.id, openIntent),
              )
            }
          >
            <SubchatMark
              thread={thread}
              node={node}
              coordination={coordination}
              dot={dot}
              label={why}
              marker={marker}
              alsoWorking={alsoWorking}
            />
            <span className="ctf-kid-text">
              {titleEdit.editor ?? (
                <RowTitle className="ctf-kid-title" title={thread.displayTitle} />
              )}
              {coordination && <span className="ctf-kid-status">{coordination.text}</span>}
              <ThreadUsage usage={context.usage} threadId={thread.id} status={thread.status} />
            </span>
            {!titleEdit.isEditing && node.state === "run" ? (
              <RemoteMachineIcon thread={thread} />
            ) : null}
            <RenameAlert edit={titleEdit} />
            {titleEdit.isEditing || dot === "run" || alsoWorking ? null : (
              <RowAgeSlot at={threadActivityAt(thread)} verb="Last activity" />
            )}
            <ContinuationMark node={node} />
          </a>
          <RowRail
            kids={
              node.children.length === 0 ? null : (
                <SubChatToggle
                  count={node.children.length}
                  earlier={node.children.filter((child) => child.continuation).length}
                  expanded={context.expanded.has(thread.id)}
                  title={thread.displayTitle}
                  onToggle={() => context.toggleSubchats(thread.id)}
                />
              )
            }
            menu={
              <ChatActionsMenu
                thread={thread}
                inline={tagItems}
                onOpenChange={setMenuOpen}
                onRename={rename}
              />
            }
          />
        </div>
      </ChatRowMenu>
      <SubChats threadId={thread.id} pinKey={pinKey} context={context} />
    </>
  );
}

export function WaitingIndicator({ checking }: { checking: boolean }) {
  const watchRef = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    if (checking && watchRef.current !== null) syncStatusSpinClock(watchRef.current);
  }, [checking]);

  if (checking) {
    return (
      <span
        ref={watchRef}
        className="ctf-wait-watch"
        data-checking=""
        aria-hidden
        onAnimationStart={(event) => syncStatusSpinClock(event.currentTarget)}
      >
        <svg viewBox="0 0 12 12" fill="none" aria-hidden="true">
          <circle
            cx="6"
            cy="6"
            r="4.5"
            stroke="currentColor"
            strokeWidth="1.35"
            pathLength="8"
            strokeDasharray="0.62 0.38"
          />
        </svg>
      </span>
    );
  }

  return (
    <span
      className="ctf-wait-pulse"
      aria-hidden
      style={{ animationDuration: `${WAIT_PULSE_PERIOD_MS}ms` }}
    />
  );
}

export function WaitDetailsButton({
  title,
  expanded,
  onToggle,
}: {
  title: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      className="ctf-wait-details"
      data-ct-trailing=""
      aria-label={`Wait details for ${title}`}
      aria-expanded={expanded}
      title="Wait details"
      onClick={onToggle}
    >
      <Icon name={expanded ? "ChevronDown" : "ChevronRight"} className="size-3.5" aria-hidden />
    </button>
  );
}

export function WaitPeekPanel({
  threadId,
  detail,
  meta = null,
  action = null,
  disabled = false,
  onOpenChat,
}: {
  threadId: string;
  detail: string;
  meta?: string | null;
  action?: { label: string; primary?: boolean; onClick: () => void } | null;
  disabled?: boolean;
  onOpenChat: () => void;
}) {
  return (
    <div className="ctf-wait-peek" data-wait-peek={threadId}>
      <p className="ctf-wait-peek-detail">{detail}</p>
      {meta === null ? null : <p className="ctf-wait-peek-meta">{meta}</p>}
      <div className="ctf-wait-peek-actions">
        {action === null ? null : (
          <button
            type="button"
            className="ctf-wait-peek-btn"
            data-primary={action.primary ? "" : undefined}
            disabled={disabled}
            onClick={action.onClick}
          >
            {action.label}
          </button>
        )}
        <button type="button" className="ctf-wait-peek-btn" data-open-chat="" onClick={onOpenChat}>
          Open chat
          <Icon name="ArrowUpRight" aria-hidden className="size-3" />
        </button>
      </div>
    </div>
  );
}

interface ItemLinkProps extends Omit<ComponentPropsWithRef<"a">, "children" | "title"> {
  item: Item;
  label: string;
  marker: ChatMarker;
  summary: string | null;
  editing: boolean;
  splitProps: PluginSidebarThreadSplit["splitProps"];
  context: FeedContext;
  children: ReactNode;
}

function ItemLink({
  item,
  label,
  marker,
  summary,
  editing,
  splitProps,
  context,
  children,
  ...trigger
}: ItemLinkProps) {
  const threadId = itemThreadId(item);
  const targetThreadId = item.family === null ? openTarget(item.entry, context.threads) : threadId;
  const shortcut = useSidebarThreadShortcut(threadId);

  const selected = useChatSelected(threadId);

  const prefetchHandlers = useThreadPrefetchHandlers({
    threadId: targetThreadId,
    disabled: editing,
    prefetch: context.prefetchThread,
  });

  return (
    <a
      {...trigger}
      onPointerEnter={(event) => {
        trigger.onPointerEnter?.(event);
        prefetchHandlers.onPointerEnter(event);
      }}
      onPointerLeave={(event) => {
        trigger.onPointerLeave?.(event);
        prefetchHandlers.onPointerLeave();
      }}
      onPointerDown={(event) => {
        trigger.onPointerDown?.(event);

        if (!editing) splitProps.onPointerDown?.(event);
        prefetchHandlers.onPointerDown(event);
      }}
      onFocus={(event) => {
        trigger.onFocus?.(event);
        prefetchHandlers.onFocus();
      }}
      draggable={inboxSection(item.entry) === "need" ? false : undefined}
      href={editing ? undefined : context.byId.get(targetThreadId)?.href}
      tabIndex={0}
      className="ctf-row-link"
      data-feed-item=""
      data-inbox-item={item.key}
      data-sidebar-thread-id={threadId}
      data-chat-selection-id={editing ? undefined : threadId}
      data-chat-selected={selected || undefined}
      data-sidebar-thread-shortcut-target=""
      data-unread={marker === "unread"}
      aria-label={chatRowLabel(
        label,
        marker,
        selected,
        context.byId.get(threadId)?.experimental_agentLaunched,
      )}
      aria-description={summary ?? undefined}
      title={
        summary !== null && (item.section === "shelf" || inboxSection(item.entry) === "need")
          ? summary
          : undefined
      }
      aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
      onClick={(event) =>
        openFromClick(event, (_split, openIntent) => context.open(item, openIntent))
      }
    >
      {!item.nested && marker === "unread" && <ChatRowMarker marker={marker} />}
      {children}
    </a>
  );
}

function CardChoices({
  label,
  choices,
  onPick,
}: {
  label: string;
  choices: readonly { digit: number; label: string }[];
  onPick: (digit: number) => void;
}) {
  return (
    <div className="ctf-choices" role="group" aria-label={label}>
      {choices.map((choice) => (
        <button
          key={choice.digit}
          type="button"
          className="ctf-choice"
          aria-keyshortcuts={String(choice.digit)}
          onClick={() => onPick(choice.digit)}
        >
          <kbd>{choice.digit}</kbd>
          {choice.label}
        </button>
      ))}
    </div>
  );
}

interface WaitMenuProps {
  step: "menu" | "date" | "event";
  item: Item;
  card: InboxCard;
  context: FeedContext;
}

function WaitMenu({ step, item, card, context }: WaitMenuProps) {
  const [date, setDate] = useState("");
  const [event, setEvent] = useState("");

  if (step === "menu") {
    const choices = waitChoices(card, context.now);

    return (
      <CardChoices
        label="Wait"
        choices={choices}
        onPick={(digit) => {
          const choice = choices.find((entry) => entry.digit === digit);

          if (choice !== undefined) context.pickWait(item, card, choice);
        }}
      />
    );
  }

  if (step === "date") {
    const until = pickedDate(date);
    const verb = card.primary.kind === "keep-waiting" ? "Keep waiting" : "Wait";

    return (
      <form
        className="ctf-choices"
        onSubmit={(submitted) => {
          submitted.preventDefault();
          context.submitDate(item, card, date);
        }}
      >
        <input
          type="date"
          className="ctf-input"
          aria-label="Date"
          value={date}
          min={dateInputValue(context.now)}
          autoFocus
          onChange={(changed) => setDate(changed.target.value)}
        />
        <button type="submit" className="ctf-button" disabled={until === null}>
          {until === null ? verb : `${verb} until ${upcomingLabel(context.now, until)}`}
        </button>
      </form>
    );
  }

  return (
    <form
      className="ctf-choices"
      onSubmit={(submitted) => {
        submitted.preventDefault();
        context.submitEvent(item, card, event);
      }}
    >
      <input
        type="text"
        className="ctf-input"
        aria-label="What will you report?"
        placeholder="What will happen?"
        value={event}
        maxLength={EVENT_MAX}
        autoFocus
        onChange={(changed) => setEvent(changed.target.value)}
      />
      <button type="submit" className="ctf-button" disabled={event.trim() === ""}>
        Wait
      </button>
    </form>
  );
}

function CardOverlay({
  overlay,
  item,
  card,
  context,
}: {
  overlay: Exclude<Overlay, { kind: "bulk" }>;
  item: Item;
  card: InboxCard;
  context: FeedContext;
}) {
  if (overlay.kind === "choose")
    return (
      <CardChoices
        label="Your call"
        choices={overlay.items}
        onPick={(digit) => {
          const choice = overlay.items.find((entry) => entry.digit === digit);

          if (choice !== undefined) context.pick(choice, item);
        }}
      />
    );

  if (overlay.kind === "stop")
    return (
      <div className="ctf-choices">
        <p className="ctf-line">
          {card.questionMode === "required"
            ? "A question is still open."
            : "Work is still running."}
        </p>
        <CardChoices
          label="Stop and archive"
          choices={[{ digit: 1, label: "Stop and archive" }]}
          onPick={() => context.stop(item)}
        />
      </div>
    );

  return <WaitMenu step={overlay.step} item={item} card={card} context={context} />;
}

function InboxReason({
  entry,
  context,
  text,
}: {
  entry: InboxEntry;
  context: FeedContext;
  text: string;
}) {
  return (
    <p className="ctf-row-detail" data-inbox-reason={entry.state} title={entry.reason.text}>
      {entry.reason.kind === "recap" && entry.reason.threadId !== entry.threadId ? (
        <a
          className="ctf-row-detail-text underline decoration-dotted"
          href={context.byId.get(entry.reason.threadId)?.href}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            context.openThread(
              entry.reason.threadId,
              openIntentFromClick(event) ?? (event.metaKey || event.ctrlKey ? "beside" : "here"),
            );
          }}
        >
          {text}
        </a>
      ) : (
        <span className="ctf-row-detail-text">{text}</span>
      )}
    </p>
  );
}

export function newRepliesHint(count: number): string {
  return `${count} new ${count === 1 ? "reply" : "replies"} since you last wrote or acted on this chat`;
}

function newReplies(entry: InboxEntry): ReactNode {
  if (entry.state !== "waiting" || entry.pendingResults === 0) return null;

  return (
    <RowChip
      icon="MessageSquare"
      label={String(entry.pendingResults)}
      description={newRepliesHint(entry.pendingResults)}
    />
  );
}

interface FeedMemberProps {
  item: Item;
  context: FeedContext;
  pinKey?: string;
}

function FeedCard(props: FeedMemberProps) {
  const { item, context } = props;
  const { entry } = item;
  const card = entry.card;

  if (card === null) return null;
  const overlay = context.overlay;
  const mine = overlay !== null && overlay.kind !== "bulk" && overlay.key === item.key;
  const project = context.projectNames.get(entry.projectId);
  const kind = entry.state === "blocked" ? "Blocked" : cardKind(card);

  const waitsOnYou = needsYou(item);
  const failedRow = isFailedFeedItem(item);
  const inNeedSection = inboxSection(entry) === "need";
  const line = waitsOnYou || failedRow ? needsYouLine(item) : needsYouSubtitle(entry);
  const summary = inNeedSection ? line : cardSummary(card, context.now);
  const subtitle = sidebarSubtitle(line, entry.title);
  const proposal = proposalOf(entry);

  return (
    <MemoFeedRow
      {...props}
      card={card}
      dot={STATE_DOT[entry.state]}
      dotLabel={project === undefined ? kind : `${kind}. ${project}`}
      summary={summary}
      overlay={
        mine ? (
          <div className="ctf-card-body">
            <CardOverlay overlay={overlay} item={item} card={card} context={context} />
          </div>
        ) : null
      }
    >
      {proposal ? (
        <div className="ctf-card-body ctf-proposal">
          <strong>{proposal.label}</strong>
          <span>{proposal.explanation}</span>
          <ProposalChecks checks={proposal.checks} />
          <div className="flex gap-2">
            <ProposalActions
              disabled={context.pending.has(entry.threadId)}
              onDecide={(choice) => context.decide(item, choice)}
            />
          </div>
        </div>
      ) : subtitle !== null ? (
        <p
          className="ctf-row-detail ctf-card-summary"
          data-inbox-summary=""
          title={line ?? undefined}
        >
          {subtitle}
        </p>
      ) : null}
    </MemoFeedRow>
  );
}

function reportEventMenuItems(item: Item, context: FeedContext): PluginThreadActionsInlineItem[] {
  const { entry } = item;

  if (itemThreadId(item) !== entry.threadId) return [];

  if (happenedWaitId(entry) !== null) {
    return [
      {
        key: "chat-topics/inbox-happened",
        group: INBOX_MENU_GROUP,
        action: {
          label: "Report event and resume",
          icon: "Check",
          disabled: context.pending.has(entry.threadId),
          run: () => context.command("happened", item, true),
        },
      },
    ];
  }

  if (cancelWaitId(entry) !== null) {
    return [
      {
        key: "chat-topics/inbox-cancel-wait",
        group: INBOX_MENU_GROUP,
        action: {
          label: "Stop waiting",
          icon: "X",
          disabled: context.pending.has(entry.threadId),
          run: () => context.command("cancel-wait", item, true),
        },
      },
    ];
  }

  return [];
}

function inboxMenuItems(
  item: Item,
  card: InboxCard,
  context: FeedContext,
): PluginThreadActionsInlineItem[] {
  const shown = item.shown;

  if (card.kind === "question" || shown === null) return [];
  const entry = item.entry;
  const busy = context.pending.has(entry.threadId);
  const line = cardActionLine(card);
  const members = card.kind === "runs" ? entry.runs : (entry.incident?.members ?? null);
  const items = reportEventMenuItems(item, context);

  if (proposalOf(entry)) {
    for (const choice of ["approve", "deny"] as const) {
      items.push({
        key: "chat-topics/inbox-" + choice,
        group: INBOX_MENU_GROUP,
        action: {
          label: choice === "approve" ? "Approve" : "Deny",
          icon: choice === "approve" ? "Check" : "X",
          disabled: busy,
          run: () => context.decide(item, choice),
        },
      });
    }

    return items;
  }

  if (line.primary && card.primary.kind !== "archive")
    items.push({
      key: "chat-topics/inbox-primary",
      group: INBOX_MENU_GROUP,
      action: {
        label: primaryLabel(card.primary, context.now, context.touch),
        icon: PRIMARY_ICON[card.primary.kind],
        disabled: busy,
        run: () => context.primary(item, true),
      },
    });

  for (const action of line.actions) {
    if (action !== "wait" && action !== "reply") continue;
    const menu = MENU_ACTIONS[action];

    items.push({
      key: `chat-topics/inbox-${action}`,
      group: INBOX_MENU_GROUP,
      action: {
        label: menu.label,
        icon: menu.icon,
        disabled: busy && action !== "reply",
        run: () => context.command(menu.command, item, true),
      },
    });
  }

  if (entry.incident && members?.length) {
    items.push({
      key: "chat-topics/inbox-incident",
      group: INBOX_MENU_GROUP,
      action: {
        label: "Affected chats",
        icon: "MessageSquare",
        choices: affectedChatChoices(entry.incident),
        run: ({ value }) => {
          const member = members.find((candidate) => candidate.threadId === value);

          if (member) context.openThread(member.threadId);
        },
      },
    });
  }

  if (members !== null && members.length > 0)
    items.push({
      key: "chat-topics/inbox-runs",
      group: INBOX_MENU_GROUP,
      action: {
        label: entry.incident ? "Individual actions" : "Runs",
        icon: "Play",
        choices: {
          heading: entry.incident ? "Individual actions" : "Runs",
          items: members.map((run) => ({
            id: run.threadId,
            label: `${primaryLabel(run.primary, context.now, true)} · ${run.title}`,
            disabled: context.pending.has(run.threadId),
          })),
        },
        run: ({ value }) => {
          const run = members.find((member) => member.threadId === value);

          if (run !== undefined) context.member(item, run);
        },
      },
    });

  return items;
}

interface FeedRowProps extends FeedMemberProps {
  card?: InboxCard | null;
  dot: DotKind;
  dotLabel: string;
  detail?: string | null;
  action?: ReactNode;
  progress?: RunningProgress | null;
  summary?: string | null;
  children?: ReactNode;
  overlay?: ReactNode;
}

function AffectedSubchats({
  failures,
  openThread,
}: {
  failures: NonNullable<InboxEntry["affectedSubchats"]>;
  openThread: FeedContext["openThread"];
}) {
  const [expanded, setExpanded] = useState(false);

  return (
    <div className="ctf-affected">
      <button
        type="button"
        className="ctf-affected-toggle"
        aria-expanded={expanded}
        onClick={() => setExpanded((open) => !open)}
      >
        <Icon name={expanded ? "ChevronDown" : "ChevronRight"} className="size-3.5" aria-hidden />
        {plural(failures.length, "subchat")} affected
      </button>
      {expanded ? (
        <ul>
          {failures.map((failure) => (
            <li key={failure.threadId}>
              <button
                type="button"
                onClick={(event) =>
                  openFromClick(event, (_split, intent) => openThread(failure.threadId, intent))
                }
              >
                <strong>{failure.title}</strong>
                <span>{failure.reason}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function FeedRow({
  item,
  card = null,
  dot,
  dotLabel,
  detail: rowDetail = null,
  action = null,
  progress = null,
  summary = null,
  children,
  overlay,
  pinKey,
  context,
}: FeedRowProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const { entry } = item;
  const threadId = itemThreadId(item);
  const ownerPinKey = pinKey ?? item.key;
  const { setRowPinned } = context;

  useEffect(() => {
    if (!menuOpen) return;
    const source = `${threadId}:menu`;
    setRowPinned(ownerPinKey, source, true);

    return () => setRowPinned(ownerPinKey, source, false);
  }, [setRowPinned, ownerPinKey, threadId, menuOpen]);
  const thread = context.byId.get(threadId);
  const node = context.tree.nodes.get(threadId);
  const tag = context.tagOf(threadId);
  const needCard = card !== null && inboxSection(entry) === "need";

  const title = needCard
    ? (thread?.displayTitle ?? entry.title)
    : ((card === null ? item.family?.thread.displayTitle : undefined) ?? entry.title);

  const changedAt = card === null ? undefined : context.changes.get(threadId);
  const waiting = item.section === "waiting" && threadId === entry.threadId;
  const isPeekWait = isInlinePeekWaitItem(item);
  const peekOpen = isPeekWait && context.peekedWaitKey === item.key;
  const waitCopy = isPeekWait ? waitingRowCopy(entry, context.now) : null;
  const displayTitle = waitCopy !== null ? waitCopy.primary : title;

  const assessment =
    item.section === "inbox" && entry.threadId === threadId ? inboxAssessment(entry) : null;

  const coordination = needsYou(item) || isFailedFeedItem(item) ? null : subchatStatus(node);

  const detail =
    coordination?.text ??
    (waitCopy !== null
      ? waitCopy.secondary
      : waiting
        ? waitingSubtitle(entry)
        : sidebarSubtitle(rowDetail, displayTitle));

  const description =
    coordination?.text ??
    (waitCopy !== null
      ? waitCopy.peekDetail
      : waiting
        ? (waitingLabel(entry, context.now) ?? detail)
        : rowDetail);

  const titleEdit = useInlineTitleEdit(thread);
  const { splitProps } = experimental_useSidebarThreadSplit(threadId);
  const rename = context.touch ? undefined : titleEdit.start;

  useEffect(() => {
    if (!titleEdit.isEditing) return;
    const source = `${threadId}:edit`;
    setRowPinned(ownerPinKey, source, true);

    return () => setRowPinned(ownerPinKey, source, false);
  }, [setRowPinned, ownerPinKey, threadId, titleEdit.isEditing]);
  const mark = trailingMark(item, dot);
  const unread = node !== undefined && entry.state !== "working" && showsUnread(node);
  const marker = chatMarker(thread, mark === "run" && node?.own === "run", unread);
  const shelfRoot = !item.nested && item.section === "shelf" && context.shelfRoots.has(threadId);

  const menuItems =
    card === null ? reportEventMenuItems(item, context) : inboxMenuItems(item, card, context);

  const waitsOnYou = needsYou(item);
  const failedRow = isFailedFeedItem(item);
  const showRunContext = card === null && thread && item.section === "running" && !waitsOnYou;
  const waitHappenedId = isPeekWait ? happenedWaitId(entry) : null;
  const waitCancelId = isPeekWait && waitHappenedId === null ? cancelWaitId(entry) : null;

  const failed =
    entry.state === "failed" ||
    entry.reason.kind === "failure" ||
    (card === null
      ? node !== undefined && rootAttention(node).state === "failed"
      : card.kind === "problem");

  const active = context.activeThreadId === threadId;
  const openInPane = !active && context.openThreadIds.has(threadId);

  return (
    <ThreadMenu
      thread={thread}
      tag={tag}
      context={context}
      onOpenChange={setMenuOpen}
      onRename={rename}
      extra={menuItems}
    >
      <div
        className={card === null ? "ctf-row" : "ctf-row ctf-card"}
        data-feed-row={threadId}
        data-coordination={coordination?.kind}
        data-unread={unread}
        data-inbox-card={card === null ? undefined : threadId}
        data-kind={card?.kind}
        data-inbox-row={card === null ? item.section : undefined}
        data-wait-peek-open={peekOpen ? "" : undefined}
        data-working={mark === "run" || undefined}
        data-needs-you={waitsOnYou ? "" : undefined}
        data-failed-row={failedRow ? "" : undefined}
        data-state={dot}
        data-chat-motion-key={item.key}
        data-cursor={context.cursorKey === item.key}
        data-active={active}
        data-open-in-pane={openInPane ? "" : undefined}
        data-menu-open={menuOpen}
        data-continuation={node?.continuation ? "earlier" : undefined}
        data-tag={tag?.id}
        data-shelf-list={shelfRoot ? SHELF_SECTION.key : undefined}
        data-shelf-row={shelfRoot ? threadId : undefined}
        data-shelf-drag={shelfRoot ? (context.shelfDrag.stateOf(threadId) ?? undefined) : undefined}
        onPointerDown={shelfRoot ? context.shelfDrag.begin : undefined}
      >
        <div
          className="ctf-row-surface"
          onDoubleClick={
            needCard
              ? (event) => {
                  if (!(event.target instanceof Element) || !event.target.closest(".ctf-title"))
                    event.stopPropagation();
                }
              : undefined
          }
          onPointerDown={(event) =>
            beginSurfaceSplitDrag(event, titleEdit.isEditing, splitProps.onPointerDown)
          }
          onClick={(event) =>
            openRowFromClick(event, (_split, openIntent) => context.open(item, openIntent))
          }
        >
          {changedAt === undefined ? null : (
            <span key={changedAt} aria-hidden="true" className="ctf-changed-flash" />
          )}
          <div className="ctf-row-main" data-waiting={waiting ? "" : undefined}>
            <ItemLink
              item={item}
              aria-current={active ? "page" : undefined}
              marker={marker}
              editing={titleEdit.isEditing}
              splitProps={splitProps}
              label={[title, dotLabel, description, assessment?.text].filter(Boolean).join(". ")}
              summary={assessment?.text ?? summary}
              context={context}
            >
              {item.nested ? (
                <SubchatMark
                  thread={thread}
                  node={node}
                  coordination={coordination}
                  dot={dot}
                  label={description ?? dotLabel}
                  marker={marker}
                />
              ) : (
                <RowProject
                  agentLaunched={thread?.experimental_agentLaunched}
                  entry={entry}
                  mark={coordination?.kind === "helping" ? "run" : coordination ? null : mark}
                  marker={marker}
                  context={context}
                />
              )}
              {titleEdit.editor ?? <RowTitle title={title} displayTitle={displayTitle} />}
              {showRunContext && !titleEdit.isEditing ? (
                <RemoteMachineIcon thread={thread} />
              ) : null}
              <RenameAlert edit={titleEdit} />
              {titleEdit.isEditing ? null : waiting ? (
                <WaitTiming row={entry.waiting} now={context.now} label={description} />
              ) : thread === undefined ? null : (
                <RowTrailing mark={mark} at={itemActivityAt(item, context.byId, context.tree)} />
              )}
              {node === undefined ? null : <ContinuationMark node={node} />}
            </ItemLink>
            {isPeekWait ? (
              <WaitDetailsButton
                title={title}
                expanded={peekOpen}
                onToggle={() => context.toggleWaitPeek(item)}
              />
            ) : null}
            <RowMenu
              thread={thread}
              tag={tag}
              context={context}
              onOpenChange={setMenuOpen}
              onRename={rename}
              extra={menuItems}
              meta={card === null && item.family === null ? newReplies(entry) : null}
              lead={waitsOnYou || failedRow ? needsYouRowButton(item, title, context) : null}
              action={
                !waitsOnYou && !failedRow && failed
                  ? retryRowButton(item, failedTarget(item), title, context)
                  : null
              }
            />
          </div>
          {children}
          {detail === null && action === null ? null : (
            <p
              className="ctf-row-detail"
              data-run-step={item.section === "running" ? "" : undefined}
            >
              {detail !== null && <span className="ctf-row-detail-text">{detail}</span>}
              {coordination && progress && <RunProgress progress={progress} />}
              {action}
            </p>
          )}
          {!coordination && progress && progress.done > 0 && (
            <div className="ctf-progress-row">
              <RunProgress progress={progress} />
            </div>
          )}
          {peekOpen && waitCopy !== null ? (
            <WaitPeekPanel
              threadId={threadId}
              detail={waitCopy.peekDetail}
              meta={entry.pendingResults > 0 ? newRepliesHint(entry.pendingResults) : null}
              disabled={context.pending.has(entry.threadId)}
              action={
                waitHappenedId !== null
                  ? {
                      label: "It happened",
                      primary: true,
                      onClick: () => context.command("happened", item, true),
                    }
                  : waitCancelId !== null
                    ? {
                        label: "Stop waiting",
                        onClick: () => context.command("cancel-wait", item, true),
                      }
                    : null
              }
              onOpenChat={() => context.open(item, "here")}
            />
          ) : null}
          {showRunContext ? <RunContext thread={thread} /> : null}
          {assessment?.subtitle ? (
            <InboxReason entry={entry} context={context} text={assessment.subtitle} />
          ) : null}
          <ThreadUsage usage={context.usage} threadId={threadId} status={thread?.status} />
          {overlay}
        </div>
        {entry.threadId === threadId && entry.affectedSubchats?.length ? (
          <AffectedSubchats failures={entry.affectedSubchats} openThread={context.openThread} />
        ) : null}
        <SubChats threadId={threadId} pinKey={ownerPinKey} context={context} />
      </div>
    </ThreadMenu>
  );
}

function FeedMember(props: FeedMemberProps) {
  const { item, context } = props;

  if (item.shown !== null) return <FeedCard {...props} />;
  const presented = itemThreadId(item) !== item.entry.threadId;

  const historyOnly =
    presented && !item.family?.family.some((thread) => thread.id === item.entry.threadId);

  const waitId = presented ? null : happenedWaitId(item.entry);
  const node = context.tree.nodes.get(itemThreadId(item));

  const stopping =
    item.entry.state === "working" && node !== undefined && isStopping(node.thread, node.state);

  return (
    <MemoFeedRow
      {...props}
      dot={
        historyOnly && node !== undefined
          ? nodeDot(node)
          : stopping
            ? "stop"
            : STATE_DOT[item.entry.state]
      }
      dotLabel={
        historyOnly && node !== undefined
          ? rowLine(node).verb
          : stopping
            ? DOT_LABEL.stop
            : item.entry.state === "failed"
              ? DOT_LABEL.failed
              : VIEW_LABEL[item.section === "shelf" ? "resting" : item.section]
      }
      detail={
        needsYou(item) || isFailedFeedItem(item)
          ? needsYouLine(item)
          : presented || item.section === "shelf"
            ? null
            : item.section === "running"
              ? context.stepOf(item.entry)
              : null
      }
      action={
        waitId === null || isInlinePeekWaitItem(item) ? null : (
          <button
            type="button"
            className="ctf-row-act"
            aria-keyshortcuts="H"
            title="Tell the chat that what it’s waiting for has happened (H)"
            disabled={context.pending.has(item.entry.threadId)}
            onClick={() => context.command("happened", item, context.cursorKey === item.key)}
          >
            It happened
          </button>
        )
      }
      progress={presented ? null : runningProgress(item.entry)}
    />
  );
}

const MemoFeedRow = memo(FeedRow);

const MemoFeedMember = memo(FeedMember);

function RunProgress({ progress }: { progress: RunningProgress }) {
  if (progress.done === 0) return null;

  return (
    <>
      <span
        className="ctf-progress"
        role="progressbar"
        aria-label={`${progress.done} of ${progress.total} steps done`}
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.done}
      >
        <span
          className="ctf-progress-fill"
          style={{ transform: `scaleX(${progress.done / progress.total})` }}
        />
      </span>
      <span className="ctf-progress-count" aria-hidden>
        {progress.done}/{progress.total}
      </span>
    </>
  );
}

export function RowTitle({
  title,
  displayTitle = title,
  className = "ctf-title",
}: {
  title: string;
  displayTitle?: string;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;

    if (!element) return;

    const measure = () =>
      element.toggleAttribute("data-overflow", element.scrollWidth > element.clientWidth);

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);

    return () => observer.disconnect();
  }, [title, displayTitle]);

  return (
    <span ref={ref} className={className}>
      {title === displayTitle ? (
        title
      ) : (
        <>
          <span className="ct-chat-name">{title}</span>
          <span className="ct-wait-condition">{displayTitle}</span>
        </>
      )}
    </span>
  );
}

export function WaitTiming({
  row,
  now,
  label,
}: {
  row: InboxWaitingRow | null;
  now: number;
  label: string | null;
}) {
  if (row === null) return null;
  const chip = waitingChip(row);
  const at = row.checking ? null : waitingNextAt(row, now);

  if (chip === null && at === null) return null;

  return (
    <span
      className="ctf-row-mark ctf-wait-time"
      title={label ?? undefined}
      data-warning={chip?.warning || undefined}
      data-checking={row.checking || undefined}
    >
      {at === null ? chip?.text : waitingIn(now, at)}
    </span>
  );
}

function waitingOrder(
  rows: readonly Item[],
  now: number,
  activityAt: (item: Item) => number,
): Item[] {
  const rank = (item: Item) => WAITING_LANES.indexOf(waitingLane(item.entry.waiting));

  const at = (item: Item) =>
    item.entry.waiting === null
      ? Number.MAX_SAFE_INTEGER
      : (waitingNextAt(item.entry.waiting, now) ?? Number.MAX_SAFE_INTEGER);

  return [...rows].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      at(a) - at(b) ||
      activityAt(b) - activityAt(a) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );
}

interface FeedHeadingProps {
  label: string;
  motionKey: string;
  groupKey?: InboxGroupKey;
  lead?: ReactNode;
  whisper?: string | null;
  count: number;
  open: boolean;
  drag?: ReturnType<ReturnType<typeof useSectionDrag<InboxGroupKey>>["heading"]>;
  actions?: ReactNode;
  onToggle?: () => void;
}

function FeedHeading({
  label,
  motionKey,
  groupKey,
  lead = null,
  whisper = null,
  count,
  open,
  drag,
  actions,
  onToggle,
}: FeedHeadingProps) {
  const Heading = groupKey === undefined ? "h4" : "h3";

  return (
    <Heading
      className="ctf-heading"
      data-group-heading={groupKey}
      data-chat-motion-key={motionKey}
      {...drag}
    >
      {onToggle === undefined ? (
        <span className="ctf-heading-label">{label}</span>
      ) : (
        <SectionToggle
          label={label}
          count={count}
          section={groupKey}
          open={open}
          onToggle={onToggle}
          hideCount={groupKey === "failed" || (groupKey === undefined && Boolean(actions))}
          attention={groupKey === "need" && count > 0}
          hint={whisper}
          indicator={lead}
        />
      )}
      {actions}
    </Heading>
  );
}

function resolveOpenIntent(open: boolean | ExperimentalAppOpenIntent): ExperimentalAppOpenIntent {
  if (open === true) return "beside";

  if (open === false) return "here";

  return open;
}

const WAIT_LANE_HEIGHT = 26;

const CARD_ROW_ESTIMATE = 58;

const DETAIL_ROW_ESTIMATE = 52;

const PEEK_WAIT_EXTRA_HEIGHT = 74;

type VirtualSectionEntry =
  | (SectionWindowItem & { kind: "row"; item: Item })
  | (SectionWindowItem & { kind: "wait-lane"; lane: WaitingLane });

function findDirectSegmentElement(
  container: HTMLElement,
  segment: SectionWindowSegment,
): HTMLElement | null {
  if (segment.kind === "spacer") {
    return container.querySelector<HTMLElement>(
      `:scope > [data-ctf-v-spacer="${CSS.escape(segment.key)}"]`,
    );
  }

  const escaped = CSS.escape(segment.key);

  return container.querySelector<HTMLElement>(
    `:scope > [data-chat-motion-key="${escaped}"], :scope > [data-chat-row-menu] > [data-chat-motion-key="${escaped}"]`,
  );
}

interface VirtualizedSectionRowsProps {
  sectionKey: InboxSectionKey;
  entries: readonly VirtualSectionEntry[];
  scrollRef: RefObject<HTMLElement | null>;
  containerRef: RefObject<HTMLElement | null>;
  registryRef: RefObject<Map<string, (key: string) => boolean>>;
  renderEntry: (entry: VirtualSectionEntry) => ReactNode;
}

function VirtualizedSectionRows({
  sectionKey,
  entries,
  scrollRef,
  containerRef,
  registryRef,
  renderEntry,
}: VirtualizedSectionRowsProps) {
  const isVirtualized = entries.length > SECTION_VIRTUALIZE_THRESHOLD;
  const measuredHeightsRef = useRef<Map<string, number>>(new Map());

  const [measuredHeights, setMeasuredHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  const [viewport, setViewport] = useState<{ start: number; end: number }>({
    start: 0,
    end: 900,
  });

  const frameRef = useRef(0);
  const observerRef = useRef<ResizeObserver | null>(null);
  const observedElsRef = useRef<Set<Element>>(new Set());
  const elementKeyRef = useRef<WeakMap<Element, string>>(new WeakMap());
  const lastMountedKeysSigRef = useRef<string | null>(null);
  const lastVirtualizedRef = useRef(false);

  const windowResult = useMemo(
    () =>
      computeSectionWindow(entries, {
        measuredHeights,
        viewportStart: viewport.start,
        viewportEnd: viewport.end,
        threshold: SECTION_VIRTUALIZE_THRESHOLD,
        overscan: SECTION_VIRTUALIZE_OVERSCAN,
      }),
    [entries, measuredHeights, viewport],
  );

  const mountedKeysSig = useMemo(() => {
    const keys: string[] = [];

    for (const segment of windowResult.segments) {
      if (segment.kind === "item") keys.push(segment.key);
    }

    return keys.join("\0");
  }, [windowResult.segments]);

  const entriesRef = useRef(entries);
  const windowRef = useRef(windowResult);

  useLayoutEffect(() => {
    entriesRef.current = entries;
    windowRef.current = windowResult;
  });

  const getBlockTop = useCallback((): number | null => {
    const container = containerRef.current;

    if (container === null) return null;
    const firstSeg = windowRef.current.segments[0];

    if (firstSeg !== undefined) {
      const el = findDirectSegmentElement(container, firstSeg);

      if (el !== null) {
        const anchor =
          firstSeg.kind === "item" && el.parentElement?.matches("[data-chat-row-menu]")
            ? el.parentElement
            : el;

        return anchor.getBoundingClientRect().top;
      }
    }

    return container.getBoundingClientRect().top;
  }, [containerRef]);

  const measureViewport = useCallback(() => {
    const scrollEl = scrollRef.current;
    const currentEntries = entriesRef.current;

    if (scrollEl === null || currentEntries.length <= SECTION_VIRTUALIZE_THRESHOLD) return;
    const blockTop = getBlockTop();

    if (blockTop === null) return;
    const scrollRect = scrollEl.getBoundingClientRect();
    const nextStart = scrollRect.top - blockTop;
    const nextEnd = scrollRect.bottom - blockTop;

    const nextWindow = computeSectionWindow(currentEntries, {
      measuredHeights: measuredHeightsRef.current,
      viewportStart: nextStart,
      viewportEnd: nextEnd,
      threshold: SECTION_VIRTUALIZE_THRESHOLD,
      overscan: SECTION_VIRTUALIZE_OVERSCAN,
    });

    if (!sectionWindowSegmentsEqual(nextWindow.segments, windowRef.current.segments)) {
      setViewport((previous) =>
        Math.abs(previous.start - nextStart) < 0.5 && Math.abs(previous.end - nextEnd) < 0.5
          ? previous
          : { start: nextStart, end: nextEnd },
      );
    }
  }, [scrollRef, getBlockTop]);

  useLayoutEffect(() => {
    const registry = registryRef.current;

    const scrollToItem = (targetKey: string): boolean => {
      const currentEntries = entriesRef.current;
      const index = currentEntries.findIndex((entry) => entry.key === targetKey);

      if (index < 0) return false;
      const scrollEl = scrollRef.current;

      if (scrollEl === null) return false;
      const currentWindow = windowRef.current;
      const blockTop = getBlockTop();

      if (blockTop === null) return false;
      const scrollRect = scrollEl.getBoundingClientRect();
      const viewTop = scrollEl.scrollTop;
      const viewBottom = viewTop + scrollEl.clientHeight;

      const itemTopInScroll =
        viewTop + (blockTop - scrollRect.top) + (currentWindow.offsets[index] ?? 0);

      const itemHeight = currentWindow.heights[index] ?? DEFAULT_ROW_HEIGHT;
      const itemBottomInScroll = itemTopInScroll + itemHeight;
      let nextScrollTop = viewTop;

      if (itemTopInScroll < viewTop) nextScrollTop = itemTopInScroll;
      else if (itemBottomInScroll > viewBottom)
        nextScrollTop = itemBottomInScroll - scrollEl.clientHeight;

      if (nextScrollTop !== viewTop) scrollEl.scrollTop = Math.max(0, nextScrollTop);
      const delta = scrollEl.scrollTop - viewTop;
      const nextBlockTop = blockTop - delta;
      setViewport({
        start: scrollRect.top - nextBlockTop,
        end: scrollRect.bottom - nextBlockTop,
      });

      return true;
    };

    registry.set(sectionKey, scrollToItem);

    return () => {
      if (registry.get(sectionKey) === scrollToItem) registry.delete(sectionKey);
    };
  }, [sectionKey, registryRef, scrollRef, getBlockTop]);

  useLayoutEffect(() => {
    if (!isVirtualized) return;
    measureViewport();
  }, [isVirtualized, entries.length, measureViewport]);

  useEffect(() => {
    if (!isVirtualized) return;
    const scrollEl = scrollRef.current;

    if (scrollEl === null) return;

    const schedule = () => {
      if (frameRef.current !== 0) return;
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = 0;
        measureViewport();
      });
    };

    scrollEl.addEventListener("scroll", schedule, { passive: true });
    const scrollerObserver = new ResizeObserver(schedule);
    scrollerObserver.observe(scrollEl);

    return () => {
      scrollEl.removeEventListener("scroll", schedule);
      scrollerObserver.disconnect();

      if (frameRef.current !== 0) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = 0;
      }
    };
  }, [isVirtualized, scrollRef, measureViewport]);

  useLayoutEffect(() => {
    if (!isVirtualized) {
      lastMountedKeysSigRef.current = null;
      lastVirtualizedRef.current = false;

      if (observerRef.current !== null) {
        observerRef.current.disconnect();
        observerRef.current = null;
        observedElsRef.current.clear();
      }

      return;
    }

    if (
      lastVirtualizedRef.current === isVirtualized &&
      lastMountedKeysSigRef.current === mountedKeysSig
    ) {
      return;
    }

    const container = containerRef.current;

    if (container === null) return;
    lastVirtualizedRef.current = isVirtualized;
    lastMountedKeysSigRef.current = mountedKeysSig;

    if (observerRef.current === null) {
      observerRef.current = new ResizeObserver((resizeEntries) => {
        let changed = false;
        const heights = measuredHeightsRef.current;

        for (const resizeEntry of resizeEntries) {
          const key = elementKeyRef.current.get(resizeEntry.target);

          if (key === undefined) continue;

          const next = resizeEntry.borderBoxSize?.[0]?.blockSize ?? resizeEntry.contentRect.height;

          if (!Number.isFinite(next) || next <= 0) continue;
          const prev = heights.get(key);

          if (prev === undefined || Math.abs(prev - next) > 0.5) {
            heights.set(key, next);
            changed = true;
          }
        }

        if (changed) setMeasuredHeights(new Map(heights));
      });
    }

    const observer = observerRef.current;
    const measured = measuredHeightsRef.current;
    const currentEntries = entriesRef.current;

    if (measured.size > currentEntries.length * 2 + 64) {
      const validKeys = new Set(currentEntries.map((entry) => entry.key));

      for (const key of measured.keys()) {
        if (!validKeys.has(key)) measured.delete(key);
      }
    }

    const nextObserved = new Set<Element>();

    const rowEls = container.querySelectorAll<HTMLElement>(
      ":scope > [data-chat-motion-key], :scope > [data-chat-row-menu] > [data-chat-motion-key]",
    );

    let changed = false;

    for (const el of rowEls) {
      const key = el.dataset.chatMotionKey;

      if (key === undefined) continue;
      nextObserved.add(el);
      elementKeyRef.current.set(el, key);

      if (!observedElsRef.current.has(el)) observer.observe(el);

      if (!measured.has(key)) {
        const height = el.getBoundingClientRect().height;

        if (Number.isFinite(height) && height > 0) {
          measured.set(key, height);
          changed = true;
        }
      }
    }

    for (const el of observedElsRef.current) {
      if (!nextObserved.has(el)) observer.unobserve(el);
    }

    observedElsRef.current = nextObserved;

    if (changed) setMeasuredHeights(new Map(measured));
  }, [isVirtualized, containerRef, mountedKeysSig]);

  useEffect(
    () => () => {
      observerRef.current?.disconnect();
      observerRef.current = null;
      observedElsRef.current.clear();
    },
    [],
  );

  if (!windowResult.virtualized) return entries.map(renderEntry);

  return windowResult.segments.map((segment) => {
    if (segment.kind === "spacer") {
      return (
        <div
          key={segment.key}
          className="ctf-v-spacer"
          data-ctf-v-spacer={segment.key}
          aria-hidden="true"
          style={{ height: segment.height }}
        />
      );
    }

    const entry = entries[segment.index];

    return entry === undefined ? null : renderEntry(entry);
  });
}

export interface InboxFeedProps {
  list: RefObject<HTMLElement | null>;
  orderFreeze: OrderFreeze;
  threads: readonly PluginSidebarThread[];
  byId: ReadonlyMap<string, PluginSidebarThread>;
  projectNames: ReadonlyMap<string, string>;
  coworkerClaims?: ReadonlySet<string>;
  activeThreadId: string | null;
  touch: boolean;
  usage: TaskUsage;
  isSectionFolded: (key: InboxFoldKey) => boolean;
  shelfReorder: ShelfReorder;
  tags: readonly Tag[];
  tagOf: (threadId: string) => Tag | null;
  onTag: (threadId: string, tagId: string | null) => Promise<void>;
  onToggleSection: (key: InboxFoldKey) => void;
  onVisibleOrderChange?: (ids: readonly string[]) => void;
  onNavigate: () => void;
}

export function InboxFeed({
  list,
  orderFreeze,
  threads,
  byId,
  projectNames,
  coworkerClaims,
  activeThreadId,
  touch,
  usage,
  isSectionFolded,
  shelfReorder,
  tags,
  tagOf,
  onTag,
  onToggleSection,
  onVisibleOrderChange,
  onNavigate,
}: InboxFeedProps) {
  const { focusedThreadId, openThreadIds } = experimental_useWindowOpenItems();
  const effectiveActiveThreadId = focusedThreadId ?? activeThreadId;

  const inbox = useInbox();
  const runningExpanded = useRunningExpanded();
  const sections = useInboxSections();
  const groups = useMemo(() => inboxGroups(sections.order, sections.hidden), [sections]);
  const sectionOrder = useMemo(() => groups.flatMap((group) => group.members), [groups]);
  const showEmpty = sections.showEmpty;

  const moveGroup = useCallback(
    (from: InboxGroupKey, to: InboxGroupKey, place: "before" | "after") => {
      orderFreeze.flushForUserAction();
      moveInboxGroup(from, to, place);
    },
    [orderFreeze],
  );

  const groupDrag = useSectionDrag<InboxGroupKey>(!touch, moveGroup);
  const [arriving, setArriving] = useState<InboxGroupKey | InboxSectionKey | null>(null);

  const glance = useGlanceCards();

  useEffect(() => {
    if (arriving === null) return;
    const timer = setTimeout(() => setArriving(null), ARRIVE_MS);

    return () => clearTimeout(timer);
  }, [arriving]);

  const toggleSection = (key: InboxFoldKey, open: boolean) => {
    orderFreeze.flushForUserAction();
    setArriving(open ? null : key);

    if (key === "waiting" && open) setPeekedWaitKey(null);

    if (key === "run") setRunningExpanded(!open);
    else onToggleSection(key);
  };

  const liveTree = useMemo(
    () =>
      buildTree(
        threads.filter((thread) => !thread.isHidden && !thread.isArchived).map(groupThreadOf),
      ),
    [threads],
  );

  const tree = useMemo(
    () => withHeldShelf(liveTree, shelfReorder.order),
    [liveTree, shelfReorder.order],
  );

  const { expanded, toggle: toggleSubchats } = useSubchatExpansion(tree, activeThreadId);

  const navigate = experimental_useAppNavigate();
  const rootRef = useRef<HTMLDivElement>(null);

  const sectionContainersRef = useRef<{
    need: RefObject<HTMLDivElement | null>;
    failed: RefObject<HTMLDivElement | null>;
    run: RefObject<HTMLElement | null>;
    finished: RefObject<HTMLElement | null>;
    ready: RefObject<HTMLElement | null>;
    waiting: RefObject<HTMLDivElement | null>;
    shelf: RefObject<HTMLElement | null>;
  }>({
    need: { current: null },
    failed: { current: null },
    run: { current: null },
    finished: { current: null },
    ready: { current: null },
    waiting: { current: null },
    shelf: { current: null },
  });

  const sectionScrollRegistryRef = useRef<Map<string, (key: string) => boolean>>(new Map());
  const pinSourcesRef = useRef<Map<string, Set<string>>>(new Map());

  const [pinnedInteractiveKeys, setPinnedInteractiveKeys] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const setRowPinned = useCallback((rowKey: string, source: string, pinned: boolean) => {
    const map = pinSourcesRef.current;

    if (pinned) {
      let sources = map.get(rowKey);

      if (sources === undefined) {
        sources = new Set();
        map.set(rowKey, sources);
      }

      if (sources.has(source)) return;
      sources.add(source);

      if (sources.size === 1) {
        setPinnedInteractiveKeys((current) => {
          if (current.has(rowKey)) return current;
          const next = new Set(current);
          next.add(rowKey);

          return next;
        });
      }

      return;
    }

    const sources = map.get(rowKey);

    if (sources === undefined || !sources.delete(source) || sources.size > 0) return;
    map.delete(rowKey);
    setPinnedInteractiveKeys((current) => {
      if (!current.has(rowKey)) return current;
      const next = new Set(current);
      next.delete(rowKey);

      return next;
    });
  }, []);

  const questionSlotTop = useCallback(() => {
    const root = rootRef.current;

    if (root === null) return null;
    const need = root.querySelector(`[data-feed-section="${FEED_SECTION.need}"]`);

    if (need !== null) {
      const questions = need.querySelectorAll('[data-inbox-card][data-kind="question"]');
      const last = questions[questions.length - 1] ?? need.querySelector(".ctf-heading");

      return last === null ? null : last.getBoundingClientRect().bottom;
    }

    for (const key of sectionOrder.slice(sectionOrder.indexOf("need") + 1)) {
      const next = root.querySelector(`[data-feed-section="${FEED_SECTION[key]}"]`);

      if (next !== null) return next.getBoundingClientRect().top;
    }

    return null;
  }, [sectionOrder]);

  const scrolledPast = useScrolledPast(list, questionSlotTop);
  const focusFrame = useRef(0);
  const [now, setNow] = useState(() => Date.now());
  const [cursor, setCursor] = useState<Cursor | null>(null);

  const [memory, setMemory] = useState<InboxLayout | null>(null);

  const {
    statusOrder,
    hydrated: statusOrderHydrated,
    push: pushStatusOrder,
  } = useSyncedInboxStatusOrder();

  const [overlay, setOverlay] = useState<Overlay | null>(null);
  const [peekedWaitKey, setPeekedWaitKey] = useState<string | null>(null);
  const [toast, dispatchToast] = useReducer(transitionToast, { kind: "none" });
  const [notice, setNotice] = useState<string | null>(null);
  const [composerFor, setComposerFor] = useState<string | null>(null);
  const [changes, setChanges] = useState<ReadonlyMap<string, number>>(NO_CHANGES);
  const latches = useRef<ReadonlyMap<string, string> | null>(null);
  const cursorIndex = useRef(-1);

  const [flights] = useState(() => createInboxFlights());
  const pending = useSyncExternalStore(flights.subscribe, flights.snapshot, flights.snapshot);

  useEffect(() => () => cancelAnimationFrame(focusFrame.current), []);

  useEffect(() => {
    let timer: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (timer !== null) return;
      timer = setInterval(() => setNow(Date.now()), 60_000);
    };

    const stop = () => {
      if (timer === null) return;
      clearInterval(timer);
      timer = null;
    };

    const syncVisibility = () => {
      if (document.hidden) {
        stop();
      } else {
        setNow(Date.now());
        start();
      }
    };

    syncVisibility();
    document.addEventListener("visibilitychange", syncVisibility);

    return () => {
      stop();
      document.removeEventListener("visibilitychange", syncVisibility);
    };
  }, []);

  const undoMoveRef = useRef<(shown: ToastState) => boolean>(() => false);
  const moveToastShown = useRef(false);

  useEffect(() => {
    if (toast.kind === "none") {
      if (moveToastShown.current) sonnerToast.dismiss(MOVE_TOAST_ID);
      moveToastShown.current = false;

      return;
    }

    const shown = toast;
    const clear = () => dispatchToast({ type: "CLEAR_IF", id: shown.id });

    moveToastShown.current = true;
    sonnerToast.success(shown.text, {
      id: MOVE_TOAST_ID,
      className: INSTANT_TOAST_CLASS,
      duration: UNDO_TOAST_MS,
      action:
        shown.kind === "undoable"
          ? { label: "Undo", onClick: () => undoMoveRef.current(shown) }
          : undefined,
      onDismiss: clear,
      onAutoClose: clear,
    });
  }, [toast]);

  const load = inbox.load;

  const snapshot = load.status === "ready" ? load.snapshot : null;
  const snapshotReady = snapshot !== null;

  const live = useMemo(
    () =>
      snapshot === null
        ? NO_ENTRIES
        : [...snapshot.inbox, ...snapshot.running, ...snapshot.waiting].filter(
            (entry) => !shelvedOnly(entry) && !isHiddenByCoworker(entry, coworkerClaims),
          ),
    [snapshot, coworkerClaims],
  );

  useEffect(() => {
    const changed = cardChanges(latches.current, live);

    latches.current = new Map(live.map((entry) => [entry.threadId, entry.latch]));

    if (changed.length === 0) return;
    const at = Date.now();

    setChanges((previous) => {
      const next = new Map<string, number>();

      for (const [id, recordedAt] of previous) {
        if (recentlyChanged(previous, id, at)) next.set(id, recordedAt);
      }

      for (const threadId of changed) next.set(threadId, at);

      return next;
    });
  }, [live]);

  const busyFamilies = useMemo(() => busyRoots(threads), [threads]);

  const cursorSection = cursor?.section ?? null;
  const cursorThreadId = cursor?.threadId ?? null;

  const focus = useMemo<InboxFocus>(
    () =>
      cursorSection === null || cursorThreadId === null || cursorSection === "running"
        ? null
        : cursorSection === "inbox"
          ? { kind: "card", threadId: cursorThreadId }
          : { kind: "below" },
    [cursorSection, cursorThreadId],
  );

  const layout = useMemo(
    () => (snapshot === null ? null : arrangeInbox(memory, live, { focus, scrolledPast })),
    [snapshot, memory, live, focus, scrolledPast],
  );

  useEffect(() => {
    if (layout !== null && layout !== memory) setMemory(layout);
  }, [layout, memory]);

  const cards = useMemo(() => (layout === null ? [] : shownCards(layout, live)), [layout, live]);

  const { roots: rootItems, members: memberItems } = useMemo(
    () => buildInboxFeedItems({ snapshot, cards, tree, coworkerClaims }),
    [snapshot, cards, tree, coworkerClaims],
  );

  const statusRows = useMemo(
    () => rootItems.map((item) => feedStatusRow(item, byId, tree)),
    [rootItems, byId, tree],
  );

  const nextStatusOrder = useMemo(
    () => (snapshot === null ? statusOrder : orderInboxStatusRows(statusOrder, statusRows)),
    [snapshot, statusOrder, statusRows],
  );

  const lastPersistedStatusOrderRef = useRef<ReadonlyMap<string, readonly string[]>>(statusOrder);

  useEffect(() => {
    if (nextStatusOrder !== statusOrder && !sameStatusOrder(nextStatusOrder, statusOrder)) {
      setLocalInboxStatusOrder(nextStatusOrder);
    }

    if (!snapshotReady) return;

    const alreadyPersisted = sameStatusOrder(nextStatusOrder, lastPersistedStatusOrderRef.current);

    if (alreadyPersisted && !statusOrderHydrated) return;

    const timer = setTimeout(() => {
      if (!sameStatusOrder(nextStatusOrder, lastPersistedStatusOrderRef.current)) {
        lastPersistedStatusOrderRef.current = nextStatusOrder;
        writeInboxStatusOrder(nextStatusOrder);
      }

      if (statusOrderHydrated) pushStatusOrder(nextStatusOrder);
    }, STATUS_ORDER_DEBOUNCE_MS);

    return () => clearTimeout(timer);
  }, [nextStatusOrder, statusOrder, snapshotReady, statusOrderHydrated, pushStatusOrder]);

  const orderedLiveRoots = useMemo(() => {
    const byKey = new Map(rootItems.map((item) => [item.key, item]));
    const ordered: Item[] = [];
    const included = new Set<string>();

    for (const section of ALL_INBOX_SECTIONS) {
      const statusGroups = section === "waiting" ? ["on-you", "waiting"] : [section];

      const rows = statusGroups.flatMap((group) =>
        (nextStatusOrder?.get(group) ?? []).flatMap((key) => {
          const item = byKey.get(key);

          return item === undefined ? [] : [item];
        }),
      );

      for (const item of section === "shelf"
        ? inShelfOrder(rows, tree.shelf, itemThreadId)
        : section === "waiting"
          ? waitingOrder(rows, now, (row) => itemActivityAt(row, byId, tree))
          : rows) {
        if (included.has(item.key)) continue;
        included.add(item.key);
        ordered.push(item);
      }
    }

    for (const item of rootItems) {
      if (!included.has(item.key)) ordered.push(item);
    }

    return ordered;
  }, [rootItems, nextStatusOrder, tree, byId, now]);

  const pinnedRoots = usePinnedSectionedOrder(
    orderFreeze,
    orderedLiveRoots,
    itemThreadId,
    feedItemSection,
  );

  const rowsBySection = useMemo(() => {
    const grouped: Record<InboxSectionKey, Item[]> = {
      need: [],
      failed: [],
      run: [],
      finished: [],
      ready: [],
      waiting: [],
      shelf: [],
    };

    for (const { item, section } of pinnedRoots) {
      grouped[section].push(item);
    }

    return grouped;
  }, [pinnedRoots]);

  const counts = useMemo<Record<InboxSectionKey, number>>(
    () => ({
      need: rowsBySection.need.length,
      failed: rowsBySection.failed.length,
      run: rowsBySection.run.length,
      finished: rowsBySection.finished.length,
      ready: rowsBySection.ready.length,
      waiting: rowsBySection.waiting.length,
      shelf: rowsBySection.shelf.length,
    }),
    [rowsBySection],
  );

  const groupLayout = useMemo(
    () => inboxGroupLayout(groups, counts, isSectionFolded, runningExpanded),
    [groups, counts, isSectionFolded, runningExpanded],
  );

  const items = useMemo(() => {
    const visible: Item[] = [];

    const appendChildren = (node: ChatNode) => {
      if (!expanded.has(node.thread.id)) return;

      for (const child of node.children) {
        const item = memberItems.get(child.thread.id);

        if (item !== undefined) visible.push(item);
        appendChildren(child);
      }
    };

    for (const { section, open } of groupLayout.flatMap((group) =>
      group.open ? group.sections : [],
    )) {
      if (!open) continue;

      for (const item of rowsBySection[section]) {
        visible.push(item);
        const node = tree.nodes.get(itemThreadId(item));

        if (node !== undefined) appendChildren(node);
      }
    }

    return visible;
  }, [rowsBySection, memberItems, groupLayout, tree, expanded]);

  const allWaitingEntries = useMemo(() => {
    const entries: InboxEntry[] = [];

    for (const item of rootItems) {
      if (!item.nested && feedItemSection(item) === "waiting") entries.push(item.entry);
    }

    return entries;
  }, [rootItems]);

  const whisper = useMemo(() => waitingWhisper(allWaitingEntries, now), [allWaitingEntries, now]);

  const activePeekKey =
    peekedWaitKey !== null &&
    items.some(
      (item) => !item.nested && feedItemSection(item) === "waiting" && item.key === peekedWaitKey,
    )
      ? peekedWaitKey
      : null;

  const shelfSlots = useMemo(() => {
    const shelved = new Set(tree.shelf);

    return items.flatMap((item): ShelfSlot[] => {
      if (item.nested || item.section !== "shelf") return [];
      const node = tree.nodes.get(itemThreadId(item));

      return node === undefined || node.thread.parentThreadId !== null || !shelved.has(node)
        ? []
        : [{ id: node.thread.id, keyed: node.thread.shelfSortKey !== null }];
    });
  }, [items, tree]);

  const shelfRoots = useMemo(() => new Set(shelfSlots.map((slot) => slot.id)), [shelfSlots]);

  const shelfDrag = useShelfDrag(
    !touch && !shelfReorder.busy,
    list,
    (_list, movedId, targetId, place) => {
      orderFreeze.flushForUserAction();
      shelfReorder.move(shelfSlots, movedId, targetId, place);
    },
  );

  const rawCursorKey = cursor === null ? null : keyOf(cursor.section, cursor.threadId);

  const current =
    cursor === null
      ? null
      : (items.find((item) => item.key === rawCursorKey) ??
        items.find((item) => itemThreadId(item) === cursor.threadId) ??
        null);

  const cursorKey = current?.key ?? rawCursorKey;
  const activeOverlay = deriveActiveOverlay(overlay, cursorKey);

  const needItems = useMemo(() => items.filter(needsYou), [items]);

  const itemsRef = useRef(items);
  const cursorRef = useRef(cursor);

  const visibleThreadIds = useMemo(() => {
    const seen = new Set<string>();
    const result: string[] = [];

    const push = (id: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      result.push(id);
    };

    const appendSubtree = (threadId: string) => {
      if (!expanded.has(threadId)) return;
      const node = tree.nodes.get(threadId);

      if (node === undefined) return;

      for (const child of node.children) {
        if (memberItems.has(child.thread.id) || byId.has(child.thread.id)) {
          push(child.thread.id);
        }

        appendSubtree(child.thread.id);
      }
    };

    for (const item of items) {
      const id = itemThreadId(item);
      push(id);
      appendSubtree(id);
    }

    return result;
  }, [items, expanded, tree, memberItems, byId]);

  useEffect(() => {
    onVisibleOrderChange?.(visibleThreadIds);
  }, [onVisibleOrderChange, visibleThreadIds]);

  useEffect(
    () => () => {
      onVisibleOrderChange?.([]);
    },
    [onVisibleOrderChange],
  );

  useLayoutEffect(() => {
    itemsRef.current = items;
    cursorRef.current = cursor;

    if (current !== null) cursorIndex.current = items.indexOf(current);
  });

  useEffect(() => {
    if (activeThreadId === null) return;

    const match = itemsRef.current.find(
      (item) => itemThreadId(item) === activeThreadId && item.section !== "shelf",
    );

    if (match === undefined || cursorRef.current?.threadId === activeThreadId) return;
    setCursor({ section: match.section, threadId: activeThreadId });
    setOverlay(null);
  }, [activeThreadId]);

  const elementOf = useCallback(
    (key: string) =>
      rootRef.current?.querySelector<HTMLElement>(`[data-inbox-item="${CSS.escape(key)}"]`) ?? null,
    [],
  );

  const scrollToKey = useCallback(
    (key: string): boolean => {
      const registry = sectionScrollRegistryRef.current;

      for (const scrollFn of registry.values()) {
        if (scrollFn(key)) return true;
      }

      const target = itemsRef.current.find((item) => item.key === key);

      if (target === undefined) return false;
      let threadId: string | null = itemThreadId(target);

      while (threadId !== null) {
        const parentId: string | null = tree.nodes.get(threadId)?.thread.parentThreadId ?? null;

        if (parentId === null) break;

        const parentItem = itemsRef.current.find(
          (candidate) => !candidate.nested && itemThreadId(candidate) === parentId,
        );

        if (parentItem !== undefined) {
          for (const scrollFn of registry.values()) {
            if (scrollFn(parentItem.key)) return true;
          }
        }

        threadId = parentId;
      }

      return false;
    },
    [tree],
  );

  const scheduleFocus = useCallback(
    (key: string, allowScroll = true) => {
      cancelAnimationFrame(focusFrame.current);
      focusFrame.current = requestAnimationFrame(() => {
        focusFrame.current = 0;

        if (document.activeElement?.closest(EDITABLE)) return;
        const target = elementOf(key);

        if (target !== null) {
          target.focus({ preventScroll: true });

          return;
        }

        if (!allowScroll || !scrollToKey(key)) return;

        focusFrame.current = requestAnimationFrame(() => {
          focusFrame.current = 0;

          if (document.activeElement?.closest(EDITABLE)) return;
          elementOf(key)?.focus({ preventScroll: true });
        });
      });
    },
    [elementOf, scrollToKey],
  );

  useEffect(() => {
    if (cursor === null || current === null || current.section === cursor.section) return;
    setCursor({ section: current.section, threadId: cursor.threadId });
  }, [cursor, current]);

  useEffect(() => {
    if (snapshot === null || cursor?.section !== "inbox" || current !== null) return;
    const next = items[Math.min(cursorIndex.current, items.length - 1)];

    if (next === undefined) {
      setCursor(null);
      setOverlay(null);

      return;
    }

    const key = next.key;
    const active = document.activeElement;
    const focused = active === document.body || rootRef.current?.contains(active) === true;

    setCursor({ section: next.section, threadId: itemThreadId(next) });
    setOverlay(null);

    if (focused) scheduleFocus(key, false);
  }, [snapshot, cursor, current, items, scheduleFocus]);

  const select = useCallback(
    (
      item: Item,
      show: boolean,
      open: boolean | ExperimentalAppOpenIntent = false,
      userInitiated = true,
    ) => {
      const threadId = itemThreadId(item);
      const section = item.section;
      const entry = item.entry;

      if (userInitiated) orderFreeze.noteClick(threadId);
      setCursor({ section, threadId });
      setOverlay(null);

      if (show) {
        const intent = resolveOpenIntent(open);

        onNavigate();
        navigate.toThread(
          item.family === null ? openTarget(entry, threads) : threadId,
          userInitiated ? chatTapOptions(intent) : { split: intent === "beside", open: intent },
        );
      }

      scheduleFocus(keyOf(section, threadId), !userInitiated);
    },
    [navigate, onNavigate, orderFreeze, scheduleFocus, threads],
  );

  const advance = (key: string) => {
    const list = itemsRef.current;
    const index = list.findIndex((item) => item.key === key);

    if (index < 0) return;
    const next = list[index + 1] ?? list[index - 1];

    if (next === undefined) {
      setCursor(null);
      setOverlay(null);
    } else select(next, !touch, false, false);
  };

  const fly = (threadId: string, run: () => Promise<InboxOutcome>, chained: boolean) =>
    flights.start(threadId, run, chained);

  const settle = (
    item: Item,
    placed: Exclude<ToastState, { kind: "none" }>,
    outcome: InboxOutcome | null,
    advanceOnExit: boolean,
  ) => {
    const threadId = item.entry.threadId;

    if (outcome === null) {
      dispatchToast({ type: "CLEAR_IF", id: placed.id });

      return;
    }

    if (outcome.kind !== "done") {
      dispatchToast({ type: "CLEAR_IF", id: placed.id });

      if (outcome.kind === "updated") {
        setNotice(CHANGED_TEXT);
        setChanges((previous) => {
          const at = Date.now();
          const next = new Map<string, number>();

          for (const [id, recordedAt] of previous) {
            if (recentlyChanged(previous, id, at)) next.set(id, recordedAt);
          }

          next.set(threadId, at);

          return next;
        });
      } else {
        setNotice(
          outcome.kind === "refused" ? outcome.message : formatFailedOutcomeNotice(outcome),
        );
      }

      return;
    }

    const entry = outcome.entry;
    const moveId = outcome.moveId;

    if (moveId === null && placed.kind === "undoable")
      dispatchToast({ type: "DOWNGRADE_TO_CONFIRMED", id: placed.id });

    if (entry !== null && latches.current !== null)
      latches.current = new Map(latches.current).set(threadId, entry.latch);

    if (!advanceOnExit || item.section !== "inbox" || item.shown === null) return;

    if (entry !== null && entry.view === "inbox") return;

    const at = cursorRef.current;

    if (at !== null && at.section === "inbox" && at.threadId === threadId) advance(item.key);
  };

  const advanceIfLeaving = (item: Item, predict: (snapshot: InboxSnapshot) => InboxSnapshot) => {
    const threadId = item.entry.threadId;
    const at = cursorRef.current;

    if (
      item.section === "inbox" &&
      item.shown !== null &&
      at !== null &&
      at.section === "inbox" &&
      at.threadId === threadId &&
      load.status === "ready" &&
      leavesInbox(load.snapshot, predict, threadId)
    )
      advance(item.key);
  };

  const advanceAfterMove = (item: Item, request: InboxActRequest): boolean => {
    if (request.action !== "archive" && (request.action !== "shelf" || !request.shelved))
      return false;

    const allItems = itemsRef.current;
    const index = allItems.findIndex((candidate) => candidate.key === item.key);
    const currentId = itemThreadId(item);
    const familyIds = new Set([currentId]);

    const addChildren = (node: ChatNode) => {
      for (const child of node.children) {
        familyIds.add(child.thread.id);
        addChildren(child);
      }
    };

    const node = tree.nodes.get(currentId);

    if (node !== undefined) addChildren(node);

    if (index < 0 || (activeThreadId !== null && !familyIds.has(activeThreadId))) return true;

    if (activeThreadId === null && cursorRef.current?.threadId !== currentId) return true;

    const waitingAt = needItems.findIndex((candidate) => candidate.key === item.key);

    const nextWaiting =
      waitingAt >= 0 && needItems.length > 1
        ? needItems[(waitingAt + 1) % needItems.length]
        : undefined;

    if (nextWaiting !== undefined) {
      select(nextWaiting, true, false, false);

      return true;
    }

    const nextItem = allItems
      .slice(index + 1)
      .find((candidate) => !familyIds.has(itemThreadId(candidate)));

    if (nextItem !== undefined) select(nextItem, true, false, false);
    else {
      setCursor(null);
      setOverlay(null);
      navigate.toCompose({ projectId: item.entry.projectId });
      onNavigate();
    }

    return true;
  };

  const send = async (item: Item, request: InboxActRequest) => {
    const structural =
      request.action === "archive" ||
      request.action === "archive-runs" ||
      request.action === "shelf";

    if (structural) orderFreeze.flushForUserAction();
    setNotice(null);
    setOverlay(null);

    const before = inbox.load.status === "ready" ? inbox.load.snapshot : null;
    const waiting = flights.has(item.entry.threadId) && chainsBehindPending(request);
    const finish = waiting ? inbox.preview((snapshot) => predictAct(snapshot, request)) : null;

    const move = fly(
      item.entry.threadId,
      () => {
        finish?.();

        return inbox.act(request);
      },
      chainsBehindPending(request),
    );

    if (finish !== null) void move.then(() => finish());

    const threadIds = new Set(
      request.action === "archive-runs"
        ? [request.threadId, ...request.threadIds]
        : [request.threadId],
    );

    const toastId = Symbol();
    const toastText = moveLabel(request, Date.now());

    const placed: Exclude<ToastState, { kind: "none" }> = offersUndo(request)
      ? {
          kind: "undoable",
          id: toastId,
          move,
          restore:
            before === null ? null : (snapshot) => restoreThreadRows(snapshot, before, threadIds),
          text: toastText,
        }
      : {
          kind: "confirmed",
          id: toastId,
          text: toastText,
        };

    dispatchToast({ type: "SHOW", toast: placed });
    const advancedMove = advanceAfterMove(item, request);

    if (!advancedMove) advanceIfLeaving(item, (snapshot) => predictAct(snapshot, request));
    const outcome = await move;

    if (structural && outcome?.kind === "done") orderFreeze.flushForUserAction();
    settle(item, placed, outcome, !advancedMove);
  };

  const retry = async (item: Item, targetThreadId: string) => {
    const threadId = item.entry.threadId;

    setNotice(null);
    setOverlay(null);
    const flight = fly(threadId, () => inbox.retry(targetThreadId), false);
    advanceIfLeaving(item, (snapshot) => predictRetry(snapshot, threadId));
    const outcome = await flight;

    if (outcome?.kind === "refused") setNotice(outcome.message);
    else if (outcome?.kind === "failed") setNotice(formatFailedOutcomeNotice(outcome));
  };

  const retryTargets = useMemo(() => {
    const ids = rootItems.filter(isFailedFeedItem).flatMap((item) => {
      const members = item.entry.incident?.members;

      return members?.length
        ? members.map((member) => member.failure?.threadId ?? member.threadId)
        : [failedTarget(item)];
    });

    return [...new Set(ids)];
  }, [rootItems]);

  const retryAll = async () => {
    setNotice(null);
    setOverlay(null);
    const outcome = await inbox.retryAll(retryTargets);

    if (outcome.kind === "refused") setNotice(outcome.message);
    else if (outcome.kind === "failed") setNotice(formatFailedOutcomeNotice(outcome));
  };

  const openThread = (
    threadId: string,
    open: boolean | ExperimentalAppOpenIntent = false,
    userInitiated = true,
  ) => {
    const intent = resolveOpenIntent(open);

    onNavigate();
    navigate.toThread(
      threadId,
      userInitiated ? chatTapOptions(intent) : { split: intent === "beside", open: intent },
    );
  };

  const member = (item: Item, run: InboxRun) => {
    const entry = runEntry(item.entry, run);
    const card = entry.card;

    if (card === null || pending.has(run.threadId)) return;
    const intent = primaryIntent(entry, card, true, true);

    const memberItem: Item = {
      key: keyOf("inbox", run.threadId),
      section: "inbox",
      entry,
      shown: null,
      family: null,
      nested: true,
      ready: readyToArchive(entry),
    };

    if (intent.kind === "act") void send(memberItem, intent.request);
    else if (intent.kind !== "command" || intent.command === "open") openThread(run.threadId);
    else if (intent.command === "reply") reply(run.threadId);
    else if (intent.command === "archive" && !busyFamilies.has(run.threadId))
      void send(memberItem, archiveRequest(entry, true, false));
    else openThread(run.threadId);
  };

  const reply = (threadId: string) => {
    setOverlay(null);
    onNavigate();
    navigate.toThread(threadId, chatTapOptions());
    setComposerFor(threadId);
  };

  const endReply = useCallback(() => setComposerFor(null), []);

  const openOverlay = (item: Item, next: Exclude<Overlay, { kind: "bulk" }>) => {
    setCursor({ section: item.section, threadId: item.entry.threadId });
    setOverlay(next);
  };

  const archive = (item: Item, focused: boolean) => {
    const card = item.entry.card;

    if (card === null) return;

    if (card.questionMode === "required" || busyFamilies.has(item.entry.threadId))
      openOverlay(item, { kind: "stop", key: item.key });
    else void send(item, archiveRequest(item.entry, focused, false));
  };

  const command = (name: InboxCommand, item: Item, focused: boolean): boolean => {
    const entry = item.entry;
    const card = entry.card;

    if (itemThreadId(item) !== entry.threadId) {
      if (name === "open") select(item, true, false);
      else if (name === "reply") reply(itemThreadId(item));
      else return false;

      return true;
    }

    if (flights.has(entry.threadId) && !CHAINED_COMMANDS.has(name)) return true;

    if (card?.kind === "runs" && (name === "archive" || name === "shelf")) return false;

    switch (name) {
      case "open":
        select(item, true, false);

        return true;
      case "reply":
        reply(replyTarget(entry, threads));

        return true;
      case "archive":
        archive(item, focused);

        return card !== null;
      case "wait":
        if (card === null || !card.actions.includes("wait")) return false;
        openOverlay(item, { kind: "wait", key: item.key, step: "menu" });

        return true;
      case "shelf":
        void send(item, {
          action: "shelf",
          threadId: entry.threadId,
          shelved: !entry.shelved,
        });

        return true;
      case "happened": {
        const waitId = happenedWaitId(entry);

        if (waitId === null) return false;
        void send(item, {
          action: "happened",
          threadId: entry.threadId,
          waitId,
          note: null,
        });

        return true;
      }

      case "cancel-wait": {
        const waitId = cancelWaitId(entry);

        if (waitId === null) return false;
        void send(item, {
          action: "cancel-wait",
          threadId: entry.threadId,
          waitId,
        });

        return true;
      }

      case "retry": {
        const primary = card?.primary;

        if (primary?.kind !== "problem-chooser") return false;
        void retry(item, primary.targetThreadId);

        return true;
      }
    }
  };

  const toggleWaitPeek = useCallback((item: Item) => {
    setCursor({ section: item.section, threadId: itemThreadId(item) });
    setOverlay(null);
    setPeekedWaitKey((current) => (current === item.key ? null : item.key));
  }, []);

  const primary = (item: Item, focused: boolean): boolean => {
    const shown = item.shown;
    const card = item.entry.card;
    const threadId = item.entry.threadId;

    if (shown === null || card === null) {
      select(item, true, false);

      return true;
    }

    if (pending.has(threadId) || recentlyChanged(changes, threadId, Date.now())) return true;

    const intent = primaryIntent(item.entry, card, focused, touch);

    switch (intent.kind) {
      case "act":
        void send(item, intent.request);

        return true;
      case "command":
        return command(intent.command, item, focused);
      case "choose":
        openOverlay(item, {
          kind: "choose",
          key: item.key,
          items: intent.items,
        });

        return true;
    }
  };

  const pickWait = (item: Item, card: InboxCard, choice: WaitChoice) => {
    if (choice.step === "date") void send(item, waitRequest(item.entry, card, true, choice.until));
    else
      openOverlay(item, {
        kind: "wait",
        key: item.key,
        step: choice.step === "pick" ? "date" : "event",
      });
  };

  const choose = (digit: number): boolean => {
    if (current === null) return false;
    const card = current.entry.card;

    if (
      activeOverlay !== null &&
      activeOverlay.kind !== "bulk" &&
      activeOverlay.key === current.key &&
      card !== null
    ) {
      if (activeOverlay.kind === "choose") {
        const choice = activeOverlay.items.find((entry) => entry.digit === digit);

        if (choice !== undefined) {
          setOverlay(null);
          command(choice.command, current, true);
        }
      } else if (activeOverlay.kind === "stop") {
        if (digit === 1) void send(current, archiveRequest(current.entry, true, true));
      } else if (activeOverlay.step === "menu") {
        const choice = waitChoices(card, now).find((entry) => entry.digit === digit);

        if (choice !== undefined) pickWait(current, card, choice);
      }

      return true;
    }

    return false;
  };

  const undoMove = (shown: ToastState): boolean => {
    if (shown.kind !== "undoable") return false;
    const move = shown.move;
    const finish = shown.restore === null ? null : inbox.preview(shown.restore);

    dispatchToast({ type: "CLEAR_IF", id: shown.id });

    void (async () => {
      const outcome = await undoAfter(move, (moveId) => {
        finish?.();

        return inbox.undo(moveId);
      });

      finish?.();

      if (outcome === null || outcome.kind === "done") return;

      setNotice(outcome.kind === "refused" ? outcome.message : "Couldn't undo. Try again.");
    })();

    return true;
  };

  useLayoutEffect(() => {
    undoMoveRef.current = undoMove;
  });

  const archiveBulk = async (entries: readonly InboxEntry[]) => {
    orderFreeze.flushForUserAction();
    setOverlay(null);
    setNotice(null);

    if (entries.length === 0) return;

    const id = Symbol();

    const placed: Exclude<ToastState, { kind: "none" }> = {
      kind: "confirmed",
      id,
      text: `Archived ${plural(entries.length, "chat")}`,
    };

    dispatchToast({ type: "SHOW", toast: placed });

    const outcomes = await Promise.all(
      entries.map((entry) => inbox.act(archiveRequest(entry, true, false))),
    );

    const done = outcomes.filter((outcome) => outcome.kind === "done");
    const archived = done.length;

    if (archived === 0) {
      dispatchToast({ type: "CLEAR_IF", id });

      const firstRefused = outcomes.find(
        (outcome): outcome is Extract<InboxOutcome, { kind: "refused" }> =>
          outcome.kind === "refused",
      );

      const firstFailed = outcomes.find(
        (outcome): outcome is Extract<InboxOutcome, { kind: "failed" }> =>
          outcome.kind === "failed",
      );

      setNotice(firstRefused ? firstRefused.message : formatFailedOutcomeNotice(firstFailed));

      return;
    }

    const single = archived === 1 ? (done[0] ?? null) : null;

    const nextText =
      archived === entries.length
        ? `Archived ${plural(archived, "chat")}`
        : `Archived ${archived} of ${entries.length}`;

    dispatchToast({
      type: "UPDATE_TOAST",
      id,
      toast:
        single === null
          ? { kind: "confirmed", id, text: nextText }
          : {
              kind: "undoable",
              id,
              move: Promise.resolve(single),
              restore: null,
              text: nextText,
            },
    });
  };

  const openBulk = () => {
    const entries = bulkArchive(
      cards.map((shown) => shown.entry),
      busyFamilies,
    );

    if (entries.length === 0 || !sectionOrder.includes("ready")) return;

    setOverlay({ kind: "bulk", entries });
  };

  const reveal = () => {
    if (layout === null) return;
    orderFreeze.flushForUserAction();
    const shown = revealAbove(layout);

    const first = rootItems.find(
      (item) =>
        item.entry.threadId === shown.first ||
        item.family?.family.some((thread) => thread.id === shown.first),
    );

    setMemory(shown.layout);

    if (isSectionFolded("need")) toggleSection("need", false);

    if (first !== undefined) select(first, !touch, false);
  };

  const move = (step: number) => {
    if (items.length === 0) return;

    const index =
      current === null
        ? items.findIndex((item) => itemThreadId(item) === activeThreadId)
        : items.indexOf(current);

    const next = items[Math.max(0, Math.min(items.length - 1, index + step))];

    if (next !== undefined) {
      if (isInlinePeekWaitItem(next)) {
        select(next, false, false);
        setPeekedWaitKey(next.key);
      } else {
        select(next, true, false);
      }
    }
  };

  const escape = (): boolean => {
    if (activeOverlay !== null) {
      setOverlay(null);

      return true;
    }

    if (activePeekKey !== null) {
      setPeekedWaitKey(null);

      return true;
    }

    const runningShown =
      sectionOrder.includes("run") &&
      (showEmpty || rootItems.some((item) => item.section === "running"));

    if (!runningExpanded || !runningShown) return false;
    setRunningExpanded(false);

    return true;
  };

  const run = (result: KeyResult): boolean => {
    if (result.kind === "digit") return choose(result.digit);

    switch (result.command) {
      case "next":
        move(1);

        return true;
      case "previous":
        move(-1);

        return true;
      case "escape":
        return escape();
      case "undo":
        return undoMove(toast);
      case "bulk":
        openBulk();

        return true;
      case "primary":
        if (activeOverlay?.kind === "bulk") {
          void archiveBulk(activeOverlay.entries);

          return true;
        }

        return current === null ? false : primary(current, true);
      default:
        return current === null ? false : command(result.command, current, true);
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    const target = event.target;

    if (!(target instanceof HTMLElement)) return;

    if (target.closest(EDITABLE) !== null) {
      if (event.key === "Escape" && activeOverlay !== null) {
        event.preventDefault();
        setOverlay(null);
      }

      return;
    }

    const result = keyCommand(event);

    if (result === null) return;

    if (
      result.kind === "command" &&
      result.command === "primary" &&
      target.closest("button, [data-waiting] > a[href]")
    )
      return;

    if (run(result)) event.preventDefault();
  };

  const pickTag = useCallback(
    (threadId: string, tagId: string | null) => {
      setNotice(null);
      onTag(threadId, tagId).catch(() => setNotice("Could not change the tag."));
    },
    [onTag],
  );

  const stepOf = useCallback(
    (entry: InboxEntry) => runningStep(entry, glance.cards.get(entry.threadId) ?? null),
    [glance.cards],
  );

  const justFinished = useJustFinished(live);

  const decideItem = (item: Item, choice: "approve" | "deny") => {
    const proposal = proposalOf(item.entry);

    if (!proposal || pending.has(item.entry.threadId)) return;

    if (recentlyChanged(changes, item.entry.threadId, Date.now())) {
      setNotice(CHANGED_TEXT);

      return;
    }

    void send(item, proposal[choice]);
  };

  const pickChoice = (choice: ChoiceItem, item: Item) => {
    setOverlay(null);
    command(choice.command, item, true);
  };

  const submitDateItem = (item: Item, card: InboxCard, value: string) => {
    const until = pickedDate(value);

    if (until === null || until <= Date.now()) setNotice("Pick a future date.");
    else void send(item, waitRequest(item.entry, card, true, until));
  };

  const submitEventItem = (item: Item, card: InboxCard, value: string) => {
    const event = value.trim().slice(0, EVENT_MAX);

    if (event !== "") void send(item, reportRequest(item.entry, card, true, event));
  };

  const prefetchThreadItem = (threadId: string) => {
    void navigate.experimental_prefetchThreadOpen?.(threadId);
  };

  const stopItem = (item: Item) => void send(item, archiveRequest(item.entry, true, true));

  const contextActionsRef = useRef({
    select,
    primary,
    decideItem,
    command,
    pickChoice,
    pickWait,
    submitDateItem,
    submitEventItem,
    member,
    openThread,
    prefetchThreadItem,
    retry,
    stopItem,
  });

  useLayoutEffect(() => {
    contextActionsRef.current = {
      select,
      primary,
      decideItem,
      command,
      pickChoice,
      pickWait,
      submitDateItem,
      submitEventItem,
      member,
      openThread,
      prefetchThreadItem,
      retry,
      stopItem,
    };
  });

  const contextActions = useMemo(
    () => ({
      open: (item: Item, open: boolean | ExperimentalAppOpenIntent) =>
        contextActionsRef.current.select(item, true, open),
      primary: (item: Item, focused: boolean) =>
        void contextActionsRef.current.primary(item, focused),
      decide: (item: Item, choice: "approve" | "deny") =>
        contextActionsRef.current.decideItem(item, choice),
      command: (name: InboxCommand, item: Item, focused: boolean) =>
        void contextActionsRef.current.command(name, item, focused),
      pick: (choice: ChoiceItem, item: Item) => contextActionsRef.current.pickChoice(choice, item),
      pickWait: (item: Item, card: InboxCard, choice: WaitChoice) =>
        contextActionsRef.current.pickWait(item, card, choice),
      submitDate: (item: Item, card: InboxCard, value: string) =>
        contextActionsRef.current.submitDateItem(item, card, value),
      submitEvent: (item: Item, card: InboxCard, value: string) =>
        contextActionsRef.current.submitEventItem(item, card, value),
      member: (item: Item, run: InboxRun) => contextActionsRef.current.member(item, run),
      openThread: (threadId: string, split?: boolean | ExperimentalAppOpenIntent) =>
        contextActionsRef.current.openThread(threadId, split),
      prefetchThread: (threadId: string) => contextActionsRef.current.prefetchThreadItem(threadId),
      retry: (item: Item, targetThreadId: string) =>
        void contextActionsRef.current.retry(item, targetThreadId),
      stop: (item: Item) => contextActionsRef.current.stopItem(item),
    }),
    [],
  );

  const context = useMemo<FeedContext>(
    () => ({
      justFinished,
      stepOf,
      usage,
      tree,
      memberItems,
      expanded,
      toggleSubchats,
      now,
      touch,
      cursorKey,
      activeThreadId: effectiveActiveThreadId,
      openThreadIds,
      pending,
      changes,
      overlay: activeOverlay,
      threads,
      byId,
      projectNames,
      tags,
      tagOf,
      pickTag,
      shelfDrag,
      shelfRoots,
      peekedWaitKey: activePeekKey,
      toggleWaitPeek,
      setRowPinned,
      ...contextActions,
    }),
    [
      justFinished,
      stepOf,
      usage,
      tree,
      memberItems,
      expanded,
      toggleSubchats,
      now,
      touch,
      cursorKey,
      effectiveActiveThreadId,
      openThreadIds,
      pending,
      changes,
      activeOverlay,
      threads,
      byId,
      projectNames,
      tags,
      tagOf,
      pickTag,
      shelfDrag,
      shelfRoots,
      activePeekKey,
      toggleWaitPeek,
      setRowPinned,
      contextActions,
    ],
  );

  const above = layout?.above.size ?? 0;

  const pinnedOverlayKey =
    activeOverlay !== null && activeOverlay.kind !== "bulk" ? activeOverlay.key : null;

  const isRowPinned = useCallback(
    (item: Item): boolean => {
      if (item.key === cursorKey) return true;

      if (item.key === pinnedOverlayKey) return true;

      if (item.key === activePeekKey) return true;

      if (pinnedInteractiveKeys.has(item.key)) return true;

      if (effectiveActiveThreadId !== null) {
        const rootId = itemThreadId(item);

        if (rootId === effectiveActiveThreadId) return true;

        const stack = expanded.has(rootId) ? [...(tree.nodes.get(rootId)?.children ?? [])] : [];

        while (stack.length > 0) {
          const currentNode = stack.pop();

          if (currentNode === undefined) break;

          if (currentNode.thread.id === effectiveActiveThreadId) return true;

          if (expanded.has(currentNode.thread.id)) {
            for (const child of currentNode.children) stack.push(child);
          }
        }
      }

      return false;
    },
    [
      cursorKey,
      pinnedOverlayKey,
      activePeekKey,
      pinnedInteractiveKeys,
      effectiveActiveThreadId,
      expanded,
      tree,
    ],
  );

  const estimateRowHeight = useCallback(
    (item: Item): number => {
      const peekExtra =
        isInlinePeekWaitItem(item) && activePeekKey === item.key ? PEEK_WAIT_EXTRA_HEIGHT : 0;

      if (feedItemSection(item) === "ready") return DEFAULT_ROW_HEIGHT;

      if (item.shown !== null) return CARD_ROW_ESTIMATE + peekExtra;

      if (needsYou(item) || isFailedFeedItem(item)) return DETAIL_ROW_ESTIMATE + peekExtra;

      return DEFAULT_ROW_HEIGHT + peekExtra;
    },
    [activePeekKey],
  );

  const mixedWaits = useMemo(
    () => new Set(rowsBySection.waiting.map((item) => waitingLane(item.entry.waiting))).size > 1,
    [rowsBySection.waiting],
  );

  const toRowEntries = useCallback(
    (rows: readonly Item[]): VirtualSectionEntry[] =>
      rows.map((item) => ({
        kind: "row",
        key: item.key,
        item,
        estimatedHeight: estimateRowHeight(item),
        pinned: isRowPinned(item),
      })),
    [estimateRowHeight, isRowPinned],
  );

  const needEntries = useMemo(() => toRowEntries(needItems), [toRowEntries, needItems]);

  const failedEntries = useMemo(
    () => toRowEntries(rowsBySection.failed),
    [toRowEntries, rowsBySection.failed],
  );

  const runEntries = useMemo(
    () => toRowEntries(rowsBySection.run),
    [toRowEntries, rowsBySection.run],
  );

  const finishedEntries = useMemo(
    () => toRowEntries(rowsBySection.finished),
    [toRowEntries, rowsBySection.finished],
  );

  const readyEntries = useMemo(
    () => toRowEntries(rowsBySection.ready),
    [toRowEntries, rowsBySection.ready],
  );

  const shelfEntries = useMemo(
    () => toRowEntries(rowsBySection.shelf),
    [toRowEntries, rowsBySection.shelf],
  );

  const waitingEntries = useMemo<VirtualSectionEntry[]>(() => {
    const waitingRows = rowsBySection.waiting;
    const entries: VirtualSectionEntry[] = [];

    for (let index = 0; index < waitingRows.length; index++) {
      const item = waitingRows[index];
      const lane = waitingLane(item.entry.waiting);
      const previous = waitingRows[index - 1];

      if (mixedWaits && (!previous || lane !== waitingLane(previous.entry.waiting))) {
        entries.push({
          kind: "wait-lane",
          key: `group:wait-${lane}`,
          lane,
          estimatedHeight: WAIT_LANE_HEIGHT,
          pinned: false,
        });
      }

      entries.push({
        kind: "row",
        key: item.key,
        item,
        estimatedHeight: estimateRowHeight(item),
        pinned: isRowPinned(item),
      });
    }

    return entries;
  }, [rowsBySection.waiting, mixedWaits, estimateRowHeight, isRowPinned]);

  const motionOrder = useMemo(() => {
    const sectionEntries: Record<InboxSectionKey, readonly VirtualSectionEntry[]> = {
      need: needEntries,
      failed: failedEntries,
      run: runEntries,
      finished: finishedEntries,
      ready: readyEntries,
      waiting: waitingEntries,
      shelf: shelfEntries,
    };

    const parts: string[] = [above > 0 ? "pill" : "", showEmpty ? "empty-mode" : ""];

    for (const group of groupLayout) {
      if (group.count === 0 && !showEmpty) continue;
      parts.push(`g:${group.key}:${group.open ? "1" : "0"}:${group.count}`);

      if (!group.open || group.count === 0) continue;

      if (group.key === "need") {
        for (const entry of needEntries) parts.push(entry.key);
      } else if (group.key === "failed") {
        for (const entry of failedEntries) parts.push(entry.key);
      } else if (group.key === "waiting") {
        for (const entry of waitingEntries) parts.push(entry.key);
      } else {
        for (const section of group.sections) {
          parts.push(
            `s:${section.section}:${section.open ? "1" : "0"}:${section.heading ? "1" : "0"}`,
          );

          if (section.open) {
            for (const entry of sectionEntries[section.section]) parts.push(entry.key);
          }
        }
      }
    }

    return parts.join("\n");
  }, [
    above,
    showEmpty,
    groupLayout,
    needEntries,
    failedEntries,
    runEntries,
    finishedEntries,
    readyEntries,
    waitingEntries,
    shelfEntries,
  ]);

  if (load.status === "error" && snapshot === null)
    return (
      <div role="alert" className="ctf-empty" data-inbox-error="">
        <Icon name="AlertCircle" aria-hidden className="ctf-empty-glyph" data-tone="error" />
        <p className="ctf-empty-title">The Inbox didn’t load</p>
        <span>Refresh Omnyo to try again.</span>
      </div>
    );

  if (load.status === "loading" || snapshot === null)
    return (
      <div role="status" aria-label="Loading the Inbox" className="ctf-skeleton">
        {[0, 1].map((group) => (
          <div key={group} className="ctf-skeleton-group" aria-hidden>
            <span className="ctf-skeleton-heading" />
            {[0, 1, 2].map((row) => (
              <span key={row} className="ctf-skeleton-row">
                <span className="ctf-skeleton-icon" />
                <span className="ctf-skeleton-line" data-width={(group + row) % 3} />
              </span>
            ))}
          </div>
        ))}
      </div>
    );

  const bulkReady = bulkArchive(
    cards.map((card) => card.entry),
    busyFamilies,
  );

  const arrive = (key: InboxGroupKey | InboxSectionKey) => (arriving === key ? "" : undefined);

  const toolbar = (
    <>
      {notice === null ? null : (
        <p role="alert" className="ctf-notice">
          <Icon name="AlertCircle" aria-hidden className="ctf-notice-icon" />
          {notice}
        </p>
      )}
      {load.status === "ready" && load.failed ? (
        <p role="alert" className="ctf-notice">
          <Icon name="AlertCircle" aria-hidden className="ctf-notice-icon" />
          Couldn’t refresh the Inbox. It shows the last update.
        </p>
      ) : null}
    </>
  );

  const renderSection = (
    key: InboxSectionKey,
    entries: readonly VirtualSectionEntry[],
    renderEntry: (entry: VirtualSectionEntry) => ReactNode,
  ): ReactNode => (
    <VirtualizedSectionRows
      sectionKey={key}
      entries={entries}
      scrollRef={list}
      containerRef={sectionContainersRef.current[key]}
      registryRef={sectionScrollRegistryRef}
      renderEntry={renderEntry}
    />
  );

  const renderMemberEntry = (entry: VirtualSectionEntry): ReactNode => {
    if (entry.kind === "wait-lane") {
      return (
        <p key={entry.key} className="ctf-group" data-chat-motion-key={entry.key}>
          {WAITING_LANE_LABEL[entry.lane]}
        </p>
      );
    }

    return <MemoFeedMember key={entry.key} item={entry.item} context={context} />;
  };

  const renderWaitingEntry = (entry: VirtualSectionEntry): ReactNode => {
    if (entry.kind === "wait-lane") {
      return (
        <p key={entry.key} className="ctf-group" data-chat-motion-key={entry.key}>
          {WAITING_LANE_LABEL[entry.lane]}
        </p>
      );
    }

    return <MemoFeedMember key={entry.key} item={entry.item} context={context} />;
  };

  const renderShelfEntry = (entry: VirtualSectionEntry): ReactNode => {
    if (entry.kind !== "row") return null;

    return (
      <MemoFeedRow
        key={entry.key}
        item={entry.item}
        dot={STATE_DOT[entry.item.entry.state]}
        dotLabel={VIEW_LABEL[entry.item.entry.view]}
        context={context}
      />
    );
  };

  const needsList = (): ReactNode => (
    <div
      ref={sectionContainersRef.current.need}
      className="ctf-section"
      data-open
      data-arrive={arrive("need")}
    >
      {renderSection("need", needEntries, renderMemberEntry)}
    </div>
  );

  const failedList = (): ReactNode => (
    <div
      ref={sectionContainersRef.current.failed}
      className="ctf-section"
      data-open
      data-arrive={arrive("failed")}
    >
      {renderSection("failed", failedEntries, renderMemberEntry)}
    </div>
  );

  const readyActions =
    activeOverlay?.kind === "bulk" ? (
      <span
        className="ctf-heading-action ctf-heading-confirm"
        role="group"
        aria-label={`Archive ${plural(activeOverlay.entries.length, "finished chat")}?`}
      >
        <button type="button" className="ctf-row-act" onClick={() => setOverlay(null)}>
          Cancel
        </button>
        <button
          type="button"
          className="ctf-row-act"
          data-confirm=""
          aria-keyshortcuts="Enter"
          onClick={() => void archiveBulk(activeOverlay.entries)}
        >
          Archive {activeOverlay.entries.length}?
        </button>
      </span>
    ) : counts.ready <= 1 || bulkReady.length === 0 ? null : (
      <button
        type="button"
        className="ctf-row-act ctf-heading-action"
        aria-keyshortcuts="Shift+E"
        title={`Archive ${plural(bulkReady.length, "finished chat")} (Shift E)`}
        onClick={openBulk}
      >
        Archive ({bulkReady.length})
      </button>
    );

  const memberBody: Readonly<Record<Exclude<InboxSectionKey, "need" | "failed">, () => ReactNode>> =
    {
      run: () => renderSection("run", runEntries, renderMemberEntry),
      finished: () => renderSection("finished", finishedEntries, renderMemberEntry),
      ready: () => renderSection("ready", readyEntries, renderMemberEntry),
      waiting: () => renderSection("waiting", waitingEntries, renderWaitingEntry),
      shelf: () => renderSection("shelf", shelfEntries, renderShelfEntry),
    };

  const memberSection = ({ section: key, open, heading }: InboxMemberLayout): ReactNode => {
    if (key === "need" || key === "failed") return null;

    return (
      <section
        key={key}
        ref={sectionContainersRef.current[key]}
        className="ctf-section"
        data-feed-section={FEED_SECTION[key]}
        data-open={open}
        data-arrive={arrive(key) ?? arrive(inboxGroupOf(key))}
        aria-label={`${INBOX_SECTION_LABEL[key]}, ${counts[key]}`}
      >
        {heading && (
          <FeedHeading
            label={INBOX_SECTION_LABEL[key]}
            motionKey={`section:${FEED_SECTION[key]}`}
            count={counts[key]}
            open={open}
            actions={key === "ready" ? readyActions : null}
            onToggle={heading === "toggle" ? () => toggleSection(key, open) : undefined}
          />
        )}
        {open ? memberBody[key]() : null}
      </section>
    );
  };

  const groupBlocks = groupLayout.flatMap(({ key, count, open, sections: filled }) => {
    if (count === 0 && !showEmpty) return [];

    const isWaitGroup = key === "waiting";

    return [
      <section
        key={key}
        {...groupDrag.section(key)}
        className="ctf-cluster"
        data-feed-group={key}
        data-feed-section={
          key === "need"
            ? FEED_SECTION.need
            : key === "failed"
              ? FEED_SECTION.failed
              : isWaitGroup
                ? FEED_SECTION.waiting
                : undefined
        }
        data-open={open}
        aria-label={`${INBOX_GROUP_LABEL[key]}, ${count}`}
      >
        <FeedHeading
          groupKey={key}
          label={INBOX_GROUP_LABEL[key]}
          motionKey={`group:${key}`}
          lead={isWaitGroup && count > 0 ? <WaitingIndicator checking={whisper.checking} /> : null}
          whisper={isWaitGroup && count > 0 ? whisper.text : null}
          count={count}
          open={open}
          drag={groupDrag.heading(key, INBOX_GROUP_LABEL[key])}
          actions={
            key === "failed" && count > 0 ? (
              <RetryAllButton
                className="ctf-row-act ctf-heading-action"
                count={retryTargets.length}
                onRetry={retryAll}
              />
            ) : null
          }
          onToggle={() => toggleSection(key, open)}
        />
        {!open ? null : count === 0 ? (
          <p className="ctf-section-empty">{EMPTY_GROUP[key]}</p>
        ) : key === "need" ? (
          needsList()
        ) : key === "failed" ? (
          failedList()
        ) : isWaitGroup ? (
          <div ref={sectionContainersRef.current.waiting} className="ctf-wait-tray">
            {memberBody.waiting()}
          </div>
        ) : (
          filled.map(memberSection)
        )}
      </section>,
    ];
  });

  const hasActiveGroups = groupLayout.some(
    ({ key, count }) => ACTIVE_INBOX_GROUPS.has(key) && count > 0,
  );

  const showInboxZero = !showEmpty && !hasActiveGroups;

  return (
    <div ref={rootRef} className="ctf-root" onKeyDown={onKeyDown}>
      {composerFor === null ? null : (
        <FocusComposer key={composerFor} threadId={composerFor} onDone={endReply} />
      )}
      <ListMotion
        scopeKey="inbox"
        activeId={effectiveActiveThreadId}
        motionOrder={motionOrder}
        orderFrozen={orderFreeze.frozen}
        className="ctf"
        data-feed=""
        data-inbox=""
      >
        <>
          {toolbar}
          {above === 0 ? null : (
            <button type="button" className="ctf-pill" onClick={reveal}>
              {plural(above, "new question")}
              <Icon name="ArrowUp" aria-hidden className="size-3" />
            </button>
          )}
          {showInboxZero ? (
            <div className="ctf-empty" data-inbox-empty="">
              <Icon name="CircleCheck" aria-hidden className="ctf-empty-glyph" />
              <p className="ctf-empty-title">Nothing needs you</p>
              <span>
                {counts.waiting > 0
                  ? counts.waiting === 1
                    ? "1 chat is on autopilot — Omnyo will surface it when ready."
                    : `${counts.waiting} chats are on autopilot — Omnyo will surface them when ready.`
                  : sections.hidden.size === 0
                    ? "New questions, finished work and waits show up here."
                    : `${plural(sections.hidden.size, "section")} ${sections.hidden.size === 1 ? "is" : "are"} hidden.`}
              </span>
              {touch || groupBlocks.length > 0 ? null : (
                <span className="ctf-empty-hint">Right-click to choose which sections show.</span>
              )}
            </div>
          ) : null}
          {groupBlocks}
        </>
      </ListMotion>
    </div>
  );
}
