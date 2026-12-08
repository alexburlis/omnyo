import { useId, type KeyboardEvent, type ReactNode, type Ref } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  SECTION_COUNT_CLASS,
  SECTION_TITLE_CLASS,
} from "@/components/ui/section-header";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { TASK_PRIORITIES } from "../../shared/contract";
import { displayName } from "../../shared/display-name";
import type { WorkMember } from "../../shared/work-contract";
import { WORK_STAGES } from "../../work/stage";
import { WORK_COPY, WORK_STAGE_NAMES, filtersLabel } from "./copy";
import { WORK_FOCUS_SCOPE_CLASS, WORK_OUTLINE_SOLID_CLASS } from "./focus";
import {
  EMPTY_FILTERS,
  NO_MILESTONE,
  NO_OWNER,
  WORK_SEARCH_LIMIT,
  WORK_SIGNAL_FILTERS,
  activeFilterCount,
  toggleValue,
  type WorkFilters,
  type WorkSignalFilter,
} from "./model";
import {
  toggleStage,
  type WorkGrouping,
  type WorkViewPreference,
} from "./preferences";

export type WorkLayout = "board" | "list";

const LAYOUTS = [
  { value: "board", label: WORK_COPY.board },
  { value: "list", label: WORK_COPY.list },
] as const;

const DENSITIES = [
  { value: "comfortable", label: WORK_COPY.comfortable },
  { value: "compact", label: WORK_COPY.compact },
] as const;

const SORTS = [
  { value: "priority", label: WORK_COPY.priority },
  { value: "recent", label: WORK_COPY.recentActivity },
] as const;

const GROUPINGS = [
  { value: "none", label: WORK_COPY.groupNone },
  { value: "milestone", label: WORK_COPY.milestone },
  { value: "project", label: WORK_COPY.project },
  { value: "owner", label: WORK_COPY.owner },
] as const satisfies ReadonlyArray<{ value: WorkGrouping; label: string }>;

/** Segment values are strings; `all` stands for the window without a cutoff. */
const WINDOWS = [
  { value: "7", label: WORK_COPY.sevenDays },
  { value: "30", label: WORK_COPY.thirtyDays },
  { value: "all", label: WORK_COPY.allTime },
] as const;

const windowValue = (days: WorkViewPreference["windowDays"]) =>
  days === null ? "all" : days === 30 ? "30" : "7";

const windowDays = (
  value: (typeof WINDOWS)[number]["value"],
): WorkViewPreference["windowDays"] =>
  value === "all" ? null : value === "30" ? 30 : 7;

/** A scoped project's milestones for the Milestone filter group. */
export interface FilterMilestone {
  id: string;
  name: string;
}

const SIGNAL_LABELS: Record<WorkSignalFilter, string> = {
  needs_me: WORK_COPY.needsMe,
  failing_checks: WORK_COPY.failingChecks,
  chat_running: WORK_COPY.chatRunningFilter,
  waiting_on_release: WORK_COPY.waitingOnRelease,
};

/** Touch targets stay at least 36 px; the shared `sm` sizes stop at 32 px. */
const COARSE_TARGET_CLASS = "pointer-coarse:h-9";

const COARSE_ICON_CLASS = "pointer-coarse:size-9";

/** The track insets its segments by 2 px on each side. */
const COARSE_SEGMENT_CLASS = "pointer-coarse:h-10";

export interface ScopeChip {
  key: string;
  label: string;
  color: string | null;
  removeLabel: string;
  onRemove: () => void;
}

function FilterOption({
  checked,
  label,
  onToggle,
}: {
  checked: boolean;
  label: string;
  onToggle: () => void;
}) {
  return (
    <label className="flex min-h-7 cursor-default items-center gap-2 rounded-md px-2 text-sm hover:bg-state-hover pointer-coarse:min-h-9">
      <Checkbox checked={checked} onCheckedChange={onToggle} />
      <span className="min-w-0 truncate">{label}</span>
    </label>
  );
}

