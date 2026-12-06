import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { experimental_matchesShortcutKey as matchesShortcutKey } from "@omnyo/plugin-sdk/app";
import { ResponsiveContextMenu } from "@/components/ui/responsive-context-menu";
import { SectionHeader } from "@/components/ui/section-header";
import { cn } from "@/lib/utils";
import { PriorityIcon } from "../../shared/icons";
import type { WorkItem, WorkWindowDays } from "../../shared/work-contract";
import type { WorkBoardGroup, WorkScrollHandle } from "./board";
import {
  WORK_COPY,
  WORK_STAGE_NAMES,
  WORK_STAGE_WINDOWED,
  emptyLaneLabel,
  itemsCountLabel,
  stageLabel,
  windowNote,
} from "./copy";
import { WORK_FOCUS_RING_CLASS } from "./focus";
import { WorkGroupHeader } from "./group-header";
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
  type WorkGroup,
  type WorkLane,
} from "./model";
import {
  ENTRY_ATTRIBUTE,
  entryIdOf,
  useRovingFocus,
  type FocusRequest,
} from "./roving";
import { useAttachedHandle } from "./scroll-handle";
import { MilestoneMark, ProjectMark, SlipDot, WorkOwnerMark } from "./slip";

/** The list's saved-scroll key. */
export const LIST_SCROLL = "list";

const ATTENTION_CLASS = {
  review: "text-attention-text",
  failing: "text-destructive-text",
  repository: "text-attention-text",
} as const;

export interface WorkListProps {
  lanes: WorkLane[];
  groups: WorkBoardGroup[] | null;
  now: number;
  selectedKey: string | null;
  idBase: string;
  windowDays: WorkWindowDays;
  showMilestone: boolean;
  actions: WorkItemMenuActions;
  onActivate: (item: WorkItem, taskPage: boolean) => void;
  hidden?: boolean;
  focusRequest: FocusRequest | null;
  handleRef?: RefObject<WorkScrollHandle | null>;
}

function WorkRow({
  item,
  now,
  showMilestone,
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
  showMilestone: boolean;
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
        {showMilestone && item.milestone ? (
          <MilestoneMark
            name={item.milestone.name}
            className="hidden max-w-[25%] @[640px]:inline-flex"
          />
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
interface ListSection {
  key: string;
  group: WorkGroup | null;
  lanes: WorkLane[];
}

export function WorkList({
  lanes,
  groups,
  now,
  selectedKey,
  idBase,
  windowDays,
  showMilestone,
  actions,
  onActivate,
  hidden = false,
  focusRequest,
  handleRef,
}: WorkListProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const savedTop = useRef(0);
  const [menuId, setMenuId] = useState<string | null>(null);

  useAttachedHandle(handleRef, {
    capture: () => ({
      left: 0,
      tops: { [LIST_SCROLL]: savedTop.current },
      stage: null,
      shown: {},
    }),
    restore: (snapshot) => {
      savedTop.current = snapshot.tops[LIST_SCROLL] ?? 0;
      const root = rootRef.current;

      if (root && !hidden) root.scrollTop = savedTop.current;
    },
  });

  // INVARIANT: a list that was hidden loses its scroll offset, so the saved one is put back each time it is shown.
  useLayoutEffect(() => {
    const root = rootRef.current;

    if (root && !hidden && root.scrollTop !== savedTop.current)
      root.scrollTop = savedTop.current;
  }, [hidden]);

  // INVARIANT: a grouped list leaves out a group's empty stages; the ungrouped list keeps every stage's header.
  const sections: ListSection[] =
    groups === null
      ? [{ key: "all", group: null, lanes }]
      : groups.map(({ group, lanes: groupLanes }) => ({
          key: group.key,
          group,
          lanes: groupLanes.filter((lane) => lane.items.length > 0),
        }));

  const rovingLanes = sections.flatMap((section) =>
    section.lanes.map((lane) => ({
      stage: lane.stage,
      slipIds: lane.items.map((item) => item.id),
      controlIds: [],
    })),
  );

  const itemsById = useMemo(
    () =>
      new Map(
        lanes.flatMap((lane) => lane.items.map((item) => [item.id, item])),
      ),
    [lanes],
  );

  const flat = rovingLanes.flatMap((lane) => lane.slipIds);

  const roving = useRovingFocus({
    rootRef,
    lanes: rovingLanes,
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

  const rows = (lane: WorkLane) => (
    <div className="flex flex-col">
      {lane.items.map((item) => (
        <WorkRow
          key={item.id}
          item={item}
          now={now}
          showMilestone={showMilestone}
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
  );

  const stageSection = (lane: WorkLane, group: WorkGroup | null) => {
    const note = WORK_STAGE_WINDOWED.has(lane.stage)
      ? windowNote(windowDays)
      : null;

    return (
      <section
        key={lane.stage}
        aria-label={
          group === null
            ? stageLabel(lane.stage, windowDays)
            : `${group.label}, ${stageLabel(lane.stage, windowDays)}`
        }
        className={group === null ? "mb-3" : "mb-1"}
        data-work-lane={lane.stage}
      >
        <SectionHeader
          title={WORK_STAGE_NAMES[lane.stage]}
          count={lane.items.length}
          countLabel={itemsCountLabel(lane.items.length)}
          description={note ?? undefined}
        />
        {lane.items.length === 0 ? (
          <p className="px-2 py-1 text-xs text-subtle-foreground">
            {emptyLaneLabel(lane.stage, windowDays)}
          </p>
        ) : (
          rows(lane)
        )}
      </section>
    );
  };

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={WORK_COPY.boardLabel}
      aria-describedby={keysId}
      onKeyDown={onKeyDown}
      onFocus={roving.onFocus}
      onScroll={(event) => {
        // INVARIANT: a hidden list reports the top, which is not where the reader left it.
        if (!hidden) savedTop.current = event.currentTarget.scrollTop;
      }}
      className={cn(
        "min-h-0 min-w-0 flex-1 overflow-y-auto px-2 pb-4 pt-2",
        hidden && "hidden",
      )}
      data-work-list=""
    >
      <span id={keysId} className="sr-only">
        {WORK_COPY.listKeys}
      </span>
      {sections.map((section) => {
        const group = section.group;

        if (group === null)
          return section.lanes.map((lane) => stageSection(lane, null));

        const headerId = `${idBase}-list-group-${group.key}`;

        const count = section.lanes.reduce(
          (sum, lane) => sum + lane.items.length,
          0,
        );

        return (
          <section
            key={section.key}
            aria-labelledby={headerId}
            data-work-group={group.key}
            className="mb-3"
          >
            <WorkGroupHeader
              group={group}
              count={count}
              now={now}
              id={headerId}
              className="border-b border-border-hairline px-2"
            />
            {section.lanes.map((lane) => stageSection(lane, group))}
          </section>
        );
      })}
    </div>
  );
}
