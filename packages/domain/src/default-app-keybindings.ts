import {
  PANE_FOCUS_APP_COMMAND_IDS,
  QUESTION_SELECT_APP_COMMAND_IDS,
  RAIL_JUMP_APP_COMMAND_IDS,
  SPACE_OPEN_APP_COMMAND_IDS,
  THREAD_JUMP_APP_COMMAND_IDS,
  type AppCommandContextKey,
  type AppCommandId,
  type AppDefaultKeybinding,
  type AppDefaultKeybindings,
  type AppKeybinding,
  type AppKeybindings,
  type AppShortcut,
} from "./app-keybindings.js";

interface ShortcutModifiers {
  mod?: boolean;
  meta?: boolean;
  control?: boolean;
  alt?: boolean;
  shift?: boolean;
}

interface BindingOptions {
  all?: readonly AppCommandContextKey[];
  desktopOnly?: boolean;
  none?: readonly AppCommandContextKey[];
}

function shortcut(key: string, modifiers: ShortcutModifiers = {}): AppShortcut {
  return {
    key,
    mod: modifiers.mod ?? false,
    meta: modifiers.meta ?? false,
    control: modifiers.control ?? false,
    alt: modifiers.alt ?? false,
    shift: modifiers.shift ?? false,
  };
}

function binding(
  command: AppCommandId,
  key: string,
  modifiers: ShortcutModifiers,
  options: BindingOptions = {},
): AppKeybinding {
  return {
    command,
    desktopOnly: options.desktopOnly ?? false,
    shortcut: shortcut(key, modifiers),
    when: {
      all: [...(options.all ?? [])],
      none: [...(options.none ?? [])],
    },
  };
}

function unassignedBinding(
  command: AppCommandId,
  options: BindingOptions = {},
): AppDefaultKeybinding {
  return {
    command,
    desktopOnly: options.desktopOnly ?? false,
    shortcut: null,
    when: {
      all: [...(options.all ?? [])],
      none: [...(options.none ?? [])],
    },
  };
}

function macArrowBindings(
  command: AppCommandId,
  key: string,
  modifiers: ShortcutModifiers,
  options: BindingOptions,
): AppDefaultKeybindings {
  return [
    binding(command, key, modifiers, {
      ...options,
      all: [...(options.all ?? []), "macPlatform"],
    }),
    unassignedBinding(command, {
      ...options,
      none: [...(options.none ?? []), "macPlatform"],
    }),
  ];
}

function numberedNavigationBindings(
  commands: readonly AppCommandId[],
  options: BindingOptions,
): AppKeybindings {
  return commands.flatMap((command, index) => [
    binding(
      command,
      String(index + 1),
      { control: true },
      {
        ...options,
        all: [...(options.all ?? []), "webSurface", "macPlatform"],
      },
    ),
    binding(
      command,
      String(index + 1),
      { mod: true, shift: true },
      {
        ...options,
        all: [...(options.all ?? []), "webSurface"],
        none: [...(options.none ?? []), "macPlatform"],
      },
    ),
    binding(
      command,
      String(index + 1),
      { mod: true },
      {
        ...options,
        desktopOnly: true,
      },
    ),
  ]);
}

const mainWithoutModal = {
  all: ["mainSurface"],
  none: ["modalOpen"],
} as const;

const composerWithoutModal = {
  all: ["mainSurface", "promptAvailable"],
  none: ["modalOpen", "terminalFocus", "browserFocus"],
} as const;

const pickerOpenOnly = {
  all: ["mainSurface", "modelPickerOpen"],
  none: [],
} as const;

const webMainWithoutModal = {
  all: ["mainSurface", "webSurface"],
  none: ["modalOpen"],
} as const;

const mainWithoutModalOrBrowser = {
  all: ["mainSurface"],
  none: ["modalOpen", "browserFocus"],
} as const;

const mainWithoutModalOrFocusedInput = {
  all: ["mainSurface"],
  none: ["modalOpen", "editableFocus", "terminalFocus", "browserFocus"],
} as const;

const splitWithoutModal = {
  all: ["mainSurface", "splitActive"],
  none: ["modalOpen"],
} as const;

const desktopMainWithoutModal = {
  ...mainWithoutModal,
  desktopOnly: true,
} as const;

const desktopMacMainWithoutModal = {
  ...desktopMainWithoutModal,
  all: [...mainWithoutModal.all, "macPlatform"],
} as const;

