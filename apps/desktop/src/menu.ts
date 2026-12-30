import {
  app,
  Menu,
  shell,
  type BaseWindow,
  type MenuItemConstructorOptions,
} from "electron";
import type { OmnyoDesktopZoomCommand } from "@omnyo/desktop-contract";
import {
  APP_MENU_COMMAND_IDS,
  APP_MENU_LAYOUT,
  type AppMenuNode,
  type AppCommandId,
  type AppKeybindings,
} from "@omnyo/domain";
import type {
  OmnyoDesktopMenuState,
  OmnyoDesktopVersionSummary,
} from "@omnyo/desktop-contract";
import { desktopMenuLabel } from "./desktop-menu-label.js";
import { menuAcceleratorForCommand } from "./desktop-menu-shortcuts.js";
import type { ConnectServerSyncSkipReason } from "./connect-server-sync.js";
import { BUILTIN_SERVER_NAME } from "./server-target.js";

const LICENSE_URL = "https://github.com/alexburlis/omnyo/blob/main/LICENSE";

const DESKTOP_SETTINGS_MENU_LABEL = "Desktop Settings";

const SERVER_MENU_LABEL = "Server";

const DESKTOP_SETTINGS_SERVER_MENU_ITEM_ID =
  "omnyo-desktop-settings-server-menu";

const WINDOW_SERVER_MENU_ITEM_ID = "omnyo-server-menu";

const SERVER_MENU_ITEM_IDS = [
  DESKTOP_SETTINGS_SERVER_MENU_ITEM_ID,
  WINDOW_SERVER_MENU_ITEM_ID,
];

export const SET_SERVER_URL_MENU_LABEL = "Set Server URL…";

export const CONNECT_SERVERS_SKIPPED_MENU_LABELS: Record<
  ConnectServerSyncSkipReason,
  string
> = {
  "no-credential": "No Connect servers — sign in to Omnyo Connect",
  "not-paired": `No Connect servers — Connect not paired on ${BUILTIN_SERVER_NAME}`,
  "plugin-disabled": "No Connect servers — Connect plugin disabled",
  unauthorized: "No Connect servers — sign in to Omnyo Connect again",
  unavailable: "No Connect servers — could not reach Omnyo Connect",
};

interface ApplicationMenuServerItem {
  checked: boolean;
  id: string;
  name: string;
}

export interface InstallApplicationMenuArgs {
  keybindings: AppKeybindings;
  menuState?: OmnyoDesktopMenuState;
  /** The focused window's server, interface and update status. */
  versionSummary?: OmnyoDesktopVersionSummary;
  showDeveloperMenu: boolean;
  dispatchCommand(command: AppCommandId): void;
  undoText(direction: "undo" | "redo"): void;
  onMenuWillShow?(): void;
  onMenuWillClose?(): void;
  isMac: boolean;
  openAbout(): void;
  version: string;
  /** Source commit the desktop app was built from; empty in local builds. */
  build: string;
  openNewTab(): void;
  openNewThread(): void;
  openSettings(): void;
  reopenClosedTab(): void;
  reloadWindow(
    browserWindow: BaseWindow | undefined,
    ignoreCache: boolean,
  ): void;
  zoomFocusedPage(command: OmnyoDesktopZoomCommand): void;
  closeWindowOrSideTab(browserWindow: BaseWindow | undefined): void;
  createNewWindow(): void;
  openServerDaemonLogs(): void;
  selectServer(serverId: string): void;
  signInToConnect?(): void;
  setServerUrl(): void;
  addServer(): void;
  onServerMenuWillShow?: () => void;
  serverDaemonLogsMenuEnabled: boolean;
  servers: ApplicationMenuServerItem[];
  connectServersSkipReason: ConnectServerSyncSkipReason | null;
}

export type ServerMenuArgs = Pick<
  InstallApplicationMenuArgs,
  | "addServer"
  | "connectServersSkipReason"
  | "selectServer"
  | "signInToConnect"
  | "servers"
  | "setServerUrl"
>;

