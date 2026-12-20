import { useDraggable, useDroppable } from "@dnd-kit/core";
import { Icon } from "@omnyo/shared-ui/icon";
import type { SidebarVisibilityItem } from "@omnyo/shared-ui/sidebar-visibility-customize";
import { SidebarCustomizePanel } from "@omnyo/shared-ui/sidebar-customize-panel";
import { Switch } from "@omnyo/shared-ui/switch";
import { COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS } from "@omnyo/shared-ui/coarse-pointer-sizing";
import { cn } from "@omnyo/shared-ui/lib/utils";
import { SidebarVisibilityCustomize } from "./SidebarVisibilityControls";

export function SidebarNavigationCustomize({
  onClose,
  reorderInList,
  items,
  pinnedKeys,
  onTogglePin,
  onMovePin,
  onActivate,
}: {
  onClose: (restoreFocus: boolean) => void;
  reorderInList: boolean;
  items: SidebarVisibilityItem[];
  pinnedKeys: readonly string[];
  onTogglePin: (id: string) => void;
  onMovePin: (id: string, beforeId: string) => void;
  onActivate: (id: string, beside: boolean) => void;
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: "rail-list",
    disabled: reorderInList,
  });

  if (!reorderInList) {
    return (
      <SidebarCustomizePanel
        onDone={() => onClose(true)}
        testIdPrefix="sidebar-navigation"
        title="Customize apps"
        variant="compact"
      >
        <div
          ref={setNodeRef}
          className={cn("rounded-lg", isOver && "bg-state-hover")}
        >
          <p className="px-2 pb-2 text-xs text-muted-foreground">
            Drag to reorder. Drag an icon here to unpin it, or onto the strip to
            pin it.
          </p>
          <div
            role="list"
            aria-label="Apps and tools"
            className="space-y-0.5"
            data-testid="plugin-nav-sidebar-items"
          >
            {items.map((item) => (
              <RailToggle
                key={item.id}
                item={item}
                checked={pinnedKeys.includes(item.id)}
                onTogglePin={onTogglePin}
              />
            ))}
          </div>
        </div>
      </SidebarCustomizePanel>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="plugin-nav-sidebar-items"
      data-sidebar-navigation-customize-mode="true"
    >
      <SidebarVisibilityCustomize
        title="Customize apps"
        listLabel="Sidebar navigation"
        variant="compact"
        items={items}
        visibleIds={pinnedKeys}
        onActivate={(item, event) =>
          onActivate(item.id, event.metaKey || event.ctrlKey)
        }
        onDone={() => onClose(true)}
        onExit={() => onClose(false)}
        onReorder={onMovePin}
        onVisibleChange={(id) => onTogglePin(id)}
      />
    </div>
  );
}

function RailToggle({
  item,
  checked,
  onTogglePin,
}: {
  item: SidebarVisibilityItem;
  checked: boolean;
  onTogglePin: (id: string) => void;
}) {
  const { setNodeRef, listeners, isDragging } = useDraggable({
    id: "list:" + item.id,
    disabled: checked,
  });

  return (
    <label
      ref={setNodeRef}
      role="listitem"
      className={cn(
        "flex min-h-8 cursor-pointer items-center gap-2.5 rounded-md px-2 text-xs text-sidebar-foreground",
        COARSE_POINTER_COMPACT_ROW_HEIGHT_CLASS,
        "hover:bg-sidebar-accent focus-within:bg-sidebar-accent",
      )}
      data-sidebar-customize-item={item.id}
    >
      <span
        {...(checked ? {} : listeners)}
        className={cn(
          "flex min-w-0 flex-1 items-center gap-2.5",
          !checked && "cursor-grab touch-none",
          isDragging && "opacity-40",
        )}
      >
        <span
          className={cn(
            "flex size-4 shrink-0 items-center justify-center transition-opacity duration-(--motion-duration-base)",
            !checked && "opacity-50",
          )}
        >
          {item.icon}
        </span>
        <span
          className={cn(
            "min-w-0 flex-1 truncate transition-colors duration-(--motion-duration-base)",
            !checked && "text-muted-foreground",
          )}
        >
          {item.title}
        </span>
        {!checked && (
          <Icon
            name="DragDropVertical"
            className="size-3.5 text-muted-foreground"
            aria-hidden
          />
        )}
      </span>
      <Switch
        checked={checked}
        aria-label={`Pin ${item.title}`}
        onCheckedChange={() => onTogglePin(item.id)}
      />
    </label>
  );
}
