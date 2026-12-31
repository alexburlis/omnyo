import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type UIEvent,
} from "react";
import {
  providerCommandSection,
  type ProviderCommandSection,
} from "@omnyo/server-contract";
import { directoryFromPath } from "@omnyo/thread-view";
import { promptMentionResourceFromSuggestion } from "@/components/promptbox/editor/prompt-editor-serialization";
import {
  PENDING_SKILL_REVISION,
  promptCommandIconName,
} from "@/components/promptbox/mentions/prompt-mention-display";
import { PromptMentionIcon } from "@/components/promptbox/mentions/PromptMentionIcon";
import { shouldLoadMoreCommandResults } from "@/components/promptbox/mentions/mention-menu-scroll";
import { PluginIcon } from "@/components/plugin/PluginIcon";
import { Icon } from "@omnyo/shared-ui/icon";
import { FOCUS_RING_CLASS } from "@omnyo/shared-ui/focus-ring";
import { CONTROL_HOVER_TRANSITION } from "@omnyo/shared-ui/motion";
import { Badge } from "@omnyo/shared-ui/badge";
import { SECTION_TITLE_CLASS } from "@omnyo/shared-ui/section-header";
import { TruncateStart } from "@/components/ui/truncate-start.js";
import { ErrorDetail } from "@/components/ui/error-detail";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  ThreadTitle,
  useThreadTitleDisplayText,
} from "@/components/thread/ThreadTitleMentions";
import {
  EMPTY_ORDERED_MENTION_SUGGESTIONS,
  matchedCommandAuthor,
  type OrderedMentionSuggestions,
  type PromptMentionSuggestion,
  type ProviderCommandSuggestion,
  type ThreadMentionRelation,
  type TypeaheadMenuState,
} from "@omnyo/client-core";
import {
  RECENT_SKILL_WINDOW_MS,
  isRecentUnseenSkill,
  markRecentSkillSeen,
  useSeenRecentSkills,
} from "@/components/promptbox/mentions/recent-skill-seen";
import { CHILD_THREAD_NOUN } from "@/lib/child-thread-copy";

export type TypeaheadSuggestion =
  | PromptMentionSuggestion
  | ProviderCommandSuggestion;

interface MentionMenuProps {
  state: TypeaheadMenuState;
  listboxId?: string;
  optionIdPrefix?: string;
  commandQuery?: string;
  commandErrorMessage?: string | null;
  skillNotice?: string | null | undefined;
  onSkillBack?: (() => void) | undefined;
  onSkillRetry?: (() => void) | undefined;
  mentionErrorMessage?: string | null;
  pickingProject?: boolean;
  selectedIndex: number;
  hasExplicitSelection?: boolean;
  onSelect?: (item: TypeaheadSuggestion) => void;
  onApply: (item: TypeaheadSuggestion) => void;
  onDismiss?: () => void;
  onCommandLoadMore?: () => void;
  findSkills?: { selected: boolean; open(): void; onSelect?: () => void };
}

interface MentionResultsProps {
  pickingProject: boolean;
  results: OrderedMentionSuggestions;
  listboxId?: string;
  optionIdPrefix?: string;
  refreshing: boolean;
  selectedIndex: number;
  onSelect?: (item: TypeaheadSuggestion) => void;
  onApply: (item: TypeaheadSuggestion) => void;
  onDismiss?: () => void;
  itemRefs: React.MutableRefObject<Array<HTMLButtonElement | null>>;
}

interface CommandResultsProps {
  suggestions: readonly ProviderCommandSuggestion[];
  listboxId?: string;
  optionIdPrefix?: string;
  commandQuery: string;
  selectedIndex: number;
  hasExplicitSelection: boolean;
  onSelect?: (item: TypeaheadSuggestion) => void;
  onApply: (item: TypeaheadSuggestion) => void;
  onDismiss?: () => void;
  itemRefs: React.MutableRefObject<Array<HTMLButtonElement | null>>;
}

interface MenuSectionItem<TItem> {
  item: TItem;
  index: number;
}

interface MenuSection<TKind extends string, TItem> {
  kind: TKind;
  label: string;
  items: MenuSectionItem<TItem>[];
}

