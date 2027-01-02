import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  experimental_Icon as Icon,
  experimental_ProjectIcon as ProjectIcon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  experimental_useAppNavigate,
  experimental_useInboxSnapshot,
  experimental_useSidebarThreads,
  experimental_useProjectSidebarItems,
  experimental_useSidebarThreadSplit,
  experimental_useWindowOpenItems,
  useSidebarThreadDraft,
  useSidebarThreadShortcut,
  type PluginSidebarThread,
  type PluginThreadListProps,
} from "@omnyo/plugin-sdk/app";
import { StatusDot } from "@omnyo/shared-ui/status-dot";
import { chatTapOptions } from "../lib/chat-tap.ts";
import { groupThreadOf, threadActivityAt } from "../lib/grouping.ts";
import { age, createdLabel } from "../lib/feed.ts";
import {
  conversationItems,
  conversationModel,
  type ConversationGroup,
  type ConversationLine,
  type ConversationSpace,
} from "../lib/conversations.ts";
import { useSubchatExpansion } from "../lib/subchat-expansion.ts";
import { useThreadPrefetchHandlers } from "../lib/thread-prefetch.ts";
import { useTags, type TagState } from "../lib/use-tags.ts";
import { findTag } from "../lib/tags.ts";
import { mountTaskManagerList, useTaskManager } from "../lib/task-manager.ts";
import { useTaskUsage, type TaskUsage } from "../lib/use-task-usage.ts";
import { ChatActionsMenu, ChatRowMenu } from "./chat-actions.tsx";
import { ChatSelection, useChatSelected } from "./chat-selection.tsx";
import { openFromClick } from "./feed.tsx";
import { useMinute } from "./row-rail.tsx";
import { tagMenuItems } from "./tags.tsx";
import { ProjectItems } from "./project-items.tsx";
import { ThreadUsage } from "./thread-usage.tsx";
import { useInlineTitleEdit } from "./title-edit.tsx";
import "./conversation-list.css";

const names = { agents: "Chats", inbox: "Inbox", bots: "Bots" } as const;

const live = ["active", "shelved"] as const;

const history = ["archived"] as const;

function Project({ thread, bot }: { thread: PluginSidebarThread; bot: boolean }) {
  return (
    <span className="ct-project-mark" data-bot={bot || undefined}>
      <ProjectIcon projectId={thread.projectId} className="ct-project-icon" />
      {bot && <span>BOT</span>}
    </span>
  );
}