export function createServerMenuItems(
  args: ServerMenuArgs,
): MenuItemConstructorOptions[] {
  const serverItems: MenuItemConstructorOptions[] = args.servers.map(
    (server) => ({
      checked: server.checked,
      click() {
        args.selectServer(server.id);
      },
      ...desktopMenuLabel(server.name),
      type: "radio" as const,
    }),
  );

  const skipReason = args.connectServersSkipReason;

  return [
    ...serverItems,
    ...(skipReason === null
      ? []
      : [
          {
            enabled: false,
            label: CONNECT_SERVERS_SKIPPED_MENU_LABELS[skipReason],
          },
        ]),
    { type: "separator" },
    ...(args.signInToConnect
      ? [{ label: "Sign in to Omnyo Connect…", click: args.signInToConnect }]
      : []),
    {
      label: "Add Server…",
      click() {
        args.addServer();
      },
    },
    {
      label: SET_SERVER_URL_MENU_LABEL,
      click() {
        args.setServerUrl();
      },
    },
  ];
}

/** Help menu lines: this app's build, then the server, interface and update status the window reports. */
function versionMenuItems(
  args: InstallApplicationMenuArgs,
): MenuItemConstructorOptions[] {
  const build = args.build.trim().slice(0, 7);

  const items: MenuItemConstructorOptions[] = [
    {
      label:
        build === ""
          ? `Desktop ${args.version}`
          : `Desktop ${args.version} · ${build}`,
      click: args.openAbout,
    },
  ];

  const summary = args.versionSummary;

  if (summary === undefined) return items;

  return [
    ...items,
    ...summary.rows.map((row): MenuItemConstructorOptions => ({
      label: `${row.label} ${row.value}`,
      click: args.openSettings,
    })),
    {
      label:
        summary.headline === "Up to date"
          ? "Check for Updates…"
          : summary.headline,
      click: args.openSettings,
    },
  ];
}

export function buildApplicationMenuTemplate(
  args: InstallApplicationMenuArgs,
): MenuItemConstructorOptions[] {
  const usedAccelerators = new Set<string>();

  function build(items: readonly AppMenuNode[]): MenuItemConstructorOptions[] {
    return items.flatMap((item): MenuItemConstructorOptions[] => {
      if (item.kind === "separator") return [{ type: "separator" }];

      if (item.kind === "role") {
        if (item.role === "close") {
          return [
            {
              label: "Close Window",
              role: "close",
              accelerator: "CommandOrControl+Shift+W",
            },
          ];
        }

        if (
          !args.isMac &&
          [
            "services",
            "hide",
            "hideOthers",
            "unhide",
            "front",
            "zoom",
          ].includes(item.role)
        )
          return [];

        return [{ role: item.role }];
      }

      if (item.kind === "submenu")
        return [{ label: item.title, submenu: build(item.items) }];

      if (item.kind === "special") {
        switch (item.name) {
          case "about":
            return [{ label: `About ${app.name}`, click: args.openAbout }];
          case "version":
            return versionMenuItems(args);
          case "license":
            return [
              {
                label: "View License",
                click: () => {
                  void shell.openExternal(LICENSE_URL);
                },
              },
            ];
          case "server":
            return [
              {
                id: WINDOW_SERVER_MENU_ITEM_ID,
                label: SERVER_MENU_LABEL,
                submenu: createServerMenuItems(args),
              },
            ];
          case "desktopSettings":
            return [
              {
                label: DESKTOP_SETTINGS_MENU_LABEL,
                submenu: [
                  {
                    id: DESKTOP_SETTINGS_SERVER_MENU_ITEM_ID,
                    label: SERVER_MENU_LABEL,
                    submenu: createServerMenuItems(args),
                  },
                ],
              },
            ];
          case "zoom":
            return [
              {
                label: "Actual Size",
                accelerator: "CommandOrControl+0",
                click: () => args.zoomFocusedPage("reset"),
              },
              {
                label: "Zoom In",
                accelerator: "CommandOrControl+Plus",
                click: () => args.zoomFocusedPage("in"),
              },
              ...(!args.isMac
                ? [
                    {
                      label: "Zoom In",
                      accelerator: "CommandOrControl+=",
                      visible: false,
                      click: () => args.zoomFocusedPage("in"),
                    },
                  ]
                : []),
              {
                label: "Zoom Out",
                accelerator: "CommandOrControl+-",
                click: () => args.zoomFocusedPage("out"),
              },
            ];
          case "developer":
            return [
              {
                label: "Force Reload",
                accelerator: "CommandOrControl+Shift+R",
                registerAccelerator: false,
                click: (_item, window) => args.reloadWindow(window, true),
              },
              {
                label: "Toggle Developer Tools",
                accelerator: args.isMac
                  ? "Command+Option+I"
                  : "Control+Shift+I",
                role: "toggleDevTools",
              },
            ];
        }
      }

      const id = item.command;
      const state = args.menuState?.commands[id];

      const edit =
        id === "edit.undo"
          ? args.menuState?.undo
          : id === "edit.redo"
            ? args.menuState?.redo
            : undefined;

      let accelerator =
        id === "window.reload"
          ? "CommandOrControl+R"
          : menuAcceleratorForCommand(
              args.keybindings,
              id,
              args.isMac ? "darwin" : process.platform,
            );

      if (accelerator !== undefined) {
        const canonical = accelerator
          .replace(/CommandOrControl|Command/g, "Primary")
          .toLowerCase();

        if (usedAccelerators.has(canonical)) accelerator = undefined;
        else usedAccelerators.add(canonical);
      }

      const noGlobalAccelerator =
        id === "window.reload" ||
        id === "panel.newTab" ||
        id === "panel.reopenClosedTab" ||
        id === "panel.close";

      return [
        {
          id,
          label: edit?.title ?? state?.title ?? item.title,
          enabled:
            ["window.new", "settings.open", "logs.openServerDaemon"].includes(
              id,
            ) ||
            (edit?.enabled ?? state?.enabled ?? false),
          ...(state?.checked !== undefined
            ? { type: "checkbox", checked: state.checked }
            : {}),
          accelerator,
          ...(noGlobalAccelerator ? { registerAccelerator: false } : {}),
          click(_item, window) {
            if (
              edit?.target === "text" &&
              (id === "edit.undo" || id === "edit.redo")
            )
              args.undoText(id === "edit.undo" ? "undo" : "redo");
            else if (id === "window.new") args.createNewWindow();
            else if (id === "settings.open") args.openSettings();
            else if (id === "logs.openServerDaemon")
              args.openServerDaemonLogs();
            else if (id === "window.reload") args.reloadWindow(window, false);
            else args.dispatchCommand(id);
          },
        },
      ];
    });
  }

  return APP_MENU_LAYOUT.filter(
    (menu) => menu.title !== "Developer" || args.showDeveloperMenu,
  ).map((menu) => ({
    label: menu.title === "Omnyo" ? app.name : menu.title,
    ...(menu.title === "Help" ? { role: "help" as const } : {}),
    submenu: build(menu.items),
  }));
}

