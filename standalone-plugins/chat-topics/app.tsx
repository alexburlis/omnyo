import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { usePortalScopeProps } from "@omnyo/shared-ui/lib/portal-scope";
import { hasOverlayPeer, observeOverlayPeer } from "./components/hint.tsx";
import { useVirtualizer } from "@tanstack/react-virtual";
import { z } from "zod";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useSidebarThreadSplit,
  experimental_useAppNavigate,
  experimental_useProjectSidebarItems,
  experimental_useWindowOpenItems,
  useSdk,
  useSidebarThreadDraft,
  useSidebarThreadShortcut,
} from "@omnyo/plugin-sdk/app";
import type { PluginSidebarThread, PluginThreadListProps } from "@omnyo/plugin-sdk/app";
import { DecisionInbox } from "./components/decision-inbox.tsx";
import { InboxSidebar } from "./components/inbox-sidebar.tsx";
import { ProjectItems } from "./components/project-items.tsx";
import {
  coworkerClaims,
  projectSidebarClaims,
  unclaimedProjectThreads,
  withoutCoworkerItems,
} from "./lib/project-sidebar.ts";
import { ChatSelection, useChatSelected } from "./components/chat-selection.tsx";
import { ChatActionsMenu, ChatRowMenu } from "./components/chat-actions.tsx";
import { ChatGroupRow } from "./components/chat-group-row.tsx";
import { useInlineTitleEdit } from "./components/title-edit.tsx";
import { useShelfDrag, type ShelfRowDrag } from "./components/shelf-drag.ts";
import { ContinuationMark } from "./components/continuation-mark.tsx";
import { NeedsYouAction, RetryAllButton } from "./components/needs-you.tsx";
import {
  InboxFeed,
  WaitPeekPanel,
  WaitDetailsButton,
  WaitingIndicator,
  openFromClick,
} from "./components/feed.tsx";
import {
  cancelWaitId,
  happenedWaitId,
  waitingRowCopy,
  waitingWhisper,
  type InboxActRequest,
  type InboxEntry,
} from "./lib/inbox.ts";
import { useInbox } from "./lib/use-inbox.ts";
import { sidebarSubtitle } from "./lib/subtitle.ts";
import { ListMotion } from "./components/list-motion.tsx";
import { placeHint, type HintPlacement } from "./lib/hint-placement.ts";
import {
  ViewerHostIdContext,
  RemoteMachineIcon,
  RowRail,
  RowTrailing,
  RunContext,
  SubChatToggle,
} from "./components/row-rail.tsx";
import { OnYouChip } from "./components/on-you-chip.tsx";
import {
  DOT_LABEL,
  StateDot,
  AgentBadge,
  ChatRowMarker,
  chatRowLabel,
  nodeDot,
  rootDot,
  type DotKind,
} from "./components/state-dot.tsx";
import { InboxSectionSettings } from "./components/inbox-settings.tsx";
import {
  defaultInboxSectionFolded,
  inboxSectionFoldKey,
  inboxSectionFolded,
  type InboxFoldKey,
} from "./lib/inbox-order.ts";
import { InboxViewMenu } from "./components/inbox-view-menu.tsx";
import { TagSettings } from "./components/tag-settings.tsx";
import { TaskManagerCard, TaskManagerToggle } from "./components/task-manager.tsx";
import { ThreadUsage } from "./components/thread-usage.tsx";
import { useTaskUsage, type TaskUsage } from "./lib/use-task-usage.ts";
import { mountTaskManagerList, useTaskManager, useTaskManagerFooter } from "./lib/task-manager.ts";
import { tagMenuItems } from "./components/tags.tsx";
import { useListDiagnostics } from "./lib/list-diagnostics.ts";
import { rowLine, rowSummary } from "./lib/feed.ts";
import { chatTapOptions } from "./lib/chat-tap.ts";
import { useThreadPrefetchHandlers } from "./lib/thread-prefetch.ts";
import { chatCount } from "./lib/naming.ts";
import {
  groupFoldKey,
  placeProject,
  type ChatGroup,
  type PlacedSection,
} from "./lib/chat-groups.ts";
import {
  buildTree,
  PROJECT_SECTIONS,
  countReachable,
  groupProjects,
  groupThreadOf,
  chatMarker,
  isProjectRoot,
  projectGroup,
  rootAttention,
  rootsInProject,
  showsUnread,
  threadActivityAt,
  hasOwnActivity,
  type ChatNode,
  type ChatState,
  type ProjectGroup,
  type ProjectSectionKey,
  type RootEntry,
} from "./lib/grouping.ts";
import { useShelfSidebarThreads, type ShelfPages } from "./lib/plugin-sdk-shelf.ts";
import { useScrollFade } from "./lib/scroll-fade.ts";
import { useOrderFreeze, usePinnedSectionedOrder } from "./lib/use-order-freeze.ts";
import { withHeldShelf, type ShelfSlot } from "./lib/shelf-order.ts";
import { useShelfReorder } from "./lib/use-shelf-reorder.ts";
import { readStored, writeStored } from "./lib/storage.ts";
import { familyChildCount } from "./lib/subagents.ts";
import { findTag, type Tag } from "./lib/tags.ts";
import { useSubchatExpansion } from "./lib/subchat-expansion.ts";
import { useTags } from "./lib/use-tags.ts";
import { useInboxPreferencesSync } from "./lib/use-inbox-sync.ts";
import { OverlayScrollbar } from "./components/overlay-scrollbar.tsx";
import "@omnyo/shared-ui/spinner.css";
import "./app.css";
import "./decision-inbox.css";
import "./task-manager.css";

const VIEW_KEY = "chat-topics:view";

const FOLDS_KEY = "chat-topics:folds";

const scopeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("inbox") }),
  z.object({ kind: z.literal("project"), projectId: z.string().min(1) }),
]);

const scopePropsSchema = z.object({ experimental_scope: scopeSchema.optional() });

const UNKNOWN_PROJECT = "Project unavailable";

type ViewMode = "projects" | "inbox";

type Folds = Readonly<Record<string, boolean>>;

interface Roll {
  failed: number;
  blk: number;
  need: number;
  run: number;
  fresh: number;
}

interface ProjectItem {
  kind: "project";
  key: string;
  projectId: string;
  name: string;
  count: number;
  roll: Roll;
  collapsed: boolean;
}

interface SectionItem {
  kind: "section";
  key: string;
  section: ProjectSectionKey;
  label: string;
  count: number;
  more: boolean;
  folded: boolean;
  collapsed: boolean;
  failedThreadIds: readonly string[];
  whisper: string | null;
  checking: boolean;
}

interface ChatItem {
  kind: "chat";
  key: string;
  node: ChatNode;
  thread: PluginSidebarThread;
  depth: number;
  section: ProjectSectionKey;
  shelfList: string | null;
  folder: string | null;
}

interface GroupItem {
  kind: "group";
  key: string;
  groupId: string;
  name: string;
  count: number;
  collapsed: boolean;
  dot: DotKind;
}

interface MoreItem {
  kind: "more";
  key: string;
  pages: ShelfPages;
}

interface ProjectItemsItem {
  kind: "project-items";
  key: string;
  projectId: string;
  pinned: boolean;
}

type Item = ProjectItem | SectionItem | ChatItem | GroupItem | MoreItem | ProjectItemsItem;

const NO_GROUPS: readonly ChatGroup[] = [];

function emptyRoll(): Roll {
  return { failed: 0, blk: 0, need: 0, run: 0, fresh: 0 };
}

