import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  PANE_DIRECTION_APP_COMMAND_IDS,
  APP_MENU_COMMAND_IDS,
  type AppCommandId,
  defaultAppSettings,
  isAppKeybindingAvailableForClient,
  keyboardPlatform,
  isMacKeyboardPlatform,
  matchesAppShortcut,
  normalizeAppShortcutInputKey,
  type AppCommandContext,
  type AppCommandContextKey,
  type AppDefaultKeybinding,
  type AppKeybinding,
  type KeyboardCommandId,
  type AppShortcut,
} from "@omnyo/domain";
import type { OmnyoDesktopMenuState } from "@omnyo/desktop-contract";
import { usePluginCommandBindings } from "@/hooks/usePluginCommandBindings";
import { useSystemConfig } from "@/hooks/queries/system-queries";
import { getOmnyoDesktopInfo } from "@/lib/omnyo-desktop";
import {
  browserPlatform,
  isEditableKeyboardTarget,
  matchesAppCommandContext,
  presentAppShortcut,
  type AppShortcutPresentation,
} from "@/lib/app-keybindings";

interface AppCommandInvocation {
  target: EventTarget | null;
}

type AppCommandHandler = (invocation: AppCommandInvocation) => boolean;

interface AppCommandHandlerRegistration {
  handler: AppCommandHandler;
  isAvailable: (invocation: AppCommandInvocation) => boolean;
  priority: number;
  sequence: number;
}

export interface AppCommandAvailabilitySnapshot {
  isAvailable: (command: KeyboardCommandId) => boolean;
}

interface AppCommandProviderValue {
  buildAvailabilitySnapshot: (
    target: EventTarget | null,
    allowEditableFocus?: boolean,
  ) => AppCommandAvailabilitySnapshot;
  dispatch: (command: KeyboardCommandId, target: EventTarget | null) => boolean;
  getShortcut: (command: KeyboardCommandId) => AppShortcut | null;
  getShortcutCommand: (
    event: KeyboardEvent,
    commands: readonly KeyboardCommandId[],
  ) => KeyboardCommandId | null;
  handleKeyboardEvent: (
    event: KeyboardEvent,
    options?: { allowEditableFocus: boolean },
  ) => boolean;
  isCommandAvailable: (
    command: KeyboardCommandId,
    target: EventTarget | null,
  ) => boolean;
  registerContext: (
    key: AppCommandContextKey,
    source: symbol,
    active: boolean,
  ) => void;
  registerHandler: (
    command: KeyboardCommandId,
    registration: Omit<AppCommandHandlerRegistration, "sequence">,
  ) => () => void;
  runOutsideKeyboard: (
    command: KeyboardCommandId,
    target: EventTarget | null,
  ) => boolean;
  suspendShortcuts: () => () => void;
  setMenuTitle(command: AppCommandId, title: string | null): void;
  setEditMenuState(state: Pick<OmnyoDesktopMenuState, "undo" | "redo">): void;
}

const AppCommandContextValue = createContext<AppCommandProviderValue | null>(
  null,
);

interface ShortcutHintHold {
  dismiss: () => void;
}

const ShortcutHintHoldContext = createContext<ShortcutHintHold | null>(null);

const SHORTCUT_HINT_HOLD_DELAY_MS = 4_001;

const EMPTY_CONTEXT: AppCommandContext = {
  mainSurface: false,
  modalOpen: false,
  editableFocus: false,
  terminalFocus: false,
  browserFocus: false,
  modelPickerOpen: false,
  questionOpen: false,
  promptAvailable: false,
  splitActive: false,
  chatSelection: false,
  rightPanelFocused: false,
  webSurface: false,
  macPlatform: false,
  windowsPlatform: false,
  linuxPlatform: false,
};

const OPEN_MODAL_SELECTOR = [
  '[aria-modal="true"]:not([inert]):not([inert] *):not([data-state="closed"])',
  '[role="dialog"][data-state="open"]:not([aria-modal="false"]):not([inert]):not([inert] *)',
].join(", ");

const PANE_NAVIGATION_COMMANDS: readonly KeyboardCommandId[] = [
  "panel.previousTab",
  "panel.nextTab",
  "panel.previousNewTabItem",
  "panel.nextNewTabItem",
  ...PANE_DIRECTION_APP_COMMAND_IDS,
  "pane.focus.previous",
  "pane.focus.next",
];

interface IndexedKeybinding {
  binding: AppKeybinding;
  index: number;
}

