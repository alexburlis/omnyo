import {
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { experimental_matchesShortcutKey as matchesShortcutKey } from "@omnyo/plugin-sdk/app";
import { ResponsiveContextMenu } from "@/components/ui/responsive-context-menu";
import { SectionHeader } from "@/components/ui/section-header";
import { cn } from "@/lib/utils";
import { PriorityIcon } from "../../shared/icons";
import type { WorkItem } from "../../shared/work-contract";
import {
  WORK_COPY,
  WORK_EMPTY_LANE,
  WORK_STAGE_LABELS,
  WORK_STAGE_NAMES,
  WORK_STAGE_WINDOWED,
  itemsCountLabel,
} from "./copy";
import { WORK_FOCUS_RING_CLASS } from "./focus";
import { bareShortcutAllowed } from "./keys";
import {
  WorkItemMenuItems,
  WorkMoveMenu,
  type WorkItemMenuActions,
} from "./menu";
import {
  shortAge,
  slipAccessibleName,
  slipAttention,
  slipEvidence,
  type WorkLane,
} from "./model";
import {
  ENTRY_ATTRIBUTE,
  entryIdOf,
  useRovingFocus,
  type FocusRequest,
} from "./roving";
import { ProjectMark, SlipDot, WorkOwnerMark } from "./slip";

const ATTENTION_CLASS = {
  review: "text-attention-text",
  failing: "text-destructive-text",
  repository: "text-attention-text",
} as const;

export interface WorkListProps {
  lanes: WorkLane[];
  now: number;
  selectedKey: string | null;
  idBase: string;
  actions: WorkItemMenuActions;
  onActivate: (item: WorkItem, taskPage: boolean) => void;
  hidden?: boolean;
  focusRequest: FocusRequest | null;
}

function WorkRow({
  item,
  now,
  selected,
  tabbable,
  entryRef,
  actions,
  onActivate,
  onMenuClosed,
  menu,
}: {
  item: WorkItem;
  now: number;
  selected: boolean;
  tabbable: boolean;
  entryRef: (element: HTMLDivElement | null) => void;
  actions: WorkItemMenuActions;
  onActivate: (item: WorkItem, taskPage: boolean) => void;
  onMenuClosed: (item: WorkItem) => void;
  menu: ReactNode;
}) {
  const attention = slipAttention(item, now);
  const evidence = slipEvidence(item, now, attention).join(" · ");
  const showPriority = item.priority === "urgent" || item.priority === "high";

  return (
    <ResponsiveContextMenu
      label={item.key}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        onMenuClosed(item);
      }}
      renderItems={({ surface }) => (
        <WorkItemMenuItems
          item={item}
          surface={surface}
          withOpen
          actions={actions}
        />
      )}
    >
      <div
        ref={entryRef}
        role="button"
        tabIndex={tabbable ? 0 : -1}
        aria-label={slipAccessibleName(item, now)}
        aria-current={selected ? "true" : undefined}
        data-work-entry={item.id}
        data-work-item-id={item.id}
        onClick={(event) => {
          if (!event.currentTarget.contains(event.target as Node)) return;
          onActivate(item, event.metaKey || event.ctrlKey);
        }}
        className={cn(
          "relative flex h-9 min-w-0 cursor-default select-none items-center gap-2 rounded-md px-2 pointer-coarse:h-11",
          selected ? "bg-surface-selected" : "hover:bg-state-hover",
          WORK_FOCUS_RING_CLASS,
        )}
      >
        <SlipDot item={item} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
          {item.title}
        </span>
        {showPriority ? (
          <PriorityIcon
            priority={item.priority}
            className="shrink-0 text-muted-foreground"
          />
        ) : null}
        <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-muted-foreground">
          <ProjectMark color={item.projectColor} />
          {item.key}
        </span>
        {attention ? (
          <span
            className={cn(
              "hidden min-w-0 max-w-[40%] shrink truncate text-xs @[640px]:block",
              ATTENTION_CLASS[attention.kind],
            )}
          >
            {attention.text}
          </span>
        ) : evidence ? (
          <span className="hidden min-w-0 max-w-[40%] shrink truncate text-xs text-muted-foreground @[640px]:block">
            {evidence}
          </span>
        ) : null}
        <WorkOwnerMark item={item} />
        <span className="w-14 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
          {shortAge(item.stageAt ?? item.updatedAt, now)}
        </span>
        {menu}
      </div>
    </ResponsiveContextMenu>
  );
}