function addToRoll(roll: Roll, state: ChatState, unread: boolean) {
  if (state === "failed") roll.failed += 1;
  else if (state === "blk") roll.blk += 1;
  else if (state === "need") roll.need += 1;
  else if (state === "run" || state === "que") roll.run += 1;

  if (unread) roll.fresh += 1;
}

function rollEntries(entries: readonly RootEntry[]): Roll {
  const roll = emptyRoll();

  for (const entry of entries) {
    const { state, unread } = rootAttention(entry.node);
    addToRoll(roll, state, unread);
  }

  return roll;
}

function RollBadges({ roll, onInspect }: { roll: Roll; onInspect: (state: keyof Roll) => void }) {
  return (
    <span className="ct-roll">
      {roll.failed > 0 ? (
        <button
          type="button"
          onClick={() => onInspect("failed")}
          className="ct-roll-item"
          data-state="failed"
          title={`Show ${roll.failed} failed chats`}
          aria-label={`Show ${roll.failed} failed chats`}
        >
          <Icon name="AlertCircle" aria-hidden className="size-3" />
          {roll.failed}
        </button>
      ) : null}
      {roll.blk > 0 ? (
        <button
          type="button"
          onClick={() => onInspect("blk")}
          className="ct-roll-item"
          data-state="blk"
          title={`Show ${roll.blk} blocked chats`}
          aria-label={`Show ${roll.blk} blocked chats`}
        >
          <Icon name="AlertCircle" aria-hidden className="size-3" />
          {roll.blk}
        </button>
      ) : null}
      {roll.need > 0 ? (
        <button
          type="button"
          onClick={() => onInspect("need")}
          className="ct-roll-item"
          data-state="need"
          title={`Show ${roll.need} chats that need you`}
          aria-label={`Show ${roll.need} chats that need you`}
        >
          <Icon name="MessageQuestion" aria-hidden className="size-3" />
          {roll.need}
        </button>
      ) : null}
      {roll.run > 0 ? (
        <button
          type="button"
          onClick={() => onInspect("run")}
          className="ct-roll-item"
          data-state="run"
          title={`Show ${roll.run} running or queued chats`}
          aria-label={`Show ${roll.run} running or queued chats`}
        >
          <Icon name="Spinner" aria-hidden className="size-3" />
          {roll.run}
        </button>
      ) : null}
      {roll.fresh > 0 ? (
        <button
          type="button"
          onClick={() => onInspect("fresh")}
          className="ct-roll-item"
          data-state="unread"
          title={`Show ${roll.fresh} chats with new results`}
          aria-label={`Show ${roll.fresh} chats with new results`}
        >
          <Icon name="Circle" aria-hidden className="size-2.5" />
          {roll.fresh}
        </button>
      ) : null}
    </span>
  );
}

function rowWaitsOnYou(item: ChatItem, scoped: boolean): boolean {
  return scoped && item.section === "need" && item.depth === 0 && item.folder === null;
}

function rowIsFailed(item: ChatItem, scoped: boolean): boolean {
  return scoped && item.section === "failed" && item.depth === 0 && item.folder === null;
}

function secondLine(item: ChatItem, scoped: boolean): string | null {
  if (item.section === "shelf") return null;

  return (
    rowSummary(item.node, item.thread.experimental_subtitle) ??
    (rowWaitsOnYou(item, scoped) || rowIsFailed(item, scoped)
      ? sidebarSubtitle(rowLine(item.node).reason, item.thread.displayTitle)
      : null)
  );
}

interface ChatRowProps {
  usage: TaskUsage;
  item: ChatItem;
  tag: Tag | null;
  tags: readonly Tag[];
  onTag: (threadId: string, tagId: string | null) => Promise<void>;
  active: boolean;
  openInPane?: boolean;
  compact: boolean;
  scoped: boolean;
  expanded: boolean;
  onRetry?: (threadId: string) => void;
  onToggle: (id: string) => void;
  onNavigate: () => void;
  onHint: (row: HTMLElement, title: string, summary: string | null) => void;
  onHintEnd: () => void;
  shelfDrag: ShelfRowDrag;
  onShelfPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  waitEntry?: InboxEntry | null;
  waitPeekOpen?: boolean;
  waitNow?: number;
  waitActionPending?: boolean;
  onToggleWaitPeek?: (threadId: string) => void;
  onWaitAction?: (request: InboxActRequest) => void;
}