interface KeybindingIndex {
  bindings: readonly AppKeybinding[];
  isDesktop: boolean;
  platform: string;
  isMac: boolean;
  byCommand: Map<KeyboardCommandId, AppShortcut>;
  byMaskAndKey: Map<number, Map<string, IndexedKeybinding[]>>;
  hasUnmodifiedSingleCharBinding: boolean;
}

interface DefaultKeybindingIndex {
  defaults: readonly AppDefaultKeybinding[];
  isDesktop: boolean;
  platform: string;
  byCommand: Map<KeyboardCommandId, AppDefaultKeybinding[]>;
}

function modifierBitmask(
  metaKey: boolean,
  ctrlKey: boolean,
  altKey: boolean,
  shiftKey: boolean,
): number {
  return (
    (metaKey ? 1 : 0) |
    (ctrlKey ? 2 : 0) |
    (altKey ? 4 : 0) |
    (shiftKey ? 8 : 0)
  );
}

function buildKeybindingIndex(
  bindings: readonly AppKeybinding[],
  isDesktop: boolean,
  platform: string,
): KeybindingIndex {
  const isMac = isMacKeyboardPlatform(platform);
  const byCommand = new Map<KeyboardCommandId, AppShortcut>();
  const byMaskAndKey = new Map<number, Map<string, IndexedKeybinding[]>>();
  let hasUnmodifiedSingleCharBinding = false;

  for (let index = bindings.length - 1; index >= 0; index -= 1) {
    const binding = bindings[index];

    if (
      !binding ||
      !isAppKeybindingAvailableForClient(binding, { isDesktop, platform })
    ) {
      continue;
    }

    if (!byCommand.has(binding.command)) {
      byCommand.set(binding.command, binding.shortcut);
    }

    const { shortcut } = binding;
    const expectedMeta = shortcut.meta || (shortcut.mod && isMac);
    const expectedControl = shortcut.control || (shortcut.mod && !isMac);

    const mask = modifierBitmask(
      expectedMeta,
      expectedControl,
      shortcut.alt,
      shortcut.shift,
    );

    const normalizedKey = shortcut.key.toLowerCase();

    if (mask === 0 && normalizedKey.length === 1) {
      hasUnmodifiedSingleCharBinding = true;
    }

    let byKey = byMaskAndKey.get(mask);

    if (byKey === undefined) {
      byKey = new Map<string, IndexedKeybinding[]>();
      byMaskAndKey.set(mask, byKey);
    }

    let bucket = byKey.get(normalizedKey);

    if (bucket === undefined) {
      bucket = [];
      byKey.set(normalizedKey, bucket);
    }

    bucket.push({ binding, index });
  }

  return {
    bindings,
    isDesktop,
    platform,
    isMac,
    byCommand,
    byMaskAndKey,
    hasUnmodifiedSingleCharBinding,
  };
}

function buildDefaultKeybindingIndex(
  defaults: readonly AppDefaultKeybinding[],
  isDesktop: boolean,
  platform: string,
): DefaultKeybindingIndex {
  const byCommand = new Map<KeyboardCommandId, AppDefaultKeybinding[]>();

  for (const binding of defaults) {
    if (!isAppKeybindingAvailableForClient(binding, { isDesktop, platform })) {
      continue;
    }

    let bucket = byCommand.get(binding.command);

    if (bucket === undefined) {
      bucket = [];
      byCommand.set(binding.command, bucket);
    }

    bucket.push(binding);
  }

  return { defaults, isDesktop, platform, byCommand };
}

function getShortcutCandidates(
  index: KeybindingIndex,
  event: KeyboardEvent,
): readonly IndexedKeybinding[] | null {
  if (
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !index.hasUnmodifiedSingleCharBinding &&
    event.key.length === 1
  ) {
    return null;
  }

  const mask = modifierBitmask(
    event.metaKey,
    event.ctrlKey,
    event.altKey,
    event.shiftKey,
  );

  const byKey = index.byMaskAndKey.get(mask);

  if (byKey === undefined) return null;

  const primaryKey = normalizeAppShortcutInputKey(event).toLowerCase();
  const primaryBucket = byKey.get(primaryKey);

  const layoutKey = !event.altKey
    ? event.key === " " || event.key === "Spacebar"
      ? "space"
      : event.key.toLowerCase()
    : primaryKey;

  const secondaryBucket =
    layoutKey !== primaryKey ? byKey.get(layoutKey) : undefined;

  if (primaryBucket === undefined && secondaryBucket === undefined) {
    return null;
  }

  if (secondaryBucket === undefined) return primaryBucket ?? null;

  if (primaryBucket === undefined) return secondaryBucket;

  const merged: IndexedKeybinding[] = [];
  let left = 0;
  let right = 0;

  while (left < primaryBucket.length && right < secondaryBucket.length) {
    if (primaryBucket[left]!.index >= secondaryBucket[right]!.index) {
      merged.push(primaryBucket[left]!);
      left += 1;
    } else {
      merged.push(secondaryBucket[right]!);
      right += 1;
    }
  }

  while (left < primaryBucket.length) {
    merged.push(primaryBucket[left]!);
    left += 1;
  }

  while (right < secondaryBucket.length) {
    merged.push(secondaryBucket[right]!);
    right += 1;
  }

  return merged;
}

