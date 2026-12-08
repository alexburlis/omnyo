import { useEffect, useState, type KeyboardEvent } from "react";
import { toast } from "sonner";
import { SIDEBAR_ROW_SELECTED_STATE_CLASS } from "@/components/ui/sidebar-row-classes";
import { cn } from "@/lib/utils";
import {
  experimental_copyToClipboard,
  experimental_useProjectSidebarItems,
  experimental_ThreadStatusGlyph as ThreadStatusGlyph,
  type ExperimentalProjectSidebarGroup,
  type ExperimentalProjectSidebarItem,
  type ExperimentalProjectSidebarRowState,
  type ExperimentalProjectSidebarSummaryBadge,
} from "@omnyo/plugin-sdk/app";
import { Icon } from "@/components/ui/icon";
import { useMinuteNow } from "@/components/ui/hooks/use-minute-now";
import { SECTION_COUNT_CLASS } from "@/components/ui/section-header";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  ActionMenuItem,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@/components/ui/action-menu-items";
import { truncateMenuLabel } from "@/components/ui/menu-styles";
import { formatThreadAge } from "../rows/ThreadRowAge.js";
import { useSidebarRename } from "../rows/SidebarInlineRename.js";

const dragType = "application/x-omnyo-project-sidebar-item";

type CoworkerPresence = NonNullable<
  ExperimentalProjectSidebarItem["experimental_presence"]
>;

type SidebarItemBadge = NonNullable<
  ExperimentalProjectSidebarItem["experimental_badge"]
>;

const PRESENCE_DOT_CLASSES: Record<CoworkerPresence, string> = {
  running: "bg-primary",
  watching: "bg-success",
  warning: "bg-warning",
  attention: "bg-destructive",
  error: "bg-destructive",
  paused: "bg-muted-foreground/70",
  idle: "bg-muted-foreground/45",
};

const BADGE_TONE_CLASSES: Record<SidebarItemBadge["tone"], string> = {
  warning: "bg-warning/15 text-warning-text",
  error: "bg-destructive/15 text-destructive-text",
  info: "bg-primary/15 text-primary",
  success: "bg-success/12 text-success-foreground",
  neutral: "bg-muted text-muted-foreground",
};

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
): CoworkerPresence {
  if (item.experimental_presence !== undefined) {
    return item.experimental_presence;
  }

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
      return item.status?.label.toLowerCase().includes("paused")
        ? "paused"
        : "idle";
  }
}

function runAction(action: () => void | Promise<void>) {
  void Promise.resolve()
    .then(action)
    .catch(() => toast.error("Could not update sidebar item."));
}

export function projectSidebarClaims(
  groups: readonly ExperimentalProjectSidebarGroup[],
  projectIds: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const claims = new Map<string, Set<string>>();

  function visit(
    items: readonly ExperimentalProjectSidebarItem[],
    ids: Set<string>,
  ) {
    for (const item of items) {
      if (item.threadId) ids.add(item.threadId);

      for (const claimedId of item.experimental_claimedThreadIds ?? []) {
        ids.add(claimedId);
      }

      if (item.children) visit(item.children, ids);

      if (item.experimental_finishedChildren) {
        visit(item.experimental_finishedChildren, ids);
      }
    }
  }

  for (const group of groups) {
    if (!projectIds.has(group.projectId)) continue;
    const ids = claims.get(group.projectId) ?? new Set<string>();
    visit(group.items, ids);
    claims.set(group.projectId, ids);
  }

  return claims;
}

function FinishedRunAge({ completedAt }: { completedAt: number }) {
  const now = useMinuteNow();

  return (
    <time
      data-finished-run-age=""
      dateTime={new Date(completedAt).toISOString()}
      className="pointer-events-none shrink-0 select-none whitespace-nowrap text-2xs tabular-nums text-subtle-foreground"
    >
      {formatThreadAge(completedAt, now)}
    </time>
  );
}