const ChatRow = memo(function ChatRow({
  usage,
  item,
  tag,
  tags,
  onTag,
  active,
  openInPane = false,
  compact,
  scoped,
  expanded,
  onRetry,
  onToggle,
  onNavigate,
  onHint,
  onHintEnd,
  shelfDrag,
  onShelfPointerDown,
  waitEntry = null,
  waitPeekOpen = false,
  waitNow = 0,
  waitActionPending = false,
  onToggleWaitPeek,
  onWaitAction,
}: ChatRowProps) {
  const { thread, node, depth, section, shelfList, folder } = item;
  const indent = folder === null ? depth : depth + 1;
  const navigate = experimental_useAppNavigate();
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const shortcut = useSidebarThreadShortcut(thread.id);
  const { splitProps } = experimental_useSidebarThreadSplit(thread.id);
  const [failure, setFailure] = useState<string | null>(null);
  const titleEdit = useInlineTitleEdit(thread);
  const isRenaming = titleEdit.isEditing;
  const title = thread.displayTitle;
  const selected = useChatSelected(thread.id);

  const prefetchThread = useCallback(
    (id: string) => {
      void navigate.experimental_prefetchThreadOpen?.(id);
    },
    [navigate],
  );

  const prefetchHandlers = useThreadPrefetchHandlers({
    threadId: thread.id,
    disabled: isRenaming,
    prefetch: prefetchThread,
  });

  const childCount = familyChildCount(node);
  const shelved = section === "shelf";
  const asking = !shelved && rootAttention(node).asking;
  const showRunContext = !isRenaming && node.state === "run" && !asking;
  const dot = asking ? "need" : nodeDot(node);
  const alsoWorking = !scoped && (asking || node.state !== "run") && hasOwnActivity(node.thread);
  const unread = !alsoWorking && showsUnread(node);
  const marker = chatMarker(thread, dot === "run" && node.own === "run", unread);
  const detail = rowLine(node);
  const reason = detail.reason ?? "Work summary unavailable";
  const summary = secondLine(item, scoped);

  const label =
    (dot === "run" && node.thread.work === null) || node.state === "idle" || node.state === "done"
      ? `${detail.verb} · ${reason}`
      : reason;

  const waitsOnYou = rowWaitsOnYou(item, scoped);
  const isFailedRow = rowIsFailed(item, scoped);
  const isPeekWait = section === "waiting" && depth === 0;
  const peekOpen = isPeekWait && waitPeekOpen;
  const waitCopy = isPeekWait && waitEntry !== null ? waitingRowCopy(waitEntry, waitNow) : null;
  const displayTitle = waitCopy !== null ? waitCopy.primary : title;
  const displaySummary = waitCopy !== null ? waitCopy.secondary : summary;
  const waitHappenedId = isPeekWait && waitEntry !== null ? happenedWaitId(waitEntry) : null;

  const waitCancelId =
    isPeekWait && waitEntry !== null && waitHappenedId === null ? cancelWaitId(waitEntry) : null;

  const rowFailure = titleEdit.error ?? failure;

  const run = (work: () => Promise<void>, text: string) => {
    setFailure(null);

    work().catch(() => setFailure(text));
  };

  const pickTag = (tagId: string | null) =>
    run(() => onTag(thread.id, tagId), "Could not change the tag.");

  const tagItems = tagMenuItems(tags, tag, pickTag);

  const renameInline = () => {
    onHintEnd();
    setFailure(null);
    titleEdit.start();
  };

  return (
    <ChatRowMenu
      thread={thread}
      inline={tagItems}
      onRename={compact || isRenaming ? undefined : renameInline}
    >
      <div
        className={`ct-row omnyo-sidebar-hover-actions-row${active ? " omnyo-sidebar-selected-row" : ""}`}
        data-sidebar-row-presentation="owned"
        data-active={active}
        data-open-in-pane={openInPane ? "" : undefined}
        data-state={shelved ? "shelf" : asking ? "need" : node.state}
        data-wait-quiet={isPeekWait ? "" : undefined}
        data-wait-peek-open={peekOpen ? "" : undefined}
        data-working={dot === "run" || undefined}
        data-asking={asking}
        data-needs-you={waitsOnYou ? "" : undefined}
        data-failed-row={isFailedRow ? "" : undefined}
        data-unread={unread}
        data-depth={indent}
        data-continuation={node.continuation ? "earlier" : undefined}
        data-chat-group={folder ?? undefined}
        data-tag={tag?.id}
        data-shelf-list={shelfList ?? undefined}
        data-shelf-row={shelfList === null ? undefined : thread.id}
        data-shelf-drag={shelfDrag ?? undefined}
        style={indent > 0 ? { paddingInlineStart: indent * 14 } : undefined}
        onPointerDown={shelfList === null ? undefined : onShelfPointerDown}
      >
        <a
          {...splitProps}
          href={isRenaming ? undefined : thread.href}
          className="ct-row-link"
          data-sidebar-thread-id={thread.id}
          data-chat-selection-id={isRenaming ? undefined : thread.id}
          data-chat-selected={selected || undefined}
          data-sidebar-thread-shortcut-target=""
          data-unread={unread}
          data-project-id={thread.projectId}
          data-parent-thread-id={thread.parentThreadId ?? undefined}
          data-chat-depth={depth}
          aria-current={active ? "page" : undefined}
          aria-label={chatRowLabel(
            displayTitle,
            marker,
            selected,
            thread.experimental_agentLaunched,
          )}
          aria-description={waitCopy !== null ? waitCopy.peekDetail : label}
          aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
          onPointerEnter={(event) => {
            prefetchHandlers.onPointerEnter(event);

            if (isRenaming) return;

            if (event.pointerType === "mouse")
              onHint(event.currentTarget, displayTitle, displaySummary);
          }}
          onPointerLeave={() => {
            prefetchHandlers.onPointerLeave();
            onHintEnd();
          }}
          onPointerDown={(event) => {
            prefetchHandlers.onPointerDown(event);

            if (!isRenaming) splitProps.onPointerDown?.(event);
          }}
          onFocus={prefetchHandlers.onFocus}
          onClick={(event) => {
            if (isRenaming) {
              event.preventDefault();

              return;
            }

            openFromClick(event, (_split, openIntent) => {
              onHintEnd();

              onNavigate();
              navigate.toThread(thread.id, chatTapOptions(openIntent));
            });
          }}
        >
          {scoped ? null : (
            <StateDot thread={thread} kind={dot} label={label} agents={childCount} />
          )}
          {alsoWorking ? (
            <StateDot thread={thread} kind="run" label="Working" agents={childCount} />
          ) : null}
          <ChatRowMarker marker={marker} />
          {thread.experimental_agentLaunched && <AgentBadge />}
          <span className="ct-row-text">
            {titleEdit.editor ?? (
              <span className="omnyo-thread-title ct-row-title">{displayTitle}</span>
            )}
            {!isRenaming && displaySummary !== null ? (
              <span className="ct-row-summary text-xs">{displaySummary}</span>
            ) : null}
            {showRunContext ? <RunContext thread={thread} /> : null}
            <ThreadUsage usage={usage} threadId={thread.id} status={thread.status} />
          </span>
          {showRunContext ? <RemoteMachineIcon thread={thread} /> : null}
          {scoped && dot === "run" ? (
            <StateDot thread={thread} kind="run" label={label} agents={childCount} />
          ) : isRenaming || dot === "run" || alsoWorking ? null : (
            <RowTrailing
              mark={!scoped || shelved || waitsOnYou ? null : dot}
              at={threadActivityAt(thread)}
            />
          )}
          <ContinuationMark node={node} />
          {thread.isPinned && section !== "pinned" ? (
            <Icon name="Pin" className="ct-pin size-3" data-ct-trailing="" aria-label="Pinned" />
          ) : null}
          {shortcut !== null ? (
            <kbd className="shrink-0 text-[11px] text-muted-foreground" data-ct-trailing="">
              {shortcut.label}
            </kbd>
          ) : null}
        </a>
        {isPeekWait && onToggleWaitPeek !== undefined ? (
          <WaitDetailsButton
            title={title}
            expanded={peekOpen}
            onToggle={() => onToggleWaitPeek(thread.id)}
          />
        ) : null}
        {rowFailure !== null ? (
          <span
            role="alert"
            className="inline-flex shrink-0 text-destructive-text"
            data-ct-trailing=""
            title={rowFailure}
            aria-label={rowFailure}
          >
            <Icon name="AlertCircle" className="size-3.5" />
          </span>
        ) : null}
        {hasUnsubmittedDraft ? (
          <span
            className="ct-draft"
            data-ct-trailing=""
            data-sidebar-thread-trailing-indicator=""
            role="img"
            aria-label="Unsent draft"
            title="Unsent draft"
          >
            <Icon name="Edit" className="size-3" aria-hidden />
          </span>
        ) : null}
        <RowRail
          lead={
            rowFailure === null && isFailedRow && onRetry !== undefined ? (
              <NeedsYouAction kind="retry" title={title} onAct={() => onRetry(thread.id)} />
            ) : null
          }
          action={
            !waitsOnYou && !isFailedRow && node.state === "failed" && onRetry !== undefined ? (
              <button
                type="button"
                className="ct-retry-button"
                aria-label={`Continue ${title}`}
                title="Continue now"
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onRetry(thread.id);
                }}
              >
                <Icon name="RotateCcw" className="size-3.5" aria-hidden />
              </button>
            ) : null
          }
          kids={
            node.children.length > 0 ? (
              <SubChatToggle
                count={node.children.length}
                earlier={node.children.filter((child) => child.continuation).length}
                expanded={expanded}
                title={title}
                onToggle={() => onToggle(thread.id)}
              />
            ) : null
          }
          menu={
            <ChatActionsMenu
              thread={thread}
              inline={tagItems}
              onRename={compact ? undefined : renameInline}
            />
          }
        />
        {peekOpen ? (
          <WaitPeekPanel
            threadId={thread.id}
            detail={waitCopy?.peekDetail ?? label}
            disabled={waitActionPending}
            action={
              waitEntry !== null && onWaitAction !== undefined
                ? waitHappenedId !== null
                  ? {
                      label: "It happened",
                      primary: true,
                      onClick: () =>
                        onWaitAction({
                          action: "happened",
                          threadId: waitEntry.threadId,
                          waitId: waitHappenedId,
                          note: null,
                        }),
                    }
                  : waitCancelId !== null
                    ? {
                        label: "Stop waiting",
                        onClick: () =>
                          onWaitAction({
                            action: "cancel-wait",
                            threadId: waitEntry.threadId,
                            waitId: waitCancelId,
                          }),
                      }
                    : null
                : null
            }
            onOpenChat={() => {
              onHintEnd();
              onNavigate();
              navigate.toThread(thread.id, chatTapOptions("here"));
            }}
          />
        ) : null}
      </div>
    </ChatRowMenu>
  );
});

