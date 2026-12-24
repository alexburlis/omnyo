import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { experimental_copyToClipboard, experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { toast } from "sonner";
import { buildSuggestions, type Item, type Suggestion } from "../app-logic.js";
import {
  absoluteTime,
  errorText,
  escapeCssValue,
  relativeTime,
  useIssueMutations,
  useWarmPull,
  useSpawn,
  type LinksMap,
  type ThreadLink,
} from "../data.js";
import {
  importantLabel,
  itemKey,
  repoName,
  type TriageSection,
  type TriagedItem,
} from "../launchpad.js";
import {
  CLOSED_ISSUE_PAGE,
  CLOSED_PR_PAGE,
  ISSUE_PAGE,
  PR_PAGE,
  SYNC_INTERVAL_MINUTES,
} from "../limits.js";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  Avatar,
  ChecksGlyph,
  DiffBar,
  DraftPill,
  itemIsDraft,
  Kbd,
  LabelPill,
  laneClass,
  StateGlyph,
} from "./glyphs.js";
import { StateChangeDialog } from "./item-actions.js";
import { Button } from "@omnyo/shared-ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import {
  ResourceContextMenu,
  ResourceOverflowMenuItems,
  type ResourceOverflowMenuItem,
} from "@omnyo/shared-ui/resource-list";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@omnyo/shared-ui/dialog";
import { Icon } from "@omnyo/shared-ui/icon";
import { Popover, PopoverAnchor, PopoverContent } from "@omnyo/shared-ui/popover";

export const workViews = [
  { id: "open", label: "Open", icon: "GitPullRequest" },
  { id: "launchpad", label: "Launchpad", icon: "Layers" },
  { id: "closed", label: "Recently closed", icon: "Archive" },
] as const satisfies readonly { id: string; label: string; icon: string }[];

export type WorkViewId = (typeof workViews)[number]["id"];

export type WorkType = "all" | "pr" | "issue";

export interface SavedView {
  id: string;
  name: string;
  view: WorkViewId;
  type: WorkType;
  query: string;
  scope: string[];
}

export function inView(view: WorkViewId, entry: TriagedItem): boolean {
  return view === "closed" ? entry.triage.group === "closed" : entry.triage.group !== "closed";
}

function RailButton({
  icon,
  label,
  count,
  selected,
  onSelect,
  children,
}: {
  icon: string;
  label: string;
  count: number;
  selected: boolean;
  onSelect: () => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="group/rail relative">
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          "grid h-7 w-full grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2.5 text-left text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
          selected ? "bg-state-active text-foreground" : "text-foreground hover:bg-state-hover",
        )}
      >
        <Icon
          name={icon}
          aria-hidden="true"
          className={cn("size-3.5", selected ? "text-foreground" : "text-subtle-foreground")}
        />
        <span className="min-w-0 truncate">{label}</span>
        <span className="text-xs tabular-nums text-subtle-foreground">{count}</span>
      </button>
      {children}
    </div>
  );
}

type NamingState = { kind: "idle" } | { kind: "naming"; draft: string };

