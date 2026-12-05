import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import { TASK_PRIORITIES, type TaskPriority } from "../../shared/contract";
import type { WorkMember } from "../../shared/work-contract";
import { displayName } from "../../shared/display-name";
import { WORK_COPY, itemsCountLabel } from "./copy";
import { WorkGlyph } from "./icons";

export interface WorkFilters {
  owners: string[];
  priorities: TaskPriority[];
}

export type WorkSort = "recent" | "priority";

interface WorkTopBarProps {
  title: string;
  layout: "board" | "list";
  onLayoutChange(layout: "board" | "list"): void;
  earlier: boolean;
  onEarlierChange(earlier: boolean): void;
  itemCount: number;
  filters: WorkFilters;
  onFiltersChange(filters: WorkFilters): void;
  sort: WorkSort;
  onSortChange(sort: WorkSort): void;
  members: WorkMember[];
}

const layouts = [
  { value: "board", label: WORK_COPY.board },
  { value: "list", label: WORK_COPY.list },
] as const;

const sorts = [
  { value: "recent", label: WORK_COPY.recentActivity },
  { value: "priority", label: WORK_COPY.priority },
] as const;

function toggle<T>(values: T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((item) => item !== value)
    : [...values, value];
}

export function WorkTopBar({
  title,
  layout,
  onLayoutChange,
  earlier,
  onEarlierChange,
  itemCount,
  filters,
  onFiltersChange,
  sort,
  onSortChange,
  members,
}: WorkTopBarProps) {
  return (
    <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-border-hairline bg-background px-4 py-2 text-sm">
      <h1 className="mr-2 truncate text-sm font-semibold">{title}</h1>
      <SegmentedControl
        ariaLabel={WORK_COPY.layout}
        size="sm"
        options={layouts}
        value={layout}
        onValueChange={onLayoutChange}
      />
      <Popover>
        <PopoverTrigger asChild>
          <Button size="xs" variant="outline">
            <WorkGlyph name="filter" />
            {WORK_COPY.filter}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-60 space-y-3 p-3 text-sm">
          <fieldset className="space-y-1">
            <legend className="mb-1 font-medium">{WORK_COPY.owner}</legend>
            {members.map((member) => (
              <label
                key={member.userId}
                className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-state-hover"
              >
                <input
                  type="checkbox"
                  checked={filters.owners.includes(member.userId)}
                  onChange={() =>
                    onFiltersChange({
                      ...filters,
                      owners: toggle(filters.owners, member.userId),
                    })
                  }
                />
                {member.displayName}
              </label>
            ))}
          </fieldset>
          <fieldset className="space-y-1">
            <legend className="mb-1 font-medium">{WORK_COPY.priority}</legend>
            {TASK_PRIORITIES.map((priority) => (
              <label
                key={priority}
                className="flex items-center gap-2 rounded px-1.5 py-1 hover:bg-state-hover"
              >
                <input
                  type="checkbox"
                  checked={filters.priorities.includes(priority)}
                  onChange={() =>
                    onFiltersChange({
                      ...filters,
                      priorities: toggle(filters.priorities, priority),
                    })
                  }
                />
                {displayName(priority)}
              </label>
            ))}
          </fieldset>
        </PopoverContent>
      </Popover>
      <Popover>
        <PopoverTrigger asChild>
          <Button size="xs" variant="outline">
            <WorkGlyph name="display" />
            {WORK_COPY.display}
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-fit space-y-2 p-3 text-sm">
          <div className="font-medium">{WORK_COPY.sort}</div>
          <SegmentedControl
            ariaLabel={WORK_COPY.sort}
            size="sm"
            options={sorts}
            value={sort}
            onValueChange={onSortChange}
          />
        </PopoverContent>
      </Popover>
      <div className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
        <label className="flex items-center gap-2">
          <Switch
            checked={earlier}
            onCheckedChange={onEarlierChange}
            aria-label={WORK_COPY.earlierStages}
          />
          {WORK_COPY.earlierStages}
        </label>
        <span>{itemsCountLabel(itemCount)}</span>
      </div>
    </header>
  );
}