function ViewToggle({ view, onChange }: { view: ViewMode; onChange: (view: ViewMode) => void }) {
  return (
    <div role="group" aria-label="Chat view" className="ct-toggle">
      <button
        type="button"
        className="ct-toggle-button"
        aria-pressed={view === "projects"}
        onClick={() => onChange("projects")}
      >
        <Icon name="Folder" aria-hidden className="size-3.5" />
        Projects
      </button>
      <button
        type="button"
        className="ct-toggle-button"
        aria-pressed={view === "inbox"}
        onClick={() => onChange("inbox")}
      >
        <Icon name="Mail" aria-hidden className="size-3.5" />
        Inbox
      </button>
    </div>
  );
}

interface Hint extends HintPlacement {
  anchor: HTMLElement;
  title: string;
  summary: string | null;
}

const HINT_DELAY = 2000;

function overflows(element: Element | null): boolean {
  return element !== null && element.scrollWidth > element.clientWidth + 1;
}

function isClipped(row: HTMLElement): boolean {
  return (
    overflows(row.querySelector(".ct-row-title")) || overflows(row.querySelector(".ct-row-summary"))
  );
}

function HoverHint({ hint, onDismiss }: { hint: Hint; onDismiss: () => void }) {
  const scope = usePortalScopeProps();

  useEffect(() => {
    const stop = observeOverlayPeer(() => {
      if (!hint.anchor.isConnected || hasOverlayPeer(hint.anchor)) onDismiss();
    });

    const viewport = window.visualViewport;
    window.addEventListener("resize", onDismiss);
    viewport?.addEventListener("resize", onDismiss);
    viewport?.addEventListener("scroll", onDismiss);

    return () => {
      stop();
      window.removeEventListener("resize", onDismiss);
      viewport?.removeEventListener("resize", onDismiss);
      viewport?.removeEventListener("scroll", onDismiss);
    };
  }, [hint.anchor, onDismiss]);

  return createPortal(
    <div
      {...scope}
      role="tooltip"
      className="ct-hint omnyo-glass-popover"
      data-side={hint.side}
      style={{ left: hint.left, top: hint.top, maxWidth: hint.width }}
    >
      <span className="text-[12.5px] font-semibold leading-[17px]">{hint.title}</span>
      {hint.summary === null ? null : (
        <span className="text-xs leading-4 text-muted-foreground">{hint.summary}</span>
      )}
    </div>,
    document.body,
  );
}