function areDesktopMenuStatesEqual(
  previous: OmnyoDesktopMenuState | null,
  next: OmnyoDesktopMenuState,
): boolean {
  if (previous === null) return false;

  if (
    previous.undo.target !== next.undo.target ||
    previous.undo.title !== next.undo.title ||
    previous.undo.enabled !== next.undo.enabled ||
    previous.redo.target !== next.redo.target ||
    previous.redo.title !== next.redo.title ||
    previous.redo.enabled !== next.redo.enabled
  ) {
    return false;
  }

  for (const command of APP_MENU_COMMAND_IDS) {
    const prevCommand = previous.commands[command];
    const nextCommand = next.commands[command];

    if (
      prevCommand?.enabled !== nextCommand?.enabled ||
      prevCommand?.title !== nextCommand?.title
    ) {
      return false;
    }
  }

  return true;
}

export function hasOpenModal(): boolean {
  return document.querySelector(OPEN_MODAL_SELECTOR) !== null;
}

export function AppCommandProvider({ children }: { children: ReactNode }) {
  const systemConfig = useSystemConfig();

  const { keybindings, defaults: defaultKeybindings } =
    usePluginCommandBindings();

  const showKeyboardHints =
    systemConfig.data?.generalSettings?.showKeyboardHints ??
    defaultAppSettings.showKeyboardHints;

  const isDesktop = getOmnyoDesktopInfo() !== null;

  const [shortcutHintHold, setShortcutHintHold] =
    useState<ShortcutHintHold | null>(null);

  const keybindingsRef = useRef(keybindings);
  const keybindingIndexRef = useRef<KeybindingIndex | null>(null);
  const defaultKeybindingIndexRef = useRef<DefaultKeybindingIndex | null>(null);

  const getKeybindingIndex = useCallback(
    (bindings: readonly AppKeybinding[]): KeybindingIndex => {
      const platform = browserPlatform();
      const cached = keybindingIndexRef.current;

      if (
        cached !== null &&
        cached.bindings === bindings &&
        cached.isDesktop === isDesktop &&
        cached.platform === platform
      ) {
        return cached;
      }

      const next = buildKeybindingIndex(bindings, isDesktop, platform);
      keybindingIndexRef.current = next;

      return next;
    },
    [isDesktop],
  );

  const getDefaultKeybindingIndex = useCallback((): DefaultKeybindingIndex => {
    const platform = browserPlatform();
    const cached = defaultKeybindingIndexRef.current;

    if (
      cached !== null &&
      cached.defaults === defaultKeybindings &&
      cached.isDesktop === isDesktop &&
      cached.platform === platform
    ) {
      return cached;
    }

    const next = buildDefaultKeybindingIndex(
      defaultKeybindings,
      isDesktop,
      platform,
    );

    defaultKeybindingIndexRef.current = next;

    return next;
  }, [defaultKeybindings, isDesktop]);

  const handlersRef = useRef(
    new Map<KeyboardCommandId, Map<symbol, AppCommandHandlerRegistration>>(),
  );

  const activeContextsRef = useRef(
    new Map<AppCommandContextKey, Set<symbol>>(),
  );

  const menuTitlesRef = useRef(new Map<AppCommandId, string>());

  const editMenuRef = useRef<Pick<OmnyoDesktopMenuState, "undo" | "redo">>({
    undo: { target: "text", title: "Undo", enabled: true },
    redo: { target: "text", title: "Redo", enabled: true },
  });

  const notifyMenu = useCallback(() => {
    window.dispatchEvent(new Event("omnyo-menu-state-change"));
  }, []);

  const setMenuTitle = useCallback(
    (command: AppCommandId, title: string | null) => {
      if (title === null) menuTitlesRef.current.delete(command);
      else menuTitlesRef.current.set(command, title);
      notifyMenu();
    },
    [notifyMenu],
  );

  const setEditMenuState = useCallback(
    (state: Pick<OmnyoDesktopMenuState, "undo" | "redo">) => {
      const previous = editMenuRef.current;

      if (
        previous.undo.target === state.undo.target &&
        previous.undo.title === state.undo.title &&
        previous.undo.enabled === state.undo.enabled &&
        previous.redo.target === state.redo.target &&
        previous.redo.title === state.redo.title &&
        previous.redo.enabled === state.redo.enabled
      ) {
        return;
      }

      editMenuRef.current = state;
      notifyMenu();
    },
    [notifyMenu],
  );

  const sequenceRef = useRef(0);
  const shortcutSuspensionsRef = useRef(0);
  const attemptedEventsRef = useRef(new WeakSet<KeyboardEvent>());

  useEffect(() => {
    if (!showKeyboardHints) return;
    const isMac = isMacKeyboardPlatform(browserPlatform());
    const modifierKey = isMac ? "Meta" : "Control";
    const pressedKeys = new Set<string>();
    let hold: number | "revealed" | null = null;

    const clearModifierHold = () => {
      if (hold === "revealed") setShortcutHintHold(null);
      else if (hold !== null) window.clearTimeout(hold);
      hold = null;
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      const key = event.code || event.key;
      const alreadyPressed = pressedKeys.has(key);
      pressedKeys.add(key);

      const onlyHintModifierHeld =
        event.key === modifierKey &&
        pressedKeys.size === 1 &&
        !event.shiftKey &&
        !event.altKey &&
        (isMac
          ? event.metaKey && !event.ctrlKey
          : event.ctrlKey && !event.metaKey);

      if (!onlyHintModifierHeld) {
        clearModifierHold();

        return;
      }

      if (alreadyPressed || event.repeat) return;

      hold = window.setTimeout(() => {
        hold = "revealed";
        setShortcutHintHold({ dismiss: resetPressedKeys });
      }, SHORTCUT_HINT_HOLD_DELAY_MS);
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      pressedKeys.delete(event.code || event.key);
      clearModifierHold();
    };

    const resetPressedKeys = () => {
      pressedKeys.clear();
      clearModifierHold();
    };

    const handleVisibilityChange = () => {
      if (document.hidden) resetPressedKeys();
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    window.addEventListener("blur", resetPressedKeys);
    document.addEventListener("visibilitychange", handleVisibilityChange);

    const unsubscribeNativeInterruption =
      getOmnyoDesktopInfo()?.onShortcutHintInterrupted?.(clearModifierHold);

    return () => {
      resetPressedKeys();
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
      window.removeEventListener("blur", resetPressedKeys);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      unsubscribeNativeInterruption?.();
    };
  }, [showKeyboardHints]);

  useEffect(() => {
    keybindingsRef.current = keybindings;
  }, [keybindings]);

  const registerHandler = useCallback<
    AppCommandProviderValue["registerHandler"]
  >(
    (command, registration) => {
      const token = Symbol(command);
      const registrations = handlersRef.current.get(command) ?? new Map();
      sequenceRef.current += 1;
      registrations.set(token, {
        ...registration,
        sequence: sequenceRef.current,
      });
      handlersRef.current.set(command, registrations);
      notifyMenu();

      return () => {
        registrations.delete(token);

        if (registrations.size === 0) {
          handlersRef.current.delete(command);
        }

        notifyMenu();
      };
    },
    [notifyMenu],
  );

  const registerContext = useCallback<
    AppCommandProviderValue["registerContext"]
  >(
    (key, source, active) => {
      const sources = activeContextsRef.current.get(key) ?? new Set<symbol>();

      if (active) {
        sources.add(source);
        activeContextsRef.current.set(key, sources);
      } else {
        sources.delete(source);

        if (sources.size === 0) {
          activeContextsRef.current.delete(key);
        }
      }

      notifyMenu();

      if (key === "splitActive") {
        getOmnyoDesktopInfo()?.setSplitNavigationEnabled?.(sources.size > 0);
      }
    },
    [notifyMenu],
  );

  const dispatch = useCallback(
    (command: KeyboardCommandId, target: EventTarget | null): boolean => {
      const registrations = handlersRef.current.get(command);

      if (!registrations) return false;

      const ordered = [...registrations.values()].sort(
        (left, right) =>
          right.priority - left.priority || right.sequence - left.sequence,
      );

      for (const registration of ordered) {
        if (!registration.isAvailable({ target })) continue;

        if (registration.handler({ target })) return true;
      }

      return false;
    },
    [],
  );

  const currentContext = useCallback(
    (target: EventTarget | null): AppCommandContext => {
      const next = { ...EMPTY_CONTEXT };
      const platform = keyboardPlatform(browserPlatform());
      const element = target instanceof HTMLElement ? target : null;
      next.mainSurface = true;
      next.modalOpen = hasOpenModal();
      next.editableFocus = isEditableKeyboardTarget(target);
      next.terminalFocus =
        element !== null && element.closest("[data-app-terminal]") !== null;
      next.browserFocus =
        element !== null && element.closest("[data-app-browser]") !== null;
      next.rightPanelFocused =
        element !== null && element.closest("[data-right-panel]") !== null;
      next.webSurface = !isDesktop;
      next.macPlatform = platform === "mac";
      next.windowsPlatform = platform === "windows";
      next.linuxPlatform = platform === "linux";

      for (const key of activeContextsRef.current.keys()) {
        next[key] = true;
      }

      return next;
    },
    [isDesktop],
  );

  const isCommandAvailableWithContext = useCallback(
    (
      command: KeyboardCommandId,
      target: EventTarget | null,
      baseContext: AppCommandContext,
      allowEditableFocus = false,
    ): boolean => {
      const registrations = handlersRef.current.get(command);

      if (
        registrations === undefined ||
        ![...registrations.values()].some((registration) =>
          registration.isAvailable({ target }),
        )
      ) {
        return false;
      }

      const applicable = getDefaultKeybindingIndex().byCommand.get(command);

      if (applicable === undefined || applicable.length === 0) return false;

      const context = allowEditableFocus
        ? { ...baseContext, editableFocus: false }
        : baseContext;

      return applicable.some(
        (binding) =>
          binding.when.all.every((key) => context[key]) &&
          (!allowEditableFocus ||
            binding.when.none.every((key) => !context[key])),
      );
    },
    [getDefaultKeybindingIndex],
  );

  const buildAvailabilitySnapshot = useCallback(
    (
      target: EventTarget | null,
      allowEditableFocus = false,
    ): AppCommandAvailabilitySnapshot => {
      let cachedContext: AppCommandContext | null = null;
      const defaultIndex = getDefaultKeybindingIndex();

      return {
        isAvailable: (command) => {
          const registrations = handlersRef.current.get(command);

          if (
            registrations === undefined ||
            ![...registrations.values()].some((registration) =>
              registration.isAvailable({ target }),
            )
          ) {
            return false;
          }

          const applicable = defaultIndex.byCommand.get(command);

          if (applicable === undefined || applicable.length === 0) {
            return false;
          }

          cachedContext ??= currentContext(target);

          const context = allowEditableFocus
            ? { ...cachedContext, editableFocus: false }
            : cachedContext;

          return applicable.some(
            (binding) =>
              binding.when.all.every((key) => context[key]) &&
              (!allowEditableFocus ||
                binding.when.none.every((key) => !context[key])),
          );
        },
      };
    },
    [currentContext, getDefaultKeybindingIndex],
  );

  const isCommandAvailable = useCallback(
    (
      command: KeyboardCommandId,
      target: EventTarget | null,
      allowEditableFocus = false,
    ): boolean => {
      const registrations = handlersRef.current.get(command);

      if (
        registrations === undefined ||
        ![...registrations.values()].some((registration) =>
          registration.isAvailable({ target }),
        )
      ) {
        return false;
      }

      return isCommandAvailableWithContext(
        command,
        target,
        currentContext(target),
        allowEditableFocus,
      );
    },
    [currentContext, isCommandAvailableWithContext],
  );

  const getShortcut = useCallback(
    (command: KeyboardCommandId): AppShortcut | null => {
      return getKeybindingIndex(keybindings).byCommand.get(command) ?? null;
    },
    [getKeybindingIndex, keybindings],
  );

  const getShortcutCommand = useCallback(
    (
      event: KeyboardEvent,
      commands: readonly KeyboardCommandId[],
    ): KeyboardCommandId | null => {
      if (event.defaultPrevented || event.isComposing || event.repeat) {
        return null;
      }

      const index = getKeybindingIndex(keybindings);
      const candidates = getShortcutCandidates(index, event);

      if (candidates === null) return null;

      for (const { binding } of candidates) {
        if (
          commands.includes(binding.command) &&
          matchesAppShortcut(event, binding.shortcut, index.isMac)
        ) {
          return binding.command;
        }
      }

      return null;
    },
    [getKeybindingIndex, keybindings],
  );

  const handleKeyboardEvent = useCallback(
    (
      event: KeyboardEvent,
      options?: { allowEditableFocus: boolean },
    ): boolean => {
      if (event.defaultPrevented || event.isComposing || event.repeat) {
        return false;
      }

      if (attemptedEventsRef.current.has(event)) return false;
      attemptedEventsRef.current.add(event);

      if (shortcutSuspensionsRef.current > 0) return false;
      const index = getKeybindingIndex(keybindingsRef.current);
      const candidates = getShortcutCandidates(index, event);

      if (candidates === null) return false;

      let context: AppCommandContext | null = null;

      for (const { binding } of candidates) {
        if (!matchesAppShortcut(event, binding.shortcut, index.isMac)) continue;
        context ??= currentContext(event.target);

        const bindingContext =
          options?.allowEditableFocus &&
          (binding.command === "edit.undo" || binding.command === "edit.redo")
            ? { ...context, editableFocus: false }
            : context;

        if (!matchesAppCommandContext(binding, bindingContext)) continue;

        if (!dispatch(binding.command, event.target)) return false;
        event.preventDefault();
        event.stopPropagation();

        return true;
      }

      return false;
    },
    [currentContext, dispatch, getKeybindingIndex],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      handleKeyboardEvent(event);
    };

    const handlePaneNavigation = (event: KeyboardEvent) => {
      if (getShortcutCommand(event, PANE_NAVIGATION_COMMANDS) !== null) {
        handleKeyboardEvent(event);
      }
    };

    window.addEventListener("keydown", handlePaneNavigation, true);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      window.removeEventListener("keydown", handlePaneNavigation, true);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [getShortcutCommand, handleKeyboardEvent]);

  const runOutsideKeyboard = useCallback(
    (command: KeyboardCommandId, target: EventTarget | null): boolean => {
      if (shortcutSuspensionsRef.current > 0) return false;

      if (!isCommandAvailable(command, target, true)) return false;

      return dispatch(command, target);
    },
    [dispatch, isCommandAvailable],
  );

  useEffect(() => {
    const desktop = getOmnyoDesktopInfo();

    if (!desktop?.onAppCommand) return;

    return desktop.onAppCommand((command) => {
      const target = document.activeElement;

      runOutsideKeyboard(command, target);
    });
  }, [runOutsideKeyboard]);

  useEffect(() => {
    const desktop = getOmnyoDesktopInfo();

    if (!desktop?.setMenuState) return;
    let frame: number | null = null;
    let focusTimer: number | null = null;
    let previousState: OmnyoDesktopMenuState | null = null;

    const publish = () => {
      frame = null;
      const commands: OmnyoDesktopMenuState["commands"] = {};
      const activeElement = document.activeElement;
      const shortcutsSuspended = shortcutSuspensionsRef.current !== 0;

      const availability = shortcutsSuspended
        ? null
        : buildAvailabilitySnapshot(activeElement, true);

      const railTargets = document.querySelectorAll<HTMLButtonElement>(
        "button[data-rail-scope-target]",
      );

      for (const command of APP_MENU_COMMAND_IDS) {
        const railIndex = command.startsWith("rail.jump.")
          ? Number(command.split(".").at(-1)) - 1
          : null;

        const railTarget = railIndex === null ? null : railTargets[railIndex];

        const title =
          menuTitlesRef.current.get(command) ??
          railTarget?.getAttribute("aria-label") ??
          undefined;

        commands[command] = {
          enabled:
            !shortcutsSuspended &&
            availability !== null &&
            availability.isAvailable(command),
          ...(title ? { title } : {}),
        };
      }

      const state: OmnyoDesktopMenuState = { commands, ...editMenuRef.current };

      if (!areDesktopMenuStatesEqual(previousState, state)) {
        previousState = state;
        desktop.setMenuState?.(state);
      }
    };

    const schedule = () => {
      if (frame === null) frame = window.requestAnimationFrame(publish);
    };

    const scheduleFocus = () => {
      if (focusTimer !== null) window.clearTimeout(focusTimer);
      focusTimer = window.setTimeout(() => {
        focusTimer = null;
        schedule();
      }, 100);
    };

    const immediateEvents = ["popstate", "omnyo-menu-state-change"];
    const focusEvents = ["focusin", "focusout"];

    for (const event of immediateEvents)
      window.addEventListener(event, schedule);

    for (const event of focusEvents)
      window.addEventListener(event, scheduleFocus);
    schedule();

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);

      if (focusTimer !== null) window.clearTimeout(focusTimer);

      for (const event of immediateEvents)
        window.removeEventListener(event, schedule);

      for (const event of focusEvents)
        window.removeEventListener(event, scheduleFocus);
    };
  }, [buildAvailabilitySnapshot, keybindings]);

  const suspendShortcuts = useCallback(() => {
    shortcutSuspensionsRef.current += 1;
    notifyMenu();
    let released = false;

    return () => {
      if (released) return;
      released = true;
      shortcutSuspensionsRef.current -= 1;
      notifyMenu();
    };
  }, [notifyMenu]);

  const value = useMemo<AppCommandProviderValue>(
    () => ({
      buildAvailabilitySnapshot,
      dispatch,
      getShortcut,
      getShortcutCommand,
      handleKeyboardEvent,
      isCommandAvailable,
      registerContext,
      registerHandler,
      runOutsideKeyboard,
      suspendShortcuts,
      setMenuTitle,
      setEditMenuState,
    }),
    [
      buildAvailabilitySnapshot,
      dispatch,
      getShortcut,
      getShortcutCommand,
      handleKeyboardEvent,
      isCommandAvailable,
      registerContext,
      registerHandler,
      runOutsideKeyboard,
      suspendShortcuts,
      setMenuTitle,
      setEditMenuState,
    ],
  );

  return (
    <AppCommandContextValue.Provider value={value}>
      <ShortcutHintHoldContext.Provider value={shortcutHintHold}>
        {children}
      </ShortcutHintHoldContext.Provider>
    </AppCommandContextValue.Provider>
  );
}

