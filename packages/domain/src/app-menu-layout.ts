import {
  PANE_FOCUS_APP_COMMAND_IDS,
  QUESTION_SELECT_APP_COMMAND_IDS,
  THREAD_JUMP_APP_COMMAND_IDS,
  type AppCommandId,
} from "./app-keybindings.js";

export type AppMenuNode =
  | { kind: "command"; command: AppCommandId; title: string }
  | {
      kind: "role";
      role:
        | "services"
        | "hide"
        | "hideOthers"
        | "unhide"
        | "quit"
        | "cut"
        | "copy"
        | "paste"
        | "pasteAndMatchStyle"
        | "delete"
        | "selectAll"
        | "togglefullscreen"
        | "minimize"
        | "zoom"
        | "front"
        | "close";
    }
  | { kind: "separator" }
  | { kind: "submenu"; title: string; items: readonly AppMenuNode[] }
  | {
      kind: "special";
      name:
        | "about"
        | "desktopSettings"
        | "server"
        | "version"
        | "license"
        | "zoom"
        | "developer";
    };

const command = (command: AppCommandId, title: string): AppMenuNode => ({
  kind: "command",
  command,
  title,
});

const role = (
  role: Extract<AppMenuNode, { kind: "role" }>["role"],
): AppMenuNode => ({ kind: "role", role });

const separator: AppMenuNode = { kind: "separator" };

const special = (
  name: Extract<AppMenuNode, { kind: "special" }>["name"],
): AppMenuNode => ({ kind: "special", name });

export const APP_MENU_LAYOUT: readonly {
  title: string;
  items: readonly AppMenuNode[];
}[] = [
  {
    title: "Omnyo",
    items: [
      special("about"),
      separator,
      command("settings.open", "Settings…"),
      command("settings.openServers", "Server Settings…"),
      special("desktopSettings"),
      separator,
      role("services"),
      separator,
      role("hide"),
      role("hideOthers"),
      role("unhide"),
      separator,
      role("quit"),
    ],
  },
  {
    title: "File",
    items: [
      command("thread.new", "New Chat"),
      command("window.new", "New Window"),
      command("pane.tab.new", "New Tab"),
      command("file.quickOpen", "Open Quickly…"),
      command("pane.tab.reopen", "Reopen Closed Tab"),
      command("workspace.openPreferred", "Open in Preferred App"),
      command("terminal.open", "Open Terminal"),
      separator,
      command("pane.tab.close", "Close Tab"),
      role("close"),
      command("pane.close", "Close Pane"),
    ],
  },
  {
    title: "Edit",
    items: [
      command("edit.undo", "Undo"),
      command("edit.redo", "Redo"),
      separator,
      role("cut"),
      role("copy"),
      role("paste"),
      role("pasteAndMatchStyle"),
      role("delete"),
      role("selectAll"),
      separator,
      command("window.find", "Find…"),
      command("browser.find", "Find in Page"),
    ],
  },
  {
    title: "View",
    items: [
      command("sidebar.toggle", "Show Sidebar"),
      command("panel.toggle", "Show Panel"),
      command("panel.fullScreen.toggle", "Panel Full Screen"),
      command("diff.toggle", "Show Diff"),
      command("composer.terminal.toggle", "Show Composer Terminal"),
      command("pane.maximize.toggle", "Maximize Pane"),
      command("palette.open", "Command Palette…"),
      separator,
      command("interfaceDetail.toggle", "Switch to Minimalist UI"),
      separator,
      special("zoom"),
      separator,
      role("togglefullscreen"),
    ],
  },
  {
    title: "Go",
    items: [
      command("history.back", "Back"),
      command("history.forward", "Forward"),
      command("thread.search", "Search Chats…"),
      command("thread.previous", "Previous Chat"),
      command("thread.next", "Next Chat"),
      separator,
      ...(
        [
          "rail.jump.1",
          "rail.jump.2",
          "rail.jump.3",
          "rail.jump.4",
          "rail.jump.5",
          "rail.jump.6",
          "rail.jump.7",
          "rail.jump.8",
          "rail.jump.9",
        ] as const
      ).map((id, i) => command(id, i === 0 ? "All projects" : `Project ${i}`)),
      separator,
      command("space.open.agents", "Go to Chats"),
      command("space.open.bots", "Go to Bots"),
      command("space.open.team", "Go to Team"),
      command("space.open.work", "Go to Work"),
      command("space.open.canvas", "Go to Canvas"),
      command("tools.open", "Tools…"),
      separator,
      command("panel.previousTab", "Previous Panel Tab"),
      command("panel.nextTab", "Next Panel Tab"),
      {
        kind: "submenu",
        title: "Focus Pane",
        items: [
          command("pane.focus.left", "Left"),
          command("pane.focus.right", "Right"),
          command("pane.focus.up", "Up"),
          command("pane.focus.down", "Down"),
          command("pane.focus.previous", "Previous"),
          command("pane.focus.next", "Next"),
        ],
      },
      command("composer.focus", "Focus Composer"),
      command("browser.focusLocation", "Open Location…"),
      command("notifications.open", "Notifications"),
    ],
  },
  {
    title: "Chat",
    items: [
      command("thread.rename", "Rename…"),
      command("thread.archive", "Archive"),
      command("thread.shelve", "Shelve"),
      command("thread.copyLink", "Copy Link"),
      command("thread.group", "Group Selected Chats"),
      {
        kind: "submenu",
        title: "Model",
        items: [
          command("modelPicker.toggle", "Choose Model…"),
          command("modelPicker.cycleModel", "Next Model"),
          command("modelPicker.cycleModelBackward", "Previous Model"),
          command("modelPicker.cycleProvider", "Next Provider"),
          command("modelPicker.cycleProviderBackward", "Previous Provider"),
          command("modelPicker.cycleReasoning", "Next Reasoning Level"),
          command(
            "modelPicker.cycleReasoningBackward",
            "Previous Reasoning Level",
          ),
        ],
      },
    ],
  },
  {
    title: "Window",
    items: [
      role("minimize"),
      role("zoom"),
      separator,
      special("server"),
      separator,
      role("front"),
    ],
  },
  {
    title: "Help",
    items: [
      special("version"),
      separator,
      command("logs.openServerDaemon", "Open Server Logs"),
      command("dataDirectory.open", "Open Data Folder"),
      separator,
      command("plugins.enterSafeMode", "Turn On Plugin Safe Mode"),
      command("plugins.exitSafeMode", "Turn Off Plugin Safe Mode"),
      command("plugins.pruneCache", "Clear Plugin Cache"),
      separator,
      special("license"),
    ],
  },
  {
    title: "Developer",
    items: [command("window.reload", "Reload"), special("developer")],
  },
];

