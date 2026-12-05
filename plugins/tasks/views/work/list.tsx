import type { WorkColumn } from "./board";
import { WORK_STAGE_GLYPHS } from "./board";
import { WorkChips, WorkOwnerMark } from "./card";
import { WORK_COPY, WORK_STAGE_LABELS } from "./copy";
import { WorkGlyph } from "./icons";
import { formatRelativeTime } from "../activity/time";
import { PriorityIcon } from "../../shared/icons";
import { FOCUS_RING_CLASS } from "@/components/ui/focus-ring";
import { cn } from "@/lib/utils";

export type WorkGroup = WorkColumn;

export interface WorkListProps {
  groups: WorkGroup[];
  now: number;
  selectedKey: string | null;
  onSelect: (key: string) => void;
}

export function WorkList({
  groups,
  now,
  selectedKey,
  onSelect,
}: WorkListProps) {
  return (
    <div className="min-w-0 space-y-5 p-4">
      {groups.map((group) => (
        <section key={group.stage} aria-label={WORK_STAGE_LABELS[group.stage]}>
          <header className="mb-1 flex items-center gap-2 px-2 text-xs">
            <WorkGlyph
              name={WORK_STAGE_GLYPHS[group.stage]}
              className="size-3.5 text-muted-foreground"
            />
            <h2 className="font-semibold">{WORK_STAGE_LABELS[group.stage]}</h2>
            <span className="text-muted-foreground">{group.items.length}</span>
          </header>
          <div className="divide-y divide-border-hairline">
            {group.items.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={selectedKey === item.key}
                aria-label={`${item.key}, ${item.title}, ${WORK_STAGE_LABELS[item.stage]}${item.needsReview ? ", needs your review" : ""}`}
                onClick={() => onSelect(item.key)}
                className={cn(
                  "flex min-h-12 w-full flex-wrap items-center gap-3 rounded-md px-2 py-2 text-left hover:bg-state-hover",
                  FOCUS_RING_CLASS,
                  selectedKey === item.key && "bg-state-active",
                )}
              >
                <PriorityIcon
                  priority={item.priority}
                  className="text-muted-foreground"
                />
                <span className="w-20 shrink-0 text-xs font-medium text-muted-foreground">
                  {item.key}
                </span>
                <span className="min-w-32 flex-1 text-sm">
                  <span className="line-clamp-2">{item.title}</span>
                  {item.needsReview ? (
                    <span className="text-xs text-attention-text">
                      {WORK_COPY.needsYourReview}
                    </span>
                  ) : null}
                </span>
                <WorkOwnerMark item={item} />
                <WorkChips item={item} now={now} />
                <span className="w-20 shrink-0 text-right text-xs text-muted-foreground">
                  {formatRelativeTime(item.updatedAt, now)}
                </span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