export function RailViews({
  view,
  counts,
  savedViews,
  savedCounts,
  activeSaved,
  canSave,
  onSelect,
  onApplySaved,
  onSave,
  onDeleteSaved,
}: {
  view: WorkViewId;
  counts: Map<WorkViewId, number>;
  savedViews: SavedView[];
  savedCounts: Map<string, number>;
  activeSaved: string | null;
  canSave: boolean;
  onSelect: (view: WorkViewId) => void;
  onApplySaved: (saved: SavedView) => void;
  onSave: (name: string) => void;
  onDeleteSaved: (id: string) => void;
}) {
  const [namingState, setNamingState] = useState<NamingState>({ kind: "idle" });

  const submit = () => {
    if (namingState.kind !== "naming") return;
    const trimmed = namingState.draft.trim();

    if (trimmed.length === 0) return;
    onSave(trimmed);
    setNamingState({ kind: "idle" });
  };

  return (
    <nav aria-label="Views" className="flex flex-col gap-px px-1.5">
      {workViews.map((entry) => (
        <ResourceContextMenu
          key={entry.id}
          label={entry.label}
          items={[
            {
              label: `Open ${entry.label}`,
              icon: "ArrowUpRight",
              onSelect: () => onSelect(entry.id),
            },
          ]}
        >
          <div>
            <RailButton
              icon={entry.icon}
              label={entry.id === "open" ? "All open" : entry.label}
              count={counts.get(entry.id) ?? 0}
              selected={activeSaved === null && entry.id === view}
              onSelect={() => onSelect(entry.id)}
            />
          </div>
        </ResourceContextMenu>
      ))}
      {savedViews.length > 0 ? (
        <h3 className="flex h-7 items-center px-2.5 pt-2 text-2xs font-semibold uppercase tracking-wider text-subtle-foreground">
          Saved views
        </h3>
      ) : null}
      {savedViews.map((saved) => (
        <ResourceContextMenu
          key={saved.id}
          label={saved.name}
          items={[
            {
              label: "Open view",
              icon: "ArrowUpRight",
              onSelect: () => onApplySaved(saved),
            },
            { kind: "separator" },
            {
              label: "Delete saved view",
              icon: "Trash2",
              tone: "destructive",
              onSelect: () => onDeleteSaved(saved.id),
            },
          ]}
          shouldOpen={(event) =>
            !(event.target instanceof Element && event.target.closest("[data-view-delete]"))
          }
        >
          <div>
            <RailButton
              icon="Star"
              label={saved.name}
              count={savedCounts.get(saved.id) ?? 0}
              selected={activeSaved === saved.id}
              onSelect={() => onApplySaved(saved)}
            >
              <button
                data-view-delete=""
                type="button"
                aria-label={`Delete saved view ${saved.name}`}
                onClick={() => onDeleteSaved(saved.id)}
                className="absolute right-1 top-1/2 grid size-5 -translate-y-1/2 place-items-center rounded bg-sidebar text-subtle-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/rail:opacity-100"
              >
                <Icon name="X" aria-hidden="true" className="size-3" />
              </button>
            </RailButton>
          </div>
        </ResourceContextMenu>
      ))}
      {namingState.kind === "naming" ? (
        <form
          className="px-1 pt-1"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <input
            autoFocus
            aria-label="Saved view name"
            placeholder="Name this view"
            value={namingState.draft}
            onChange={(event) => setNamingState({ kind: "naming", draft: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === "Escape") {
                event.stopPropagation();
                setNamingState({ kind: "idle" });
              }
            }}
            onBlur={() => {
              if (namingState.draft.trim().length === 0) setNamingState({ kind: "idle" });
            }}
            className="h-7 w-full rounded-md border border-border bg-surface-recessed px-2 text-xs text-foreground placeholder:text-subtle-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          />
        </form>
      ) : canSave && activeSaved === null ? (
        <button
          type="button"
          onClick={() => setNamingState({ kind: "naming", draft: "" })}
          className="flex h-7 items-center gap-2 rounded-md px-2.5 text-left text-xs text-muted-foreground hover:bg-state-hover hover:text-foreground"
        >
          <Icon name="Plus" aria-hidden="true" className="size-3.5" />
          Save this view
        </button>
      ) : null}
    </nav>
  );
}

export function RailRepositories({
  repos,
  selected,
  quietCount,
  onToggle,
  onClear,
}: {
  repos: { repo: string; count: number }[];
  selected: string[];
  quietCount: number;
  onToggle: (repo: string) => void;
  onClear: () => void;
}) {
  const [showQuiet, setShowQuiet] = useState(false);
  const visible = showQuiet ? repos : repos.filter((entry) => entry.count > 0);
  const hidden = repos.length - visible.length;

  return (
    <section aria-label="Repositories" className="flex min-h-0 flex-col">
      <div className="flex h-7 items-center justify-between px-4">
        <h2 className="text-2xs font-semibold uppercase tracking-wider text-subtle-foreground">
          Repositories
        </h2>
        {selected.length > 0 ? (
          <button
            type="button"
            className="text-xs text-muted-foreground hover:text-foreground"
            onClick={onClear}
          >
            Clear
          </button>
        ) : (
          <span className="text-xs text-subtle-foreground">
            {repos.reduce((total, entry) => total + entry.count, 0)} open
          </span>
        )}
      </div>
      <ul className="flex flex-col gap-px px-1.5">
        {visible.map(({ repo, count }) => {
          const active = selected.includes(repo.toLowerCase());

          return (
            <ResourceContextMenu
              key={repo}
              label={repo}
              items={[
                {
                  label: active ? "Show all repositories" : "Filter by repository",
                  onSelect: () => onToggle(repo),
                },
                {
                  label: "Copy repository name",
                  icon: "Copy",
                  onSelect: () =>
                    void experimental_copyToClipboard({ text: repo }).then((copied) => {
                      if (!copied) toast.error("Could not copy repository name");
                    }),
                },
              ]}
            >
              <li>
                <button
                  type="button"
                  aria-pressed={active}
                  title={repo}
                  onClick={() => onToggle(repo)}
                  className={cn(
                    "grid h-6 w-full grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center gap-x-2 rounded-md px-2.5 text-left text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    laneClass(repo),
                    active
                      ? "bg-state-active text-foreground"
                      : "text-foreground hover:bg-state-hover",
                  )}
                >
                  <span className="wgh-lane-dot justify-self-center" aria-hidden="true" />
                  <span className="min-w-0 truncate">{repoName(repo)}</span>
                  <span className="tabular-nums text-subtle-foreground">{count}</span>
                </button>
              </li>
            </ResourceContextMenu>
          );
        })}
      </ul>
      {hidden > 0 || (showQuiet && quietCount > 0) ? (
        <button
          type="button"
          className="mx-1.5 h-6 rounded-md pl-8 text-left text-xs text-subtle-foreground hover:text-foreground"
          onClick={() => setShowQuiet((value) => !value)}
        >
          {showQuiet ? "Hide quiet repositories" : `+${hidden} with nothing open`}
        </button>
      ) : null}
    </section>
  );
}