export const DEFAULT_APP_KEYBINDINGS: AppDefaultKeybindings = [
  binding("history.back", "[", { mod: true }, mainWithoutModalOrBrowser),
  binding("history.forward", "]", { mod: true }, mainWithoutModalOrBrowser),
  binding("edit.undo", "z", { mod: true }, mainWithoutModalOrFocusedInput),
  binding(
    "edit.redo",
    "z",
    { mod: true, shift: true },
    mainWithoutModalOrFocusedInput,
  ),
  binding(
    "edit.redo",
    "y",
    { control: true },
    {
      ...mainWithoutModalOrFocusedInput,
      none: [...mainWithoutModalOrFocusedInput.none, "macPlatform"],
    },
  ),
  binding(
    "edit.redo",
    "y",
    { mod: true },
    {
      ...mainWithoutModalOrFocusedInput,
      all: [...mainWithoutModalOrFocusedInput.all, "macPlatform"],
    },
  ),
  binding("palette.open", "p", { mod: true, shift: true }, mainWithoutModal),
  binding("thread.new", "o", { mod: true, shift: true }, mainWithoutModal),
  binding(
    "thread.new",
    "n",
    { mod: true },
    {
      ...mainWithoutModal,
      desktopOnly: true,
    },
  ),
  binding("thread.search", "k", { mod: true }, mainWithoutModal),
  unassignedBinding("thread.rename", mainWithoutModal),
  unassignedBinding("thread.archive", mainWithoutModal),
  binding("thread.shelve", "f", { mod: true, shift: true }, mainWithoutModal),
  binding(
    "thread.copyLink",
    "c",
    { mod: true, shift: true },
    {
      all: ["mainSurface"],
      none: ["modalOpen", "terminalFocus", "browserFocus"],
    },
  ),
  binding(
    "thread.group",
    "g",
    { mod: true },
    { all: ["mainSurface", "chatSelection"], none: ["modalOpen"] },
  ),
  binding("app.back", "Escape", {}, mainWithoutModal),
  binding("settings.open", ",", { mod: true }, mainWithoutModal),
  binding("sidebar.toggle", "\\", { mod: true }, mainWithoutModal),
  unassignedBinding("notifications.open", mainWithoutModal),
  unassignedBinding("plugins.enterSafeMode", mainWithoutModal),
  unassignedBinding("plugins.exitSafeMode", mainWithoutModal),
  unassignedBinding("plugins.pruneCache", mainWithoutModal),
  binding(
    "thread.previous",
    "[",
    { control: true, shift: true },
    { ...webMainWithoutModal, none: ["modalOpen", "macPlatform"] },
  ),
  binding(
    "thread.previous",
    "[",
    { mod: true, shift: true },
    {
      ...mainWithoutModal,
      desktopOnly: true,
      none: ["modalOpen", "macPlatform"],
    },
  ),
  binding(
    "thread.next",
    "]",
    { control: true, shift: true },
    { ...webMainWithoutModal, none: ["modalOpen", "macPlatform"] },
  ),
  binding(
    "thread.next",
    "]",
    { mod: true, shift: true },
    {
      ...mainWithoutModal,
      desktopOnly: true,
      none: ["modalOpen", "macPlatform"],
    },
  ),
  binding(
    "thread.previous",
    "ArrowUp",
    { mod: true },
    {
      ...mainWithoutModal,
      all: ["mainSurface", "macPlatform"],
      none: ["modalOpen", "editableFocus"],
    },
  ),
  binding(
    "thread.next",
    "ArrowDown",
    { mod: true },
    {
      ...mainWithoutModal,
      all: ["mainSurface", "macPlatform"],
      none: ["modalOpen", "editableFocus"],
    },
  ),
  ...numberedNavigationBindings(RAIL_JUMP_APP_COMMAND_IDS, mainWithoutModal),
  ...SPACE_OPEN_APP_COMMAND_IDS.map((command, index) =>
    binding(
      command,
      String(index + 1),
      { mod: true, alt: true },
      {
        ...mainWithoutModal,
        all: [...mainWithoutModal.all, "macPlatform"],
        desktopOnly: true,
      },
    ),
  ),
  binding(
    "tools.open",
    "l",
    { mod: true, shift: true },
    {
      ...mainWithoutModal,
      all: [...mainWithoutModal.all, "macPlatform"],
      desktopOnly: true,
    },
  ),
  ...THREAD_JUMP_APP_COMMAND_IDS.map((command) =>
    unassignedBinding(command, mainWithoutModal),
  ),
  ...(
    [
      ["pane.focus.left", "ArrowLeft"],
      ["pane.focus.right", "ArrowRight"],
      ["pane.focus.up", "ArrowUp"],
      ["pane.focus.down", "ArrowDown"],
    ] as const
  ).flatMap(([command, key]) =>
    macArrowBindings(
      command,
      key,
      { mod: true, control: true, shift: true },
      splitWithoutModal,
    ),
  ),
  unassignedBinding("pane.focus.previous", splitWithoutModal),
  unassignedBinding("pane.focus.next", splitWithoutModal),
  ...PANE_FOCUS_APP_COMMAND_IDS.map((command) =>
    unassignedBinding(command, splitWithoutModal),
  ),
  binding(
    "pane.maximize.toggle",
    "e",
    { mod: true, shift: true },
    splitWithoutModal,
  ),
  binding("pane.close", "x", { mod: true, shift: true }, splitWithoutModal),
  binding(
    "pane.tab.new",
    "t",
    { mod: true },
    {
      all: ["mainSurface"],
      desktopOnly: true,
      none: ["modalOpen", "rightPanelFocused"],
    },
  ),
  binding(
    "pane.tab.close",
    "w",
    { mod: true },
    {
      all: ["mainSurface"],
      desktopOnly: true,
      none: ["modalOpen", "rightPanelFocused"],
    },
  ),
  binding(
    "pane.tab.reopen",
    "t",
    { mod: true, shift: true },
    {
      all: ["mainSurface"],
      desktopOnly: true,
      none: ["modalOpen", "rightPanelFocused"],
    },
  ),
  binding("pane.tab.next", "Tab", { control: true }, desktopMainWithoutModal),
  binding(
    "pane.tab.next",
    "]",
    { mod: true, shift: true },
    desktopMacMainWithoutModal,
  ),
  binding(
    "pane.tab.previous",
    "Tab",
    { control: true, shift: true },
    desktopMainWithoutModal,
  ),
  binding(
    "pane.tab.previous",
    "[",
    { mod: true, shift: true },
    desktopMacMainWithoutModal,
  ),
  unassignedBinding("windowTab.new", mainWithoutModal),
  unassignedBinding("windowTab.close", mainWithoutModal),
  binding("windowTab.next", "Tab", { control: true }, desktopMainWithoutModal),
  binding(
    "windowTab.next",
    "]",
    { mod: true, shift: true },
    desktopMacMainWithoutModal,
  ),
  binding(
    "windowTab.previous",
    "Tab",
    { control: true, shift: true },
    desktopMainWithoutModal,
  ),
  binding(
    "windowTab.previous",
    "[",
    { mod: true, shift: true },
    desktopMacMainWithoutModal,
  ),
  ...macArrowBindings(
    "panel.previousTab",
    "ArrowLeft",
    { mod: true, control: true },
    mainWithoutModal,
  ),
  ...macArrowBindings(
    "panel.nextTab",
    "ArrowRight",
    { mod: true, control: true },
    mainWithoutModal,
  ),
  ...macArrowBindings(
    "panel.previousNewTabItem",
    "ArrowUp",
    { mod: true, control: true },
    mainWithoutModal,
  ),
  ...macArrowBindings(
    "panel.nextNewTabItem",
    "ArrowDown",
    { mod: true, control: true },
    mainWithoutModal,
  ),
  binding(
    "panel.newTab",
    "t",
    { mod: true },
    {
      all: ["mainSurface", "rightPanelFocused"],
      desktopOnly: true,
      none: ["modalOpen"],
    },
  ),
  binding(
    "panel.reopenClosedTab",
    "t",
    { mod: true, shift: true },
    {
      all: ["mainSurface", "rightPanelFocused"],
      desktopOnly: true,
      none: ["modalOpen"],
    },
  ),
  binding(
    "panel.close",
    "w",
    { mod: true },
    {
      all: ["mainSurface", "rightPanelFocused"],
      desktopOnly: true,
      none: ["modalOpen"],
    },
  ),
  binding("panel.toggle", "j", { mod: true, shift: true }, mainWithoutModal),
  unassignedBinding("panel.fullScreen.toggle", mainWithoutModal),
  binding("file.quickOpen", "p", { mod: true }, mainWithoutModal),
  binding(
    "diff.toggle",
    "d",
    { mod: true },
    {
      ...mainWithoutModal,
      none: ["modalOpen", "editableFocus", "terminalFocus", "browserFocus"],
    },
  ),
  binding(
    "terminal.open",
    "Enter",
    { mod: true, shift: true },
    mainWithoutModal,
  ),
  unassignedBinding("composer.focus", composerWithoutModal),
  binding(
    "composer.terminal.toggle",
    "j",
    { mod: true },
    {
      all: ["mainSurface", "promptAvailable"],
      none: ["modalOpen"],
    },
  ),
  binding(
    "modelPicker.toggle",
    "m",
    { mod: true, shift: true },
    composerWithoutModal,
  ),
  binding(
    "modelPicker.toggle",
    "m",
    { mod: true, shift: true },
    pickerOpenOnly,
  ),
  binding("modelPicker.cycleModel", "m", { alt: true }, composerWithoutModal),
  binding(
    "modelPicker.cycleModelBackward",
    "m",
    { alt: true, shift: true },
    composerWithoutModal,
  ),
  binding(
    "modelPicker.cycleProvider",
    "p",
    { alt: true },
    composerWithoutModal,
  ),
  binding(
    "modelPicker.cycleProviderBackward",
    "p",
    { alt: true, shift: true },
    composerWithoutModal,
  ),
  binding(
    "modelPicker.cycleReasoning",
    "t",
    { alt: true },
    composerWithoutModal,
  ),
  binding(
    "modelPicker.cycleReasoningBackward",
    "t",
    { alt: true, shift: true },
    composerWithoutModal,
  ),
  binding("modelPicker.cycleModel", "m", { alt: true }, pickerOpenOnly),
  binding(
    "modelPicker.cycleModelBackward",
    "m",
    { alt: true, shift: true },
    pickerOpenOnly,
  ),
  binding("modelPicker.cycleProvider", "p", { alt: true }, pickerOpenOnly),
  binding(
    "modelPicker.cycleProviderBackward",
    "p",
    { alt: true, shift: true },
    pickerOpenOnly,
  ),
  binding("modelPicker.cycleReasoning", "t", { alt: true }, pickerOpenOnly),
  binding(
    "modelPicker.cycleReasoningBackward",
    "t",
    { alt: true, shift: true },
    pickerOpenOnly,
  ),
  binding(
    "browser.focusLocation",
    "l",
    { mod: true },
    {
      all: ["mainSurface", "browserFocus"],
      desktopOnly: true,
      none: ["modalOpen"],
    },
  ),
  binding(
    "browser.reload",
    "r",
    { mod: true },
    {
      all: ["mainSurface", "browserFocus"],
      desktopOnly: true,
      none: ["modalOpen"],
    },
  ),
  binding(
    "browser.find",
    "f",
    { mod: true },
    {
      all: ["mainSurface", "browserFocus"],
      desktopOnly: true,
      none: ["modalOpen"],
    },
  ),
  binding(
    "window.find",
    "f",
    { mod: true },
    {
      all: ["mainSurface"],
      desktopOnly: true,
      none: ["modalOpen", "browserFocus"],
    },
  ),
  binding("workspace.openPreferred", "o", { mod: true }, mainWithoutModal),
  ...QUESTION_SELECT_APP_COMMAND_IDS.map((command, index) =>
    binding(
      command,
      String(index + 1),
      {},
      {
        all: ["mainSurface", "questionOpen"],
        none: ["modalOpen", "editableFocus"],
      },
    ),
  ),
  binding(
    "window.new",
    "n",
    { mod: true, shift: true },
    {
      ...mainWithoutModal,
      desktopOnly: true,
    },
  ),
  unassignedBinding("logs.openServerDaemon", {
    all: ["mainSurface", "macPlatform"],
    desktopOnly: true,
    none: ["modalOpen"],
  }),
  unassignedBinding("window.reload", {
    all: ["mainSurface"],
    desktopOnly: true,
    none: ["modalOpen"],
  }),
  unassignedBinding("dataDirectory.open", {
    all: ["mainSurface"],
    desktopOnly: true,
    none: ["modalOpen"],
  }),
];
