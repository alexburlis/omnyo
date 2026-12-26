import { FLOATING_PLACEMENT } from "@omnyo/shared-ui/surface-styles";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { flushSync } from "react-dom";
import * as PopoverPrimitive from "@radix-ui/react-popover";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { FLOATING_POPOVER_MOTION } from "@omnyo/shared-ui/motion";
import { preventOverlayTriggerSelection } from "@omnyo/shared-ui/overlay-trigger";
import { useLatestRef } from "@/hooks/useLatestRef";
import { usePortalScopeProps } from "@/lib/portal-scope";
import { PluginItemIcon, pluginIconName } from "@/components/plugin/PluginIcon";
import type { MessageProseSelection } from "./SelectableMessageProse.js";
import type {
  ThreadTimelineAddToChatHandler,
  ThreadTimelinePluginMessageAction,
} from "./types.js";

const SELECTION_ACTION_BUTTON_CLASS =
  "inline-flex cursor-pointer items-center gap-1 rounded-md min-h-7 min-w-0 px-1.5 py-0.5 text-xs text-foreground transition-colors hover:bg-surface-recessed focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring select-none [&_[data-icon-root]]:shrink-0 max-md:pointer-coarse:min-h-11 max-md:pointer-coarse:px-2 max-md:pointer-coarse:py-1";

const SELECTION_MENU_CONTENT_CLASS = `z-50 flex w-max max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) flex-wrap overflow-auto origin-(--radix-popover-content-transform-origin) items-center gap-0.5 rounded-lg omnyo-glass-popover p-0.5 text-popover-foreground outline-none data-[state=closed]:pointer-events-none ${FLOATING_POPOVER_MOTION}`;

interface SelectionAction {
  icon: IconName;
  plugin?: { pluginId: string | null; icon: string | null };
  key?: string;
  label: string;
  onSelect: (selection: MessageProseSelection) => void;
}

export interface TimelineSelectionMenuProps {
  selection: MessageProseSelection | null;
  onAddToChat?: ThreadTimelineAddToChatHandler;
  onDraftNote?: () => void;
  pluginActions?: readonly ThreadTimelinePluginMessageAction[];
  onDismiss: () => void;
}

function ActionButton({
  action,
  onDismiss,
  selection,
}: {
  action: SelectionAction;
  onDismiss: () => void;
  selection: MessageProseSelection;
}) {
  const ignoreNextClickRef = useRef(false);

  const activate = () => {
    flushSync(() => {
      action.onSelect(selection);
      window.getSelection()?.removeAllRanges();
      onDismiss();
    });
  };

  const handlePointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse") return;
    event.preventDefault();
    ignoreNextClickRef.current = true;
  };

  const handlePointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.pointerType === "mouse" || !ignoreNextClickRef.current) return;
    activate();
  };

  return (
    <button
      type="button"
      className={SELECTION_ACTION_BUTTON_CLASS}
      onMouseDown={(event: MouseEvent) => preventOverlayTriggerSelection(event)}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        ignoreNextClickRef.current = false;
      }}
      onClick={() => {
        if (ignoreNextClickRef.current) {
          ignoreNextClickRef.current = false;

          return;
        }

        activate();
      }}
    >
      {action.plugin ? (
        action.plugin.pluginId === null ? (
          <Icon
            name={pluginIconName(action.plugin.icon)}
            className="size-3.5 text-muted-foreground"
            aria-hidden="true"
          />
        ) : (
          <PluginItemIcon
            pluginId={action.plugin.pluginId}
            icon={action.plugin.icon}
            className="size-3.5 text-muted-foreground"
          />
        )
      ) : (
        <Icon
          name={action.icon}
          className="size-3.5 text-muted-foreground"
          aria-hidden="true"
        />
      )}
      <span className="min-w-0 [overflow-wrap:anywhere]">{action.label}</span>
    </button>
  );
}