export function installApplicationMenu(args: InstallApplicationMenuArgs): void {
  const menu = Menu.buildFromTemplate(buildApplicationMenuTemplate(args));
  const onServerMenuWillShow = args.onServerMenuWillShow;

  if (onServerMenuWillShow !== undefined) {
    for (const id of SERVER_MENU_ITEM_IDS) {
      menu.getMenuItemById(id)?.submenu?.on("menu-will-show", () => {
        onServerMenuWillShow();
      });
    }
  }

  function observe(current: Menu): void {
    current.on("menu-will-show", () => args.onMenuWillShow?.());
    current.on("menu-will-close", () => args.onMenuWillClose?.());

    for (const item of current.items) if (item.submenu) observe(item.submenu);
  }

  observe(menu);
  Menu.setApplicationMenu(menu);
}

const ALWAYS_ENABLED_MENU_COMMANDS = new Set<AppCommandId>([
  "window.new",
  "settings.open",
  "logs.openServerDaemon",
]);

/**
 * Updates enabled/label/checked state on the installed application menu in
 * place so focus and menu-state changes do not rebuild the entire NSMenu.
 * Returns false if the menu is missing or its item shape must be rebuilt.
 */
export function updateApplicationMenuState(
  menuState: OmnyoDesktopMenuState | undefined,
): boolean {
  const menu = Menu.getApplicationMenu();

  if (!menu) return false;

  for (const id of APP_MENU_COMMAND_IDS) {
    const item = menu.getMenuItemById(id);

    if (!item) continue;

    const state = menuState?.commands[id];

    const edit =
      id === "edit.undo"
        ? menuState?.undo
        : id === "edit.redo"
          ? menuState?.redo
          : undefined;

    const wantsCheckbox = state?.checked !== undefined;

    if (wantsCheckbox !== (item.type === "checkbox")) {
      return false;
    }

    const enabled =
      ALWAYS_ENABLED_MENU_COMMANDS.has(id) ||
      (edit?.enabled ?? state?.enabled ?? false);

    if (item.enabled !== enabled) {
      item.enabled = enabled;
    }

    if (state?.checked !== undefined && item.checked !== state.checked) {
      item.checked = state.checked;
    }

    const nextLabel = edit?.title ?? state?.title;

    if (nextLabel !== undefined && item.label !== nextLabel) {
      item.label = nextLabel;
    }
  }

  return true;
}
