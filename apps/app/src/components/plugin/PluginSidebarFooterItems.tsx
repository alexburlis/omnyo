import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useNavigate } from "react-router-dom";
import type { ExperimentalSidebarFooterCommandKind } from "@omnyo/plugin-sdk/internal/plugin-app-collector";
import { useIsCompactViewport } from "@omnyo/shared-ui/hooks/use-compact-viewport";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  getDisclosureRevealClass,
  getDisclosureDurationMs,
  TRANSITION_FALLBACK_SLACK_MS,
} from "@omnyo/shared-ui/motion";
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/ui/sidebar.js";
import { PluginItemIcon, pluginIconName } from "@/components/plugin/PluginIcon";
import { PluginSlotMount } from "@/components/plugin/PluginSlotMount";
import {
  usePluginSlots,
  type PluginSidebarFooterItemSlot,
} from "@/lib/plugin-slots";
import { getPluginConfigurationRoutePath } from "@/lib/route-paths";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@omnyo/shared-ui/dropdown-menu";
import {
  useSidebarFooterPreferences,
  SIDEBAR_FOOTER_MORE_ID,
  type FooterItem,
  type BuiltinFooterId,
} from "@/components/sidebar/sidebarFooterPreferences";
import { SIDEBAR_FOOTER_ACTION_CLASS } from "@omnyo/shared-ui/sidebar-row-classes";

function footerItemKey(item: PluginSidebarFooterItemSlot): string {
  return `${item.pluginId}/${item.id}/${item.generation}`;
}

function footerDisclosureId(item: PluginSidebarFooterItemSlot): string {
  return `plugin-sidebar-footer-disclosure-${item.pluginId}-${item.id}-${item.generation}`;
}

export function usePluginSidebarFooterDisclosure() {
  const { sidebarFooterItems } = usePluginSlots();

  const disclosures = useMemo(
    () => sidebarFooterItems.filter((item) => item.kind === "disclosure"),
    [sidebarFooterItems],
  );

  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [restoreFocus, setRestoreFocus] = useState(false);
  const lastProgrammaticCommand = useRef(0);

  const activeItem = useMemo(
    () => disclosures.find((item) => footerItemKey(item) === activeKey) ?? null,
    [activeKey, disclosures],
  );

  const handleCommand = useCallback(
    (
      itemKey: string,
      command: ExperimentalSidebarFooterCommandKind,
      sequence?: number,
    ) => {
      if (sequence !== undefined) {
        if (sequence <= lastProgrammaticCommand.current) return;
        lastProgrammaticCommand.current = sequence;
      }

      const isClosing =
        (command === "close" && activeKey === itemKey) ||
        (command === "toggle" && activeKey === itemKey);

      setRestoreFocus(isClosing);
      setActiveKey((current) => {
        if (command === "open") return itemKey;

        if (command === "close") return current === itemKey ? null : current;

        return current === itemKey ? null : itemKey;
      });
    },
    [activeKey],
  );

  const dismiss = useCallback(() => {
    if (activeItem !== null) setRestoreFocus(true);
    setActiveKey(null);
  }, [activeItem]);

  const close = useCallback(() => {
    setRestoreFocus(false);
    setActiveKey(null);
  }, []);

  useLayoutEffect(() => {
    if (!restoreFocus || activeItem !== null) return;
    document
      .getElementById(SIDEBAR_FOOTER_MORE_ID)
      ?.focus({ preventScroll: true });
    setRestoreFocus(false);
  }, [activeItem, restoreFocus]);

  useEffect(() => {
    if (activeItem === null) return;

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      dismiss();
    };

    window.addEventListener("keydown", onKeyDown);

    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeItem, dismiss]);

  return {
    activeItem,
    activeKey: activeItem === null ? null : activeKey,
    close,
    dismiss,
    handleCommand,
  };
}

export function PluginSidebarFooterDisclosure({
  item,
  onDismiss,
}: {
  item: PluginSidebarFooterItemSlot | null;
  onDismiss: () => void;
}) {
  const active = item !== null && item.kind === "disclosure" ? item : null;

  return <RetainedFooterDisclosure active={active} onDismiss={onDismiss} />;
}