function inferCoworkerRowState(
  item: ExperimentalProjectSidebarItem,
  parentIsCoworker: boolean,
): ExperimentalProjectSidebarRowState | undefined {
  if (item.experimental_rowState !== undefined)
    return item.experimental_rowState;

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
      return item.indicator === "waiting-for-input" ||
        item.indicator === "input-welcome"
        ? "needs-input"
        : item.indicator === "runtime"
          ? "running"
          : undefined;
  }
}

function parseFinishedCompletedAt(
  item: ExperimentalProjectSidebarItem,
): number | undefined {
  if (item.experimental_completedAt !== undefined)
    return item.experimental_completedAt;

  if (item.status?.icon === "Check" && /^\d{1,15}$/.test(item.status.label))
    return Number(item.status.label);

  return undefined;
}

function resolveSummaryBadges(
  item: ExperimentalProjectSidebarItem,
  activeChildren: readonly ExperimentalProjectSidebarItem[],
  parentIsCoworker: boolean,
): readonly ExperimentalProjectSidebarSummaryBadge[] {
  if (
    item.experimental_summaryBadges &&
    item.experimental_summaryBadges.length > 0
  )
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

function partitionCoworkerChildren(item: ExperimentalProjectSidebarItem): {
  activeChildren: readonly ExperimentalProjectSidebarItem[];
  finishedChildren: readonly ExperimentalProjectSidebarItem[];
} {
  const rawChildren = item.children ?? [];
  const activeChildren: ExperimentalProjectSidebarItem[] = [];
  const inlineFinished: ExperimentalProjectSidebarItem[] = [];

  for (const child of rawChildren) {
    if (inferCoworkerRowState(child, true) === "done")
      inlineFinished.push(child);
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

function containsSelected(
  items: readonly ExperimentalProjectSidebarItem[],
): boolean {
  return items.some(
    (item) =>
      item.experimental_selected === true ||
      containsSelected(item.children ?? []),
  );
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
  onNavigate?: () => void;
}) {
  const storageKey = `omnyo.sidebar.projectItems.${owner}.${item.id}`;

  const coworker = isCoworkerItem(item, groupKey, depth);
  const presence = coworker ? resolvePresence(item) : undefined;
  const partitioned = coworker ? partitionCoworkerChildren(item) : null;

  const children = partitioned
    ? partitioned.activeChildren
    : (item.children ?? []);

  const finishedChildren = partitioned
    ? partitioned.finishedChildren
    : (item.experimental_finishedChildren ?? []);

  const rowState = inferCoworkerRowState(item, parentIsCoworker);

  const isCoworkerChild =
    depth > 0 && (parentIsCoworker || rowState !== undefined);

  const completedAt = parseFinishedCompletedAt(item);

  const summaryBadges = coworker
    ? resolveSummaryBadges(item, children, true)
    : [];

  const subtitle =
    coworker || isCoworkerChild ? undefined : item.experimental_subtitle;

  const badge =
    coworker || isCoworkerChild ? undefined : item.experimental_badge;

  const [collapsed, setCollapsed] = useState(() => {
    const saved = localStorage.getItem(storageKey);

    if (saved === "collapsed") return true;

    if (saved === "expanded") return false;

    return item.experimental_defaultCollapsed === true;
  });

  const [showFinished, setShowFinished] = useState(false);

  const rename = useSidebarRename({
    kind: "section",
    id: item.id,
    ownerKey: storageKey,
    name: item.label,
    label: "Name",
    onSave: async (name) => {
      await item.onRename?.(name);
    },
  });

  const expanded = coworker ? true : !collapsed;
  const canReorder = onReorder !== undefined;
  const selected = item.experimental_selected === true;
  const revealsSelected = containsSelected(item.children ?? []);

  useEffect(() => {
    if (revealsSelected) setCollapsed(false);
  }, [revealsSelected]);

  const hasMenuActions = Boolean(
    item.onRename || item.menuItems?.length || canReorder,
  );

  const toggleCollapsed = () => {
    const next = !collapsed;
    localStorage.setItem(storageKey, next ? "collapsed" : "expanded");
    setCollapsed(next);
  };

  const renderItemActions = (surface: ActionMenuSurface) => (
    <>
      {item.onRename && (
        <ActionMenuItem
          surface={surface}
          icon="Edit"
          onSelect={rename.startEditingFromMenu}
        >
          Rename
        </ActionMenuItem>
      )}
      {canReorder &&
        [-1, 1].map((direction) => (
          <ActionMenuItem
            key={direction}
            icon={direction < 0 ? "ArrowUp" : "ArrowDown"}
            surface={surface}
            disabled={
              siblings.findIndex((sibling) => sibling.id === item.id) +
                direction <
                0 ||
              siblings.findIndex((sibling) => sibling.id === item.id) +
                direction >=
                siblings.length
            }
            onSelect={() => {
              const ids = siblings.map((sibling) => sibling.id);
              const index = ids.indexOf(item.id);
              const target = index + direction;
              const other = ids[target];

              if (other === undefined || !onReorder) return;
              ids[index] = other;
              ids[target] = item.id;
              runAction(() => onReorder(ids));
            }}
          >
            {direction < 0 ? "Move up" : "Move down"}
          </ActionMenuItem>
        ))}
      {item.menuItems?.map((entry) => (
        <ActionMenuItem
          key={entry.id}
          surface={surface}
          icon={entry.icon ?? "Dot"}
          variant={entry.destructive ? "destructive" : undefined}
          onSelect={() => runAction(entry.run)}
        >
          {entry.label}
        </ActionMenuItem>
      ))}
    </>
  );

  return (
    <li
      role="treeitem"
      aria-expanded={!coworker && children.length > 0 ? !collapsed : undefined}
    >
      <ContextMenu>
        <ContextMenuTrigger asChild disabled={rename.isEditing}>
          <div
            data-coworker={coworker ? "true" : undefined}
            data-presence={presence}
            data-row-state={rowState}
            data-depth={depth}
            className={cn(
              "group flex items-center gap-1.5 rounded-md px-2",
              coworker ? "min-h-9 py-1" : "min-h-8",
              selected ? SIDEBAR_ROW_SELECTED_STATE_CLASS : "hover:bg-accent",
            )}
            style={{ paddingLeft: `${8 + depth * 12}px` }}
            draggable={canReorder || item.threadId !== undefined}
            onDragStart={(event) => {
              event.stopPropagation();
              event.dataTransfer.setData(
                dragType,
                JSON.stringify({ owner, id: item.id }),
              );
            }}
            onDragOver={(event) => {
              if (
                (item.onDrop || canReorder) &&
                event.dataTransfer.types.includes(dragType)
              )
                event.preventDefault();
            }}
            onDrop={(event) => {
              if (!event.dataTransfer.types.includes(dragType)) return;
              event.preventDefault();
              event.stopPropagation();

              try {
                const value: unknown = JSON.parse(
                  event.dataTransfer.getData(dragType),
                );

                if (
                  typeof value !== "object" ||
                  value === null ||
                  !("owner" in value) ||
                  value.owner !== owner ||
                  !("id" in value) ||
                  typeof value.id !== "string" ||
                  value.id === item.id
                )
                  return;
                const id = value.id;

                if (
                  onReorder &&
                  siblings.some((sibling) => sibling.id === id)
                ) {
                  const ids = siblings
                    .filter((sibling) => sibling.id !== id)
                    .map((sibling) => sibling.id);

                  ids.splice(ids.indexOf(item.id), 0, id);
                  runAction(() => onReorder(ids));
                } else if (item.onDrop) runAction(() => item.onDrop?.(id));
              } catch {
                toast.error("Could not move sidebar item.");
              }
            }}
          >
            {!coworker && children.length > 0 && (
              <button
                type="button"
                aria-expanded={!collapsed}
                aria-label={`${collapsed ? "Expand" : "Collapse"} ${item.label}`}
                onClick={() => {
                  localStorage.setItem(
                    storageKey,
                    collapsed ? "expanded" : "collapsed",
                  );
                  setCollapsed(!collapsed);
                }}
              >
                <Icon
                  name={collapsed ? "ChevronRight" : "ChevronDown"}
                  className="size-3"
                />
              </button>
            )}
            {coworker && presence ? (
              <span
                aria-hidden="true"
                className="relative inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-muted/60 text-foreground"
              >
                <Icon name={item.icon} className="size-3.5" />
                <span
                  data-presence={presence}
                  className={cn(
                    "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-sidebar",
                    PRESENCE_DOT_CLASSES[presence],
                  )}
                />
              </span>
            ) : rowState === "checkoff" ? (
              <Icon
                name="CircleCheck"
                className="size-4 shrink-0 text-success"
              />
            ) : rowState === "needs-input" ? (
              <Icon
                name="AlertTriangle"
                className="size-4 shrink-0 text-warning"
              />
            ) : rowState === "running" ? (
              <Icon
                name="Loading"
                className="size-4 shrink-0 animate-spin text-muted-foreground"
              />
            ) : rowState === "done" ? (
              <Icon
                name="Check"
                className="size-4 shrink-0 text-muted-foreground/75"
              />
            ) : (
              <Icon name={item.icon} className="size-4 shrink-0" />
            )}
            {rename.isEditing ? (
              rename.editor
            ) : (
              <a
                aria-label={subtitle ? item.label : undefined}
                title={subtitle}
                className="min-w-0 flex-1 truncate text-sm"
                tabIndex={-1}
                href={item.href}
                aria-current={selected ? "page" : undefined}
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
                    const next = !collapsed;
                    localStorage.setItem(
                      storageKey,
                      next ? "collapsed" : "expanded",
                    );
                    setCollapsed(next);

                    return;
                  }

                  onNavigate?.();
                }}
                onDoubleClick={
                  item.onRename
                    ? (event) => {
                        event.preventDefault();
                        rename.startEditingFromDoubleClick();
                      }
                    : undefined
                }
              >
                <span
                  className={cn(
                    "truncate",
                    coworker && "font-medium",
                    (rowState === "running" || rowState === "done") &&
                      "text-muted-foreground",
                  )}
                >
                  {item.label}
                </span>
              </a>
            )}
            {coworker && summaryBadges.length > 0 ? (
              <span className="flex shrink-0 items-center gap-1">
                {summaryBadges.map((summary) => (
                  <span
                    key={`${summary.tone}:${summary.count}`}
                    data-summary-tone={summary.tone}
                    title={summary.label}
                    aria-label={summary.label}
                    className={cn(
                      "inline-flex size-[18px] items-center justify-center rounded-full px-1 text-[11px] leading-none font-bold tabular-nums",
                      summary.tone === "success"
                        ? "bg-success text-white"
                        : summary.tone === "warning"
                          ? "bg-warning text-amber-950"
                          : "bg-destructive text-white",
                    )}
                  >
                    {summary.count}
                  </span>
                ))}
              </span>
            ) : null}
            {isCoworkerChild &&
            rowState === "done" &&
            completedAt !== undefined ? (
              <FinishedRunAge completedAt={completedAt} />
            ) : null}
            {badge ? (
              <span
                data-sidebar-item-badge-tone={badge.tone}
                className={cn(
                  "shrink-0 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-medium",
                  BADGE_TONE_CLASSES[badge.tone],
                )}
              >
                {badge.label}
              </span>
            ) : null}
            {!coworker && !isCoworkerChild && item.indicator && (
              <ThreadStatusGlyph indicator={item.indicator} size="compact" />
            )}
            {!coworker &&
              !isCoworkerChild &&
              item.status &&
              !item.indicator && (
                <span title={item.status.label}>
                  <Icon name={item.status.icon} className="size-3" />
                </span>
              )}
            {!isCoworkerChild && item.unread && (
              <span
                aria-label="Unseen changes"
                className="size-1.5 rounded-full bg-primary"
              />
            )}
            {!coworker &&
              !isCoworkerChild &&
              item.count !== undefined &&
              item.count > 0 && (
                <span className="text-xs text-muted-foreground">
                  {item.count}
                </span>
              )}
            {(item.onRename || item.menuItems?.length || canReorder) && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={`${item.label} actions`}
                  className="opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus:opacity-100 [@media(hover:none)]:opacity-100"
                >
                  <Icon name="MoreHorizontal" className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                  {renderItemActions("dropdown")}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </ContextMenuTrigger>
        <ContextMenuContent aria-label={truncateMenuLabel(item.label)}>
          {!coworker && children.length > 0 ? (
            <ActionMenuItem
              surface="context"
              icon={collapsed ? "ChevronRight" : "ChevronDown"}
              onSelect={toggleCollapsed}
            >
              {collapsed ? "Expand" : "Collapse"}
            </ActionMenuItem>
          ) : null}
          <ActionMenuItem
            surface="context"
            icon="Link2"
            onSelect={() => {
              const url =
                typeof window !== "undefined"
                  ? new URL(item.href, window.location.origin).toString()
                  : item.href;

              void experimental_copyToClipboard({ text: url }).then((ok) => {
                if (ok) toast.success("Copied link");
              });
            }}
          >
            Copy link
          </ActionMenuItem>
          {hasMenuActions ? (
            <>
              <ActionMenuSeparator surface="context" />
              {renderItemActions("context")}
            </>
          ) : null}
        </ContextMenuContent>
      </ContextMenu>
      {(children.length > 0 || finishedChildren.length > 0) && expanded && (
        <ul role="group">
          {children.map((child) => (
            <ItemRow
              key={child.id}
              item={child}
              owner={owner}
              depth={depth + 1}
              parentIsCoworker={coworker}
              siblings={children}
              onReorder={item.onReorder}
              onNavigate={onNavigate}
            />
          ))}
          {finishedChildren.length > 0 && (
            <li role="none">
              <button
                type="button"
                aria-expanded={showFinished}
                style={{ paddingLeft: `${8 + (depth + 1) * 12}px` }}
                className="flex w-full items-center py-1 pr-2 text-left text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => setShowFinished((value) => !value)}
              >
                {showFinished
                  ? "Hide finished runs"
                  : `Show finished runs (${finishedChildren.length})…`}
              </button>
              {showFinished && (
                <ul role="group">
                  {finishedChildren.map((child) => (
                    <ItemRow
                      key={child.id}
                      item={child}
                      owner={owner}
                      depth={depth + 1}
                      parentIsCoworker={coworker}
                      siblings={finishedChildren}
                      onReorder={item.onReorder}
                      onNavigate={onNavigate}
                    />
                  ))}
                </ul>
              )}
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

function handleTreeFocus(event: React.FocusEvent<HTMLUListElement>) {
  if (event.target === event.currentTarget) {
    event.currentTarget.querySelector<HTMLAnchorElement>("a[href]")?.focus();
  }
}

function handleTreeKeyDown(event: KeyboardEvent<HTMLUListElement>) {
  if (!(event.target instanceof HTMLAnchorElement)) return;

  const links = Array.from(
    event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[href]"),
  );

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

  const row = event.target.closest("li");

  if (event.key === "ArrowRight") {
    event.preventDefault();

    const expand = row?.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]',
    );

    if (expand) expand.click();
    else row?.querySelector<HTMLAnchorElement>("ul a[href]")?.focus();
  }

  if (event.key === "ArrowLeft") {
    event.preventDefault();

    const collapse = row?.querySelector<HTMLButtonElement>(
      'button[aria-expanded="true"]',
    );

    if (collapse) collapse.click();
    else
      row?.parentElement
        ?.closest("li")
        ?.querySelector<HTMLAnchorElement>("a[href]")
        ?.focus();
  }
}

const COWORKERS_COLLAPSED_STORAGE_KEY = "omnyo.sidebar.section.coworkers";

export function SidebarCoworkersSection({
  projects,
  onNavigate,
}: {
  projects: readonly { id: string; name: string }[];
  onNavigate?: () => void;
}) {
  const groups = experimental_useProjectSidebarItems();

  const [collapsed, setCollapsed] = useState(
    () => localStorage.getItem(COWORKERS_COLLAPSED_STORAGE_KEY) === "collapsed",
  );

  const projectNames = new Map(projects.map((p) => [p.id, p.name]));

  const entries = groups.flatMap((group) => {
    if (!projectNames.has(group.projectId)) return [];

    const items = group.items.filter((item) =>
      isCoworkerItem(item, group.key, 0),
    );

    if (items.length === 0) return [];

    return items.map((item) => ({
      item,
      owner: group.key ?? group.projectId,
      groupKey: group.key,
      projectName: projectNames.get(group.projectId),
    }));
  });

  if (entries.length === 0) return null;

  const showProjectName = projects.length > 1;

  const toggleCollapsed = () => {
    const next = !collapsed;
    localStorage.setItem(
      COWORKERS_COLLAPSED_STORAGE_KEY,
      next ? "collapsed" : "expanded",
    );
    setCollapsed(next);
  };

  const siblings = entries.map((entry) => entry.item);

  return (
    <div data-sidebar-coworkers="true" className="pb-1">
      <div className="flex min-h-7 items-center gap-1 px-2 text-xs leading-5 font-semibold text-muted-foreground">
        <button
          type="button"
          aria-expanded={!collapsed}
          aria-label={
            collapsed
              ? "Expand Coworkers section"
              : "Collapse Coworkers section"
          }
          onClick={toggleCollapsed}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md text-left outline-none ring-sidebar-ring focus-visible:ring-2"
        >
          <span className="truncate">Coworkers</span>
          <span className={SECTION_COUNT_CLASS}>{entries.length}</span>
          <Icon
            name="ChevronRight"
            aria-hidden="true"
            className={cn(
              "size-3 shrink-0 transition-transform",
              !collapsed && "rotate-90",
            )}
          />
        </button>
      </div>
      {!collapsed && (
        <ul
          role="tree"
          tabIndex={0}
          onFocus={handleTreeFocus}
          onKeyDown={handleTreeKeyDown}
          aria-label="Coworkers"
        >
          {entries.map((entry) => (
            <ItemRow
              key={`${entry.owner}:${entry.item.id}`}
              item={entry.item}
              owner={entry.owner}
              groupKey={entry.groupKey}
              projectName={showProjectName ? entry.projectName : undefined}
              depth={0}
              siblings={siblings}
              onNavigate={onNavigate}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

export function ProjectSidebarItems({
  projectId,
  filter = "all",
  projectName,
  onNavigate,
}: {
  projectId: string;
  filter?: "all" | "coworkers" | "non-coworkers";
  projectName?: string;
  onNavigate?: () => void;
}) {
  const groups = experimental_useProjectSidebarItems().filter(
    (group) => group.projectId === projectId,
  );

  return (
    <>
      {groups.map((group, index) => {
        const items =
          filter === "all"
            ? group.items
            : group.items.filter(
                (item) =>
                  isCoworkerItem(item, group.key, 0) ===
                  (filter === "coworkers"),
              );

        if (items.length === 0) return null;

        return (
          <ul
            role="tree"
            tabIndex={0}
            onFocus={handleTreeFocus}
            onKeyDown={handleTreeKeyDown}
            aria-label="Project navigation"
            key={group.key ?? index}
          >
            {items.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                owner={group.key ?? `${projectId}/${index}`}
                groupKey={group.key}
                projectName={projectName}
                depth={0}
                siblings={items}
                onNavigate={onNavigate}
              />
            ))}
          </ul>
        );
      })}
    </>
  );
}
