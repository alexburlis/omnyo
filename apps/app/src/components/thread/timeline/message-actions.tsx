import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { Slot } from "@radix-ui/react-slot";
import {
  ActionMenuItem,
  type ActionMenuSurface,
} from "@omnyo/shared-ui/action-menu-items";
import { CompactLongPressMenu } from "@omnyo/shared-ui/compact-long-press-menu";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { DropdownMenuLabel } from "@omnyo/shared-ui/dropdown-menu";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import { usePointerCoarse } from "@omnyo/shared-ui/hooks/use-pointer-coarse";
import { cn } from "@omnyo/shared-ui/lib/utils";
import type { PromptDraftAttachment } from "@omnyo/client-core";
import type { PromptTextMention } from "@omnyo/domain";
import { copyToClipboardWithToast } from "@/lib/clipboard";
import { PluginItemIcon, pluginIconName } from "@/components/plugin/PluginIcon";
import type {
  ThreadTimelineAddToChatHandler,
  ThreadTimelinePluginMessageAction,
} from "./types.js";

export interface MessageAction {
  icon: IconName;
  plugin?: { pluginId: string | null; icon: string | null };
  key?: string;
  label: string;
  onSelect: () => void;
  disabled?: boolean;
  copyText?: string;
  copyImageUrl?: string;
  kind?: "copy";
}

export interface MessageActionSource {
  messageText: string;
  addToChatAttachments?: readonly PromptDraftAttachment[];
  addToChatMentions?: readonly PromptTextMention[];
  copyImageUrl?: string;
  onAddToChat?: ThreadTimelineAddToChatHandler;
  onCopyLink?: () => void;
  onEdit?: () => void;
  onFork?: () => void;
  forkDisabled?: boolean;
  pluginActions?: readonly ThreadTimelinePluginMessageAction[];
}

export const NO_MESSAGE_ACTIONS: readonly MessageAction[] = [];

export function buildMessageActions({
  messageText,
  addToChatAttachments = [],
  addToChatMentions,
  copyImageUrl,
  onAddToChat,
  onCopyLink,
  onEdit,
  onFork,
  forkDisabled,
  pluginActions = [],
}: MessageActionSource): MessageAction[] {
  const hasCopy = messageText.length > 0 || copyImageUrl !== undefined;

  const addToChat =
    onAddToChat !== undefined && (hasCopy || addToChatAttachments.length > 0)
      ? () => {
          if (addToChatMentions !== undefined && addToChatMentions.length > 0) {
            onAddToChat(
              messageText,
              addToChatAttachments.length > 0
                ? addToChatAttachments
                : undefined,
              addToChatMentions,
            );

            return;
          }

          if (addToChatAttachments.length > 0) {
            onAddToChat(messageText, addToChatAttachments);

            return;
          }

          onAddToChat(messageText);
        }
      : undefined;

  return [
    ...(hasCopy
      ? [
          {
            icon: "Copy",
            label: "Copy message",
            onSelect: () => {
              void copyToClipboardWithToast(messageText, {
                errorMessage: "Failed to copy",
                imageUrl: copyImageUrl,
              });
            },
            copyText: messageText,
            copyImageUrl,
            kind: "copy" as const,
          },
        ]
      : []),
    ...(onEdit
      ? [{ icon: "Edit", label: "Edit message", onSelect: onEdit }]
      : []),
    ...(onCopyLink
      ? [{ icon: "Link", label: "Copy link", onSelect: onCopyLink }]
      : []),
    ...(addToChat
      ? [
          {
            icon: "MessageSquarePlus",
            label: "Add to chat",
            onSelect: addToChat,
          },
        ]
      : []),
    ...(onFork
      ? [
          {
            icon: "Fork",
            label: "Fork into new chat",
            onSelect: onFork,
            disabled: forkDisabled,
          },
        ]
      : []),
    ...pluginActions.map((action) => ({
      icon: "Copy",
      plugin: { pluginId: action.pluginId, icon: action.icon },
      key: action.key,
      label: action.label,
      onSelect: action.onSelect,
    })),
  ];
}

export function MessageActionIcon({
  action,
  className,
}: {
  action: MessageAction;
  className?: string;
}) {
  if (action.plugin === undefined) {
    return <Icon name={action.icon} className={className} aria-hidden="true" />;
  }

  return action.plugin.pluginId === null ? (
    <Icon
      name={pluginIconName(action.plugin.icon)}
      className={cn("size-4 shrink-0", className)}
      aria-hidden="true"
    />
  ) : (
    <PluginItemIcon
      pluginId={action.plugin.pluginId}
      icon={action.plugin.icon}
      className={className}
    />
  );
}

export function MessageActionMenuItems({
  actions,
  surface = "dropdown",
}: {
  actions: readonly MessageAction[];
  surface?: ActionMenuSurface;
}) {
  return actions.map((action) => (
    <ActionMenuItem
      key={action.key ?? action.label}
      surface={surface}
      icon={action.plugin === undefined ? action.icon : undefined}
      disabled={action.disabled}
      onSelect={action.onSelect}
      textValue={action.label}
    >
      {action.plugin === undefined ? null : (
        <MessageActionIcon action={action} />
      )}
      {action.label}
    </ActionMenuItem>
  ));
}

const LINK_NATIVE_CALLOUT_CLASS =
  "[&_:where(a,[role=link])]:[-webkit-touch-callout:default]";