function RetainedFooterDisclosure({
  active,
  onDismiss,
}: {
  active: PluginSidebarFooterItemSlot | null;
  onDismiss: () => void;
}) {
  const [retained, setRetained] = useState(active);
  const [entered, setEntered] = useState(false);

  if (active !== null && active !== retained) setRetained(active);

  useEffect(() => {
    if (active !== null) {
      const frame = window.requestAnimationFrame(() => setEntered(true));

      return () => window.cancelAnimationFrame(frame);
    }

    const timer = window.setTimeout(
      () => {
        setRetained(null);
        setEntered(false);
      },
      getDisclosureDurationMs(false) + TRANSITION_FALLBACK_SLACK_MS,
    );

    return () => window.clearTimeout(timer);
  }, [active]);

  if (retained === null) return null;

  return (
    <div
      data-sidebar-footer-disclosure=""
      aria-hidden={active === null}
      inert={active === null}
      className={getDisclosureRevealClass(active !== null && entered)}
    >
      <div className="min-h-0 overflow-hidden">
        <div className="pt-2">
          <PluginSidebarFooterDisclosureSection
            item={retained}
            onDismiss={onDismiss}
          />
        </div>
      </div>
    </div>
  );
}

function PluginSidebarFooterDisclosureSection({
  item,
  onDismiss,
}: {
  item: PluginSidebarFooterItemSlot;
  onDismiss: () => void;
}) {
  if (item.kind !== "disclosure") return null;
  const Component = item.component;

  return (
    <section
      id={footerDisclosureId(item)}
      aria-label={item.label}
      data-testid={`plugin-sidebar-footer-disclosure-${item.pluginId}-${item.id}`}
      className="overflow-hidden rounded-xl border border-sidebar-border bg-sidebar-accent/50"
    >
      <div className="max-h-80 overflow-auto">
        <PluginSlotMount
          pluginId={item.pluginId}
          slotKind="experimental_sidebarFooter"
          slotId={item.id}
        >
          <Component dismiss={onDismiss} />
        </PluginSlotMount>
      </div>
    </section>
  );
}

export interface BuiltinFooterAction {
  id: BuiltinFooterId;
  onActivate(): void;
  href?: string;
  ariaLabel?: string;
  ariaKeyShortcuts?: string;
}

export interface FooterActionsOptions {
  onDisclosureCommand: (
    itemKey: string,
    command: ExperimentalSidebarFooterCommandKind,
    sequence?: number,
  ) => void;
  onNavigate?: () => void;
  onCustomize: () => void;
  builtInActions?: readonly BuiltinFooterAction[];
}

function useFooterActions({
  onDisclosureCommand,
  onNavigate,
  onCustomize,
  builtInActions = [],
}: FooterActionsOptions) {
  const navigate = useNavigate();
  const preferences = useSidebarFooterPreferences("sidebar");
  const isCompactViewport = useIsCompactViewport();
  const customizeAfterClose = useRef(false);

  const isAvailable = (item: FooterItem) =>
    item.kind === "plugin" ||
    builtInActions.some((action) => action.id === item.id);

  const items = preferences.items.filter(isAvailable);

  function customize() {
    customizeAfterClose.current = true;
  }

  function handleCloseAutoFocus(event: Event) {
    if (!customizeAfterClose.current) return;
    event.preventDefault();
    customizeAfterClose.current = false;
    onCustomize();
  }

  function activate(item: FooterItem) {
    if (item.kind === "builtin") {
      builtInActions.find((action) => action.id === item.id)?.onActivate();

      return;
    }

    const slot = item.slot;

    if (slot.kind === "disclosure") {
      onDisclosureCommand(footerItemKey(slot), "toggle");

      return;
    }

    onNavigate?.();
    runContainedFooterCallback(
      slot.pluginId,
      slot.source === "sidebarFooterAction"
        ? `sidebarFooterAction "${slot.id}"`
        : `experimental_sidebarFooter item "${slot.id}"`,
      () =>
        slot.onActivate({
          openPluginDetails: () => {
            void navigate(
              getPluginConfigurationRoutePath({ pluginId: slot.pluginId }),
            );
          },
        }),
    );
  }

  return {
    preferences,
    isCompactViewport,
    items,
    footerHidden: items.every((item) => preferences.hidden.includes(item.key)),
    customize,
    handleCloseAutoFocus,
    activate,
    onCustomize,
  };
}

type FooterActions = ReturnType<typeof useFooterActions>;

function FooterActionMenuItems({ actions }: { actions: FooterActions }) {
  const { items, isCompactViewport, onCustomize, customize } = actions;

  return (
    <>
      {items.map((item) => (
        <DropdownMenuItem
          key={item.key}
          onSelect={() => actions.activate(item)}
        >
          <FooterItemIcon item={item} />
          {item.label}
        </DropdownMenuItem>
      ))}
      {items.length > 0 && <DropdownMenuSeparator />}
      <DropdownMenuItem onSelect={isCompactViewport ? onCustomize : customize}>
        <Icon name="SlidersHorizontal" />
        Customize footer
      </DropdownMenuItem>
      {items.length > 0 && (
        <DropdownMenuItem
          onSelect={() =>
            actions.preferences.setFooterShown(actions.footerHidden)
          }
        >
          <Icon name={actions.footerHidden ? "Eye" : "EyeOff"} />
          {actions.footerHidden ? "Show footer" : "Hide footer"}
        </DropdownMenuItem>
      )}
    </>
  );
}