function ConversationRow({
  row,
  thread,
  project,
  summary,
  current,
  openInPane,
  compact,
  toggle,
  onNavigate,
  tags,
  usage,
}: {
  row: ConversationLine;
  thread: PluginSidebarThread;
  project: string;
  summary: string | null;
  current: boolean;
  openInPane: boolean;
  compact: boolean;
  toggle?: (id: string) => void;
  onNavigate: () => void;
  tags: TagState;
  usage: TaskUsage;
}) {
  const { node, bot, group, failed, depth, expanded, last } = row;
  const { id, displayTitle: title, isUnread, isArchived } = thread;
  const at = threadActivityAt(thread);
  const now = useMinute();
  const draft = useSidebarThreadDraft(id).hasUnsubmittedDraft;
  const selected = useChatSelected(id);
  const shortcut = useSidebarThreadShortcut(id);
  const { splitProps } = experimental_useSidebarThreadSplit(id);
  const rename = useInlineTitleEdit(thread);
  const navigate = experimental_useAppNavigate();
  const [error, setError] = useState(false);

  const prefetch = useThreadPrefetchHandlers({
    threadId: id,
    disabled: rename.isEditing,
    prefetch: (target) => {
      void navigate.experimental_prefetchThreadOpen?.(target);
    },
  });

  const inline = tagMenuItems(tags.tags, findTag(tags.tags, tags.tagIdOf(id)), (value) => {
    setError(false);
    void tags.setTag(id, value).catch(() => setError(true));
  });

  const child = depth > 0;

  const working =
    !isArchived &&
    !failed &&
    group !== "Needs you" &&
    (node.state === "run" || group === "Working");

  const name = [
    title,
    project,
    bot && "Bot",
    child && (node.continuation ? "Earlier chat" : "Subchat"),
    isArchived ? "Archived" : failed ? "Failed" : group,
    isUnread && "Unread",
    draft && "Unsent draft",
    selected && "Selected",
  ]
    .filter(Boolean)
    .join(" · ");

  const projectIcon = <Project thread={thread} bot={bot} />;

  return (
    <ChatRowMenu
      thread={thread}
      inline={inline}
      onRename={compact || rename.isEditing ? undefined : rename.start}
    >
      <div
        className="op-thread"
        data-child-of={child ? node.parentId : undefined}
        data-last={last || undefined}
        data-open-in-pane={openInPane || undefined}
        data-unread={isUnread}
        data-state={failed ? "failed" : group === "Needs you" ? "need" : node.state}
        data-working={working || undefined}
        data-sidebar-row-presentation="owned"
        style={child ? { marginInlineStart: Math.min(depth - 1, 4) * 14 } : undefined}
        onKeyDown={(event) => {
          if (!toggle || rename.isEditing || !["ArrowLeft", "ArrowRight"].includes(event.key))
            return;
          event.stopPropagation();
          event.preventDefault();

          if ((event.key === "ArrowRight") !== expanded) toggle(id);
        }}
      >
        <a
          {...splitProps}
          href={rename.isEditing ? undefined : thread.href}
          className="op-feed-row"
          data-sidebar-thread-id={id}
          aria-current={current ? "page" : undefined}
          aria-label={name}
          title={name}
          aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
          data-chat-selection-id={rename.isEditing ? undefined : id}
          data-chat-selected={selected || undefined}
          data-sidebar-thread-shortcut-target=""
          data-unread={isUnread}
          data-project-id={thread.projectId}
          data-parent-thread-id={thread.parentThreadId ?? undefined}
          data-chat-depth={depth}
          onPointerEnter={prefetch.onPointerEnter}
          onPointerLeave={prefetch.onPointerLeave}
          onFocus={prefetch.onFocus}
          onPointerDown={(event) => {
            prefetch.onPointerDown(event);

            if (!rename.isEditing) splitProps.onPointerDown?.(event);
          }}
          onClick={(event) => {
            if (rename.isEditing) {
              event.preventDefault();

              return;
            }

            openFromClick(event, (_, intent) => {
              onNavigate();
              navigate.toThread(id, chatTapOptions(intent));
            });
          }}
        >
          {toggle ? (
            <span className="ct-project-mark" aria-hidden />
          ) : child ? (
            <Icon
              name={node.continuation ? "Clock" : "Bot"}
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
          ) : (
            projectIcon
          )}
          <span className="ct-conversation-text">
            <span className="ct-conversation-title">
              <span data-thread-title="">{rename.editor ?? title}</span>
              {draft && (
                <Icon
                  name="Edit"
                  aria-label="Unsent draft"
                  className="size-3 shrink-0 text-muted-foreground"
                />
              )}
              {isUnread && (
                <span className="ct-conversation-unread" aria-label="Unread" role="img" />
              )}
              {!isArchived &&
                (failed ? (
                  <StatusDot tone="error" />
                ) : group === "Needs you" ? (
                  <span className="op-question-mark">
                    <ThreadStatusGlyph indicator="waiting-for-input" size="compact" />
                  </span>
                ) : working ? (
                  <StatusDot tone="active" spin />
                ) : group === "Waiting" || node.state === "que" ? (
                  <StatusDot tone="pending" />
                ) : null)}
              {shortcut ? (
                <kbd>{shortcut.label}</kbd>
              ) : (
                <time dateTime={new Date(at).toISOString()} title={createdLabel(now, at)}>
                  {now - at < 60000 ? "now" : age(now, at)}
                </time>
              )}
            </span>
            {!rename.isEditing && summary && (
              <span className="ct-conversation-summary">{summary}</span>
            )}
            <ThreadUsage usage={usage} threadId={id} status={thread.status} />
          </span>
        </a>
        {toggle && (
          <button
            type="button"
            className="op-family-toggle"
            aria-expanded={expanded}
            aria-label={(expanded ? "Collapse" : "Expand") + " related chats for " + title}
            data-toggle-thread={id}
            onClick={() => toggle(id)}
          >
            {projectIcon}
            <span className="op-family-cue">
              <Icon name="ChevronRight" className="size-3.5" aria-hidden />
            </span>
          </button>
        )}
        {!rename.isEditing && (
          <ChatActionsMenu
            thread={thread}
            inline={inline}
            onRename={compact ? undefined : rename.start}
          />
        )}
        {(rename.error || error) && (
          <span role="alert" className="ct-notice">
            {rename.error ?? "Could not change the tag."}
          </span>
        )}
      </div>
    </ChatRowMenu>
  );
}