function groupSections<TKind extends string, TItem>(args: {
  suggestions: readonly TItem[];
  sectionKind: (item: TItem) => TKind;
  sectionLabel: (kind: TKind) => string;
}): MenuSection<TKind, TItem>[] {
  const sectionsByKind = new Map<TKind, MenuSection<TKind, TItem>>();

  for (const [index, item] of args.suggestions.entries()) {
    const kind = args.sectionKind(item);
    const existing = sectionsByKind.get(kind);

    if (existing) {
      existing.items.push({ item, index });
      continue;
    }

    sectionsByKind.set(kind, {
      kind,
      label: args.sectionLabel(kind),
      items: [{ item, index }],
    });
  }

  return [...sectionsByKind.values()];
}

type PathMentionSuggestion = Extract<PromptMentionSuggestion, { kind: "path" }>;

type SecondaryContextKind = "path" | "project";

function getPathSectionLabel(item: PathMentionSuggestion): string {
  if (item.source === "thread-storage") {
    return "Thread storage";
  }

  return "Workspace";
}

const THREAD_MENTION_RELATION_LABEL: Record<ThreadMentionRelation, string> = {
  parent: "parent",
  child: CHILD_THREAD_NOUN,
  "same-parent": "same parent",
  "same-environment": "same environment",
};

const THREAD_MENTION_RELATION_COMPACT_LABEL: Record<
  ThreadMentionRelation,
  string
> = {
  parent: "parent",
  child: CHILD_THREAD_NOUN,
  "same-parent": "same parent",
  "same-environment": "same env",
};

function threadMentionRelationLabel(
  relation: ThreadMentionRelation | null,
): string | null {
  return relation === null ? null : THREAD_MENTION_RELATION_LABEL[relation];
}

function ThreadRelationPill({ relation }: { relation: ThreadMentionRelation }) {
  const label = THREAD_MENTION_RELATION_LABEL[relation];
  const compactLabel = THREAD_MENTION_RELATION_COMPACT_LABEL[relation];

  return (
    <Badge variant="secondary" size="sm">
      {label === compactLabel ? (
        label
      ) : (
        <>
          <span className="@max-[26rem]/mention-menu:hidden">{label}</span>
          <span className="hidden @max-[26rem]/mention-menu:inline">
            {compactLabel}
          </span>
        </>
      )}
    </Badge>
  );
}

function getMentionTitle(item: PromptMentionSuggestion): string {
  if (item.kind === "thread") {
    const title = item.title || item.path;
    const relationLabel = threadMentionRelationLabel(item.relation);

    return [title, item.projectName, relationLabel]
      .filter((part): part is string => part !== undefined && part !== null)
      .join(" · ");
  }

  if (item.kind === "project") {
    return `Project: ${item.name}`;
  }

  if (item.kind === "section") {
    return `Section: ${item.name}`;
  }

  if (item.kind === "plugin") {
    return `${item.providerLabel}: ${item.title}`;
  }

  if (item.kind === "attachment") {
    return `Attachment: ${item.name}`;
  }

  return `${getPathSectionLabel(item)}: ${item.path}`;
}

function getMentionKey(item: PromptMentionSuggestion): string {
  if (item.kind === "path") {
    return JSON.stringify([item.kind, item.source, item.entryKind, item.path]);
  }

  if (item.kind === "plugin") {
    return JSON.stringify([
      item.kind,
      item.pluginId,
      item.providerId,
      item.itemId,
    ]);
  }

  if (item.kind === "thread") {
    return JSON.stringify([item.kind, item.threadId]);
  }

  if (item.kind === "project") {
    return JSON.stringify([item.kind, item.projectId]);
  }

  if (item.kind === "attachment") {
    return JSON.stringify([item.kind, item.path]);
  }

  return JSON.stringify([item.kind, item.sectionId]);
}

type CommandSectionKind = ProviderCommandSection;

function getCommandSectionLabel(kind: CommandSectionKind): string {
  if (kind === "agent-command") {
    return "Commands";
  }

  if (kind === "skill") {
    return "Skills";
  }

  return kind === "project-command" ? "Project commands" : "User commands";
}

