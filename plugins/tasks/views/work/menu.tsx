import {
  ActionMenuItem,
  ActionMenuLabel,
  ActionMenuSeparator,
  type ActionMenuSurface,
} from "@/components/ui/action-menu-items";
import {
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { WorkItem, WorkStage } from "../../shared/work-contract";
import { WORK_COPY, WORK_STAGE_NAMES, moveMenuLabel } from "./copy";
import { MOVE_TARGETS, moveDecision } from "./model";

export interface WorkItemMenuActions {
  onOpen: (item: WorkItem) => void;
  onOpenTaskPage: (item: WorkItem) => void;
  onMove: (item: WorkItem, stage: WorkStage) => void;
  onFollowEvidence: (item: WorkItem) => void;
}

/**
 * The Move menu. The context menu adds "Open" and "Open task page" first;
 * the keyboard (M) menu starts at "Move to".
 */
export function WorkItemMenuItems({
  item,
  surface,
  withOpen,
  actions,
}: {
  item: WorkItem;
  surface: ActionMenuSurface;
  withOpen: boolean;
  actions: WorkItemMenuActions;
}) {
  const RadioGroup =
    surface === "context" ? ContextMenuRadioGroup : DropdownMenuRadioGroup;

  const RadioItem =
    surface === "context" ? ContextMenuRadioItem : DropdownMenuRadioItem;

  return (
    <>
      {withOpen ? (
        <>
          <ActionMenuItem
            surface={surface}
            onSelect={() => actions.onOpen(item)}
          >
            {WORK_COPY.open}
          </ActionMenuItem>
          <ActionMenuItem
            surface={surface}
            onSelect={() => actions.onOpenTaskPage(item)}
          >
            {WORK_COPY.openTaskPage}
          </ActionMenuItem>
          <ActionMenuSeparator surface={surface} />
        </>
      ) : null}
      <ActionMenuLabel surface={surface}>{WORK_COPY.moveTo}</ActionMenuLabel>
      <RadioGroup value={item.stage}>
        {MOVE_TARGETS.map((stage) => (
          <RadioItem
            key={stage}
            value={stage}
            disabled={moveDecision(item, stage).kind !== "move"}
            onSelect={() => actions.onMove(item, stage)}
          >
            {WORK_STAGE_NAMES[stage]}
          </RadioItem>
        ))}
      </RadioGroup>
      {item.statusSource === "manual" ? (
        <>
          <ActionMenuSeparator surface={surface} />
          <ActionMenuItem
            surface={surface}
            onSelect={() => actions.onFollowEvidence(item)}
          >
            {WORK_COPY.followEvidence}
          </ActionMenuItem>
        </>
      ) : null}
    </>
  );
}

/** The Move menu opened with M, anchored under the focused slip or row. */
export function WorkMoveMenu({
  item,
  actions,
  onClose,
  onClosed,
}: {
  item: WorkItem;
  actions: WorkItemMenuActions;
  onClose: () => void;
  onClosed: () => void;
}) {
  return (
    <DropdownMenu
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DropdownMenuTrigger asChild>
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0"
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        aria-label={moveMenuLabel(item.key)}
        // INVARIANT: the anchor is an empty hidden span, so naming by it would leave the menu unnamed.
        aria-labelledby={undefined}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onClosed();
        }}
      >
        <WorkItemMenuItems
          item={item}
          surface="dropdown"
          withOpen={false}
          actions={actions}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