/** List layout: single-line rows under section headers, one tab stop. */
export function WorkList({
  lanes,
  now,
  selectedKey,
  idBase,
  actions,
  onActivate,
  hidden = false,
  focusRequest,
}: WorkListProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [menuId, setMenuId] = useState<string | null>(null);

  const itemsById = useMemo(
    () =>
      new Map(
        lanes.flatMap((lane) => lane.items.map((item) => [item.id, item])),
      ),
    [lanes],
  );

  const flat = lanes.flatMap((lane) => lane.items.map((item) => item.id));

  const roving = useRovingFocus({
    rootRef,
    lanes: lanes.map((lane) => ({
      stage: lane.stage,
      slipIds: lane.items.map((item) => item.id),
      controlIds: [],
    })),
    hidden,
    request: focusRequest,
    railCell: (stage) =>
      rootRef.current?.parentElement?.querySelector<HTMLElement>(
        `[data-work-rail-cell="${stage}"]`,
      ) ?? null,
  });

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const id = entryIdOf(rootRef.current, event.target);
    const item = id === null ? undefined : itemsById.get(id);

    if (
      id === null ||
      item === undefined ||
      !(event.target instanceof HTMLElement) ||
      event.target.getAttribute(ENTRY_ATTRIBUTE) !== id
    )
      return;

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();

      if (event.repeat) return;
      onActivate(
        item,
        event.key === "Enter" && (event.metaKey || event.ctrlKey),
      );

      return;
    }

    if (bareShortcutAllowed(event) && matchesShortcutKey(event, "m")) {
      event.preventDefault();
      setMenuId(item.id);

      return;
    }

    if (event.altKey || event.metaKey || event.ctrlKey) return;
    const index = flat.indexOf(id);

    const next =
      event.key === "ArrowDown"
        ? Math.min(flat.length - 1, index + 1)
        : event.key === "ArrowUp"
          ? Math.max(0, index - 1)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? flat.length - 1
              : null;

    if (next === null) return;
    event.preventDefault();
    const target = flat[next];

    if (target !== undefined) roving.focusEntry(target);
  };

  const keysId = `${idBase}-list-keys`;

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={WORK_COPY.boardLabel}
      aria-describedby={keysId}
      onKeyDown={onKeyDown}
      onFocus={roving.onFocus}
      className={cn(
        "min-h-0 min-w-0 flex-1 overflow-y-auto px-2 pb-4 pt-2",
        hidden && "hidden",
      )}
      data-work-list=""
    >
      <span id={keysId} className="sr-only">
        {WORK_COPY.listKeys}
      </span>
      {lanes.map((lane) => (
        <section
          key={lane.stage}
          aria-label={WORK_STAGE_LABELS[lane.stage]}
          className="mb-3"
          data-work-lane={lane.stage}
        >
          <SectionHeader
            title={WORK_STAGE_NAMES[lane.stage]}
            count={lane.items.length}
            countLabel={itemsCountLabel(lane.items.length)}
            description={
              WORK_STAGE_WINDOWED.has(lane.stage)
                ? WORK_COPY.windowNote
                : undefined
            }
          />
          {lane.items.length === 0 ? (
            <p className="px-2 py-1 text-xs text-subtle-foreground">
              {WORK_EMPTY_LANE[lane.stage]}
            </p>
          ) : (
            <div className="flex flex-col">
              {lane.items.map((item) => (
                <WorkRow
                  key={item.id}
                  item={item}
                  now={now}
                  selected={selectedKey === item.key}
                  tabbable={roving.tabbableId === item.id}
                  entryRef={roving.register(item.id)}
                  actions={actions}
                  onActivate={onActivate}
                  onMenuClosed={(closed) => roving.focusEntry(closed.id)}
                  menu={
                    menuId === item.id ? (
                      <WorkMoveMenu
                        item={item}
                        actions={actions}
                        onClose={() => setMenuId(null)}
                        onClosed={() => roving.focusEntry(item.id)}
                      />
                    ) : null
                  }
                />
              ))}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}