export function TimelineSelectionMenu({
  selection,
  onAddToChat,
  onDraftNote,
  pluginActions = [],
  onDismiss,
}: TimelineSelectionMenuProps) {
  const open = selection !== null;
  const portalScopeProps = usePortalScopeProps();
  const lastSelectionRef = useRef(selection);
  const menuRef = useRef<HTMLDivElement>(null);
  const [boundary, setBoundary] = useState<Element>();
  const dismissOnHide = useLatestRef(open ? onDismiss : null);

  const attachMenu = useCallback(
    (menu: HTMLDivElement | null) => {
      if (!menu) return;
      menuRef.current = menu;
      menu.hidden = false;

      return () => {
        // INVARIANT: A hidden Activity detaches refs but leaves the body portal visible.
        menu.hidden = true;
        menuRef.current = null;

        // INVARIANT: After commit, unmounted portals are gone and Strict Mode has reattached refs.
        queueMicrotask(() => {
          if (menu.isConnected && menu.hidden) dismissOnHide.current?.();
        });
      };
    },
    [dismissOnHide],
  );

  const anchorOwnerRef = useCallback((node: HTMLSpanElement | null) => {
    if (node) {
      setBoundary(
        node.closest(
          "[data-thread-window], [data-panel], [data-split-pane-id]",
        ) ?? undefined,
      );
    }
  }, []);

  if (selection !== null) lastSelectionRef.current = selection;
  const displayedSelection = selection ?? lastSelectionRef.current;

  useEffect(() => {
    if (!open || typeof window === "undefined") return;

    const dismiss = (event: Event) => {
      if (
        event.target instanceof Node &&
        menuRef.current?.contains(event.target)
      )
        return;

      onDismiss();
    };

    window.addEventListener("scroll", dismiss, true);
    window.addEventListener("resize", dismiss);
    window.visualViewport?.addEventListener("resize", dismiss);
    window.visualViewport?.addEventListener("scroll", dismiss);

    return () => {
      window.removeEventListener("scroll", dismiss, true);
      window.removeEventListener("resize", dismiss);
      window.visualViewport?.removeEventListener("resize", dismiss);
      window.visualViewport?.removeEventListener("scroll", dismiss);
    };
  }, [open, onDismiss]);

  const anchorSide = displayedSelection?.anchorSide ?? "top";

  const anchorLeft =
    displayedSelection?.anchorPoint?.x ??
    (displayedSelection === null
      ? 0
      : displayedSelection.rect.left + displayedSelection.rect.width / 2);

  const anchorTop =
    displayedSelection?.anchorPoint?.y ??
    (displayedSelection === null
      ? 0
      : anchorSide === "bottom"
        ? displayedSelection.rect.bottom
        : displayedSelection.rect.top);

  const virtualAnchor = useMemo(
    () => ({
      getBoundingClientRect: () => new DOMRect(anchorLeft, anchorTop, 0, 0),
    }),
    [anchorLeft, anchorTop],
  );

  const virtualAnchorRef = useRef(virtualAnchor);
  virtualAnchorRef.current = virtualAnchor;

  if (!displayedSelection) return null;

  const actions: SelectionAction[] = [
    ...(onAddToChat
      ? [
          {
            icon: "MessageSquarePlus" as const,
            label: "Add to chat",
            onSelect: (currentSelection: MessageProseSelection) => {
              const { quote, text } = currentSelection;

              if (quote) onAddToChat(quote.text, undefined, quote.mentions);
              else onAddToChat(text);
            },
          },
        ]
      : []),
    ...(onDraftNote
      ? [
          {
            icon: "MessageSquarePlus" as const,
            label: "Draft note",
            onSelect: onDraftNote,
          },
        ]
      : []),
    ...pluginActions.map((action) => ({
      icon: "MessageSquarePlus" as const,
      plugin: { pluginId: action.pluginId, icon: action.icon },
      key: action.key,
      label: action.label,
      onSelect: () => action.onSelect(),
    })),
  ];

  if (actions.length === 0) return null;

  return (
    <PopoverPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && open) onDismiss();
      }}
    >
      <span hidden ref={anchorOwnerRef} />
      <PopoverPrimitive.Anchor virtualRef={virtualAnchorRef} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          {...portalScopeProps}
          ref={attachMenu}
          role="group"
          aria-label="Selection actions"
          side={anchorSide}
          align="center"
          sideOffset={FLOATING_PLACEMENT.gap.loose}
          collisionPadding={FLOATING_PLACEMENT.edge.standard}
          collisionBoundary={boundary}
          sticky="always"
          className={SELECTION_MENU_CONTENT_CLASS}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
        >
          {actions.map((action, index) => (
            <div
              key={action.key ?? action.label}
              className="flex max-w-full min-w-0 items-center"
            >
              {index > 0 ? (
                <span
                  aria-hidden="true"
                  className="mx-0.5 h-4 w-px shrink-0 bg-border"
                />
              ) : null}
              <ActionButton
                action={action}
                onDismiss={onDismiss}
                selection={displayedSelection}
              />
            </div>
          ))}
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