const ROW_ICON_CLASS =
  "size-3.5 shrink-0 text-muted-foreground group-data-[selected=true]/menu-item:text-current";

function getCommandIcon(item: ProviderCommandSuggestion): ReactNode {
  if (item.pluginId !== undefined) {
    return (
      <PluginIcon
        pluginId={item.pluginId}
        icon={null}
        className={ROW_ICON_CLASS}
      />
    );
  }

  return (
    <Icon
      name={promptCommandIconName(item)}
      className={ROW_ICON_CLASS}
      aria-hidden
    />
  );
}

function getCommandKey(item: ProviderCommandSuggestion): string {
  return JSON.stringify([
    item.kind,
    item.source,
    item.origin,
    item.pluginId ?? null,
    item.name,
    item.skillSelection?.id,
    item.skillSelection
      ? undefined
      : item.skillChoices?.map((choice) => choice.id),
  ]);
}

export function typeaheadSuggestionKey(item: TypeaheadSuggestion): string {
  return item.kind === "command" ? getCommandKey(item) : getMentionKey(item);
}

function MutedTrailing({ children }: { children: string }) {
  return (
    <span className="truncate text-subtle-foreground [flex-shrink:9999] group-data-[selected=true]/menu-item:text-current">
      {children}
    </span>
  );
}

function MutedTrailingPath({ children }: { children: string }) {
  return (
    <TruncateStart className="text-subtle-foreground [flex-shrink:9999] group-data-[selected=true]/menu-item:text-current">
      {children}
    </TruncateStart>
  );
}

interface SuggestionRowProps {
  index: number;
  optionId?: string;
  selectedIndex: number;
  icon: ReactNode;
  primary: ReactNode;
  trailing: ReactNode;
  badge?: ReactNode;
  highlightUnseen?: boolean;
  onSelect?: () => void;
  onPointerEnter?: () => void;
  title: string;
  onApply: () => void;
  itemRefs: React.MutableRefObject<Array<HTMLButtonElement | null>>;
}

function SuggestionRow({
  index,
  optionId,
  selectedIndex,
  icon,
  primary,
  trailing,
  badge,
  highlightUnseen = false,
  onSelect,
  onPointerEnter,
  title,
  onApply,
  itemRefs,
}: SuggestionRowProps) {
  const isSelected = index === selectedIndex;
  const mouseDownAppliedRef = useRef(false);

  return (
    <button
      ref={(element) => {
        itemRefs.current[index] = element;
      }}
      id={optionId}
      type="button"
      role="option"
      aria-selected={isSelected}
      data-selected={isSelected ? "true" : undefined}
      data-recent-unseen={highlightUnseen ? "true" : undefined}
      onPointerEnter={onPointerEnter}
      onPointerMove={(event) => {
        if (event.pointerType !== "touch" && !isSelected) {
          onSelect?.();
        }
      }}
      onMouseDown={(event) => {
        event.preventDefault();
        mouseDownAppliedRef.current = true;
        onApply();
      }}
      onClick={() => {
        if (mouseDownAppliedRef.current) {
          mouseDownAppliedRef.current = false;

          return;
        }

        onApply();
      }}
      className={cn(
        "group/menu-item w-full scroll-mt-7 rounded-lg px-2 py-1.5 text-left text-xs data-[selected=true]:[&_[data-icon-root]]:text-current",
        CONTROL_HOVER_TRANSITION,
        FOCUS_RING_CLASS,
        isSelected
          ? "bg-(--system-accent) font-medium text-(--system-accent-foreground) shadow-xs"
          : highlightUnseen
            ? "bg-timeline-accent/[0.06] hover:bg-state-hover"
            : "hover:bg-state-hover",
      )}
      title={title}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {icon}
        {typeof primary === "string" ? (
          <span
            className={cn(
              "truncate",
              isSelected ? "text-current" : "text-foreground",
            )}
          >
            {primary}
          </span>
        ) : (
          primary
        )}
        {trailing}
        {badge === undefined ? null : (
          <span className="ml-auto shrink-0">{badge}</span>
        )}
      </div>
    </button>
  );
}

type ThreadMentionSuggestion = Extract<
  PromptMentionSuggestion,
  { kind: "thread" }
>;