export function useAppCommandHandler(
  command: KeyboardCommandId,
  handler: AppCommandHandler,
  priority = 0,
  enabled = true,
  isAvailable?: (invocation: AppCommandInvocation) => boolean,
): void {
  const commands = useMemo(() => [command], [command]);
  const handlerRef = useRef(handler);
  useLayoutEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  const indexedHandler = useCallback(
    (_index: number, invocation: AppCommandInvocation) =>
      handlerRef.current(invocation),
    [],
  );

  const indexedIsAvailable = useMemo(
    () =>
      isAvailable !== undefined
        ? (_index: number, invocation: AppCommandInvocation) =>
            isAvailable(invocation)
        : undefined,
    [isAvailable],
  );

  useIndexedAppCommandHandlers(
    commands,
    indexedHandler,
    priority,
    enabled,
    indexedIsAvailable,
  );
}

export function useIndexedAppCommandHandlers(
  commands: readonly KeyboardCommandId[],
  handler: (index: number, invocation: AppCommandInvocation) => boolean,
  priority = 0,
  enabled = true,
  isAvailable?: (index: number, invocation: AppCommandInvocation) => boolean,
): void {
  const registerHandler = useContext(AppCommandContextValue)?.registerHandler;
  const handlerRef = useRef(handler);
  const isAvailableRef = useRef(isAvailable);
  const hasIsAvailable = isAvailable !== undefined;
  useLayoutEffect(() => {
    handlerRef.current = handler;
    isAvailableRef.current = isAvailable;
  }, [handler, isAvailable]);
  useLayoutEffect(() => {
    if (hasIsAvailable) {
      window.dispatchEvent(new Event("omnyo-menu-state-change"));
    }
  }, [hasIsAvailable]);
  useEffect(() => {
    if (!registerHandler || !enabled) return;

    const unregister = commands.map((command, index) =>
      registerHandler(command, {
        handler: (invocation) => handlerRef.current(index, invocation),
        isAvailable: (invocation) =>
          isAvailableRef.current?.(index, invocation) ?? true,
        priority,
      }),
    );

    window.dispatchEvent(new Event("omnyo-menu-state-change"));

    return () => {
      unregister.forEach((dispose) => dispose());
      window.dispatchEvent(new Event("omnyo-menu-state-change"));
    };
  }, [commands, enabled, priority, registerHandler]);
}

