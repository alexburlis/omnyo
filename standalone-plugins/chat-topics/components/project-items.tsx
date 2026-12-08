import { useState, type KeyboardEvent } from "react";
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
import { useInlineTextEdit } from "./title-edit.tsx";
import { RowAge } from "./row-rail.tsx";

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

function ItemRow({
  item,
  depth,
  groupKey,
  projectName: _projectName,
  activeThreadId,
  onNavigate,
}: {
  item: ExperimentalProjectSidebarItem;
  depth: number;
  groupKey?: string;
  projectName?: string;
  activeThreadId: string | null;
  onNavigate(): void;
}) {
  const [collapsed, setCollapsed] = useState(() => item.experimental_defaultCollapsed === true);
  const [showFinished, setShowFinished] = useState(false);
  const children = item.children ?? [];
  const finishedChildren = item.experimental_finishedChildren ?? [];
  const coworker = isCoworkerItem(item, groupKey, depth);
  const expanded = coworker ? true : !collapsed;
  const unread = item.unread === true && (!expanded || !children.some(showsUnread));
  const menuItems = item.menuItems ?? [];
  const presence = coworker ? resolvePresence(item) : undefined;
  const rowState = item.experimental_rowState;
  const isCoworkerChild = depth > 0 && rowState !== undefined;
  const summaryBadges = item.experimental_summaryBadges ?? [];
  const completedAt = item.experimental_completedAt;
  const subtitle = coworker || isCoworkerChild ? undefined : item.experimental_subtitle;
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
        onClick={() => setCollapsed(!collapsed)}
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
      data-active={item.threadId !== undefined && item.threadId === activeThreadId}
      data-coworker={coworker ? "true" : undefined}
      data-presence={presence}
      data-row-state={rowState}
      data-depth={depth}
      style={depth > 0 ? { paddingInlineStart: depth * 14 } : undefined}
    >
      {toggle}
      {nameEdit.editor ?? (
        <a
          href={item.href}
          className="ct-row-link"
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
              setCollapsed(!collapsed);

              return;
            }

            onNavigate();
          }}
        >
          {coworker ? (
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
            <span className="ct-row-title">{item.label}</span>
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
            <ContextMenuItem onSelect={() => setCollapsed(!collapsed)}>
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

              void experimental_copyToClipboard({ text: target });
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
          {menuItems.length > 0 ? <ContextMenuSeparator /> : null}
          {menuItems.map((entry) => (
            <ContextMenuItem
              key={entry.id}
              variant={entry.destructive ? "destructive" : "default"}
              onSelect={() => void entry.run()}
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
              depth={depth + 1}
              groupKey={groupKey}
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
                      depth={depth + 1}
                      groupKey={groupKey}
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
              depth={0}
              groupKey={group.key}
              projectName={projectNames?.get(group.projectId)}
              activeThreadId={activeThreadId}
              onNavigate={onNavigate}
            />
          ))}
        </div>
      ))}
    </div>
  );
}
