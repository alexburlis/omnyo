import { experimental_Icon as Icon } from "@omnyo/plugin-sdk/app";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { useState, type MouseEvent, type ReactElement } from "react";
import { groupedOrder } from "../lib/inbox-groups.ts";
import {
  ALWAYS_SHOWN_SECTION,
  INBOX_SECTION_LABEL,
  isDefaultSections,
  resetInboxSections,
  setInboxSectionShown,
  setInboxShowEmpty,
  useInboxSections,
} from "../lib/inbox-order.ts";

const TEXT_FIELDS = "input, textarea, select, [contenteditable]";

function skipForeignTargets(event: MouseEvent<HTMLElement>) {
  const target = event.target;

  if (!(target instanceof Element) || !event.currentTarget.contains(target)) {
    event.stopPropagation();

    return;
  }

  if (target.closest(TEXT_FIELDS) !== null) event.stopPropagation();
}

function InboxViewItems() {
  const sections = useInboxSections();

  return (
    <>
      <ContextMenuLabel>Show in Inbox</ContextMenuLabel>
      {groupedOrder(sections.order).map((key) => (
        <ContextMenuCheckboxItem
          key={key}
          data-view-section={key}
          checked={!sections.hidden.has(key)}
          disabled={key === ALWAYS_SHOWN_SECTION}
          onCheckedChange={(checked) => setInboxSectionShown(key, checked)}
        >
          {INBOX_SECTION_LABEL[key]}
        </ContextMenuCheckboxItem>
      ))}
      <ContextMenuSeparator />
      <ContextMenuCheckboxItem
        data-view-option="show-empty"
        checked={sections.showEmpty}
        onCheckedChange={setInboxShowEmpty}
      >
        Show empty groups
      </ContextMenuCheckboxItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        data-view-option="reset"
        disabled={isDefaultSections(sections)}
        onSelect={resetInboxSections}
      >
        <Icon name="RotateCcw" aria-hidden />
        Reset to default
      </ContextMenuItem>
    </>
  );
}

interface InboxViewMenuProps {
  disabled: boolean;
  children: ReactElement;
}

export function InboxViewMenu({ disabled, children }: InboxViewMenuProps) {
  const [mouse, setMouse] = useState(true);

  return (
    <ContextMenu modal={false}>
      <ContextMenuTrigger
        asChild
        disabled={disabled || !mouse}
        onPointerDownCapture={(event) => setMouse(event.pointerType === "mouse")}
        onContextMenuCapture={skipForeignTargets}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent size="compact" aria-label="Inbox view">
        <InboxViewItems />
      </ContextMenuContent>
    </ContextMenu>
  );
}