export function PluginSidebarFooterItems({
  onDisclosureCommand,
  onNavigate,
  onCustomize,
  builtInActions = [],
}: FooterActionsOptions & {
  activeDisclosureKey: string | null;
}) {
  const actions = useFooterActions({
    onDisclosureCommand,
    onNavigate,
    onCustomize,
    builtInActions,
  });

  const { preferences, items, customize, handleCloseAutoFocus } = actions;

  const previousHidden = useRef(preferences.hidden);

  useEffect(() => {
    for (const item of items) {
      if (
        item.kind === "plugin" &&
        item.slot.kind === "disclosure" &&
        preferences.hidden.includes(item.key) &&
        !previousHidden.current.includes(item.key)
      ) {
        onDisclosureCommand(footerItemKey(item.slot), "close");
      }
    }

    previousHidden.current = preferences.hidden;
  }, [items, preferences.hidden, onDisclosureCommand]);

  return (
    <>
      {items.map((item) =>
        item.kind === "plugin" ? (
          <FooterCommandObserver
            key={footerItemKey(item.slot)}
            item={item.slot}
            onDisclosureCommand={onDisclosureCommand}
          />
        ) : null,
      )}
      <SidebarMenuItem className="min-w-8 flex-none max-md:pointer-coarse:min-w-9">
        <SidebarMenu className="flex-row items-center gap-1">
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <SidebarMenuItem className="min-w-0 shrink-0">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <SidebarMenuButton
                      id={SIDEBAR_FOOTER_MORE_ID}
                      aria-label="More footer actions"
                      tooltip={{ children: "More", hidden: false, side: "top" }}
                      className={SIDEBAR_FOOTER_ACTION_CLASS}
                    >
                      <Icon name="MoreHorizontal" />
                      <span className="sr-only">More</span>
                    </SidebarMenuButton>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    side="top"
                    align="start"
                    mobileTitle="More footer actions"
                    onCloseAutoFocus={handleCloseAutoFocus}
                  >
                    <FooterActionMenuItems actions={actions} />
                  </DropdownMenuContent>
                </DropdownMenu>
              </SidebarMenuItem>
            </ContextMenuTrigger>
            <ContextMenuContent
              size="compact"
              aria-label="Footer overflow actions"
              onCloseAutoFocus={handleCloseAutoFocus}
            >
              <ContextMenuItem onSelect={customize}>
                <Icon name="SlidersHorizontal" aria-hidden />
                Customize footer
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        </SidebarMenu>
      </SidebarMenuItem>
    </>
  );
}

function FooterCommandObserver({
  item,
  onDisclosureCommand,
}: {
  item: PluginSidebarFooterItemSlot;
  onDisclosureCommand: (
    key: string,
    command: ExperimentalSidebarFooterCommandKind,
    sequence?: number,
  ) => void;
}) {
  const snapshot = useSyncExternalStore(
    item.runtime.subscribe,
    item.runtime.getSnapshot,
    item.runtime.getSnapshot,
  );

  const command = snapshot.command;
  useEffect(() => {
    if (command === null || item.kind !== "disclosure") return;
    onDisclosureCommand(footerItemKey(item), command.kind, command.sequence);
    item.runtime.acknowledgeCommand(command.sequence);
  }, [command, item, onDisclosureCommand]);

  return null;
}

export function FooterItemIcon({ item }: { item: FooterItem }) {
  return item.kind === "plugin" &&
    item.slot.source === "sidebarFooterAction" ? (
    <PluginItemIcon pluginId={item.slot.pluginId} icon={item.icon} />
  ) : (
    <Icon
      name={pluginIconName(item.icon)}
      className="size-4 shrink-0"
      aria-hidden="true"
    />
  );
}

export function runContainedFooterCallback(
  pluginId: string,
  label: string,
  callback: () => void | Promise<void>,
): void {
  const warn = (error: unknown) => {
    console.warn(
      `[plugin:${pluginId}] ${label} failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  };

  try {
    const result = callback();

    if (result instanceof Promise) result.catch(warn);
  } catch (error) {
    warn(error);
  }
}