export function menuCommands(
  items: readonly AppMenuNode[] = APP_MENU_LAYOUT.flatMap((menu) => menu.items),
): AppCommandId[] {
  return items.flatMap((item) =>
    item.kind === "command"
      ? [item.command]
      : item.kind === "submenu"
        ? menuCommands(item.items)
        : [],
  );
}

export const APP_MENU_COMMAND_IDS = menuCommands();

export const MENU_EXCLUDED_COMMANDS: Readonly<
  Partial<Record<AppCommandId, string>>
> = {
  "app.back": "Bare Escape belongs to the focused view",
  "newChat.previousProject": "Only available in the new chat composer",
  "newChat.nextProject": "Only available in the new chat composer",
  "panel.previousNewTabItem": "Only available in the New Tab list",
  "panel.nextNewTabItem": "Only available in the New Tab list",
  "browser.reload": "Conflicts with window reload",
  "pane.tab.next": "Cycles tabs inside the focused pane via shortcut",
  "pane.tab.previous": "Cycles tabs inside the focused pane via shortcut",
  "panel.newTab": "Right panel New Tab shares the File menu item",
  "panel.reopenClosedTab":
    "Right panel Reopen Closed Tab shares the File menu item",
  "panel.close": "Right panel Close Tab shares the File menu item",
  ...Object.fromEntries(
    [
      ...THREAD_JUMP_APP_COMMAND_IDS,
      ...QUESTION_SELECT_APP_COMMAND_IDS,
      ...PANE_FOCUS_APP_COMMAND_IDS,
    ].map((id) => [id, "Context-numbered command"]),
  ),
};
