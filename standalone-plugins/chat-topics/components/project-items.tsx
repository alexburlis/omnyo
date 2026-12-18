import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  type ExperimentalProjectSidebarGroup,
  type ExperimentalProjectSidebarItem,
  type ExperimentalProjectSidebarRowState,
  type ExperimentalProjectSidebarSummaryBadge,
} from "@omnyo/plugin-sdk/app";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { toast } from "sonner";
import {
  createSidebarActionRunner,
  moveSiblingItem,
  projectSiblingOrder,
  parseProjectItemDragPayload,
  PROJECT_SIDEBAR_ITEM_DRAG_TYPE,
  readProjectItemCollapsed,
  reorderSiblingBeforeTarget,
  writeProjectItemCollapsed,
} from "../lib/project-item-actions.ts";
import { RenameAlert, useInlineTextEdit } from "./title-edit.tsx";
import { RowAge } from "./row-rail.tsx";

function containsSelected(items: readonly ExperimentalProjectSidebarItem[]): boolean {
  return items.some(
    (item) => item.experimental_selected === true || containsSelected(item.children ?? []),
  );
}

function showsUnread(item: ExperimentalProjectSidebarItem): boolean {
  return item.unread === true || (item.children ?? []).some(showsUnread);
}

function isCoworkerItem(
  item: ExperimentalProjectSidebarItem,
  groupKey: string | undefined,
  depth: number,
): boolean {
  return (
    depth === 0 &&
    (item.experimental_presentation === "coworker" ||
      item.experimental_inboxScope === "group" ||
      Boolean(groupKey?.startsWith("state-machines/")))
  );
}

function resolvePresence(
  item: ExperimentalProjectSidebarItem,
): NonNullable<ExperimentalProjectSidebarItem["experimental_presence"]> {
  if (item.experimental_presence !== undefined) return item.experimental_presence;

  switch (item.indicator) {
    case "waiting-for-input":
    case "input-welcome":
      return "attention";
    case "unread-error":
      return "error";
    case "dependency-failed":
      return "warning";
    case "runtime":
    case "working-draft":
      return "running";
    case "callback-waiting":
      return "watching";
    default:
      return item.status?.label.toLowerCase().includes("paused") ? "paused" : "idle";
  }
}

function inferCoworkerRowState(
  item: ExperimentalProjectSidebarItem,
  parentIsCoworker: boolean,
): ExperimentalProjectSidebarRowState | undefined {
  if (item.experimental_rowState !== undefined) return item.experimental_rowState;

  if (!parentIsCoworker) return undefined;

  switch (item.icon) {
    case "CircleCheck":
      return "checkoff";
    case "AlertTriangle":
      return "needs-input";
    case "Loading":
      return "running";
    case "Check":
      return "done";
    default:
      return item.indicator === "waiting-for-input" || item.indicator === "input-welcome"
        ? "needs-input"
        : item.indicator === "runtime"
          ? "running"
          : undefined;
  }
}

function parseFinishedCompletedAt(item: ExperimentalProjectSidebarItem): number | undefined {
  if (item.experimental_completedAt !== undefined) return item.experimental_completedAt;

  if (item.status?.icon === "Check" && /^\d{1,15}$/.test(item.status.label))
    return Number(item.status.label);

  return undefined;
}

function resolveSummaryBadges(
  item: ExperimentalProjectSidebarItem,
  activeChildren: readonly ExperimentalProjectSidebarItem[],
  parentIsCoworker: boolean,
): readonly ExperimentalProjectSidebarSummaryBadge[] {
  if (item.experimental_summaryBadges && item.experimental_summaryBadges.length > 0)
    return item.experimental_summaryBadges;

  if (!parentIsCoworker) return [];

  let checkoff = 0;
  let blocked = 0;

  for (const child of activeChildren) {
    const state = inferCoworkerRowState(child, true);

    if (state === "checkoff") checkoff += 1;
    else if (state === "needs-input") blocked += 1;
  }

  const badges: ExperimentalProjectSidebarSummaryBadge[] = [];

  if (checkoff > 0) {
    badges.push({
      count: checkoff,
      tone: "success",
      label: `${checkoff} ready to check off`,
    });
  }

  if (blocked > 0) {
    badges.push({
      count: blocked,
      tone: "warning",
      label: `${blocked} needs input or skipped`,
    });
  }

  return badges;
}