export function useAppCommandKeyDispatch(): AppCommandProviderValue["handleKeyboardEvent"] {
  const handleKeyboardEvent = useContext(
    AppCommandContextValue,
  )?.handleKeyboardEvent;

  return useCallback(
    (event, options) => handleKeyboardEvent?.(event, options) ?? false,
    [handleKeyboardEvent],
  );
}

export interface AppCommandRunner {
  buildAvailabilitySnapshot: (
    target: EventTarget | null,
    allowEditableFocus?: boolean,
  ) => AppCommandAvailabilitySnapshot;
  dispatch: (command: KeyboardCommandId, target: EventTarget | null) => boolean;
  getShortcutCommand: AppCommandProviderValue["getShortcutCommand"];
  isCommandAvailable: (
    command: KeyboardCommandId,
    target: EventTarget | null,
  ) => boolean;
  /**
   * Run a command from a source without a key event (a mouse button): only
   * when shortcuts are not suspended and its keybinding's context allows it.
   */
  runOutsideKeyboard: (
    command: KeyboardCommandId,
    target: EventTarget | null,
  ) => boolean;
}

const EMPTY_AVAILABILITY_SNAPSHOT: AppCommandAvailabilitySnapshot = {
  isAvailable: () => false,
};

export function useAppCommandRunner(): AppCommandRunner {
  const value = useContext(AppCommandContextValue);

  return useMemo(
    () => ({
      buildAvailabilitySnapshot: (target, allowEditableFocus) =>
        value?.buildAvailabilitySnapshot(target, allowEditableFocus) ??
        EMPTY_AVAILABILITY_SNAPSHOT,
      dispatch: (command, target) => value?.dispatch(command, target) ?? false,
      getShortcutCommand: (event, commands) =>
        value?.getShortcutCommand(event, commands) ?? null,
      isCommandAvailable: (command, target) =>
        value?.isCommandAvailable(command, target) ?? false,
      runOutsideKeyboard: (command, target) =>
        value?.runOutsideKeyboard(command, target) ?? false,
    }),
    [value],
  );
}