function ChatList(props: PluginThreadListProps) {
  const { activeThreadId, onNavigate } = props;
  const { status, threads, projects, shelfPages, experimental_groups } = useShelfSidebarThreads();
  const sdk = useSdk();
  const chatGroups = experimental_groups ?? NO_GROUPS;
  const navigate = experimental_useAppNavigate();
  const collectedProjectItems = experimental_useProjectSidebarItems();

  const knownProjectItems = useMemo(
    () =>
      collectedProjectItems.filter((group) =>
        projects.some((project) => project.id === group.projectId),
      ),
    [collectedProjectItems, projects],
  );

  const projectItems = useMemo(() => withoutCoworkerItems(knownProjectItems), [knownProjectItems]);

  const claims = useMemo(
    () => projectSidebarClaims(knownProjectItems, new Set(projects.map((project) => project.id))),
    [knownProjectItems, projects],
  );

  const claimedByCoworkers = useMemo(() => coworkerClaims(knownProjectItems), [knownProjectItems]);

  const frameRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useScrollFade(scrollRef, frameRef);
  useListDiagnostics(scrollRef);
  const orderFreeze = useOrderFreeze(scrollRef);
  const flushOrder = orderFreeze.flushForUserAction;
  const [hint, setHint] = useState<Hint | null>(null);
  const hintTimer = useRef<number | undefined>(undefined);
  const lastActive = useRef<string | null>(null);
  const parsedScope = scopePropsSchema.safeParse(props);
  const scope = parsedScope.success ? (parsedScope.data.experimental_scope ?? null) : null;
  const scopeProjectId = scope?.kind === "project" ? scope.projectId : null;
  const scopeKey = scope === null ? null : (scopeProjectId ?? "inbox");
  const { focusedThreadId, openThreadIds } = experimental_useWindowOpenItems();
  const effectiveActiveThreadId = focusedThreadId ?? activeThreadId;

  const [storedView, setStoredView] = useState<ViewMode>(() =>
    readStored(VIEW_KEY, z.enum(["projects", "inbox"]), "projects"),
  );

  const view: ViewMode =
    scope === null ? storedView : scope.kind === "inbox" ? "inbox" : "projects";

  const [folds, setFolds] = useState<Folds>(() =>
    readStored(FOLDS_KEY, z.record(z.string(), z.boolean()), {}),
  );

  const [inspectTarget, setInspectTarget] = useState<string | null>(null);
  const [peekedWaitId, setPeekedWaitId] = useState<string | null>(null);
  const [pendingWaitId, setPendingWaitId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const { load, refresh: refreshInbox, retryAll } = useInbox();
  const inboxSnapshot = load.status === "ready" ? load.snapshot : null;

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

  useEffect(() => {
    setPeekedWaitId(null);
    setActionError(null);
  }, [scopeKey, view]);

  const waitingByThreadId = useMemo(() => {
    const map = new Map<string, InboxEntry>();

    for (const entry of inboxSnapshot?.waiting ?? []) map.set(entry.threadId, entry);

    return map;
  }, [inboxSnapshot]);

  const toggleWaitPeek = useCallback((threadId: string) => {
    setPeekedWaitId((current) => (current === threadId ? null : threadId));
  }, []);

  const runWaitAction = useCallback(
    (request: InboxActRequest) => {
      setActionError(null);
      setPendingWaitId(request.threadId);
      setPeekedWaitId((current) => (current === request.threadId ? null : current));
      void sdk.experimental_inbox
        .act({ request })
        .then(() => {
          refreshInbox();
        })
        .catch(() => {
          setActionError("Couldn't update that wait.");
        })
        .finally(() => {
          setPendingWaitId((current) => (current === request.threadId ? null : current));
        });
    },
    [sdk, refreshInbox],
  );

  const visible = useMemo(
    () => threads.filter((thread) => !thread.isHidden && !thread.isArchived),
    [threads],
  );

  const byId = useMemo(() => new Map(visible.map((thread) => [thread.id, thread])), [visible]);
  const ids = useMemo(() => visible.map((thread) => thread.id), [visible]);
  const allThreads = useMemo(() => visible.map(groupThreadOf), [visible]);
  useInboxPreferencesSync();
  const tagState = useTags(ids);
  const { tags, tagIdOf, setTag } = tagState;

  const tagOf = useCallback(
    (threadId: string) => findTag(tags, tagIdOf(threadId)),
    [tags, tagIdOf],
  );

  const groupThreads = allThreads;
  useLayoutEffect(mountTaskManagerList, []);
  const taskManager = useTaskManager();
  const taskManagerInFooter = useTaskManagerFooter();
  const usage = useTaskUsage(taskManager, threads);

  const shelfReorder = useShelfReorder(allThreads);

  const tree = useMemo(
    () =>
      withHeldShelf(
        buildTree(unclaimedProjectThreads(groupThreads, claims, view)),
        shelfReorder.order,
      ),
    [groupThreads, claims, view, shelfReorder.order],
  );

  const { expanded, toggle: toggleSubchats } = useSubchatExpansion(tree, effectiveActiveThreadId);

  const projectNames = useMemo(
    () => new Map(projects.map((project) => [project.id, project.name])),
    [projects],
  );

  const scopedRoots = useMemo(
    () => (scopeProjectId === null ? tree.roots : rootsInProject(tree.roots, scopeProjectId)),
    [tree, scopeProjectId],
  );

  const scopedGroup: ProjectGroup | null = useMemo(
    () =>
      scopeProjectId === null
        ? null
        : projectGroup(scopeProjectId, scopedRoots, rootsInProject(tree.shelf, scopeProjectId)),
    [scopeProjectId, scopedRoots, tree],
  );

  const scopedName =
    scopeProjectId === null ? null : (projectNames.get(scopeProjectId) ?? UNKNOWN_PROJECT);

  const isFolded = useCallback((key: string, fallback: boolean) => folds[key] ?? fallback, [folds]);

  const toggleFold = useCallback(
    (key: string, fallback: boolean) => {
      orderFreeze.flushForUserAction();
      setFolds((previous) => {
        const next = { ...previous, [key]: !(previous[key] ?? fallback) };
        writeStored(FOLDS_KEY, next);

        return next;
      });
    },
    [orderFreeze],
  );

  const isInboxSectionFolded = useCallback(
    (key: InboxFoldKey) => inboxSectionFolded(folds, key),
    [folds],
  );

  const toggleInboxSection = useCallback(
    (key: InboxFoldKey) => toggleFold(inboxSectionFoldKey(key), defaultInboxSectionFolded(key)),
    [toggleFold],
  );

  const toggleGroup = useCallback(
    (groupId: string) => toggleFold(groupFoldKey(groupId), false),
    [toggleFold],
  );

  const changeView = useCallback(
    (next: ViewMode) => {
      orderFreeze.flushForUserAction();
      setStoredView(next);
      writeStored(VIEW_KEY, next);
    },
    [orderFreeze],
  );

  useEffect(() => {
    flushOrder();
  }, [scopeKey, view, flushOrder]);

  const endHint = useCallback(() => {
    window.clearTimeout(hintTimer.current);
    setHint(null);
  }, []);

  const startHint = useCallback((link: HTMLElement, title: string, summary: string | null) => {
    window.clearTimeout(hintTimer.current);
    hintTimer.current = window.setTimeout(() => {
      const list = scrollRef.current;
      const row = link.closest<HTMLElement>(".ct-row");

      if (
        list === null ||
        row === null ||
        !row.isConnected ||
        !isClipped(row) ||
        hasOverlayPeer(link)
      )
        return;

      setHint({
        anchor: link,
        title,
        summary,
        ...placeHint(
          row.getBoundingClientRect(),
          list.getBoundingClientRect(),
          document.documentElement.clientWidth,
        ),
      });
    }, HINT_DELAY);
  }, []);

  useEffect(() => () => window.clearTimeout(hintTimer.current), []);

  const composeIn = useCallback(
    (projectId: string) => {
      navigate.toCompose({ projectId });
      onNavigate();
    },
    [navigate, onNavigate],
  );

  const projectGroups = useMemo(() => {
    if (view === "inbox") return [];

    if (scopedGroup !== null) return [scopedGroup];

    const groups = groupProjects(tree);

    for (const project of projects)
      if (
        !groups.some((group) => group.projectId === project.id) &&
        projectItems.some((group) => group.projectId === project.id && group.items.length > 0)
      )
        groups.push(projectGroup(project.id, [], []));

    return groups;
  }, [view, scopedGroup, tree, projects, projectItems]);

  const liveProjectPlacedRows = useMemo(() => {
    type PlacedProjectRow = {
      readonly id: string;
      readonly projectId: string;
      readonly sectionKey: ProjectSectionKey;
      readonly row: PlacedSection["rows"][number];
    };

    const rows: PlacedProjectRow[] = [];

    for (const group of projectGroups) {
      const placed = placeProject(group, chatGroups);

      for (const section of placed.sections) {
        for (const row of section.rows) {
          rows.push({
            id:
              row.kind === "chat" ? `thread:${row.entry.node.thread.id}` : `group:${row.group.id}`,
            projectId: group.projectId,
            sectionKey: section.key,
            row,
          });
        }
      }

      if (placed.shelf !== null) {
        for (const row of placed.shelf.rows) {
          rows.push({
            id:
              row.kind === "chat" ? `thread:${row.entry.node.thread.id}` : `group:${row.group.id}`,
            projectId: group.projectId,
            sectionKey: placed.shelf.key,
            row,
          });
        }
      }
    }

    return rows;
  }, [projectGroups, chatGroups]);

  const placedRowId = useCallback((entry: (typeof liveProjectPlacedRows)[number]) => entry.id, []);

  const placedRowSection = useCallback(
    (entry: (typeof liveProjectPlacedRows)[number]) => `${entry.projectId}:${entry.sectionKey}`,
    [],
  );

  const pinnedProjectPlacedRows = usePinnedSectionedOrder(
    orderFreeze,
    liveProjectPlacedRows,
    placedRowId,
    placedRowSection,
  );

  const items = useMemo(() => {
    const result: Item[] = [];

    const shelfRoots = new Set(
      tree.shelf.flatMap((node) => (node.thread.parentThreadId === null ? [node.thread.id] : [])),
    );

    const appendNode = (
      node: ChatNode,
      depth: number,
      section: ProjectSectionKey,
      shelfList: string | null,
      folder: string | null,
    ) => {
      const thread = byId.get(node.thread.id);

      if (thread === undefined) return;

      result.push({
        kind: "chat",
        key: thread.id,
        node,
        thread,
        depth,
        section,
        shelfList,
        folder,
      });

      if (expanded.has(thread.id))
        for (const child of node.children) appendNode(child, depth + 1, section, null, folder);
    };

    const appendEntry = (entry: RootEntry, section: ProjectSectionKey, list: string) => {
      const draggable = section === "shelf" && shelfRoots.has(entry.node.thread.id);
      appendNode(entry.node, 0, section, draggable ? list : null, null);
    };

    const appendSection = (projectId: string, section: PlacedSection, pages: ShelfPages | null) => {
      const key = `section:${projectId}:${section.key}`;
      const collapsed = isFolded(key, section.folded);
      const more = pages !== null && pages.hasNextPage;

      const isFailedSection = section.key === "failed";

      const failedThreadIds = isFailedSection
        ? section.rows
            .flatMap((row) => (row.kind === "chat" ? [row.entry] : row.members))
            .filter((entry) => rootAttention(entry.node).state === "failed")
            .map((entry) => entry.node.thread.id)
        : [];

      const waitEntries: InboxEntry[] = [];

      if (section.key === "waiting") {
        for (const row of section.rows) {
          if (row.kind === "chat") {
            const match = waitingByThreadId.get(row.entry.node.thread.id);

            if (match !== undefined) waitEntries.push(match);
          } else {
            for (const member of row.members) {
              const match = waitingByThreadId.get(member.node.thread.id);

              if (match !== undefined) waitEntries.push(match);
            }
          }
        }
      }

      const waitWhisper =
        section.key === "waiting"
          ? waitEntries.length > 0
            ? waitingWhisper(waitEntries, now)
            : { text: "watching", checking: false }
          : null;

      result.push({
        kind: "section",
        key,
        section: section.key,
        label: section.label,
        count: section.count,
        more,
        folded: section.folded,
        collapsed,
        failedThreadIds,
        whisper: waitWhisper?.text ?? null,
        checking: waitWhisper?.checking ?? false,
      });

      if (collapsed) return;

      for (const row of section.rows) {
        if (row.kind === "chat") {
          appendEntry(row.entry, section.key, key);
          continue;
        }

        const groupKey = groupFoldKey(row.group.id);
        const groupCollapsed = isFolded(groupKey, false);
        const lead = row.members[0].node;

        result.push({
          kind: "group",
          key: groupKey,
          groupId: row.group.id,
          name: row.group.name,
          count: row.members.length,
          collapsed: groupCollapsed,
          dot: rootDot(lead),
        });

        if (groupCollapsed) continue;

        for (const member of row.members)
          appendNode(member.node, 0, section.key, null, row.group.id);
      }

      if (more) result.push({ kind: "more", key: `more:${key}`, pages });
    };

    const appendProjectItems = (projectId: string, pinned: boolean) => {
      if (projectItems.some((group) => group.projectId === projectId && group.items.length > 0))
        result.push({
          kind: "project-items",
          key: `project-items:${projectId}`,
          projectId,
          pinned,
        });
    };

    const pinnedByProjectSection = new Map<string, PlacedSection["rows"]>();

    for (const { item, section } of pinnedProjectPlacedRows) {
      const existing = pinnedByProjectSection.get(section);

      if (existing !== undefined) existing.push(item.row);
      else pinnedByProjectSection.set(section, [item.row]);
    }

    const sectionMeta = new Map<ProjectSectionKey, { label: string; folded: boolean }>(
      PROJECT_SECTIONS.map((section) => [
        section.key,
        { label: section.label, folded: section.folded },
      ]),
    );

    const appendSections = (group: ProjectGroup) => {
      const placed = placeProject(group, chatGroups);
      const sectionOrderKeys: ProjectSectionKey[] = placed.sections.map((section) => section.key);

      for (const meta of PROJECT_SECTIONS) {
        const key = `${group.projectId}:${meta.key}`;

        if (
          meta.key !== "shelf" &&
          !sectionOrderKeys.includes(meta.key) &&
          (pinnedByProjectSection.get(key)?.length ?? 0) > 0
        ) {
          sectionOrderKeys.push(meta.key);
        }
      }

      for (const sectionKey of sectionOrderKeys) {
        const liveSection = placed.sections.find((section) => section.key === sectionKey);
        const rows = pinnedByProjectSection.get(`${group.projectId}:${sectionKey}`) ?? [];

        if (rows.length === 0) continue;
        const meta = liveSection ?? sectionMeta.get(sectionKey);

        if (meta === undefined) continue;

        const count = rows.reduce(
          (sum, row) => sum + (row.kind === "chat" ? 1 : row.members.length),
          0,
        );

        appendSection(
          group.projectId,
          { key: sectionKey, label: meta.label, folded: meta.folded, rows, count },
          null,
        );
      }

      const shelfRows = pinnedByProjectSection.get(`${group.projectId}:shelf`) ?? [];

      if (placed.shelf !== null || shelfRows.length > 0) {
        const count = shelfRows.reduce(
          (sum, row) => sum + (row.kind === "chat" ? 1 : row.members.length),
          0,
        );

        appendSection(
          group.projectId,
          {
            key: "shelf",
            label: placed.shelf?.label ?? "Shelf",
            folded: placed.shelf?.folded ?? true,
            rows: shelfRows,
            count,
          },
          shelfPages,
        );
      }
    };

    if (view === "inbox") return result;

    if (scopedGroup !== null) {
      appendProjectItems(scopedGroup.projectId, true);
      appendSections(scopedGroup);

      return result;
    }

    for (const group of projectGroups) {
      const key = `project:${group.projectId}`;
      const collapsed = isFolded(key, false);

      const entries = group.sections
        .flatMap((section) => section.entries)
        .filter(({ node }) => isProjectRoot(node));

      result.push({
        kind: "project",
        key,
        projectId: group.projectId,
        name: projectNames.get(group.projectId) ?? UNKNOWN_PROJECT,
        count: entries.length,
        roll: rollEntries(entries),
        collapsed,
      });

      if (!collapsed) {
        appendProjectItems(group.projectId, false);
        appendSections(group);
      }
    }

    return result;
  }, [
    view,
    scopedGroup,
    projectGroups,
    pinnedProjectPlacedRows,
    tree,
    projectItems,
    projectNames,
    byId,
    expanded,
    isFolded,
    shelfPages,
    chatGroups,
    waitingByThreadId,
    now,
  ]);

  const motionOrder = useMemo(() => items.map((item) => item.key).join("\n"), [items]);

  useEffect(() => {
    if (
      shelfPages?.hasNextPage &&
      !shelfPages.isFetchingNextPage &&
      !shelfPages.isFetchNextPageError &&
      items.some((item) => item.kind === "more")
    )
      void shelfPages.fetchNextPage();
  }, [items, shelfPages]);

  const shelfDrag = useShelfDrag(
    !props.isCompactViewport && !shelfReorder.busy,
    scrollRef,
    (list, movedId, targetId, place) => {
      orderFreeze.flushForUserAction();

      const slots = items.flatMap((item): ShelfSlot[] =>
        item.kind === "chat" && item.shelfList === list
          ? [{ id: item.thread.id, keyed: item.node.thread.shelfSortKey !== null }]
          : [],
      );

      shelfReorder.move(slots, movedId, targetId, place);
    },
  );

  const getItemKey = useCallback((index: number) => items[index].key, [items]);
  const showToolbar = scope === null;
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarHeight, setToolbarHeight] = useState(0);

  useLayoutEffect(() => {
    const toolbar = toolbarRef.current;

    if (toolbar === null) {
      setToolbarHeight(0);

      return;
    }

    const measure = () => setToolbarHeight(toolbar.offsetHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);

    return () => observer.disconnect();
  }, [showToolbar]);

  useLayoutEffect(() => {
    frameRef.current?.style.setProperty("--ct-toolbar-height", `${toolbarHeight}px`);
  }, [toolbarHeight]);

  useLayoutEffect(() => {
    const list = scrollRef.current;

    if (!list) return;
    const doc = list.ownerDocument;
    const sync = () => list.toggleAttribute("data-ct-hidden", doc.hidden);
    sync();
    doc.addEventListener("visibilitychange", sync);

    return () => doc.removeEventListener("visibilitychange", sync);
  }, []);

  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => scrollRef.current,
    getItemKey,
    scrollMargin: toolbarHeight,
    scrollPaddingStart: toolbarHeight,
    estimateSize: (index) => {
      const item = items[index];

      if (item.kind === "project") return 34;

      if (item.kind === "section") return index === 0 ? 30 : 36;

      if (item.kind === "group") return 30;

      if (item.kind === "more") return 24;

      const peekExtra =
        item.kind === "chat" &&
        item.section === "waiting" &&
        item.depth === 0 &&
        peekedWaitId === item.thread.id
          ? 68
          : 0;

      const base =
        item.kind === "chat" && secondLine(item, scopeProjectId !== null) !== null ? 46 : 32;

      return base + peekExtra;
    },
    overscan: 12,
  });

  useEffect(() => {
    if (inspectTarget === null) return;
    const index = items.findIndex((item) => item.key === inspectTarget);

    if (index === -1) return;
    virtualizer.scrollToIndex(index, { align: "start" });
    setInspectTarget(null);
  }, [inspectTarget, items, virtualizer]);

  const inspectProjectState = (projectId: string, state: keyof Roll) => {
    const node = rootsInProject(tree.roots, projectId).find((node) => {
      const attention = rootAttention(node);

      return state === "fresh"
        ? attention.unread
        : state === "run"
          ? attention.state === "run" || attention.state === "que"
          : attention.state === state;
    });

    if (node === undefined) return;

    const unfolded = Object.fromEntries(
      [
        "project:" + projectId,
        ...PROJECT_SECTIONS.map((section) => `section:${projectId}:${section.key}`),
        ...(node.thread.groupId === null ? [] : [groupFoldKey(node.thread.groupId)]),
      ].map((key) => [key, false]),
    );

    orderFreeze.flushForUserAction();
    setFolds((previous) => {
      const next = { ...previous, ...unfolded };
      writeStored(FOLDS_KEY, next);

      return next;
    });
    setInspectTarget(node.thread.id);
  };

  useEffect(() => {
    if (effectiveActiveThreadId === null || effectiveActiveThreadId === lastActive.current) return;

    const index = items.findIndex(
      (item) => item.kind === "chat" && item.thread.id === effectiveActiveThreadId,
    );

    if (index < 0) return;
    lastActive.current = effectiveActiveThreadId;

    if (orderFreeze.wasRecentlyClicked(effectiveActiveThreadId)) return;

    const list = scrollRef.current;

    if (list !== null) {
      const row = list.querySelector<HTMLElement>(
        `[data-chat-motion-key="${CSS.escape(effectiveActiveThreadId)}"]`,
      );

      if (row !== null) {
        const listRect = list.getBoundingClientRect();
        const rowRect = row.getBoundingClientRect();

        if (
          rowRect.top >= listRect.top + toolbarHeight - 1 &&
          rowRect.bottom <= listRect.bottom + 1
        )
          return;
      }
    }

    virtualizer.scrollToIndex(index, { align: "auto" });
  }, [effectiveActiveThreadId, items, virtualizer, orderFreeze, toolbarHeight]);

  const total = useMemo(
    () =>
      groupThreads.filter(
        (thread) =>
          thread.shelvedAt === null &&
          (scopeProjectId === null || thread.projectId === scopeProjectId),
      ).length,
    [groupThreads, scopeProjectId],
  );

  const reachable = useMemo(
    () =>
      countReachable(scopedRoots, scopeProjectId) +
      (view === "projects"
        ? groupThreads.filter(
            (thread) =>
              thread.shelvedAt === null &&
              (scopeProjectId === null || thread.projectId === scopeProjectId) &&
              claims.get(thread.projectId)?.has(thread.id),
          ).length
        : 0),
    [scopedRoots, scopeProjectId, view, groupThreads, claims],
  );

  const listLabel =
    scopedName !== null
      ? `Chats in ${scopedName}`
      : view === "inbox"
        ? "Chats by what needs you"
        : "Chats by project and state";

  const retryChats = useCallback(
    async (ids: readonly string[]) => {
      setActionError(null);
      const outcome = await retryAll(ids);

      if (outcome.kind === "refused" || outcome.kind === "failed") {
        setActionError(outcome.message ?? "Could not retry the failed chats.");
      }
    },
    [retryAll],
  );

  const retryOne = useCallback((id: string) => void retryChats([id]), [retryChats]);

  const [inboxVisibleOrder, setInboxVisibleOrder] = useState<readonly string[]>([]);

  const handleInboxVisibleOrder = useCallback((next: readonly string[]) => {
    setInboxVisibleOrder((previous) =>
      previous.length === next.length && previous.every((id, index) => id === next[index])
        ? previous
        : next,
    );
  }, []);

  const selectionOrder = useMemo(
    () =>
      view === "projects"
        ? items.flatMap((item) => (item.kind === "chat" ? [item.thread.id] : []))
        : inboxVisibleOrder,
    [items, view, inboxVisibleOrder],
  );

  return (
    <div
      className="ct-shell"
      role="navigation"
      aria-label={listLabel}
      onKeyDown={(event) => {
        if (event.key === "Escape" && view === "projects" && peekedWaitId !== null) {
          event.preventDefault();
          setPeekedWaitId(null);
        }
      }}
    >
      <div ref={frameRef} className="ct-list-frame">
        <InboxViewMenu disabled={view !== "inbox" || props.isCompactViewport}>
          <ChatSelection
            scope={JSON.stringify([scopeKey, view])}
            activeThreadId={activeThreadId}
            visibleOrder={selectionOrder}
            ref={scrollRef}
            className="ct-list"
            data-chat-topics={view}
            data-chat-scope={scopeKey ?? undefined}
            data-chat-total={total}
            data-chat-reachable={reachable}
            onScroll={endHint}
          >
            {showToolbar ? (
              <div ref={toolbarRef} className="ct-toolbar">
                <ViewToggle view={view} onChange={changeView} />
              </div>
            ) : null}
            {tagState.failed ? (
              <p role="alert" className="ct-notice">
                Could not load tags. Chats keep their titles.
              </p>
            ) : null}
            {shelfPages?.status === "error" ? (
              <p role="alert" className="ct-notice">
                Could not load shelved chats. Refresh Omnyo to try again.
              </p>
            ) : null}
            {actionError === null ? null : (
              <p role="alert" className="ct-notice">
                {actionError}
              </p>
            )}
            {shelfReorder.failed ? (
              <p role="alert" className="ct-notice">
                Could not move that chat on the Shelf. Try again.
              </p>
            ) : null}
            {status !== "ready" ? (
              <p role={status === "error" ? "alert" : "status"} className="ct-notice">
                {status === "error"
                  ? "Could not load chats. Refresh Omnyo to try again."
                  : "Loading chats…"}
              </p>
            ) : view === "inbox" ? (
              <InboxFeed
                list={scrollRef}
                orderFreeze={orderFreeze}
                threads={threads}
                byId={byId}
                projectNames={projectNames}
                coworkerClaims={claimedByCoworkers}
                activeThreadId={effectiveActiveThreadId}
                touch={props.isCompactViewport}
                usage={usage}
                isSectionFolded={isInboxSectionFolded}
                shelfReorder={shelfReorder}
                tags={tags}
                tagOf={tagOf}
                onTag={setTag}
                onToggleSection={toggleInboxSection}
                onVisibleOrderChange={handleInboxVisibleOrder}
                onNavigate={onNavigate}
              />
            ) : scopedGroup !== null &&
              scopedGroup.sections.length === 0 &&
              scopedGroup.shelf === null &&
              !projectItems.some(
                (group) => group.projectId === scopedGroup.projectId && group.items.length > 0,
              ) ? (
              <div className="ct-empty">
                <p className="m-0 text-xs text-muted-foreground">No chats yet</p>
                <button
                  type="button"
                  className="ct-empty-new"
                  onClick={() => composeIn(scopedGroup.projectId)}
                >
                  <Icon name="Plus" aria-hidden className="size-3.5" />
                  New chat
                </button>
              </div>
            ) : items.length === 0 ? (
              <p className="ct-notice">No chats yet.</p>
            ) : (
              <ListMotion
                scopeKey={scopeKey}
                activeId={effectiveActiveThreadId}
                motionOrder={motionOrder}
                orderFrozen={orderFreeze.frozen}
                className="ct-space"
                style={{ height: virtualizer.getTotalSize() }}
              >
                {virtualizer.getVirtualItems().map((row) => {
                  const item = items[row.index];

                  if (item === undefined) return null;

                  return (
                    <div
                      key={item.key}
                      ref={virtualizer.measureElement}
                      data-index={row.index}
                      data-chat-motion-key={item.key}
                      data-kind={item.kind}
                      data-first={row.index === 0 ? "" : undefined}
                      className="ct-item"
                      style={{ top: `${row.start - toolbarHeight}px` }}
                    >
                      {item.kind === "project-items" ? (
                        <ProjectItems
                          groups={projectItems}
                          projectId={item.projectId}
                          pinned={item.pinned}
                          activeThreadId={activeThreadId}
                          onNavigate={onNavigate}
                        />
                      ) : item.kind === "chat" ? (
                        <ChatRow
                          item={item}
                          usage={usage}
                          tag={tagOf(item.thread.id)}
                          tags={tags}
                          onTag={setTag}
                          active={item.thread.id === effectiveActiveThreadId}
                          openInPane={
                            item.thread.id !== effectiveActiveThreadId &&
                            openThreadIds.has(item.thread.id)
                          }
                          compact={props.isCompactViewport}
                          scoped={scopeProjectId !== null}
                          expanded={expanded.has(item.thread.id)}
                          onRetry={retryOne}
                          onToggle={toggleSubchats}
                          onNavigate={onNavigate}
                          onHint={startHint}
                          onHintEnd={endHint}
                          shelfDrag={shelfDrag.stateOf(item.thread.id)}
                          onShelfPointerDown={shelfDrag.begin}
                          waitEntry={
                            item.section === "waiting" && item.depth === 0
                              ? (waitingByThreadId.get(item.thread.id) ?? null)
                              : null
                          }
                          waitPeekOpen={
                            item.section === "waiting" &&
                            item.depth === 0 &&
                            peekedWaitId === item.thread.id
                          }
                          waitNow={item.section === "waiting" && item.depth === 0 ? now : 0}
                          waitActionPending={pendingWaitId === item.thread.id}
                          onToggleWaitPeek={toggleWaitPeek}
                          onWaitAction={runWaitAction}
                        />
                      ) : item.kind === "group" ? (
                        <ChatGroupRow
                          groupId={item.groupId}
                          name={item.name}
                          count={item.count}
                          collapsed={item.collapsed}
                          dot={item.dot}
                          dotLabel={DOT_LABEL[item.dot]}
                          onToggle={toggleGroup}
                        />
                      ) : item.kind === "project" ? (
                        <div className="ct-project" data-project-id={item.projectId}>
                          <button
                            type="button"
                            className="ct-project-button"
                            aria-expanded={!item.collapsed}
                            aria-label={`${item.name}, ${chatCount(item.count)}`}
                            onClick={() => toggleFold(item.key, false)}
                          >
                            <Icon
                              name={item.collapsed ? "ChevronRight" : "ChevronDown"}
                              aria-hidden
                              className="shrink-0 text-muted-foreground size-3"
                            />
                            <span className="ct-project-name">{item.name}</span>
                            <span className="ct-count" title={`${item.count} top-level chats`}>
                              {item.count} chats
                            </span>
                          </button>
                          <RollBadges
                            roll={item.roll}
                            onInspect={(state) => inspectProjectState(item.projectId, state)}
                          />
                          <button
                            type="button"
                            className="ct-project-new"
                            aria-label={`New chat in ${item.name}`}
                            title="New chat"
                            onClick={() => composeIn(item.projectId)}
                          >
                            <Icon name="Plus" aria-hidden className="size-3.5" />
                          </button>
                        </div>
                      ) : item.kind === "section" ? (
                        <div className="ct-section-row" data-section={item.section}>
                          <button
                            type="button"
                            className={
                              item.section === "waiting"
                                ? "ct-section ct-section-waiting"
                                : "ct-section"
                            }
                            data-section={item.section}
                            aria-expanded={!item.collapsed}
                            aria-label={[
                              item.label,
                              chatCount(item.count, item.more),
                              item.whisper ?? undefined,
                            ]
                              .filter(Boolean)
                              .join(", ")}
                            onClick={() => {
                              if (item.section === "waiting" && !item.collapsed)
                                setPeekedWaitId(null);
                              toggleFold(item.key, item.folded);
                            }}
                          >
                            {item.section === "waiting" ? (
                              <>
                                <WaitingIndicator checking={item.checking} />
                                <span className="ct-section-name">{item.label}</span>
                                <span className="ctf-wait-count">
                                  {item.count}
                                  {item.more ? "+" : ""}
                                </span>
                                <Icon
                                  name="ChevronRight"
                                  aria-hidden
                                  className="ct-section-fold size-3"
                                />
                                {item.whisper === null ? null : (
                                  <span className="ctf-wait-whisper">{item.whisper}</span>
                                )}
                              </>
                            ) : (
                              <>
                                <span className="ct-section-name">{item.label}</span>
                                <Icon
                                  name="ChevronRight"
                                  aria-hidden
                                  className="ct-section-fold size-3"
                                />
                                {item.section === "failed" ? null : (
                                  <span
                                    className="ct-count"
                                    data-tone={
                                      item.section === "need" &&
                                      scopeProjectId !== null &&
                                      item.count > 0
                                        ? "attention"
                                        : undefined
                                    }
                                  >
                                    {item.count}
                                    {item.more ? "+" : ""}
                                  </span>
                                )}
                              </>
                            )}
                          </button>
                          {item.failedThreadIds.length > 0 ? (
                            <RetryAllButton
                              className="ct-section-action"
                              count={item.failedThreadIds.length}
                              onRetry={() => retryChats(item.failedThreadIds)}
                            />
                          ) : null}
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="ct-more"
                          disabled={
                            !item.pages.isFetchNextPageError || item.pages.isFetchingNextPage
                          }
                          onClick={() => void item.pages.fetchNextPage()}
                        >
                          {item.pages.isFetchNextPageError ? "Retry loading" : "Loading…"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </ListMotion>
            )}
            {hint === null ? null : <HoverHint hint={hint} onDismiss={endHint} />}
          </ChatSelection>
        </InboxViewMenu>
        <OverlayScrollbar target={scrollRef} topInset={toolbarHeight} />
      </div>
      {taskManagerInFooter ? null : (
        <div className="ct-task-footer">
          <TaskManagerToggle />
        </div>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.composer.customize({
    id: "on-you",
    scopes: ["new-thread"],
    banners: [
      {
        id: "on-you",
        chrome: "bare",
        experimental_placement: "adjacent-to-composer",
        component: OnYouChip,
      },
    ],
  });
  app.slots.navPanel({
    id: "inbox",
    title: "Inbox",
    icon: NAVIGATION_ICONS.inbox,
    path: "inbox",
    component: DecisionInbox,
    experimental_sidebar: InboxSidebar,
  });
  app.slots.experimental_threadList({
    id: "topics",
    title: "Chats by state",
    description: "Each project's chats sorted by state, plus an Inbox of chats that need you.",
    component: (props) => (
      <ViewerHostIdContext value={props.experimental_localHostId ?? null}>
        <ChatList {...props} />
      </ViewerHostIdContext>
    ),
  });
  app.slots.settingsSection({
    id: "tags",
    title: "Tags",
    description: "The types of work a chat can be tagged with, in display order.",
    component: TagSettings,
  });
  app.slots.settingsSection({
    id: "inbox-sections",
    title: "Inbox sections",
    description: "Which Inbox sections appear, and their order.",
    component: InboxSectionSettings,
  });
  app.slots.experimental_sidebarFooterCard?.({ id: "tag-filter", component: TaskManagerCard });
});
