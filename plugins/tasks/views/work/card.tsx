import { experimental_ProviderIcon as ProviderIcon } from "@omnyo/plugin-sdk/app";
import type { WorkItem } from "../../shared/work-contract";
import { PriorityIcon } from "../../shared/icons";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Card } from "@/components/ui/card";
import { MetaChip } from "@/components/ui/meta-chip";
import { cn } from "@/lib/utils";
import { workCardChips } from "./chips";
import { WORK_COPY, WORK_STAGE_LABELS } from "./copy";
import { WorkGlyph } from "./icons";
import { personInitials, useProviderName } from "./people";

export const WORK_DRAG_TYPE = "application/x-omnyo-work-item";

export function WorkOwnerMark({ item }: { item: WorkItem }) {
  const name = item.owner?.displayName ?? "No owner";
  const initials = personInitials(name);
  const delegateName = useProviderName(item.delegate?.providerId ?? null);

  return (
    <span
      className="relative mr-1 inline-flex size-5 shrink-0"
      title={name}
      aria-label={name}
    >
      <Avatar className="size-5">
        {item.owner?.avatarUrl ? (
          <AvatarImage src={item.owner.avatarUrl} alt="" />
        ) : null}
        <AvatarFallback className="text-2xs">
          {item.owner ? initials : "–"}
        </AvatarFallback>
      </Avatar>
      {item.delegate?.providerId ? (
        <span className="absolute -bottom-1 -right-1.5 flex size-2.5 items-center justify-center rounded-[3px] bg-secondary ring-2 ring-card">
          <ProviderIcon
            providerKind="agent"
            provider={{ id: item.delegate.providerId }}
            fallback="Bot"
            className="size-2"
            aria-label={delegateName ?? item.delegate.providerId}
          />
        </span>
      ) : null}
    </span>
  );
}

export function WorkChips({ item, now }: { item: WorkItem; now: number }) {
  return (
    <span className="flex min-w-0 flex-wrap justify-end gap-1">
      {workCardChips(item, now).map((chip) => (
        <MetaChip
          key={chip.label}
          description={chip.label}
          tone={chip.tone}
          label={
            <span className="inline-flex max-w-full items-center gap-1">
              <WorkGlyph
                name={chip.glyph}
                className={cn(
                  "size-3 shrink-0",
                  chip.pulse && "animate-pulse motion-reduce:animate-none",
                )}
              />
              <span className="truncate">{chip.label}</span>
            </span>
          }
          className="max-w-full"
        />
      ))}
    </span>
  );
}

export interface WorkCardProps {
  item: WorkItem;
  now: number;
  selected: boolean;
  onSelect: (key: string) => void;
}

export function WorkCard({ item, now, selected, onSelect }: WorkCardProps) {
  return (
    <Card
      variant="interactive"
      role="button"
      tabIndex={0}
      aria-label={`${item.key}, ${item.title}, ${WORK_STAGE_LABELS[item.stage]}${item.needsReview ? ", needs your review" : ""}`}
      aria-pressed={selected}
      data-work-item-id={item.id}
      draggable
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData(WORK_DRAG_TYPE, item.id);
      }}
      onClick={() => onSelect(item.key)}
      onKeyDown={(event) => {
        if (
          event.target !== event.currentTarget ||
          (event.key !== "Enter" && event.key !== " ")
        )
          return;
        event.preventDefault();
        onSelect(item.key);
      }}
      className={cn(
        "relative overflow-hidden p-3",
        selected && "border-attention ring-1 ring-attention",
      )}
    >
      {item.chats.running ? (
        <span
          aria-hidden="true"
          className="absolute inset-y-2 left-0 w-0.5 bg-success animate-pulse motion-reduce:animate-none"
        />
      ) : null}
      <div className="flex items-center gap-1 text-xs">
        <span className="shrink-0 font-medium tracking-wide text-muted-foreground">
          {item.key}
        </span>
        {item.needsReview ? (
          <span className="min-w-0 truncate text-attention-text">
            · {WORK_COPY.needsYourReview}
          </span>
        ) : null}
        <PriorityIcon
          priority={item.priority}
          className="ml-auto text-muted-foreground"
        />
      </div>
      <p className="mt-1 line-clamp-2 text-sm leading-snug text-foreground">
        {item.title}
      </p>
      <div className="mt-3 flex items-end justify-between gap-2">
        <WorkOwnerMark item={item} />
        <WorkChips item={item} now={now} />
      </div>
    </Card>
  );
}