function FilterGroup({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();

  return (
    <div role="group" aria-labelledby={id} className="px-1 py-1.5">
      <div id={id} className={cn(SECTION_TITLE_CLASS, "px-2 pb-1")}>
        {title}
      </div>
      {children}
    </div>
  );
}

function FiltersPopover({
  filters,
  onFiltersChange,
  members,
  milestones,
  iconOnly,
}: {
  filters: WorkFilters;
  onFiltersChange: (filters: WorkFilters) => void;
  members: readonly WorkMember[];
  /** Null hides the Milestone group: the view has no project scope or the project has no milestones. */
  milestones: readonly FilterMilestone[] | null;
  iconOnly: boolean;
}) {
  const active = activeFilterCount(filters);

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={iconOnly ? "icon-sm" : "sm"}
          aria-label={filtersLabel(active)}
          className={cn(
            iconOnly ? cn(COARSE_ICON_CLASS, "relative") : COARSE_TARGET_CLASS,
            WORK_OUTLINE_SOLID_CLASS,
          )}
        >
          <Icon name="FilterHorizontal" aria-hidden="true" />
          {iconOnly ? null : WORK_COPY.filters}
          {active > 0 ? (
            <span
              aria-hidden="true"
              className={cn(
                SECTION_COUNT_CLASS,
                iconOnly && "absolute -right-1.5 -top-1.5",
              )}
            >
              {active}
            </span>
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className={cn("w-64 p-0", WORK_FOCUS_SCOPE_CLASS)}
        data-work-popover="filters"
      >
        <div className="max-h-[min(28rem,var(--radix-popover-content-available-height))] overflow-y-auto">
          <FilterGroup title={WORK_COPY.owner}>
            {[
              ...members.map((member) => ({
                value: member.userId,
                label: member.displayName,
              })),
              { value: NO_OWNER, label: WORK_COPY.noOwner },
            ].map((option) => (
              <FilterOption
                key={option.value}
                label={option.label}
                checked={filters.owners.includes(option.value)}
                onToggle={() =>
                  onFiltersChange({
                    ...filters,
                    owners: toggleValue(filters.owners, option.value),
                  })
                }
              />
            ))}
          </FilterGroup>
          <FilterGroup title={WORK_COPY.priority}>
            {TASK_PRIORITIES.map((priority) => (
              <FilterOption
                key={priority}
                label={displayName(priority)}
                checked={filters.priorities.includes(priority)}
                onToggle={() =>
                  onFiltersChange({
                    ...filters,
                    priorities: toggleValue(filters.priorities, priority),
                  })
                }
              />
            ))}
          </FilterGroup>
          <FilterGroup title={WORK_COPY.signal}>
            {WORK_SIGNAL_FILTERS.map((signal) => (
              <FilterOption
                key={signal}
                label={SIGNAL_LABELS[signal]}
                checked={filters.signals.includes(signal)}
                onToggle={() =>
                  onFiltersChange({
                    ...filters,
                    signals: toggleValue(filters.signals, signal),
                  })
                }
              />
            ))}
          </FilterGroup>
          {milestones !== null && milestones.length > 0 ? (
            <FilterGroup title={WORK_COPY.milestone}>
              {[
                ...milestones.map((milestone) => ({
                  value: milestone.id,
                  label: milestone.name,
                })),
                { value: NO_MILESTONE, label: WORK_COPY.noMilestone },
              ].map((option) => (
                <FilterOption
                  key={option.value}
                  label={option.label}
                  checked={filters.milestones.includes(option.value)}
                  onToggle={() =>
                    onFiltersChange({
                      ...filters,
                      milestones: toggleValue(filters.milestones, option.value),
                    })
                  }
                />
              ))}
            </FilterGroup>
          ) : null}
        </div>
        <div className="border-t border-border-hairline p-1.5">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={active === 0}
            className={WORK_OUTLINE_SOLID_CLASS}
            onClick={() => onFiltersChange(EMPTY_FILTERS)}
          >
            {WORK_COPY.clearFilters}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function DisplaySection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const id = useId();

  return (
    <div role="group" aria-labelledby={id} className="flex flex-col gap-1.5">
      <span id={id} className={SECTION_TITLE_CLASS}>
        {title}
      </span>
      {children}
    </div>
  );
}

function StageSwitch({
  stage,
  preference,
  onPreferenceChange,
}: {
  stage: (typeof WORK_STAGES)[number];
  preference: WorkViewPreference;
  onPreferenceChange: (preference: WorkViewPreference) => void;
}) {
  const id = useId();
  const shown = preference.stages.includes(stage);
  const locked = shown && preference.stages.length === 1;

  return (
    <div className="flex min-h-7 items-center gap-2 rounded-md px-2 text-sm pointer-coarse:min-h-9">
      <label htmlFor={id} className="min-w-0 flex-1 truncate">
        {WORK_STAGE_NAMES[stage]}
      </label>
      <Switch
        id={id}
        checked={shown}
        disabled={locked}
        title={locked ? WORK_COPY.lastStage : undefined}
        onCheckedChange={() =>
          onPreferenceChange(toggleStage(preference, stage))
        }
        className={WORK_OUTLINE_SOLID_CLASS}
      />
    </div>
  );
}

export function DisplayPopover({
  preference,
  onPreferenceChange,
  onPreferenceReset,
  layout,
  onLayoutChange,
  iconOnly,
  defaultOpen,
}: {
  preference: WorkViewPreference;
  onPreferenceChange: (preference: WorkViewPreference) => void;
  onPreferenceReset: () => void;
  layout: WorkLayout;
  onLayoutChange: (layout: WorkLayout) => void;
  iconOnly: boolean;
  /** Stories open it on load. */
  defaultOpen?: boolean;
}) {
  return (
    <Popover defaultOpen={defaultOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size={iconOnly ? "icon-sm" : "sm"}
          aria-label={WORK_COPY.display}
          className={cn(
            iconOnly ? COARSE_ICON_CLASS : COARSE_TARGET_CLASS,
            WORK_OUTLINE_SOLID_CLASS,
          )}
        >
          <Icon name="SlidersHorizontal" aria-hidden="true" />
          {iconOnly ? null : WORK_COPY.display}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className={cn("w-72 p-0", WORK_FOCUS_SCOPE_CLASS)}
        data-work-popover="display"
      >
        <div className="flex max-h-[min(36rem,var(--radix-popover-content-available-height))] flex-col gap-3 overflow-y-auto p-3">
          {iconOnly ? (
            <DisplaySection title={WORK_COPY.layout}>
              <SegmentedControl
                ariaLabel={WORK_COPY.layout}
                size="sm"
                fullWidth
                options={LAYOUTS}
                value={layout}
                onValueChange={onLayoutChange}
                className={COARSE_SEGMENT_CLASS}
              />
            </DisplaySection>
          ) : null}
          <DisplaySection title={WORK_COPY.stages}>
            <div className="-mx-2 flex flex-col">
              {WORK_STAGES.map((stage) => (
                <StageSwitch
                  key={stage}
                  stage={stage}
                  preference={preference}
                  onPreferenceChange={onPreferenceChange}
                />
              ))}
            </div>
          </DisplaySection>
          <DisplaySection title={WORK_COPY.groupBy}>
            <SegmentedControl
              ariaLabel={WORK_COPY.groupBy}
              size="sm"
              fullWidth
              options={GROUPINGS}
              value={preference.grouping}
              onValueChange={(grouping) =>
                onPreferenceChange({ ...preference, grouping })
              }
              className={COARSE_SEGMENT_CLASS}
            />
          </DisplaySection>
          <DisplaySection title={WORK_COPY.sort}>
            <SegmentedControl
              ariaLabel={WORK_COPY.sort}
              size="sm"
              fullWidth
              options={SORTS}
              value={preference.sort}
              onValueChange={(sort) =>
                onPreferenceChange({ ...preference, sort })
              }
              className={COARSE_SEGMENT_CLASS}
            />
          </DisplaySection>
          <DisplaySection title={WORK_COPY.mergedAndLive}>
            <SegmentedControl
              ariaLabel={WORK_COPY.mergedAndLive}
              size="sm"
              fullWidth
              options={WINDOWS}
              value={windowValue(preference.windowDays)}
              onValueChange={(value) =>
                onPreferenceChange({
                  ...preference,
                  windowDays: windowDays(value),
                })
              }
              className={COARSE_SEGMENT_CLASS}
            />
          </DisplaySection>
          <DisplaySection title={WORK_COPY.density}>
            <SegmentedControl
              ariaLabel={WORK_COPY.density}
              size="sm"
              fullWidth
              options={DENSITIES}
              value={preference.density}
              onValueChange={(density) =>
                onPreferenceChange({ ...preference, density })
              }
              className={COARSE_SEGMENT_CLASS}
            />
          </DisplaySection>
        </div>
        <div className="flex items-center gap-2 border-t border-border-hairline p-1.5 pl-3">
          <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
            {WORK_COPY.savedForView}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className={WORK_OUTLINE_SOLID_CLASS}
            onClick={onPreferenceReset}
          >
            {WORK_COPY.resetDisplay}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SearchField({
  value,
  onChange,
  onEscapeToBoard,
  inputRef,
  wide,
  autoFocus = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onEscapeToBoard: () => void;
  inputRef?: Ref<HTMLInputElement>;
  wide: boolean;
  autoFocus?: boolean;
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();

    if (value !== "") onChange("");
    else onEscapeToBoard();
  };

  return (
    <div
      className={cn(
        "relative shrink-0",
        wide ? "w-full" : "w-36 @[1040px]:w-48",
      )}
    >
      <Icon
        name="Search"
        aria-hidden="true"
        className="pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        ref={inputRef}
        type="search"
        value={value}
        aria-label={WORK_COPY.searchLabel}
        aria-keyshortcuts="/"
        maxLength={WORK_SEARCH_LIMIT}
        autoFocus={autoFocus}
        placeholder={WORK_COPY.search}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        className="text-ellipsis pl-7 pr-2 pointer-coarse:pl-8 pointer-coarse:pr-3 text-xs [&::-webkit-search-cancel-button]:hidden"
      />
    </div>
  );
}

export interface WorkHeaderProps {
  title: string;
  countLabel: string | null;
  chips: readonly ScopeChip[];
  search: string;
  onSearchChange: (value: string) => void;
  searchRef?: Ref<HTMLInputElement>;
  searchOpen: boolean;
  onSearchOpenChange: (open: boolean) => void;
  onSearchEscapeToBoard: () => void;
  filters: WorkFilters;
  onFiltersChange: (filters: WorkFilters) => void;
  members: readonly WorkMember[];
  milestones: readonly FilterMilestone[] | null;
  preference: WorkViewPreference;
  onPreferenceChange: (preference: WorkViewPreference) => void;
  onPreferenceReset: () => void;
  layout: WorkLayout;
  onLayoutChange: (layout: WorkLayout) => void;
  compact: boolean;
  onNewItem: () => void;
}

export function WorkHeader({
  title,
  countLabel,
  chips,
  search,
  onSearchChange,
  searchRef,
  searchOpen,
  onSearchOpenChange,
  onSearchEscapeToBoard,
  filters,
  onFiltersChange,
  members,
  milestones,
  preference,
  onPreferenceChange,
  onPreferenceReset,
  layout,
  onLayoutChange,
  compact,
  onNewItem,
}: WorkHeaderProps) {
  const showSearchRow = compact && (searchOpen || search !== "");

  return (
    <>
      <header
        className={cn(
          "flex h-12 shrink-0 items-center gap-2 border-b border-border-hairline bg-background",
          compact ? "px-3" : "px-4",
        )}
        data-work-header=""
      >
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <h1 className="min-w-0 truncate text-sm font-semibold">{title}</h1>
          {countLabel === null ? null : (
            <span
              className={cn(
                "shrink-0 text-xs tabular-nums text-muted-foreground",
                !compact && "hidden @[800px]:inline",
              )}
            >
              {countLabel}
            </span>
          )}
          {chips.length > 0 ? (
            <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
              {chips.map((chip) => (
                <span
                  key={chip.key}
                  className="inline-flex h-6 min-w-0 shrink items-center gap-1.5 rounded-md border border-border pl-2 text-xs text-foreground pointer-coarse:h-9"
                >
                  {chip.color === null ? null : (
                    <span
                      aria-hidden="true"
                      className="size-2 shrink-0 rounded-[2px]"
                      style={{ backgroundColor: chip.color }}
                    />
                  )}
                  <span className="min-w-0 truncate">{chip.label}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label={chip.removeLabel}
                    onClick={chip.onRemove}
                    className={cn(
                      "mr-0.5 shrink-0 text-muted-foreground",
                      WORK_OUTLINE_SOLID_CLASS,
                    )}
                  >
                    <Icon name="X" aria-hidden="true" />
                  </Button>
                </span>
              ))}
            </div>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {compact ? (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={WORK_COPY.openSearch}
              aria-expanded={showSearchRow}
              onClick={() => onSearchOpenChange(!showSearchRow)}
              className={cn(COARSE_ICON_CLASS, WORK_OUTLINE_SOLID_CLASS)}
            >
              <Icon name="Search" aria-hidden="true" />
            </Button>
          ) : (
            <SearchField
              value={search}
              onChange={onSearchChange}
              onEscapeToBoard={onSearchEscapeToBoard}
              inputRef={searchRef}
              wide={false}
            />
          )}
          <FiltersPopover
            filters={filters}
            onFiltersChange={onFiltersChange}
            members={members}
            milestones={milestones}
            iconOnly={compact}
          />
          <DisplayPopover
            preference={preference}
            onPreferenceChange={onPreferenceChange}
            onPreferenceReset={onPreferenceReset}
            layout={layout}
            onLayoutChange={onLayoutChange}
            iconOnly={compact}
          />
          {compact ? null : (
            <SegmentedControl
              ariaLabel={WORK_COPY.layout}
              size="sm"
              options={LAYOUTS}
              value={layout}
              onValueChange={onLayoutChange}
              className={COARSE_SEGMENT_CLASS}
            />
          )}
          <Button
            type="button"
            size="sm"
            onClick={onNewItem}
            className={cn(COARSE_TARGET_CLASS, WORK_OUTLINE_SOLID_CLASS)}
          >
            {WORK_COPY.newItem}
          </Button>
        </div>
      </header>
      {showSearchRow ? (
        <div className="shrink-0 border-b border-border-hairline px-3 py-2">
          <SearchField
            value={search}
            onChange={onSearchChange}
            onEscapeToBoard={() => {
              onSearchOpenChange(false);
              onSearchEscapeToBoard();
            }}
            inputRef={searchRef}
            wide
            autoFocus
          />
        </div>
      ) : null}
    </>
  );
}
