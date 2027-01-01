import { compactDesktopMenuLabel } from "@omnyo/desktop-contract";
import type {
  PluginBoundThreadAction,
  PluginThreadActionsInlineItem,
  PluginThreadActionTarget,
} from "@omnyo/plugin-sdk";
import { Fragment, useContext } from "react";
import { ThreadSurfaceOverridesContext } from "@/lib/thread-actions/thread-surface-overrides";
import { MENU_HINT_LABEL_CLASS } from "@omnyo/shared-ui/menu-styles";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@omnyo/shared-ui/dropdown-menu";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  ActionMenuItem,
  ActionMenuLabel,
  ActionMenuSeparator,
  ActionMenuSub,
  ActionMenuSubContent,
  ActionMenuSubTrigger,
} from "@omnyo/shared-ui/action-menu-items";
import {
  bindThreadAction,
  useDefaultRequestRename,
  useThreadActionEntries,
} from "@/lib/thread-actions/thread-action-registry";
import { useThreadSpeedMenuEntry } from "./useThreadSpeedMenuEntry";
import { PANE_MENU_GROUP } from "@/views/thread-detail/thread-header-menu-items";

export type ThreadActionMenuSurface = "context" | "dropdown";

export interface ThreadActionMenuEntry {
  key: string;
  group: string;
  action: PluginBoundThreadAction;
}

export function groupThreadActionMenuEntries(
  entries: readonly ThreadActionMenuEntry[],
  inline: readonly ThreadActionMenuEntry[],
): ThreadActionMenuEntry[][] {
  const groups = new Map<string, ThreadActionMenuEntry[]>();

  for (const entry of [...entries, ...inline]) {
    const group = groups.get(entry.group);

    if (group === undefined) groups.set(entry.group, [entry]);
    else group.push(entry);
  }

  return [...groups.entries()]
    .sort(([left], [right]) => {
      if (left === right) return 0;

      if (left === PANE_MENU_GROUP) return 1;

      if (right === PANE_MENU_GROUP) return -1;

      return left < right ? -1 : 1;
    })
    .map(([, group]) => group);
}

export function useThreadActionMenuGroups({
  thread,
  inline = [],
  requestRename,
  speedThreadIds,
}: {
  thread: PluginThreadActionTarget;
  inline?: readonly PluginThreadActionsInlineItem[];
  requestRename?: (threadId: string) => void;
  speedThreadIds?: readonly string[];
}): ThreadActionMenuEntry[][] {
  const defaultRequestRename = useDefaultRequestRename();
  const rename = requestRename ?? defaultRequestRename;
  const bound = useThreadActionEntries(thread, { requestRename: rename });
  const override = useContext(ThreadSurfaceOverridesContext)?.menuAction;

  const entries = override
    ? bound.map((entry) => {
        const run = override(thread.id, entry.key);

        return run
          ? { ...entry, action: { ...entry.action, run: async () => run() } }
          : entry;
      })
    : bound;

  const speed = useThreadSpeedMenuEntry(speedThreadIds ?? [thread.id], {
    showSelectionSize: speedThreadIds !== undefined,
  });

  return groupThreadActionMenuEntries(
    speed && thread.archivedAt === null ? [...entries, speed] : entries,
    inline.map((item) => ({
      key: item.key,
      group: item.group,
      action: bindThreadAction(item.key, item.action, rename),
    })),
  );
}

function ThreadActionChoiceRows({
  entry,
  surface,
}: {
  entry: ThreadActionMenuEntry;
  surface: ThreadActionMenuSurface;
}) {
  const choices = entry.action.choices;

  if (choices === undefined) return null;

  return choices.items.map((choice) => (
    <ActionMenuItem
      key={choice.id}
      surface={surface}
      textValue={choice.label}
      icon={choice.icon}
      aria-current={choice.selected ? "true" : undefined}
      className="flex items-center justify-between gap-3"
      disabled={choice.disabled}
      onSelect={() => {
        void entry.action.run(choice.id);
      }}
    >
      <span className="min-w-0 flex-1 truncate" title={choice.label}>
        {choice.label}
      </span>
      {choice.selected ? (
        <Icon name="Check" className="ml-auto" aria-hidden="true" />
      ) : null}
    </ActionMenuItem>
  ));
}

function ThreadActionChoicesHint({
  entry,
  surface,
}: {
  entry: ThreadActionMenuEntry;
  surface: ThreadActionMenuSurface;
}) {
  const hint = entry.action.choices?.hint;

  if (hint === undefined) return null;

  return (
    <>
      <ActionMenuSeparator surface={surface} />
      <ActionMenuLabel surface={surface} className={MENU_HINT_LABEL_CLASS}>
        {hint}
      </ActionMenuLabel>
    </>
  );
}