function ThreadSuggestionRow({
  item,
  ...rowProps
}: Omit<SuggestionRowProps, "primary" | "title"> & {
  item: ThreadMentionSuggestion;
}) {
  const threadTitle = item.title || "Untitled thread";
  const displayTitle = useThreadTitleDisplayText(threadTitle);
  const isSelected = rowProps.index === rowProps.selectedIndex;

  return (
    <SuggestionRow
      {...rowProps}
      primary={
        <ThreadTitle
          title={threadTitle}
          className={isSelected ? "text-current" : "text-foreground"}
        />
      }
      title={getMentionTitle({ ...item, title: displayTitle })}
    />
  );
}

function CloseSuggestionsButton({ onDismiss }: { onDismiss: () => void }) {
  return (
    <button
      type="button"
      aria-label="Close suggestions"
      onMouseDown={(event) => event.preventDefault()}
      onClick={onDismiss}
      className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-state-hover hover:text-foreground"
    >
      <Icon name="X" className="size-4" aria-hidden />
    </button>
  );
}

function MenuStatusRow({
  children,
  onDismiss,
  className,
  role,
}: {
  children: ReactNode;
  onDismiss?: () => void;
  className?: string;
  role?: "alert" | "status";
}) {
  return (
    <div
      role={role}
      className={cn(
        "text-xs",
        onDismiss
          ? "flex h-11 items-center justify-between pl-3 pr-1"
          : "px-3 py-2",
        className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">{children}</div>
      {onDismiss ? <CloseSuggestionsButton onDismiss={onDismiss} /> : null}
    </div>
  );
}

function MenuSectionHeader({
  label,
  refreshing = false,
  onDismiss,
}: {
  label: string;
  refreshing?: boolean;
  onDismiss?: () => void;
}) {
  return (
    <div
      className={cn(
        "sticky top-0 z-10 bg-popover/90 text-xs text-muted-foreground backdrop-blur-sm",
        onDismiss
          ? "flex h-11 items-center justify-between pl-3 pr-1"
          : "flex items-center px-3 pb-1 pt-1.5",
      )}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <span className={SECTION_TITLE_CLASS}>{label}</span>
        <span
          role="status"
          aria-label={refreshing ? "Updating results" : undefined}
          className={cn("flex", !refreshing && "invisible")}
        >
          <Icon name="Spinner" className="size-3 animate-spin" aria-hidden />
        </span>
      </span>
      {onDismiss ? <CloseSuggestionsButton onDismiss={onDismiss} /> : null}
    </div>
  );
}

function MentionResults({
  pickingProject,
  results,
  listboxId,
  optionIdPrefix,
  refreshing,
  selectedIndex,
  onSelect,
  onApply,
  onDismiss,
  itemRefs,
}: MentionResultsProps) {
  if (results.groups.length === 0) {
    return (
      <MenuStatusRow onDismiss={onDismiss} className="text-muted-foreground">
        {pickingProject ? "No matching projects" : "No matching mentions"}
      </MenuStatusRow>
    );
  }

  return (
    <div
      id={listboxId}
      role="listbox"
      aria-label={pickingProject ? "Projects" : "Mentions"}
      className="pb-1"
    >
      {results.groups.map((group, groupIndex) => (
        <div key={group.key}>
          <MenuSectionHeader
            label={group.label}
            refreshing={groupIndex === 0 && refreshing}
            onDismiss={groupIndex === 0 ? onDismiss : undefined}
          />
          <div className="flex flex-col gap-px px-1">
            {group.suggestions.map((item, itemIndex) => {
              const index = group.startIndex + itemIndex;
              let primary: string;
              let secondaryContext: string | null = null;
              let secondaryContextKind: SecondaryContextKind | null = null;

              if (item.kind === "thread") {
                primary = item.title || "Untitled thread";
                secondaryContext = item.projectName ?? null;
                secondaryContextKind =
                  item.projectName === undefined ? null : "project";
              } else if (item.kind === "project") {
                primary = item.name;
              } else if (item.kind === "section") {
                primary = item.name;
              } else if (item.kind === "attachment") {
                primary = item.name;
              } else if (item.kind === "plugin") {
                primary = item.title;
                secondaryContext = item.subtitle;
                secondaryContextKind =
                  item.subtitle === null ? null : "project";
              } else {
                const directory = directoryFromPath(item.path);
                primary = item.name;
                secondaryContext = directory || null;
                secondaryContextKind = directory ? "path" : null;
              }

              const rowProps = {
                index,
                optionId: optionIdPrefix
                  ? `${optionIdPrefix}-${index}`
                  : undefined,
                selectedIndex,
                icon: (
                  <PromptMentionIcon
                    resource={promptMentionResourceFromSuggestion(item)}
                    className={ROW_ICON_CLASS}
                  />
                ),
                trailing:
                  secondaryContext === null ? null : secondaryContextKind ===
                    "path" ? (
                    <MutedTrailingPath>{secondaryContext}</MutedTrailingPath>
                  ) : (
                    <MutedTrailing>{secondaryContext}</MutedTrailing>
                  ),
                onSelect: () => onSelect?.(item),
                onApply: () => onApply(item),
                itemRefs,
              };

              return item.kind === "thread" ? (
                <ThreadSuggestionRow
                  key={getMentionKey(item)}
                  {...rowProps}
                  item={item}
                  badge={
                    item.relation === null ? undefined : (
                      <ThreadRelationPill relation={item.relation} />
                    )
                  }
                />
              ) : (
                <SuggestionRow
                  key={getMentionKey(item)}
                  {...rowProps}
                  primary={primary}
                  title={getMentionTitle(item)}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function getCommandTitle(item: ProviderCommandSuggestion): string {
  const base = item.description ?? item.name;
  const primaryAuthor = item.authors?.[0];

  return primaryAuthor !== undefined ? `${base} · by ${primaryAuthor}` : base;
}

const PASSIVE_FIRST_ROW_SEEN_MS = 600;

function CommandResults({
  suggestions,
  listboxId,
  optionIdPrefix,
  commandQuery,
  selectedIndex,
  hasExplicitSelection,
  onSelect,
  onApply,
  onDismiss,
  itemRefs,
}: CommandResultsProps) {
  const seenRecentSkills = useSeenRecentSkills();
  const [mountTimeMs] = useState(() => Date.now());

  const prevSoftSelectionRef = useRef<{
    index: number;
    item: ProviderCommandSuggestion | null;
  } | null>(null);

  const selectedItem =
    selectedIndex >= 0 ? (suggestions[selectedIndex] ?? null) : null;

  useEffect(() => {
    const previous = prevSoftSelectionRef.current;
    prevSoftSelectionRef.current = { index: selectedIndex, item: selectedItem };

    const explicitlyNavigated =
      hasExplicitSelection ||
      (previous !== null && previous.index !== selectedIndex);

    if (explicitlyNavigated) {
      if (previous?.item !== null && previous?.item !== undefined) {
        markRecentSkillSeen(previous.item);
      }

      if (selectedItem !== null) {
        markRecentSkillSeen(selectedItem);
      }

      return;
    }

    if (
      selectedIndex === 0 &&
      selectedItem !== null &&
      selectedItem.source === "skill" &&
      selectedItem.installedAt !== undefined &&
      mountTimeMs - selectedItem.installedAt < RECENT_SKILL_WINDOW_MS
    ) {
      const targetItem = selectedItem;

      const timer = setTimeout(() => {
        markRecentSkillSeen(targetItem);
      }, PASSIVE_FIRST_ROW_SEEN_MS);

      return () => clearTimeout(timer);
    }
  }, [hasExplicitSelection, mountTimeMs, selectedIndex, selectedItem]);

  const sections = useMemo(
    () =>
      groupSections({
        suggestions,
        sectionKind: providerCommandSection,
        sectionLabel: getCommandSectionLabel,
      }),
    [suggestions],
  );

  if (sections.length === 0) {
    return null;
  }

  return (
    <div id={listboxId} role="listbox" aria-label="Commands" className="pb-1">
      {sections.map((section, sectionIndex) => (
        <div key={section.kind}>
          <MenuSectionHeader
            label={section.label}
            onDismiss={sectionIndex === 0 ? onDismiss : undefined}
          />
          <div className="flex flex-col gap-px px-1">
            {section.items.map(({ item, index }) => {
              const isUnseen = isRecentUnseenSkill(
                item,
                seenRecentSkills,
                mountTimeMs,
              );

              const matchedAuthor = matchedCommandAuthor(item, commandQuery);

              const rowBadge =
                matchedAuthor !== null || isUnseen ? (
                  <span className="flex items-center gap-1.5">
                    {matchedAuthor !== null ? (
                      <span className="max-w-28 truncate text-subtle-foreground group-data-[selected=true]/menu-item:text-current">
                        {matchedAuthor}
                      </span>
                    ) : null}
                    {isUnseen ? (
                      <span
                        aria-label="Recently installed"
                        className="size-1.5 shrink-0 rounded-full bg-timeline-accent/75 group-data-[selected=true]/menu-item:bg-current"
                      />
                    ) : null}
                  </span>
                ) : undefined;

              return (
                <SuggestionRow
                  key={getCommandKey(item)}
                  index={index}
                  optionId={
                    optionIdPrefix ? `${optionIdPrefix}-${index}` : undefined
                  }
                  selectedIndex={selectedIndex}
                  highlightUnseen={isUnseen}
                  onSelect={() => onSelect?.(item)}
                  onPointerEnter={() => {
                    if (isUnseen) {
                      markRecentSkillSeen(item);
                    }
                  }}
                  icon={getCommandIcon(item)}
                  primary={
                    <span
                      className={cn(
                        "truncate font-mono font-medium",
                        index === selectedIndex
                          ? "text-current"
                          : "text-foreground",
                      )}
                    >
                      {item.skillSelection?.label ?? item.name}
                    </span>
                  }
                  trailing={
                    <>
                      {item.skillSelection ? (
                        item.skillSelection.revision !==
                          PENDING_SKILL_REVISION && (
                          <span className="shrink-0 font-mono text-xs">
                            {item.skillSelection.revision.slice(0, 8)}
                          </span>
                        )
                      ) : item.skillChoices && item.skillChoices.length > 1 ? (
                        <span className="shrink-0 font-medium">
                          {item.skillChoices.length} sources ›
                        </span>
                      ) : null}
                      {item.description !== null ? (
                        <MutedTrailing>{item.description}</MutedTrailing>
                      ) : null}
                      {item.kind === "command" && item.argumentHint !== null ? (
                        <span className="shrink-0 text-subtle-foreground group-data-[selected=true]/menu-item:text-current">
                          {item.argumentHint}
                        </span>
                      ) : null}
                    </>
                  }
                  badge={rowBadge}
                  title={getCommandTitle(item)}
                  onApply={() => {
                    if (isUnseen) {
                      markRecentSkillSeen(item);
                    }

                    onApply(item);
                  }}
                  itemRefs={itemRefs}
                />
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}

function typeaheadResultsLength(state: TypeaheadMenuState): number {
  if (state.trigger === "mention") {
    return state.state.kind === "results"
      ? state.state.results.suggestions.length
      : 0;
  }

  return state.state.kind === "results" ? state.state.suggestions.length : 0;
}

function mentionResults(state: TypeaheadMenuState): OrderedMentionSuggestions {
  return state.trigger === "mention" && state.state.kind === "results"
    ? state.state.results
    : EMPTY_ORDERED_MENTION_SUGGESTIONS;
}

function mentionResultsRefreshing(state: TypeaheadMenuState): boolean {
  return (
    state.trigger === "mention" &&
    state.state.kind === "results" &&
    state.state.refreshing
  );
}

function commandSuggestions(
  state: TypeaheadMenuState,
): readonly ProviderCommandSuggestion[] {
  return state.trigger === "command" && state.state.kind === "results"
    ? state.state.suggestions
    : [];
}

export function MentionMenu({
  state,
  listboxId,
  optionIdPrefix,
  commandQuery = "",
  commandErrorMessage,
  skillNotice,
  onSkillBack,
  onSkillRetry,
  mentionErrorMessage,
  pickingProject = false,
  selectedIndex,
  hasExplicitSelection = false,
  onSelect,
  onApply,
  onDismiss,
  onCommandLoadMore,
  findSkills,
}: MentionMenuProps) {
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const findSkillsMouseDownRef = useRef(false);
  const allCommands = commandSuggestions(state);
  const [page, setPage] = useState({ items: allCommands, count: 40 });

  const visibleCount = Math.max(
    selectedIndex + 1,
    page.items === allCommands ? page.count : 40,
  );

  const visibleCommands = useMemo(
    () => allCommands.slice(0, visibleCount),
    [allCommands, visibleCount],
  );

  const handleScroll = useCallback(
    (event: UIEvent<HTMLDivElement>) => {
      const target = event.currentTarget;

      if (
        shouldLoadMoreCommandResults({
          trigger: state.trigger,
          scrollHeight: target.scrollHeight,
          scrollTop: target.scrollTop,
          clientHeight: target.clientHeight,
        })
      ) {
        if (state.trigger === "command")
          setPage({ items: allCommands, count: visibleCount + 40 });
        onCommandLoadMore?.();
      }
    },
    [onCommandLoadMore, state.trigger, allCommands, visibleCount],
  );

  const innerState = state.state;
  const resultsLength = typeaheadResultsLength(state);

  useEffect(() => {
    itemRefs.current = itemRefs.current.slice(0, resultsLength);
  }, [resultsLength]);

  useEffect(() => {
    if (resultsLength === 0) return;
    const selectedItem = itemRefs.current[selectedIndex];

    if (!selectedItem) return;
    selectedItem.scrollIntoView({ block: "nearest" });
  }, [resultsLength, selectedIndex]);

  return (
    <div className="@container/mention-menu flex max-h-(--promptbox-typeahead-max-height) flex-col overflow-hidden rounded-xl text-popover-foreground">
      <div className="max-h-48 min-h-0 overflow-y-auto" onScroll={handleScroll}>
        {state.trigger === "command" && skillNotice ? (
          <div
            className="flex items-center gap-2 px-3 py-2 text-sm text-muted-foreground"
            role="status"
            aria-live="polite"
          >
            {onSkillBack ? (
              <button
                type="button"
                className="shrink-0 text-foreground hover:underline"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onSkillBack}
              >
                ← Back
              </button>
            ) : null}
            <span className="min-w-0 break-words">
              {!onSkillBack &&
              visibleCommands.length === 0 &&
              state.state.kind === "results" &&
              !state.state.isUpdating ? (
                <span className="block font-medium text-foreground">
                  {onSkillRetry
                    ? "No matches in available sources"
                    : "No available matches"}
                </span>
              ) : null}
              {skillNotice}
            </span>
            {onSkillRetry ? (
              <button
                type="button"
                className="ml-auto shrink-0 text-foreground hover:underline"
                onMouseDown={(event) => event.preventDefault()}
                onClick={onSkillRetry}
              >
                Retry
              </button>
            ) : null}
          </div>
        ) : null}
        {state.trigger === "command" &&
        innerState.kind === "results" &&
        commandErrorMessage ? (
          <MenuStatusRow className="text-muted-foreground">
            {commandErrorMessage}
          </MenuStatusRow>
        ) : null}
        {state.trigger === "command" &&
        state.state.kind === "results" &&
        state.state.isUpdating ? (
          <MenuStatusRow className="text-muted-foreground">
            <Icon
              name="Spinner"
              className="size-3.5 shrink-0 animate-spin text-subtle-foreground"
              aria-hidden="true"
            />
            <span>Some commands are not ready yet.</span>
            <span className="truncate text-subtle-foreground">
              They appear here once they load.
            </span>
          </MenuStatusRow>
        ) : null}
        {innerState.kind === "hint" ? (
          <MenuStatusRow
            onDismiss={onDismiss}
            className="text-muted-foreground"
          >
            <Icon
              name="Search"
              className="size-3.5 shrink-0 text-subtle-foreground"
              aria-hidden="true"
            />
            <span>Type to search mentions</span>
          </MenuStatusRow>
        ) : innerState.kind === "loading" ? (
          <MenuStatusRow
            onDismiss={onDismiss}
            className="text-muted-foreground"
          >
            <Icon
              name="Spinner"
              className="size-3.5 shrink-0 animate-spin text-subtle-foreground"
              aria-hidden="true"
            />
            {state.trigger === "command" ? (
              <>
                <span>Some commands are not ready yet.</span>
                <span className="truncate text-subtle-foreground">
                  They appear here once they load.
                </span>
              </>
            ) : (
              <span>
                {pickingProject ? "Loading projects…" : "Searching mentions…"}
              </span>
            )}
          </MenuStatusRow>
        ) : innerState.kind === "error" ? (
          <MenuStatusRow
            role="alert"
            onDismiss={onDismiss}
            className="h-auto min-h-11 py-1.5 text-destructive-text"
          >
            <Icon
              name="AlertCircle"
              className="size-3.5 shrink-0 self-start mt-0.5"
              aria-hidden="true"
            />
            <div className="flex min-w-0 flex-col gap-1">
              <span>
                {state.trigger === "command"
                  ? "Couldn’t load commands."
                  : pickingProject
                    ? "Couldn’t load projects."
                    : "Couldn’t search mentions."}
              </span>
              {state.trigger === "command" && commandErrorMessage ? (
                <ErrorDetail text={commandErrorMessage} />
              ) : null}
              {state.trigger !== "command" && mentionErrorMessage ? (
                <ErrorDetail text={mentionErrorMessage} />
              ) : null}
            </div>
          </MenuStatusRow>
        ) : state.trigger === "command" ? (
          visibleCommands.length === 0 &&
          findSkills &&
          state.state.kind === "results" &&
          !state.state.isUpdating &&
          !commandErrorMessage &&
          !skillNotice ? (
            <MenuStatusRow className="text-muted-foreground">
              {commandQuery.trim().length > 0
                ? `No installed skills matching “${commandQuery.trim()}”`
                : "No installed commands or skills"}
            </MenuStatusRow>
          ) : (
            <CommandResults
              suggestions={visibleCommands}
              listboxId={listboxId}
              optionIdPrefix={optionIdPrefix}
              commandQuery={commandQuery}
              selectedIndex={selectedIndex}
              hasExplicitSelection={hasExplicitSelection}
              onSelect={onSelect}
              onApply={onApply}
              itemRefs={itemRefs}
              onDismiss={onDismiss}
            />
          )
        ) : (
          <MentionResults
            pickingProject={pickingProject}
            results={mentionResults(state)}
            listboxId={listboxId}
            optionIdPrefix={optionIdPrefix}
            refreshing={mentionResultsRefreshing(state)}
            selectedIndex={selectedIndex}
            onSelect={onSelect}
            onApply={onApply}
            itemRefs={itemRefs}
            onDismiss={onDismiss}
          />
        )}
      </div>
      {findSkills ? (
        <div className="shrink-0 border-t border-border p-1">
          <button
            type="button"
            aria-label="Find skills"
            aria-current={findSkills.selected || undefined}
            data-selected={findSkills.selected ? "true" : undefined}
            className={cn(
              "group/menu-item flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs data-[selected=true]:[&_[data-icon-root]]:text-current",
              CONTROL_HOVER_TRANSITION,
              FOCUS_RING_CLASS,
              findSkills.selected
                ? "bg-(--system-accent) font-medium text-(--system-accent-foreground) shadow-xs"
                : "text-foreground hover:bg-state-hover",
            )}
            onPointerMove={(event) => {
              if (event.pointerType !== "touch" && !findSkills.selected) {
                findSkills.onSelect?.();
              }
            }}
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => {
              if (event.button !== 0) return;
              event.preventDefault();
              findSkillsMouseDownRef.current = true;
              findSkills.open();
            }}
            onClick={() => {
              if (findSkillsMouseDownRef.current) {
                findSkillsMouseDownRef.current = false;

                return;
              }

              findSkills.open();
            }}
          >
            <Icon
              name="Search"
              className="size-3.5 shrink-0 text-muted-foreground group-data-[selected=true]/menu-item:text-current"
              aria-hidden="true"
            />
            <span>Find skills</span>
            {commandQuery.trim().length > 0 ? (
              <span className="truncate text-subtle-foreground group-data-[selected=true]/menu-item:text-current">
                for “{commandQuery.trim()}”
              </span>
            ) : null}
          </button>
        </div>
      ) : null}
    </div>
  );
}