export function useAppCommandContext(
  key: AppCommandContextKey,
  active: boolean,
): void {
  const registerContext = useContext(AppCommandContextValue)?.registerContext;
  const sourceRef = useRef(Symbol(key));
  useEffect(() => {
    if (!registerContext) return;
    const source = sourceRef.current;
    registerContext(key, source, active);

    return () => registerContext(key, source, false);
  }, [active, key, registerContext]);
}

export function useAppCommandShortcut(
  command: KeyboardCommandId,
): AppShortcutPresentation | null {
  const value = useContext(AppCommandContextValue);

  return useMemo(() => {
    const shortcut = value?.getShortcut(command);

    if (!shortcut) return null;

    return presentAppShortcut(shortcut, browserPlatform());
  }, [command, value]);
}

export function useSuspendAppShortcuts(): AppCommandProviderValue["suspendShortcuts"] {
  const suspendShortcuts = useContext(AppCommandContextValue)?.suspendShortcuts;

  return useCallback(
    () => suspendShortcuts?.() ?? (() => {}),
    [suspendShortcuts],
  );
}

export function useShortcutHintHold(): ShortcutHintHold | null {
  return useContext(ShortcutHintHoldContext);
}

export function useIsAppCommandModifierHeld(): boolean {
  return useShortcutHintHold() !== null;
}

export function useAppCommandShortcuts<Command extends KeyboardCommandId>(
  commands: readonly Command[],
): ReadonlyMap<Command, AppShortcutPresentation> {
  const value = useContext(AppCommandContextValue);

  return useMemo(() => {
    const presentations = new Map<Command, AppShortcutPresentation>();
    const platform = browserPlatform();

    for (const command of commands) {
      const shortcut = value?.getShortcut(command);

      if (!shortcut) continue;
      presentations.set(command, presentAppShortcut(shortcut, platform));
    }

    return presentations;
  }, [commands, value]);
}

export function useDesktopMenuTitle(
  command: AppCommandId,
  title: string,
  enabled = true,
): void {
  const setMenuTitle = useContext(AppCommandContextValue)?.setMenuTitle;
  useEffect(() => {
    if (!enabled) return;
    setMenuTitle?.(command, title);

    return () => setMenuTitle?.(command, null);
  }, [command, title, setMenuTitle, enabled]);
}

export function useDesktopEditMenuPublisher() {
  return useContext(AppCommandContextValue)?.setEditMenuState;
}