function partitionCoworkerChildren(item: ExperimentalProjectSidebarItem) {
  const rawChildren = item.children ?? [];
  const activeChildren: ExperimentalProjectSidebarItem[] = [];
  const inlineFinished: ExperimentalProjectSidebarItem[] = [];

  for (const child of rawChildren) {
    if (inferCoworkerRowState(child, true) === "done") inlineFinished.push(child);
    else activeChildren.push(child);
  }

  const seenIds = new Set(inlineFinished.map((child) => child.id));
  const mergedFinished = [...inlineFinished];

  for (const child of item.experimental_finishedChildren ?? []) {
    if (seenIds.has(child.id)) continue;
    seenIds.add(child.id);
    mergedFinished.push(child);
  }

  return { activeChildren, finishedChildren: mergedFinished };
}

function ItemRow({
  item,
  owner,
  depth,
  parentIsCoworker = false,
  groupKey,
  projectName: _projectName,
  siblings,
  onReorder,
  activeThreadId,
  onNavigate,
}: {
  item: ExperimentalProjectSidebarItem;
  owner: string;
  depth: number;
  parentIsCoworker?: boolean;
  groupKey?: string;
  projectName?: string;
  siblings: readonly ExperimentalProjectSidebarItem[];
  onReorder?: (ids: readonly string[]) => void | Promise<void>;
  activeThreadId: string | null;
  onNavigate(): void;
}) {
  const [collapsed, setCollapsed] = useState(() =>
    readProjectItemCollapsed(owner, item.id, item.experimental_defaultCollapsed === true),
  );

  const [showFinished, setShowFinished] = useState(false);
  const [busy, setBusy] = useState(false);

  const [runSidebarMutation] = useState(() =>
    createSidebarActionRunner(setBusy, (message) => toast.error(message)),
  );

  const [order, setOrder] = useState<readonly string[] | null>(null);
  const ordering = useRef(false);

  const reorderChildren =
    item.onReorder &&
    (async (ids: readonly string[]) => {
      if (ordering.current) return;
      ordering.current = true;
      setOrder(ids);

      try {
        await item.onReorder?.(ids);
      } finally {
        ordering.current = false;
        setOrder(null);
      }
    });

  const coworker = isCoworkerItem(item, groupKey, depth);
  const partitioned = coworker ? partitionCoworkerChildren(item) : null;

  const children = partitioned
    ? partitioned.activeChildren
    : projectSiblingOrder(item.children ?? [], order);

  const finishedChildren = partitioned
    ? partitioned.finishedChildren
    : (item.experimental_finishedChildren ?? []);

  const selected = item.experimental_selected === true;
  const revealsSelected = containsSelected(item.children ?? []);

  useEffect(() => {
    if (revealsSelected) setCollapsed(false);
  }, [revealsSelected]);

  const setCollapsedPersisted = (next: boolean) => {
    writeProjectItemCollapsed(owner, item.id, next);
    setCollapsed(next);
  };

  const canReorder = !coworker && onReorder !== undefined;
  const siblingIds = siblings.map((sibling) => sibling.id);
  const expanded = coworker ? true : !collapsed;
  const unread = item.unread === true && (!expanded || !children.some(showsUnread));
  const menuItems = item.menuItems ?? [];
  const presence = coworker ? resolvePresence(item) : undefined;
  const rowState = inferCoworkerRowState(item, parentIsCoworker);
  const isCoworkerChild = depth > 0 && (parentIsCoworker || rowState !== undefined);
  const summaryBadges = coworker ? resolveSummaryBadges(item, children, true) : [];
  const completedAt = parseFinishedCompletedAt(item);
  const subtitle = coworker ? undefined : item.experimental_subtitle;
  const badge = coworker || isCoworkerChild ? undefined : item.experimental_badge;

  const nameEdit = useInlineTextEdit({
    read: () => (item.onRename ? item.label : null),
    commit: async (value) => {
      await item.onRename?.(value);
    },
    label: `Rename ${item.label}`,
    emptyError: "Name cannot be empty",
    failure: "Could not rename item",
    className: "min-w-0 flex-1 bg-transparent text-xs outline-none",
  });

  const toggle =
    !coworker && children.length > 0 ? (
      <button
        type="button"
        className="ct-kids"
        aria-label={`${collapsed ? "Expand" : "Collapse"} ${item.label}`}
        aria-expanded={!collapsed}
        onClick={() => setCollapsedPersisted(!collapsed)}
      >
        <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} aria-hidden className="size-3" />
      </button>
    ) : null;

  const renderChildGlyph = () => {
    switch (rowState) {
      case "checkoff":
        return (
          <span className="ct-run-icon ct-run-icon--checkoff" aria-hidden>
            <Icon name="CircleCheck" fallback="Check" className="size-3.5" />
          </span>
        );
      case "needs-input":
        return (
          <span className="ct-run-icon ct-run-icon--needs-input" aria-hidden>
            <Icon name="AlertTriangle" fallback="Circle" className="size-3.5" />
          </span>
        );
      case "running":
        return (
          <span className="ct-run-icon ct-run-icon--running" aria-hidden>
            <Icon name="Loading" fallback={item.icon} className="size-3.5 ct-run-spinner" />
          </span>
        );
      case "done":
        return (
          <span className="ct-run-icon ct-run-icon--done" aria-hidden>
            <Icon name="Check" fallback="Circle" className="size-3.5" />
          </span>
        );
      default:
        return <Icon name={item.icon} aria-hidden className="size-3.5 shrink-0" />;
    }
  };

  const row = (
    <div
      className="ct-row"
      aria-busy={busy || nameEdit.pendingValue !== null}
      data-active={selected || (item.threadId !== undefined && item.threadId === activeThreadId)}
      data-coworker={coworker ? "true" : undefined}
      data-presence={presence}
      data-row-state={rowState}
      data-depth={depth}
      style={depth > 0 ? { paddingInlineStart: depth * 14 } : undefined}
      draggable={!busy && !coworker && (canReorder || item.threadId !== undefined)}
      onDragStart={(event) => {
        if (coworker) return;
        event.stopPropagation();
        event.dataTransfer.setData(
          PROJECT_SIDEBAR_ITEM_DRAG_TYPE,
          JSON.stringify({ owner, id: item.id }),
        );
      }}
      onDragOver={(event) => {
        if (
          !coworker &&
          (item.onDrop || canReorder) &&
          event.dataTransfer.types.includes(PROJECT_SIDEBAR_ITEM_DRAG_TYPE)
        ) {
          event.preventDefault();
        }
      }}
      onDrop={(event) => {
        if (coworker || !event.dataTransfer.types.includes(PROJECT_SIDEBAR_ITEM_DRAG_TYPE)) return;
        event.preventDefault();
        event.stopPropagation();

        const draggedId = parseProjectItemDragPayload(
          event.dataTransfer.getData(PROJECT_SIDEBAR_ITEM_DRAG_TYPE),
          owner,
          item.id,
        );

        if (draggedId === null) return;

        const nextOrder =
          onReorder !== undefined
            ? reorderSiblingBeforeTarget(siblingIds, draggedId, item.id)
            : null;

        if (nextOrder !== null && onReorder) {
          void runSidebarMutation(() => onReorder(nextOrder));
        } else if (item.onDrop) {
          const onDrop = item.onDrop;
          void runSidebarMutation(() => onDrop(draggedId));
        }
      }}
    >
      {toggle}
      {nameEdit.editor ?? (
        <a
          href={item.href}
          className="ct-row-link"
          aria-current={selected ? "page" : undefined}
          data-unread={unread}
          data-coworker={coworker ? "true" : undefined}
          data-row-state={rowState}
          onClick={(event) => {
            if (
              !coworker &&
              item.experimental_clickToToggle &&
              children.length > 0 &&
              event.button === 0 &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey &&
              !event.altKey
            ) {
              event.preventDefault();
              setCollapsedPersisted(!collapsed);

              return;
            }

            onNavigate();
          }}
          onDoubleClick={
            item.onRename
              ? (event) => {
                  event.preventDefault();
                  nameEdit.start();
                }
              : undefined
          }
        >
          {busy ? (
            <Icon name="Loading" className="size-3.5 shrink-0 animate-spin" aria-hidden />
          ) : coworker ? (
            <span className="ct-coworker-avatar" aria-hidden>
              <Icon name={item.icon} className="size-3.5" />
              <span className="ct-presence-dot" data-presence={presence} />
            </span>
          ) : isCoworkerChild ? (
            renderChildGlyph()
          ) : (
            <Icon name={item.icon} aria-hidden className="size-3.5 shrink-0" />
          )}
          <span className="ct-row-text">
            <span className="ct-row-title">{nameEdit.pendingValue ?? item.label}</span>
            <RenameAlert edit={nameEdit} />
            {subtitle ? (
              <span className="ct-row-summary">
                <span>{subtitle}</span>
              </span>
            ) : null}
          </span>
          {coworker && summaryBadges.length > 0 ? (
            <span className="ct-summary-badges">
              {summaryBadges.map((summary) => (
                <span
                  key={`${summary.tone}:${summary.count}`}
                  className="ct-summary-circle"
                  data-tone={summary.tone}
                  title={summary.label}
                  aria-label={summary.label}
                >
                  {summary.count}
                </span>
              ))}
            </span>
          ) : null}
          {badge ? (
            <span className="ct-item-badge" data-tone={badge.tone}>
              {badge.label}
            </span>
          ) : coworker || isCoworkerChild ? null : item.indicator ? (
            <ThreadStatusGlyph indicator={item.indicator} size="compact" />
          ) : item.status ? (
            <span title={item.status.label}>
              <Icon name={item.status.icon} className="size-3" />
            </span>
          ) : null}
          {isCoworkerChild && rowState === "done" && completedAt !== undefined ? (
            <span className="ct-run-age">
              <RowAge at={completedAt} verb="Finished" />
            </span>
          ) : null}
          {!isCoworkerChild && unread ? (
            <span className="ct-item-dot" aria-label="Unseen changes" />
          ) : null}
          {item.count !== undefined && item.count > 0 && !coworker && !isCoworkerChild ? (
            <span className="ct-count">{item.count}</span>
          ) : null}
        </a>
      )}
    </div>
  );

  return (
    <div role="treeitem" aria-expanded={!coworker && children.length > 0 ? !collapsed : undefined}>
      <ContextMenu modal={false}>
        <ContextMenuTrigger asChild disabled={nameEdit.isEditing}>
          {row}
        </ContextMenuTrigger>
        <ContextMenuContent aria-label={`${item.label} actions`} size="compact">
          {!coworker && children.length > 0 ? (
            <ContextMenuItem onSelect={() => setCollapsedPersisted(!collapsed)}>
              <Icon name={collapsed ? "ChevronRight" : "ChevronDown"} aria-hidden />
              {collapsed ? "Expand" : "Collapse"}
            </ContextMenuItem>
          ) : null}
          <ContextMenuItem
            onSelect={() => {
              const target =
                typeof window !== "undefined"
                  ? new URL(item.href, window.location.origin).href
                  : item.href;

              void runSidebarMutation(async () => {
                if (!(await experimental_copyToClipboard({ text: target })))
                  throw new Error("Could not copy link.");
                toast.success("Link copied");
              }, "Could not copy link.");
            }}
          >
            <Icon name="Copy" aria-hidden />
            Copy link
          </ContextMenuItem>
          {item.onRename ? (
            <ContextMenuItem onSelect={() => nameEdit.start()}>
              <Icon name="Edit" aria-hidden />
              Rename
            </ContextMenuItem>
          ) : null}
          {canReorder
            ? ([-1, 1] as const).map((direction) => {
                const reordered = moveSiblingItem(siblingIds, item.id, direction);

                return (
                  <ContextMenuItem
                    key={direction}
                    disabled={busy || reordered === null}
                    onSelect={() => {
                      if (reordered !== null && onReorder) {
                        void runSidebarMutation(() => onReorder(reordered));
                      }
                    }}
                  >
                    <Icon name={direction < 0 ? "ArrowUp" : "ArrowDown"} aria-hidden />
                    {direction < 0 ? "Move up" : "Move down"}
                  </ContextMenuItem>
                );
              })
            : null}
          {menuItems.length > 0 ? <ContextMenuSeparator /> : null}
          {menuItems.map((entry) => (
            <ContextMenuItem
              key={entry.id}
              variant={entry.destructive ? "destructive" : "default"}
              disabled={busy}
              onSelect={() =>
                void runSidebarMutation(() => entry.run(), `Could not complete ${entry.label}.`)
              }
            >
              {entry.icon ? <Icon name={entry.icon} aria-hidden /> : null}
              {entry.label}
            </ContextMenuItem>
          ))}
        </ContextMenuContent>
      </ContextMenu>
      {expanded && (children.length > 0 || finishedChildren.length > 0) ? (
        <div role="group">
          {children.map((child) => (
            <ItemRow
              key={child.id}
              item={child}
              owner={owner}
              depth={depth + 1}
              parentIsCoworker={coworker}
              groupKey={groupKey}
              siblings={children}
              onReorder={reorderChildren}
              activeThreadId={activeThreadId}
              onNavigate={onNavigate}
            />
          ))}
          {finishedChildren.length > 0 ? (
            <>
              <button
                type="button"
                className="ct-finished-toggle"
                aria-expanded={showFinished}
                style={{ paddingInlineStart: (depth + 1) * 14 + 26 }}
                onClick={() => setShowFinished((value) => !value)}
              >
                {showFinished
                  ? "Hide finished runs"
                  : `Show finished runs (${finishedChildren.length})…`}
              </button>
              {showFinished
                ? finishedChildren.map((child) => (
                    <ItemRow
                      key={child.id}
                      item={child}
                      owner={owner}
                      depth={depth + 1}
                      parentIsCoworker={coworker}
                      groupKey={groupKey}
                      siblings={finishedChildren}
                      onReorder={reorderChildren}
                      activeThreadId={activeThreadId}
                      onNavigate={onNavigate}
                    />
                  ))
                : null}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function treeKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLAnchorElement)) return;

  const links = Array.from(event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]"));

  const index = links.indexOf(event.target);

  const next =
    event.key === "ArrowDown"
      ? links[index + 1]
      : event.key === "ArrowUp"
        ? links[index - 1]
        : event.key === "Home"
          ? links[0]
          : event.key === "End"
            ? links.at(-1)
            : undefined;

  if (next) {
    event.preventDefault();
    next.focus();
  }

  const row = event.target.closest('[role="treeitem"]');

  if (event.key === "ArrowRight") {
    event.preventDefault();
    const expand = row?.querySelector<HTMLButtonElement>('button[aria-expanded="false"]');

    if (expand) expand.click();
    else row?.querySelector<HTMLAnchorElement>('[role="group"] a[href]')?.focus();
  }

  if (event.key === "ArrowLeft") {
    event.preventDefault();
    const collapse = row?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');

    if (collapse) collapse.click();
    else
      row?.parentElement
        ?.closest('[role="treeitem"]')
        ?.querySelector<HTMLAnchorElement>("a[href]")
        ?.focus();
  }
}

export function ProjectItems({
  groups,
  projectId,
  heading,
  projectNames,
  pinned,
  activeThreadId,
  onNavigate,
}: {
  groups: readonly ExperimentalProjectSidebarGroup[];
  projectId?: string;
  heading?: string;
  projectNames?: ReadonlyMap<string, string>;
  pinned: boolean;
  activeThreadId: string | null;
  onNavigate(): void;
}) {
  const visibleGroups = (
    projectId !== undefined ? groups.filter((group) => group.projectId === projectId) : groups
  ).filter((group) => group.items.length > 0);

  if (visibleGroups.length === 0) return null;

  return (
    <div
      role="tree"
      aria-label={heading ?? "Project items"}
      className="ct-project-items"
      data-pinned={pinned ? "" : undefined}
      data-project-sidebar-items={projectId ?? "all"}
      onKeyDown={treeKeys}
    >
      {heading ? <div className="ct-items-heading">{heading}</div> : null}
      {visibleGroups.map((group, index) => (
        <div key={group.key ?? `${group.projectId}/${index}`}>
          {group.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              owner={group.key ?? group.projectId}
              depth={0}
              groupKey={group.key}
              projectName={projectNames?.get(group.projectId)}
              siblings={group.items}
              activeThreadId={activeThreadId}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
