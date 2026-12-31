import {
  forwardRef,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type ReactNode,
} from "react";
import type { KeyboardCommandId } from "@omnyo/domain";
import type {
  PluginThreadActionsContextMenuProps,
  PluginThreadActionsInlineItem,
  PluginThreadActionsMenuProps,
  PluginThreadActionsTriggerProps,
  PluginThreadActionTarget,
} from "@omnyo/plugin-sdk";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { ResponsiveContextMenu } from "@omnyo/shared-ui/responsive-context-menu";
import {
  useAppCommandShortcut,
  useAppCommandShortcuts,
} from "@/components/commands/AppCommandProvider";
import { useThreadGroupActions } from "@/hooks/useThreadGroupActions";
import { setChatSelection, useChatSelection } from "@/lib/chat-selection";
import {
  type ThreadActionMenuEntry,
  ThreadActionMenuRows,
  useThreadActionMenuGroups,
  type ThreadActionMenuSurface,
} from "./ThreadActionMenuItems";
import { useThreadSpeedMenuEntry } from "./useThreadSpeedMenuEntry";

const MENU_LABEL = "Thread actions";

const THREAD_ACTION_COMMANDS: ReadonlyMap<string, KeyboardCommandId> = new Map([
  ["omnyo--core/copyLink", "thread.copyLink"],
  ["omnyo--core/shelve", "thread.shelve"],
  ["omnyo--core/archive", "thread.archive"],
  ["omnyo--core/rename", "thread.rename"],
  ["pane/close", "pane.close"],
]);

const THREAD_ACTION_COMMAND_IDS = [...THREAD_ACTION_COMMANDS.values()];

const NO_SHORTCUTS: ReadonlyMap<string, string> = new Map();

const THREAD_ACTION_STATIC_HINTS: readonly [string, string][] = [
  ["omnyo--core/openHere", "Click"],
  ["omnyo--core/split", "⌘ Click"],
];

function useThreadActionShortcuts(
  isDrawer: boolean,
): ReadonlyMap<string, string> {
  const presentations = useAppCommandShortcuts(THREAD_ACTION_COMMAND_IDS);

  return useMemo(() => {
    if (isDrawer) return NO_SHORTCUTS;
    const labels = new Map<string, string>(THREAD_ACTION_STATIC_HINTS);

    for (const [key, command] of THREAD_ACTION_COMMANDS) {
      const presentation = presentations.get(command);

      if (presentation !== undefined) labels.set(key, presentation.label);
    }

    return labels;
  }, [isDrawer, presentations]);
}

interface MenuPresentation {
  surface: ThreadActionMenuSurface;
  isDrawer: boolean;
  drawerStep: string | null;
  onDrawerStepChange: (key: string | null) => void;
}

interface ThreadMenuItemsProps extends MenuPresentation {
  thread: PluginThreadActionTarget;
  inline?: readonly PluginThreadActionsInlineItem[];
  requestRename?: (threadId: string) => void;
}

function ThreadActionsMenuItems({
  thread,
  inline,
  requestRename,
  speedThreadIds,
  ...menu
}: ThreadMenuItemsProps & { speedThreadIds?: readonly string[] }) {
  const groups = useThreadActionMenuGroups({
    thread,
    inline,
    requestRename,
    speedThreadIds,
  });

  const shortcuts = useThreadActionShortcuts(menu.isDrawer);

  return (
    <ThreadActionMenuRows groups={groups} shortcuts={shortcuts} {...menu} />
  );
}

function ChatSelectionMenuItems({
  threadIds,
  ...menu
}: MenuPresentation & { threadIds: readonly string[] }) {
  const { group } = useThreadGroupActions();
  const speed = useThreadSpeedMenuEntry(threadIds);
  const shortcut = useAppCommandShortcut("thread.group");

  const entries: ThreadActionMenuEntry[] = [
    {
      key: "omnyo--core/group",
      group: "selection",
      action: {
        label: `Group ${threadIds.length} chats`,
        icon: "FolderPlus",
        run: async () => {
          await group(threadIds).catch(() => undefined);
        },
      },
    },
    ...(speed ? [speed] : []),
    {
      key: "omnyo--core/clearSelection",
      group: "selection",
      action: {
        label: "Clear selection",
        icon: "X",
        run: async () => setChatSelection([]),
      },
    },
  ];

  const shortcuts =
    menu.isDrawer || shortcut === null
      ? NO_SHORTCUTS
      : new Map([["omnyo--core/group", shortcut.label]]);

  return (
    <ThreadActionMenuRows groups={[entries]} shortcuts={shortcuts} {...menu} />
  );
}