function SuggestionIcon({ suggestion }: { suggestion: Suggestion }) {
  if (suggestion.icon === undefined) return null;

  if (suggestion.icon.kind === "state") {
    return (
      <StateGlyph
        kind={suggestion.icon.itemKind}
        state={suggestion.icon.state}
        className="size-3.5"
      />
    );
  }

  return <Avatar login={suggestion.icon.login} />;
}

export function SearchField({
  value,
  onChange,
  vocab,
  viewer,
  inputRef,
}: {
  value: string;
  onChange: (value: string) => void;
  vocab: { users: string[]; labels: string[]; repos: string[] };
  viewer: string | null;
  inputRef: React.RefObject<HTMLInputElement | null>;
}) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [caret, setCaret] = useState(value.length);
  const [highlight, setHighlight] = useState(0);
  const upToCaret = value.slice(0, caret);
  const tokenStart = upToCaret.lastIndexOf(" ") + 1;
  const token = upToCaret.slice(tokenStart);

  const suggestions = useMemo(
    () => (token.length === 0 ? [] : buildSuggestions(token, vocab, viewer).slice(0, 8)),
    [token, vocab, viewer],
  );

  const active = Math.min(highlight, Math.max(0, suggestions.length - 1));
  const showing = open && suggestions.length > 0;

  useEffect(() => {
    if (showing)
      document.getElementById(`${listId}-${active}`)?.scrollIntoView?.({ block: "nearest" });
  }, [active, listId, showing]);

  const accept = (suggestion: Suggestion) => {
    const next = value.slice(0, tokenStart) + suggestion.insert + value.slice(caret);
    onChange(next);
    const position = tokenStart + suggestion.insert.length;
    setCaret(position);
    setHighlight(0);
    setOpen(false);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(position, position);
    });
  };

  return (
    <div className="relative min-w-0 flex-1">
      <Popover open={showing} onOpenChange={setOpen} presentation="floating">
        <PopoverAnchor asChild>
          <div className="flex h-9 items-center gap-2 rounded-md border border-border bg-background px-3 focus-within:ring-1 focus-within:ring-ring">
            <Icon
              name="Search"
              aria-hidden="true"
              className="size-3.5 shrink-0 text-subtle-foreground"
            />
            <input
              ref={inputRef}
              role="combobox"
              aria-label="Filter work"
              aria-autocomplete="list"
              aria-expanded={showing}
              aria-controls={showing ? listId : undefined}
              aria-activedescendant={showing ? `${listId}-${active}` : undefined}
              value={value}
              placeholder="Search by title, #number, is:pr, author: or label:"
              spellCheck={false}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-subtle-foreground focus:outline-none"
              onChange={(event) => {
                onChange(event.target.value);
                setOpen(true);
                setHighlight(0);
                setCaret(event.target.selectionStart ?? event.target.value.length);
              }}
              onSelect={() => setCaret(inputRef.current?.selectionStart ?? value.length)}
              onFocus={() => setOpen(true)}
              onBlur={() => setOpen(false)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !showing) {
                  if (value.length > 0) onChange("");
                  event.currentTarget.blur();

                  return;
                }

                if (!showing) return;

                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  setHighlight((active + 1) % suggestions.length);
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  setHighlight((active - 1 + suggestions.length) % suggestions.length);
                } else if (event.key === "Enter" || event.key === "Tab") {
                  event.preventDefault();
                  accept(suggestions[active]);
                }
              }}
            />
            {value.length > 0 ? (
              <button
                type="button"
                className="grid size-5 shrink-0 place-items-center rounded text-subtle-foreground hover:bg-state-hover hover:text-foreground"
                aria-label="Clear filter"
                onClick={() => {
                  onChange("");
                  setCaret(0);
                  inputRef.current?.focus();
                }}
              >
                <Icon name="X" aria-hidden="true" className="size-3" />
              </button>
            ) : (
              <Kbd>/</Kbd>
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent
          id={listId}
          role="listbox"
          aria-label="Filter suggestions"
          align="start"
          collisionPadding={8}
          hideWhenDetached
          updatePositionStrategy="always"
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => {
            if (event.target === inputRef.current) event.preventDefault();
          }}
          className="max-h-[min(18rem,var(--radix-popover-content-available-height))] w-(--radix-popover-trigger-width) max-w-(--radix-popover-content-available-width) overflow-y-auto overscroll-contain rounded-md p-1"
        >
          {suggestions.map((suggestion, index) => (
            <div
              key={suggestion.insert}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={cn(
                "flex min-h-8 cursor-pointer items-center gap-2 px-2.5 text-xs",
                index === active ? "bg-accent text-accent-foreground" : "text-popover-foreground",
              )}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => accept(suggestion)}
              onMouseEnter={() => setHighlight(index)}
            >
              <SuggestionIcon suggestion={suggestion} />
              <span className="min-w-0 font-medium [overflow-wrap:anywhere]">
                {suggestion.label}
              </span>
              {suggestion.hint === undefined ? null : (
                <span className="ml-auto shrink-0 pl-4 text-subtle-foreground">
                  {suggestion.hint}
                </span>
              )}
            </div>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}

export function TypeSegments({
  value,
  counts,
  onChange,
}: {
  value: WorkType;
  counts: Record<WorkType, number>;
  onChange: (value: WorkType) => void;
}) {
  const options: { id: WorkType; label: string }[] = [
    { id: "all", label: "All" },
    { id: "pr", label: "Pull requests" },
    { id: "issue", label: "Issues" },
  ];

  return (
    <div
      role="group"
      aria-label="Item type"
      className="flex min-w-0 items-center gap-1 overflow-x-auto"
    >
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          aria-pressed={option.id === value}
          onClick={() => onChange(option.id)}
          className={cn(
            "flex h-9 shrink-0 items-center gap-1.5 border-b-2 px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
            option.id === value
              ? "border-timeline-accent font-semibold text-foreground"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
        >
          {option.id === "all" ? null : (
            <Icon
              name={option.id === "pr" ? "GitPullRequest" : "Circle"}
              aria-hidden="true"
              className="hidden size-4 @[26rem]/wgh-list:block"
            />
          )}
          {option.label}
          <span className="rounded-full bg-state-active px-1.5 text-xs tabular-nums">
            {counts[option.id]}
          </span>
        </button>
      ))}
    </div>
  );
}

const GROUP_TONE: Record<TriageSection["tone"], { icon: string; count: string }> = {
  ready: {
    icon: "text-success-foreground",
    count: "text-foreground",
  },
  blocked: { icon: "text-destructive-text", count: "text-foreground" },
  attention: { icon: "text-warning-text", count: "text-foreground" },
  none: { icon: "text-subtle-foreground", count: "text-muted-foreground" },
};

const GROUP_PREVIEW = 8;

function groupSubtitle(section: TriageSection): string | null {
  const reasons = new Set(section.rows.map((row) => row.triage.reason.toLowerCase()));

  if (section.id === "ready") {
    return section.rows.some((row) => importantLabel(row.item.labels) === "security")
      ? "security first"
      : null;
  }

  if (section.id === "issues") return null;

  if (section.id === "unknown") return "GitHub has not computed mergeability yet";

  if (section.id === "closed") return null;

  return reasons.size > 0 ? [...reasons].slice(0, 2).join(" · ") : null;
}

export function WorkList({
  sections,
  flatRows,
  activeKey,
  collapsed,
  links,
  viewer,
  emptyState,
  heading,
  onMergeAll,
  onToggleGroup,
  onSelect,
  onOpen,
  listRef,
}: {
  sections: TriageSection[];
  flatRows: TriagedItem[] | null;
  activeKey: string | null;
  collapsed: string[];
  links: LinksMap;
  viewer: string | null;
  emptyState: React.ReactNode;
  heading: string;
  onMergeAll?: (pulls: Item[]) => void;
  onToggleGroup: (id: string) => void;
  onSelect: (item: Item) => void;
  onOpen: (item: Item) => void;
  listRef: React.RefObject<HTMLDivElement | null>;
}) {
  const [expanded, setExpanded] = useState<string[]>([]);
  const headingId = useId();

  const [limit, setLimit] = useState(50);

  const groups = useMemo(
    () =>
      sections.map((section) => {
        const isCollapsed = collapsed.includes(section.id);

        const showAll =
          expanded.includes(section.id) ||
          section.rows.length <= GROUP_PREVIEW + 2 ||
          section.rows.findIndex((row) => itemKey(row.item) === activeKey) >= GROUP_PREVIEW;

        const rows = showAll ? section.rows : section.rows.slice(0, GROUP_PREVIEW);

        return { section, rows, isCollapsed, showAll };
      }),
    [sections, collapsed, expanded, activeKey],
  );

  const visibleRows = useMemo(() => {
    if (flatRows === null) return groups.flatMap((group) => (group.isCollapsed ? [] : group.rows));
    const selected = flatRows.findIndex((row) => itemKey(row.item) === activeKey);

    return flatRows.slice(0, Math.max(limit, selected + 1));
  }, [flatRows, groups, limit, activeKey]);

  const focusRow = useCallback(
    (key: string) => {
      requestAnimationFrame(() => {
        listRef.current
          ?.querySelector<HTMLButtonElement>(`[data-row-key="${escapeCssValue(key)}"]`)
          ?.focus({ preventScroll: false });
      });
    },
    [listRef],
  );

  const move = (direction: 1 | -1) => {
    if (visibleRows.length === 0) return;
    const index = visibleRows.findIndex((row) => itemKey(row.item) === activeKey);

    const next =
      index === -1
        ? direction === 1
          ? 0
          : visibleRows.length - 1
        : Math.min(visibleRows.length - 1, Math.max(0, index + direction));

    const target = visibleRows[next];

    if (target === undefined) return;
    onSelect(target.item);
    focusRow(itemKey(target.item));
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      event.defaultPrevented ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    )
      return;

    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      return;

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === "ArrowDown" || event.key === "j") {
      event.preventDefault();
      move(1);
    } else if (event.key === "ArrowUp" || event.key === "k") {
      event.preventDefault();
      move(-1);
    }
  };

  if ((flatRows ?? sections).length === 0) {
    return (
      <div
        ref={listRef}
        className="min-h-0 flex-1 overflow-y-auto"
        role="region"
        aria-labelledby={headingId}
      >
        <h2 id={headingId} className="sr-only">
          {heading}
        </h2>
        {emptyState}
      </div>
    );
  }

  const tabbableKey =
    activeKey !== null && visibleRows.some((row) => itemKey(row.item) === activeKey)
      ? activeKey
      : visibleRows[0] === undefined
        ? null
        : itemKey(visibleRows[0].item);

  const renderRow = (row: TriagedItem) => (
    <WorkRow
      key={itemKey(row.item)}
      entry={row}
      active={itemKey(row.item) === activeKey}
      tabbable={itemKey(row.item) === tabbableKey}
      links={links[itemKey(row.item)]}
      viewer={viewer}
      onSelect={() => onSelect(row.item)}
      onOpen={() => onOpen(row.item)}
    />
  );

  return (
    <div
      ref={listRef}
      className="min-h-0 flex-1 overflow-y-auto pb-2"
      onKeyDown={onKeyDown}
      aria-labelledby={headingId}
      role="region"
    >
      <h2 id={headingId} className="sr-only">
        {heading}
      </h2>
      {flatRows === null ? null : (
        <>
          <ul>{visibleRows.map(renderRow)}</ul>
          {visibleRows.length < flatRows.length && (
            <Button
              className="w-full"
              variant="ghost"
              onClick={() => {
                const next = flatRows[visibleRows.length];
                setLimit(visibleRows.length + 50);

                if (next) focusRow(itemKey(next.item));
              }}
            >
              Show more ({flatRows.length - visibleRows.length} remaining)
            </Button>
          )}
        </>
      )}
      {groups.map(({ section, rows, isCollapsed, showAll }, index) => {
        const tone = GROUP_TONE[section.tone];
        const subtitle = groupSubtitle(section);
        const groupHeadingId = `wgh-group-${section.id}`;

        return (
          <section
            key={section.id}
            aria-labelledby={groupHeadingId}
            className={cn(index > 0 && "border-t border-border-seam")}
          >
            <h3
              id={groupHeadingId}
              className="sticky top-0 z-10 flex items-center bg-background pr-3"
            >
              <button
                type="button"
                aria-expanded={!isCollapsed}
                onClick={() => onToggleGroup(section.id)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowLeft" && !isCollapsed) {
                    event.preventDefault();
                    onToggleGroup(section.id);
                  } else if (event.key === "ArrowRight" && isCollapsed) {
                    event.preventDefault();
                    onToggleGroup(section.id);
                  }
                }}
                className="flex h-7 min-w-0 flex-1 items-center gap-2 pl-1 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <Icon
                  name="ChevronDown"
                  aria-hidden="true"
                  className={cn(
                    "size-3.5 shrink-0 text-subtle-foreground transition-transform duration-(--motion-duration-base) ease-(--motion-ease-smooth) motion-reduce:transition-none",
                    isCollapsed && "-rotate-90",
                  )}
                />
                <Icon
                  name={section.icon}
                  aria-hidden="true"
                  className={cn("size-3.5 shrink-0", tone.icon)}
                />
                <span className="shrink-0 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
                  {section.label}
                </span>
                <span className={cn("shrink-0 text-xs font-medium tabular-nums", tone.count)}>
                  {section.rows.length}
                </span>
                {subtitle === null ? null : (
                  <span className="min-w-0 truncate text-xs text-subtle-foreground">
                    {subtitle}
                  </span>
                )}
              </button>
              {section.id === "ready" && onMergeAll !== undefined && section.rows.length > 1 ? (
                <button
                  type="button"
                  onClick={() => onMergeAll(section.rows.map((row) => row.item))}
                  className="flex h-5 shrink-0 items-center gap-1.5 rounded px-2 text-xs font-medium text-foreground hover:bg-success/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <Icon
                    name="GitMerge"
                    aria-hidden="true"
                    className="size-3.5 text-success-foreground"
                  />
                  Merge all {section.rows.length}…
                </button>
              ) : null}
            </h3>
            {isCollapsed ? null : (
              <ul>
                {rows.map(renderRow)}
                {showAll ? null : (
                  <li>
                    <button
                      type="button"
                      className="flex h-7 w-full items-center gap-1.5 pl-9 text-left text-xs text-subtle-foreground hover:text-foreground"
                      onClick={() => {
                        setExpanded((previous) => [...previous, section.id]);
                        const revealed = section.rows[GROUP_PREVIEW];

                        if (revealed !== undefined) focusRow(itemKey(revealed.item));
                      }}
                    >
                      <Icon name="ChevronDown" aria-hidden="true" className="size-3" />
                      {section.rows.length - GROUP_PREVIEW} more {section.label.toLowerCase()}
                    </button>
                  </li>
                )}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

function WorkRow({
  entry,
  active,
  tabbable,
  links,
  viewer,
  onSelect,
  onOpen,
}: {
  entry: TriagedItem;
  active: boolean;
  tabbable: boolean;
  links: ThreadLink[] | undefined;
  viewer: string | null;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const { item, triage } = entry;
  const navigate = experimental_useAppNavigate();
  const { setAssignees } = useIssueMutations();
  const [assignment, setAssignment] = useState<"assigning" | "unassigning" | null>(null);
  const assigning = useRef(false);
  const [changingState, setChangingState] = useState(false);
  const { spawn, spawningKey } = useSpawn();
  const { warm, cancel } = useWarmPull();
  const open = item.state === "OPEN";
  const pill = importantLabel(item.labels);
  const key = itemKey(item);
  const busy = spawningKey === key;
  const showReason = triage.group === "blocked" || triage.group === "follow-up";
  const agentLabel = item.kind === "pr" ? "Review" : "Work on";
  const assigned = viewer !== null && item.assignees.includes(viewer);

  const sharedItems: ResourceOverflowMenuItem[] = [
    ...(item.kind === "issue"
      ? [
          {
            label: item.state === "OPEN" ? "Close issue…" : "Reopen issue…",
            onSelect: () => setChangingState(true),
          },
        ]
      : []),
    ...(item.kind === "issue" && item.state === "OPEN" && viewer !== null
      ? [
          {
            label: assigned ? "Unassign me" : "Assign to me",
            disabled: assignment !== null,
            onSelect: () => {
              if (assigning.current) return;
              assigning.current = true;
              setAssignment(assigned ? "unassigning" : "assigning");

              const next = assigned
                ? item.assignees.filter((login) => login !== viewer)
                : [...item.assignees, viewer];

              void setAssignees(item.repo, item.number, next)
                .catch((error) => {
                  toast.error(errorText(error));
                })
                .finally(() => {
                  assigning.current = false;
                  setAssignment(null);
                });
            },
          },
        ]
      : []),
    ...(links?.map((link, index) => ({
      label: `Open agent chat${links.length > 1 ? ` ${index + 1}` : ""}`,
      onSelect: () => navigate.toThread(link.threadId),
    })) ?? []),
    ...(item.kind === "issue" || (links?.length ?? 0) > 0 ? [{ kind: "separator" as const }] : []),
    {
      label: "Open on GitHub ↗",
      onSelect: () => navigate.openUrl(item.url),
    },
    {
      label: "Copy link",
      icon: "Copy",
      onSelect: () => {
        void experimental_copyToClipboard({ text: item.url }).then((copied) => {
          if (!copied) toast.error("Could not copy the link");
        });
      },
    },
  ];

  const contextMenuItems: ResourceOverflowMenuItem[] = [
    {
      label: "Inspect",
      icon: "ArrowUpRight",
      onSelect: onOpen,
    },
    { kind: "separator" },
    ...sharedItems,
    {
      label: `Copy #${item.number}`,
      icon: "Copy",
      onSelect: () => {
        void experimental_copyToClipboard({ text: `#${item.number}` }).then((copied) => {
          if (!copied) toast.error("Could not copy the number");
        });
      },
    },
  ];

  return (
    <ResourceContextMenu
      label={`Actions for #${item.number}`}
      items={contextMenuItems}
      shouldOpen={(event) =>
        !(event.target instanceof Element && event.target.closest(".wgh-row-actions"))
      }
    >
      <li
        className="wgh-row grid grid-cols-[1rem_minmax(0,1fr)_auto] items-start gap-x-2.5 border-b border-border-seam px-3 @[36rem]/wgh-list:px-4"
        data-selected={active}
      >
        <StateGlyph
          className="mt-3.5"
          kind={item.kind}
          state={item.state}
          draft={itemIsDraft(item)}
        />
        <button
          type="button"
          data-row-key={key}
          onPointerEnter={() => warm(item)}
          onPointerLeave={cancel}
          onFocus={() => warm(item)}
          onBlur={cancel}
          tabIndex={tabbable ? 0 : -1}
          aria-current={active ? "true" : undefined}
          onClick={onSelect}
          onDoubleClick={onOpen}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              onOpen();
            } else if (event.key === "o" && !event.metaKey && !event.ctrlKey) {
              event.preventDefault();
              navigate.openUrl(item.url);
            }
          }}
          className="group/row flex min-w-0 flex-col gap-1 py-3 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 text-sm font-semibold leading-5 text-foreground [overflow-wrap:anywhere] group-hover/row:text-timeline-accent">
              {item.title}
            </span>
            {item.kind === "pr" && itemIsDraft(item) ? <DraftPill /> : null}
            {pill === null ? null : <LabelPill label={pill} />}
            {assignment ? (
              <span className="text-xs text-muted-foreground" role="status">
                {assignment === "assigning" ? "Assigning…" : "Unassigning…"}
              </span>
            ) : null}
          </span>
          <span className="flex w-full min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs leading-4 text-muted-foreground [overflow-wrap:anywhere]">
            <span className="tabular-nums">#{item.number}</span>
            <span aria-hidden="true">·</span>
            <span title={item.repo}>{item.repo}</span>
            <span aria-hidden="true">·</span>
            <span>
              {item.author.replace(/^app\//u, "") || "Unknown author"} ·{" "}
              {item.createdAt ? "opened" : "updated"}{" "}
              <time
                dateTime={item.createdAt ?? item.updatedAt}
                title={absoluteTime(item.createdAt ?? item.updatedAt)}
              >
                {relativeTime(item.createdAt ?? item.updatedAt)}
              </time>
            </span>
            {showReason && <span className="text-warning-text">{triage.reason}</span>}
          </span>
        </button>
        <span className="mt-3.5 flex items-center gap-3">
          {item.kind === "pr" && open && item.checks && <ChecksGlyph checks={item.checks} />}
          {item.additions !== undefined && item.deletions !== undefined ? (
            <span className="hidden w-12 @[44rem]/wgh-list:flex">
              <DiffBar additions={item.additions} deletions={item.deletions} />
            </span>
          ) : null}
          {item.comments ? (
            <span className="hidden items-center gap-1 text-xs tabular-nums text-muted-foreground @[30rem]/wgh-list:flex">
              <Icon name="MessageSquare" aria-label="Comments" className="size-3.5" />
              {item.comments}
            </span>
          ) : null}
        </span>
        <div className="wgh-row-actions" onClick={(event) => event.stopPropagation()}>
          {links === undefined || links.length === 0 ? null : (
            <Button
              size="icon"
              variant="ghost"
              tabIndex={active ? 0 : -1}
              className="size-6 text-muted-foreground"
              aria-label={`Open agent chat for #${item.number}`}
              onClick={() => navigate.toThread(links[links.length - 1]!.threadId)}
            >
              <Icon name="Bot" aria-hidden="true" className="size-3.5" />
            </Button>
          )}
          {open ? (
            <Button
              size="icon"
              variant="ghost"
              tabIndex={active ? 0 : -1}
              disabled={spawningKey !== null}
              aria-busy={busy}
              className="size-6 text-muted-foreground"
              aria-label={`${agentLabel} ${item.repo}#${item.number} with agent`}
              onClick={() => spawn(item.kind, item.repo, item.number)}
            >
              <Icon
                name={busy ? "Spinner" : "Sparkles"}
                aria-hidden="true"
                className={cn("size-3.5", busy && "animate-spin")}
              />
            </Button>
          ) : null}
          {triage.group === "ready" ? (
            <Button
              size="icon"
              variant="ghost"
              tabIndex={active ? 0 : -1}
              className="size-6 text-success-foreground"
              aria-label={`Merge #${item.number}…`}
              onClick={onOpen}
            >
              <Icon
                name="GitMerge"
                aria-hidden="true"
                className="size-3.5 text-success-foreground"
              />
            </Button>
          ) : null}
          <Button
            size="icon"
            variant="ghost"
            tabIndex={active ? 0 : -1}
            className="size-6 text-muted-foreground"
            aria-label={`Open #${item.number} on GitHub`}
            onClick={() => navigate.openUrl(item.url)}
          >
            <Icon name="ExternalLink" aria-hidden="true" className="size-3.5" />
          </Button>
          <RowMenu
            item={item}
            tabbable={active}
            items={sharedItems}
            changingState={changingState}
            onChangingStateChange={setChangingState}
          />
        </div>
      </li>
    </ResourceContextMenu>
  );
}

function RowMenu({
  item,
  tabbable,
  items,
  changingState,
  onChangingStateChange,
}: {
  item: Item;
  tabbable: boolean;
  items: readonly ResourceOverflowMenuItem[];
  changingState: boolean;
  onChangingStateChange: (open: boolean) => void;
}) {
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            variant="ghost"
            tabIndex={tabbable ? 0 : -1}
            className="size-6 text-muted-foreground"
            aria-label={`Actions for #${item.number}`}
          >
            <Icon name="MoreHorizontal" aria-hidden="true" className="size-3.5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <ResourceOverflowMenuItems items={items} surface="dropdown" />
        </DropdownMenuContent>
      </DropdownMenu>
      {item.kind === "issue" ? (
        <StateChangeDialog
          kind="issue"
          repo={item.repo}
          number={item.number}
          state={item.state}
          open={changingState}
          onOpenChange={onChangingStateChange}
        />
      ) : null}
    </>
  );
}

const shortcuts = [
  [
    "PR list",
    [
      ["Next item", "j", "↓"],
      ["Previous item", "k", "↑"],
      ["Toggle preview", "Space"],
      ["Open review", "Enter"],
      ["Open changed files", "d"],
      ["Open on GitHub", "o"],
      ["Collapse or expand a group", "←", "→"],
      ["Search the list", "/"],
    ],
  ],
  [
    "Full review",
    [
      ["Conversation", "1"],
      ["Files changed", "2", "d"],
      ["Commits", "3"],
      ["Checks", "4"],
    ],
  ],
  [
    "Files changed",
    [
      ["Previous or next file", "[", "]"],
      ["Next open thread", "n"],
      ["Previous open thread", "Shift + N"],
      ["Toggle split view", "s"],
      ["Wrap long lines", "w"],
      ["Fold or unfold file", "x"],
      ["Find file, code or comment", "/"],
    ],
  ],
  [
    "Navigation",
    [
      ["Go back or leave search", "Esc"],
      ["Show shortcuts", "?"],
    ],
  ],
] as const;

export function ShortcutSheet({
  open,
  onOpenChange,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocus: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[80dvh] max-w-sm overflow-y-auto"
        onAfterCloseAutoFocus={restoreFocus}
      >
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>Use these keys outside text fields and menus.</DialogDescription>
        </DialogHeader>
        {shortcuts.map(([title, entries]) => (
          <section key={title}>
            <h3 className="mb-1 text-xs font-semibold text-muted-foreground">{title}</h3>
            <dl className="flex flex-col gap-1.5">
              {entries.map(([action, ...keys]) => (
                <div key={action} className="flex items-center justify-between gap-4 text-sm">
                  <dt>{action}</dt>
                  <dd className="flex shrink-0 gap-1">
                    {keys.map((key) => (
                      <Kbd key={key}>{key}</Kbd>
                    ))}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}

export function StatusBar({
  lastSyncedAt,
  incomplete,
  syncing,
  onSync,
  onShowShortcuts,
}: {
  lastSyncedAt: string | null;
  incomplete: boolean;
  syncing: boolean;
  onSync: () => void;
  onShowShortcuts: () => void;
}) {
  const next =
    lastSyncedAt === null
      ? null
      : new Date(Date.parse(lastSyncedAt) + SYNC_INTERVAL_MINUTES * 60_000).toISOString();

  return (
    <div className="flex h-7 shrink-0 items-center gap-3 overflow-hidden whitespace-nowrap border-t border-border-seam bg-sidebar px-3 text-xs text-subtle-foreground">
      <span className="hidden items-center gap-3 @[36rem]/wgh-list:flex">
        <span className="flex items-center gap-1">
          <Kbd>j</Kbd>
          <Kbd>k</Kbd>
          move
        </span>
        <span className="flex items-center gap-1">
          <Kbd>↵</Kbd>
          open
        </span>
        <span className="flex items-center gap-1">
          <Kbd>o</Kbd>
          GitHub
        </span>
        <span className="flex items-center gap-1">
          <Kbd>/</Kbd>
          search
        </span>
      </span>
      <span className="ml-auto flex items-center gap-1">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="flex h-5 items-center gap-1.5 rounded px-1.5 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
            >
              <span
                aria-hidden="true"
                className={cn("size-1.5 rounded-full", incomplete ? "bg-warning" : "bg-success")}
              />
              {incomplete ? "Sync incomplete" : "Recent cache"}
              <Icon name="Info" aria-hidden="true" className="size-3" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-72">
            <DropdownMenuLabel>What this list covers</DropdownMenuLabel>
            <div className="flex flex-col gap-1.5 px-2 pb-2 text-xs text-muted-foreground">
              <p>
                Per repository: up to {PR_PAGE} open and {CLOSED_PR_PAGE} recently closed pull
                requests, and up to {ISSUE_PAGE} open and {CLOSED_ISSUE_PAGE} closed issues.
              </p>
              <p>
                {lastSyncedAt === null
                  ? "Not synced yet."
                  : `Last synced ${relativeTime(lastSyncedAt)} (${absoluteTime(lastSyncedAt)}).`}{" "}
                Background sync runs every {SYNC_INTERVAL_MINUTES} minutes
                {next === null ? "." : `; next about ${absoluteTime(next)}.`}
              </p>
              {incomplete ? (
                <p className="text-warning-text">
                  Some repositories or machines did not sync, so counts may be missing items.
                </p>
              ) : null}
            </div>
            <DropdownMenuSeparator />
            <DropdownMenuItem disabled={syncing} onSelect={onSync}>
              <Icon name="ArrowReloadHorizontal" aria-hidden="true" className="size-3.5" />
              {syncing ? "Syncing…" : "Sync now"}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <button
          type="button"
          aria-label="Keyboard shortcuts"
          onClick={onShowShortcuts}
          className="grid h-5 place-items-center rounded px-1 hover:bg-state-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <Kbd>?</Kbd>
        </button>
      </span>
    </div>
  );
}

export function usePersistentState<Value>(
  key: string,
  parse: (raw: string) => Value,
  fallback: Value,
): [Value, (value: Value) => void] {
  const [value, setValue] = useState<Value>(() => {
    try {
      const raw = window.localStorage.getItem(key);

      return raw === null ? fallback : parse(raw);
    } catch {
      return fallback;
    }
  });

  const update = useCallback(
    (next: Value) => {
      setValue(next);

      try {
        window.localStorage.setItem(key, JSON.stringify(next));
      } catch {}
    },
    [key],
  );

  return [value, update];
}

export function useSlashFocus(inputRef: React.RefObject<HTMLInputElement | null>) {
  const root = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const node = root.current;

    if (node === null) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (
        node.querySelector("[data-review-workspace]") ||
        event.key !== "/" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      const target = event.target;

      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      )
        return;
      event.preventDefault();
      inputRef.current?.focus();
    };

    node.addEventListener("keydown", onKeyDown);

    return () => node.removeEventListener("keydown", onKeyDown);
  }, [inputRef]);

  return root;
}