const OWN_GESTURE_SELECTOR = [
  "a",
  "button",
  "input",
  "textarea",
  "select",
  "img",
  "video",
  '[role="button"]',
  '[role="link"]',
  '[contenteditable="true"]',
  "[data-no-message-long-press]",
].join(", ");

export function isMessageLongPressTarget(target: Element): boolean {
  return target.closest(OWN_GESTURE_SELECTOR) === null;
}

const MESSAGE_TEXT_ROOT_SELECTOR = "[data-sidebar-swipe-selectable]";

function formatSheetSentTime(timestamp: number): string {
  return `Sent ${new Date(timestamp).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  })}`;
}

interface MessageTouchActionsProps {
  actions: readonly MessageAction[];
  timestamp: number;
  canSelectText: boolean;
  onAddSelectionToChat?: (selectedText: string) => void;
  children: ReactElement;
}

const DESKTOP_MESSAGE_CONTEXT_IGNORED_SELECTOR =
  'img, video, audio, button, [role="button"], [role="link"], [data-no-message-long-press]';

function MessageDesktopContextMenu({
  actions,
  timestamp,
  onAddSelectionToChat,
  children,
}: MessageTouchActionsProps) {
  const [selectedText, setSelectedText] = useState("");

  const captureSelection = () => {
    const selection = window.getSelection()?.toString().trim() ?? "";
    setSelectedText(selection);
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) =>
          isContainerContextMenuTarget(
            event.target,
            DESKTOP_MESSAGE_CONTEXT_IGNORED_SELECTOR,
          )
        }
        onContextMenu={captureSelection}
      >
        {children}
      </ContextMenuTrigger>
      <ContextMenuContent size="default" aria-label="Message actions">
        {selectedText.length > 0 ? (
          <>
            <ContextMenuItem
              onSelect={() => {
                void copyToClipboardWithToast(selectedText, {
                  successMessage: "Copied selection",
                  errorMessage: "Failed to copy selection",
                });
              }}
            >
              <Icon name="Copy" aria-hidden="true" />
              Copy selection
            </ContextMenuItem>
            {onAddSelectionToChat ? (
              <ContextMenuItem
                onSelect={() => onAddSelectionToChat(selectedText)}
              >
                <Icon name="MessageSquarePlus" aria-hidden="true" />
                Quote in chat
              </ContextMenuItem>
            ) : null}
            <ContextMenuSeparator />
          </>
        ) : null}
        <MessageActionMenuItems actions={actions} surface="context" />
        <ContextMenuSeparator />
        <ContextMenuLabel>{formatSheetSentTime(timestamp)}</ContextMenuLabel>
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function MessageTouchActions(props: MessageTouchActionsProps) {
  const isPointerCoarse = usePointerCoarse();

  if (props.actions.length === 0) {
    return props.children;
  }

  if (!isPointerCoarse) {
    return <MessageDesktopContextMenu {...props} />;
  }

  return <MessageActionSheet {...props} />;
}

function MessageActionSheet({
  actions,
  timestamp,
  canSelectText,
  children,
}: MessageTouchActionsProps) {
  const [open, setOpen] = useState(false);
  const [selectingText, setSelectingText] = useState(false);
  const targetRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (!selectingText) return;
    const node = targetRef.current;
    const selection = window.getSelection();

    if (node === null || selection === null) {
      setSelectingText(false);

      return;
    }

    selection.selectAllChildren(
      node.querySelector(MESSAGE_TEXT_ROOT_SELECTOR) ?? node,
    );

    const endWhenDismissed = () => {
      const current = window.getSelection();

      if (
        current === null ||
        current.isCollapsed ||
        current.rangeCount === 0 ||
        !current.getRangeAt(0).intersectsNode(node)
      ) {
        setSelectingText(false);
      }
    };

    document.addEventListener("selectionchange", endWhenDismissed);

    return () => {
      document.removeEventListener("selectionchange", endWhenDismissed);
    };
  }, [selectingText]);

  const selectText = useCallback(() => setSelectingText(true), []);

  const sheetActions: readonly MessageAction[] = canSelectText
    ? [
        ...actions.slice(0, 1),
        { icon: "AlignLeft", label: "Select text", onSelect: selectText },
        ...actions.slice(1),
      ]
    : actions;

  return (
    <>
      <CompactLongPressMenu
        label="Message"
        open={open}
        onOpenChange={setOpen}
        disabled={selectingText}
        presentation="sheet"
        shouldStartPress={isMessageLongPressTarget}
        items={
          <>
            <DropdownMenuLabel>
              {formatSheetSentTime(timestamp)}
            </DropdownMenuLabel>
            <MessageActionMenuItems actions={sheetActions} />
          </>
        }
      >
        <Slot
          ref={targetRef}
          className={cn(
            LINK_NATIVE_CALLOUT_CLASS,
            selectingText
              ? "select-text [-webkit-touch-callout:default]"
              : "select-none",
          )}
          data-message-actions-target=""
          data-message-selecting-text={selectingText ? "true" : undefined}
        >
          {children}
        </Slot>
      </CompactLongPressMenu>
      <button
        type="button"
        className="sr-only focus:not-sr-only focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring focus-visible:outline-offset-2 rounded px-1.5 py-0.5 text-xs bg-background text-foreground"
        aria-haspopup="menu"
        onClick={() => setOpen(true)}
      >
        Message actions
      </button>
    </>
  );
}
