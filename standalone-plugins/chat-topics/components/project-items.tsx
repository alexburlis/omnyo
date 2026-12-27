import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  experimental_copyToClipboard,
  experimental_Icon as Icon,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  type ExperimentalProjectSidebarGroup,
  type ExperimentalProjectSidebarItem,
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

function selectedDescendant(items: readonly ExperimentalProjectSidebarItem[]): string | undefined {
  for (const item of items) {
    if (item.experimental_selected) return item.id;

    const selected =
      selectedDescendant(item.children ?? []) ??
      selectedDescendant(item.experimental_finishedChildren ?? []);

    if (selected !== undefined) return selected;
  }

  return undefined;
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

function parseFinishedCompletedAt(item: ExperimentalProjectSidebarItem): number | undefined {
  if (item.experimental_completedAt !== undefined) return item.experimental_completedAt;

  if (item.status?.icon === "Check" && /^\d{1,15}$/.test(item.status.label))
    return Number(item.status.label);

  return undefined;
}

function ItemRow({
  item,
  owner,
  depth,
  groupKey,
  siblings,
  onReorder,
  activeThreadId,
  onNavigate,
}: {
  item: ExperimentalProjectSidebarItem;
  owner: string;
  depth: number;
  groupKey?: string;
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
  const children = projectSiblingOrder(item.children ?? [], order);
  const finishedChildren = item.experimental_finishedChildren ?? [];
  const hasChildren = children.length > 0 || finishedChildren.length > 0;

  const selected = item.experimental_selected === true;
  const selectedActive = selectedDescendant(children);
  const selectedFinished = selectedDescendant(finishedChildren);

  useEffect(() => {
    if (selectedActive !== undefined || selectedFinished !== undefined) setCollapsed(false);

    if (selectedFinished !== undefined) setShowFinished(true);
  }, [selectedActive, selectedFinished]);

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
  const rowState = item.experimental_rowState;
  const isCoworkerChild = depth > 0 && rowState !== undefined;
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
    !coworker && hasChildren ? (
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
            <span className="size-3.5 shrink-0 omnyo-spinner" aria-hidden />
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

  const renderChildren = (items: readonly ExperimentalProjectSidebarItem[]) =>
    items.map((child) => (
      <ItemRow
        key={child.id}
        item={child}
        owner={owner}
        depth={depth + 1}
        groupKey={groupKey}
        siblings={items}
        onReorder={reorderChildren}
        activeThreadId={activeThreadId}
        onNavigate={onNavigate}
      />
    ));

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
              hasChildren &&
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
            <span className="size-3.5 shrink-0 omnyo-spinner" aria-hidden />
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
    <div role="treeitem" aria-expanded={!coworker && hasChildren ? !collapsed : undefined}>
      <ContextMenu modal={false}>
        <ContextMenuTrigger asChild disabled={nameEdit.isEditing}>
          {row}
        </ContextMenuTrigger>
        <ContextMenuContent aria-label={`${item.label} actions`} size="compact">
          {!coworker && hasChildren ? (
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
      {expanded && hasChildren ? (
        <div role="group">
          {renderChildren(children)}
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
              {showFinished ? renderChildren(finishedChildren) : null}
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

    const expand = row?.querySelector<HTMLButtonElement>(
      ':scope > .ct-row > button.ct-kids[aria-expanded="false"]',
    );

    if (expand) expand.click();
    else row?.querySelector<HTMLAnchorElement>('[role="group"] a[href]')?.focus();
  }

  if (event.key === "ArrowLeft") {
    event.preventDefault();

    const collapse = row?.querySelector<HTMLButtonElement>(
      ':scope > .ct-row > button.ct-kids[aria-expanded="true"]',
    );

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
  pinned,
  activeThreadId,
  onNavigate,
}: {
  groups: readonly ExperimentalProjectSidebarGroup[];
  projectId?: string;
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
      aria-label="Project items"
      className="ct-project-items"
      data-pinned={pinned ? "" : undefined}
      data-project-sidebar-items={projectId ?? "all"}
      onKeyDown={treeKeys}
    >
      {visibleGroups.map((group, index) => (
        <div key={group.key ?? `${group.projectId}/${index}`}>
          {group.items.map((item) => (
            <ItemRow
              key={item.id}
              item={item}
              owner={group.key ?? group.projectId}
              depth={0}
              groupKey={group.key}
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