export function ConversationList({
  space,
  ...props
}: PluginThreadListProps & { space: ConversationSpace }) {
  const [archiveSpace, setArchiveSpace] = useState<ConversationSpace | null>(null);
  const archived = space === archiveSpace;

  const [folded, setFolded] = useState<ReadonlySet<ConversationGroup>>(
    () => new Set(["Working", "Waiting", "Shelf"]),
  );

  const { threads, projects, status, experimental_archived, experimental_shelved } =
    experimental_useSidebarThreads({ experimental_lifecycles: archived ? history : live });

  const pages = archived ? experimental_archived : experimental_shelved;
  const { snapshot, refresh, status: inboxStatus, stale } = experimental_useInboxSnapshot();
  const projectItems = experimental_useProjectSidebarItems();
  const { focusedThreadId, openThreadIds } = experimental_useWindowOpenItems();
  const active = focusedThreadId ?? props.activeThreadId;

  const project =
    props.experimental_scope?.kind === "project" ? props.experimental_scope.projectId : null;

  const byId = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);
  const projectNames = useMemo(() => new Map(projects.map((p) => [p.id, p.name])), [projects]);

  const model = useMemo(
    () => conversationModel(threads.map(groupThreadOf), snapshot, project, archived),
    [threads, snapshot, project, archived],
  );

  const { expanded, toggle } = useSubchatExpansion(model.tree, active);
  const query = props.searchQuery.trim();

  const items = useMemo(
    () => conversationItems(model, space, expanded, folded, query, projectNames),
    [model, space, expanded, folded, query, projectNames],
  );

  const order = useMemo(
    () => items.flatMap((item) => (item.kind === "chat" ? [item.row.node.thread.id] : [])),
    [items],
  );

  const ids = useMemo(() => [...byId.keys()], [byId]);
  const tags = useTags(ids);
  useLayoutEffect(mountTaskManagerList, []);
  const usage = useTaskUsage(useTaskManager(), threads);
  const ref = useRef<HTMLDivElement>(null);
  const scope = JSON.stringify([space, project, archived]);
  const virtual = items.length > 90;

  const rows = useVirtualizer({
    enabled: virtual,
    count: items.length,
    getScrollElement: () => ref.current,
    getItemKey: (index) => {
      const item = items[index]!;

      return item.kind === "heading" ? "group:" + item.group : item.row.node.thread.id;
    },
    estimateSize: (index) => {
      const item = items[index]!;

      if (item.kind === "heading") return props.isCompactViewport ? 44 : 28;

      if (space === "inbox" && item.row.summary) return 44;

      return props.isCompactViewport ? 44 : 34;
    },
    overscan: 12,
  });

  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    shown.current = null;

    if (ref.current) ref.current.scrollTop = 0;
  }, [scope, query]);
  useLayoutEffect(() => {
    if (!active || active === shown.current || query) return;
    const index = items.findIndex((i) => i.kind === "chat" && i.row.node.thread.id === active);

    if (index < 0) return;

    if (virtual) rows.scrollToIndex(index, { align: "auto" });
    else
      ref.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: "nearest" });
    shown.current = active;
  }, [active, items, query, rows, virtual]);

  function render(item: (typeof items)[number]) {
    if (item.kind === "heading") {
      const { group, count, unread, expanded: open } = item;

      return (
        <button
          key={group}
          className="op-feed-heading"
          data-needs-you={group === "Needs you" || undefined}
          type="button"
          aria-expanded={open}
          disabled={!!query}
          onClick={() => {
            const next = new Set(folded);

            if (open) next.add(group);
            else next.delete(group);
            setFolded(next);
          }}
        >
          {group}
          <Icon name="ChevronRight" className={open ? "size-3 rotate-90" : "size-3"} />
          <span className="ml-auto inline-flex items-center gap-1.5">
            {!!unread && <span className="ct-group-unread">{unread} unread</span>}
            <span className="op-group-count">{count}</span>
          </span>
        </button>
      );
    }

    const { row } = item;
    const thread = byId.get(row.node.thread.id)!;

    return (
      <ConversationRow
        key={thread.id}
        row={row}
        thread={thread}
        project={projectNames.get(thread.projectId) ?? "Project unavailable"}
        summary={space === "inbox" ? row.summary : null}
        current={thread.id === active}
        openInPane={thread.id !== active && openThreadIds.has(thread.id)}
        compact={props.isCompactViewport}
        toggle={row.expandable && !query ? toggle : undefined}
        onNavigate={props.onNavigate}
        tags={tags}
        usage={usage}
      />
    );
  }

  const loading = status === "loading" || (space === "inbox" && inboxStatus === "loading");

  return (
    <div
      className="ct-shell"
      role="navigation"
      aria-label={names[space]}
      data-flow-list={names[space]}
    >
      {space !== "inbox" && (
        <button
          type="button"
          aria-pressed={archived}
          onClick={() => setArchiveSpace(archived ? null : space)}
          className="op-feed-heading"
        >
          <Icon name={archived ? "ArrowLeft" : "Archive"} className="size-3.5" />
          {archived ? "Back to " + names[space].toLowerCase() : "Archived"}
          {archived && (
            <span className="ml-auto">
              {order.length}
              {pages?.hasNextPage ? "+" : ""}
            </span>
          )}
        </button>
      )}
      {space === "inbox" && (stale || inboxStatus === "error") && (
        <button type="button" className="ct-notice" onClick={refresh}>
          Refresh Inbox
        </button>
      )}
      <ChatSelection
        splitOnModifier
        ref={ref}
        visibleOrder={order}
        activeThreadId={active}
        scope={scope}
        className="ct-conversations"
        data-chat-topics={space}
      >
        {space === "agents" && project && !archived && !query && (
          <ProjectItems
            groups={projectItems}
            projectId={project}
            pinned
            activeThreadId={active}
            onNavigate={props.onNavigate}
          />
        )}
        {status === "error" && (
          <p role="alert" className="ct-notice">
            Could not load chats.
          </p>
        )}
        {!items.length && status !== "error" && (
          <p className="ct-notice" role="status">
            {loading
              ? "Loading…"
              : query
                ? "No matches"
                : archived
                  ? "Nothing archived"
                  : space === "inbox"
                    ? "All caught up"
                    : space === "bots"
                      ? "No bot runs yet"
                      : "No chats yet"}
          </p>
        )}
        {virtual ? (
          <div style={{ position: "relative", height: rows.getTotalSize() }}>
            {rows.getVirtualItems().map((v) => (
              <div
                key={v.key}
                ref={rows.measureElement}
                data-index={v.index}
                style={{ position: "absolute", top: v.start, width: "100%" }}
              >
                {render(items[v.index]!)}
              </div>
            ))}
          </div>
        ) : (
          items.map(render)
        )}
        {pages?.hasNextPage && (
          <button
            type="button"
            className="ct-more"
            disabled={pages.isFetchingNextPage}
            onClick={() => void pages.fetchNextPage()}
          >
            {pages.isFetchNextPageError
              ? "Retry loading"
              : pages.isFetchingNextPage
                ? "Loading…"
                : "Load more"}
          </button>
        )}
      </ChatSelection>
    </div>
  );
}