function ThreadActionLabel({ action }: { action: PluginBoundThreadAction }) {
  if (action.detail === undefined)
    return (
      <span className="min-w-0 flex-1 truncate" title={action.label}>
        {action.label}
      </span>
    );

  return (
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="truncate" title={action.label}>
        {action.label}
      </span>{" "}
      <span
        className="truncate text-2xs text-muted-foreground group-focus/menu-item:text-current group-data-[last-hovered]/menu-item:text-current group-data-[highlighted]/menu-item:text-current group-data-[state=open]/menu-item:text-current"
        title={action.detail}
      >
        {action.detail}
      </span>
    </span>
  );
}

function ThreadActionMenuRow({
  entry,
  shortcut,
  surface,
  isDrawer,
  onOpenDrawerStep,
}: {
  entry: ThreadActionMenuEntry;
  shortcut: string | undefined;
  surface: ThreadActionMenuSurface;
  isDrawer: boolean;
  onOpenDrawerStep: (key: string) => void;
}) {
  const { action } = entry;

  const textValue =
    surface === "context" && action.detail !== undefined
      ? compactDesktopMenuLabel(
          `${action.label} ${action.detail}`,
          action.label,
        )
      : action.label;

  if (action.choices === undefined) {
    return (
      <ActionMenuItem
        surface={surface}
        textValue={textValue}
        icon={action.icon}
        shortcut={shortcut}
        variant={action.variant}
        disabled={action.disabled}
        onSelect={() => {
          void action.run();
        }}
      >
        <ThreadActionLabel action={action} />
      </ActionMenuItem>
    );
  }

  if (isDrawer) {
    return (
      <DropdownMenuItem
        disabled={action.disabled}
        onSelect={(event) => {
          event.preventDefault();
          onOpenDrawerStep(entry.key);
        }}
      >
        <Icon name={action.icon} aria-hidden="true" />
        <ThreadActionLabel action={action} />
        <Icon name="ChevronRight" className="ml-auto" aria-hidden="true" />
      </DropdownMenuItem>
    );
  }

  return (
    <ActionMenuSub surface={surface}>
      <ActionMenuSubTrigger
        surface={surface}
        icon={action.icon}
        disabled={action.disabled}
        textValue={textValue}
      >
        <ThreadActionLabel action={action} />
      </ActionMenuSubTrigger>
      <ActionMenuSubContent surface={surface} size="default" scrollable>
        <ThreadActionChoiceRows entry={entry} surface={surface} />
        <ThreadActionChoicesHint entry={entry} surface={surface} />
      </ActionMenuSubContent>
    </ActionMenuSub>
  );
}

function ThreadActionDrawerStep({
  entry,
  onBack,
}: {
  entry: ThreadActionMenuEntry;
  onBack: () => void;
}) {
  return (
    <>
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault();
          onBack();
        }}
      >
        <Icon name="ChevronLeft" aria-hidden="true" />
        Back
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>
        {entry.action.choices?.heading ?? entry.action.label}
      </DropdownMenuLabel>
      <ThreadActionChoiceRows entry={entry} surface="dropdown" />
      <ThreadActionChoicesHint entry={entry} surface="dropdown" />
    </>
  );
}

export function ThreadActionMenuRows({
  groups,
  shortcuts,
  surface,
  isDrawer,
  drawerStep,
  onDrawerStepChange,
}: {
  groups: readonly ThreadActionMenuEntry[][];
  shortcuts: ReadonlyMap<string, string>;
  surface: ThreadActionMenuSurface;
  isDrawer: boolean;
  drawerStep: string | null;
  onDrawerStepChange: (key: string | null) => void;
}) {
  const stepEntry =
    isDrawer && drawerStep !== null
      ? groups.flat().find((entry) => entry.key === drawerStep)
      : undefined;

  if (stepEntry !== undefined && stepEntry.action.choices !== undefined) {
    return (
      <ThreadActionDrawerStep
        entry={stepEntry}
        onBack={() => onDrawerStepChange(null)}
      />
    );
  }

  return groups.map((group, index) => (
    <Fragment key={group[0]?.group ?? index}>
      {index > 0 && !isDrawer ? (
        <ActionMenuSeparator surface={surface} />
      ) : null}
      {group.map((entry) => (
        <ThreadActionMenuRow
          key={entry.key}
          entry={entry}
          shortcut={shortcuts.get(entry.key)}
          surface={surface}
          isDrawer={isDrawer}
          onOpenDrawerStep={onDrawerStepChange}
        />
      ))}
    </Fragment>
  ));
}