function ThreadRowMenuItems({
  thread,
  inline,
  requestRename,
  selectionMode,
  ...menu
}: ThreadMenuItemsProps & { selectionMode: "all" | "speed" | "none" }) {
  const selection = useChatSelection();
  const selected = selection.length > 1 && selection.includes(thread.id);

  if (selected && selectionMode === "all") {
    return <ChatSelectionMenuItems threadIds={selection} {...menu} />;
  }

  return (
    <ThreadActionsMenuItems
      thread={thread}
      inline={inline}
      requestRename={requestRename}
      speedThreadIds={
        selected && selectionMode === "speed" ? selection : undefined
      }
      {...menu}
    />
  );
}

function describeTriggerContractViolation(
  element: HTMLElement | null,
  hostClassName: string | undefined,
): string | null {
  if (element === null) {
    return "did not attach the ref it received, so the menu cannot open; spread its props and ref onto the button";
  }

  const missing = (hostClassName ?? "")
    .split(/\s+/)
    .filter((name) => name.length > 0 && !element.classList.contains(name));

  return missing.length === 0
    ? null
    : `dropped the host's classes (${missing.join(" ")}); merge props.className into your own className`;
}

const ThreadActionsTriggerSlot = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<"button"> & {
    render: (props: PluginThreadActionsTriggerProps) => ReactNode;
  }
>(function ThreadActionsTriggerSlot({ render, ...props }, ref) {
  const element = useRef<HTMLButtonElement | null>(null);
  const hostClassName = props.className;
  useLayoutEffect(() => {
    const problem = describeTriggerContractViolation(
      element.current,
      hostClassName,
    );

    if (problem !== null) {
      console.error(`experimental_ThreadActionsMenu: \`trigger\` ${problem}`);
    }
  }, [hostClassName]);

  return render({
    ...props,
    ref: (node: HTMLButtonElement | null) => {
      element.current = node;

      if (typeof ref === "function") ref(node);
      else if (ref !== null) ref.current = node;
    },
  });
});

function useDrawerStep(onOpenChange?: (open: boolean) => void) {
  const [drawerStep, setDrawerStep] = useState<string | null>(null);

  const handleOpenChange = useCallback(
    (open: boolean) => {
      if (!open) setDrawerStep(null);
      onOpenChange?.(open);
    },
    [onOpenChange],
  );

  return { drawerStep, setDrawerStep, handleOpenChange };
}

export function ThreadActionsMenu({
  thread,
  trigger,
  speedScope = "selection",
  inline,
  requestRename,
  onOpenChange,
  onCloseAutoFocus,
  side,
  align = "end",
  sideOffset,
}: PluginThreadActionsMenuProps & { speedScope?: "selection" | "thread" }) {
  const isCompactViewport = useIsCompactViewport();

  const { drawerStep, setDrawerStep, handleOpenChange } =
    useDrawerStep(onOpenChange);

  return (
    <DropdownMenu modal={false} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        <ThreadActionsTriggerSlot render={trigger} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side={side}
        align={align}
        sideOffset={sideOffset}
        mobileTitle={MENU_LABEL}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <ThreadRowMenuItems
          thread={thread}
          selectionMode={speedScope === "selection" ? "speed" : "none"}
          inline={inline}
          requestRename={requestRename}
          surface="dropdown"
          isDrawer={isCompactViewport}
          drawerStep={drawerStep}
          onDrawerStepChange={setDrawerStep}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ThreadActionsContextMenu({
  thread,
  children,
  inline,
  requestRename,
  onOpenChange,
  onCloseAutoFocus,
  disabled,
  dragging = false,
}: PluginThreadActionsContextMenuProps) {
  const { drawerStep, setDrawerStep, handleOpenChange } =
    useDrawerStep(onOpenChange);

  return (
    <ResponsiveContextMenu
      label={MENU_LABEL}
      disabled={disabled}
      dragging={dragging}
      onOpenChange={handleOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      renderItems={({ surface, isDrawer }) => (
        <ThreadRowMenuItems
          thread={thread}
          selectionMode="all"
          inline={inline}
          requestRename={requestRename}
          surface={surface}
          isDrawer={isDrawer}
          drawerStep={drawerStep}
          onDrawerStepChange={setDrawerStep}
        />
      )}
    >
      {children}
    </ResponsiveContextMenu>
  );
}
