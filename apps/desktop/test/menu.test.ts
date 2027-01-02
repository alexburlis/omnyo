import { describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_KEYBINDINGS } from "@omnyo/domain";
import type { BaseWindow, MenuItemConstructorOptions } from "electron";

vi.mock("electron", () => ({
  app: { name: "Omnyo" },
  Menu: { sendActionToFirstResponder: vi.fn() },
  shell: { openExternal: vi.fn() },
}));

import { shell } from "electron";

import {
  buildApplicationMenuTemplate,
  CONNECT_SERVERS_SKIPPED_MENU_LABELS,
  SET_SERVER_URL_MENU_LABEL,
  type InstallApplicationMenuArgs,
} from "../src/menu.js";
import { BUILTIN_SERVER_NAME } from "../src/server-target.js";

function menuArgs(
  reloadWindow: InstallApplicationMenuArgs["reloadWindow"],
  overrides: Partial<InstallApplicationMenuArgs> = {},
): InstallApplicationMenuArgs {
  return {
    keybindings: DEFAULT_APP_KEYBINDINGS.flatMap((binding) =>
      binding.shortcut === null
        ? []
        : [{ ...binding, shortcut: binding.shortcut }],
    ),
    showDeveloperMenu: true,
    dispatchCommand: () => {},
    undoText: () => {},
    closeWindowOrSideTab: () => {},
    connectServersSkipReason: null,
    createNewWindow: () => {},
    isMac: true,
    openAbout: () => {},
    openNewTab: () => {},
    openNewThread: () => {},
    openServerDaemonLogs: () => {},
    openSettings: () => {},
    reopenClosedTab: () => {},
    reloadWindow,
    zoomFocusedPage: () => {},
    selectServer: () => {},
    serverDaemonLogsMenuEnabled: false,
    servers: [{ checked: true, id: "builtin", name: BUILTIN_SERVER_NAME }],
    setServerUrl: () => {},
    addServer: () => {},
    version: "1.0.32",
    build: "",
    ...overrides,
  };
}

function findServerSubmenu(
  template: MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  const windowMenu = template.find((item) => item.label === "Window");
  const windowSubmenu = windowMenu?.submenu as MenuItemConstructorOptions[];
  const serverMenu = windowSubmenu.find((item) => item.label === "Server");

  return serverMenu?.submenu as MenuItemConstructorOptions[];
}

function findDesktopSettingsServerSubmenu(
  template: MenuItemConstructorOptions[],
): MenuItemConstructorOptions[] {
  const appSubmenu = template[0]?.submenu as MenuItemConstructorOptions[];

  const desktopSettingsMenu = appSubmenu.find(
    (item) => item.label === "Desktop Settings",
  );

  const desktopSettingsSubmenu =
    desktopSettingsMenu?.submenu as MenuItemConstructorOptions[];

  const serverMenu = desktopSettingsSubmenu.find(
    (item) => item.label === "Server",
  );

  return serverMenu?.submenu as MenuItemConstructorOptions[];
}

describe("application menu", () => {
  it("lists the build, server, interface and update status at the top of Help", () => {
    const openSettings = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, {
        build: "0123456789abcdef0123456789abcdef01234567",
        openSettings,
        versionSummary: {
          headline: "Updates blocked",
          rows: [
            { label: "Server", value: "1.0.286 · f7c21e8" },
            { label: "Interface", value: "5b5e06d" },
          ],
        },
      }),
    );

    const helpMenu = template.find((item) => item.role === "help");
    const helpSubmenu = helpMenu?.submenu as MenuItemConstructorOptions[];

    expect(helpSubmenu.slice(0, 4).map((item) => item.label)).toEqual([
      "Desktop 1.0.32 · 0123456",
      "Server 1.0.286 · f7c21e8",
      "Interface 5b5e06d",
      "Updates blocked",
    ]);
    helpSubmenu[3]?.click?.({} as never, undefined, {} as never);
    expect(openSettings).toHaveBeenCalledOnce();
  });

  it("shows the exact version in Help and opens About from it", () => {
    const openAbout = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, { openAbout }),
    );

    const helpMenu = template.find((item) => item.role === "help");
    const helpSubmenu = helpMenu?.submenu as MenuItemConstructorOptions[];
    const versionItem = helpSubmenu[0];

    expect(versionItem?.label).toBe("Desktop 1.0.32");
    versionItem?.click?.({} as never, undefined, {} as never);
    expect(openAbout).toHaveBeenCalledOnce();

    vi.mocked(shell.openExternal).mockClear();

    const licenseItem = helpSubmenu.find(
      (item) => item.label === "View License",
    );

    licenseItem?.click?.({} as never, undefined, {} as never);
    expect(shell.openExternal).toHaveBeenCalledWith(
      "https://github.com/alexburlis/omnyo/blob/main/LICENSE",
    );
  });

  it("reopens the last closed tab from the File menu", () => {
    const reopenClosedTab = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, {
        dispatchCommand: reopenClosedTab,
        reopenClosedTab,
      }),
    );

    const fileMenu = template.find((item) => item.label === "File");
    const submenu = fileMenu?.submenu as MenuItemConstructorOptions[];

    const reopen = submenu.find(
      (item) => item.label === "Reopen Closed Panel Tab",
    );

    expect(reopen?.accelerator).toBe("CommandOrControl+Shift+T");
    expect(reopen?.registerAccelerator).toBe(false);
    reopen?.click?.({} as never, {} as BaseWindow, {} as never);
    expect(reopenClosedTab).toHaveBeenCalledWith("panel.reopenClosedTab");
  });

  it("exposes Close Window as the close role on Cmd/Ctrl+Shift+W", () => {
    const template = buildApplicationMenuTemplate(menuArgs(() => {}));

    const fileMenu = template.find((item) => item.label === "File");
    const submenu = fileMenu?.submenu as MenuItemConstructorOptions[];
    const closeWindow = submenu.find((item) => item.label === "Close Window");

    expect(closeWindow?.role).toBe("close");
    expect(closeWindow?.accelerator).toBe("CommandOrControl+Shift+W");
  });

  it("configures Close Tab with Cmd/Ctrl+W without a global accelerator and dispatches to renderer", () => {
    const dispatchCommand = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, { dispatchCommand }),
    );

    const fileMenu = template.find((item) => item.label === "File");
    const submenu = fileMenu?.submenu as MenuItemConstructorOptions[];
    const closeTab = submenu.find((item) => item.label === "Close Panel Tab");

    expect(closeTab?.accelerator).toBe("CommandOrControl+W");
    expect(closeTab?.registerAccelerator).toBe(false);
    closeTab?.click?.({} as never, {} as BaseWindow, {} as never);
    expect(dispatchCommand).toHaveBeenCalledWith("panel.close");
  });

  it.each(["Minimalist", "Detailed"])(
    "shows the target %s UI in View and dispatches its command",
    (target) => {
      const dispatchCommand = vi.fn();
      const title = `Switch to ${target} UI`;

      const menu = buildApplicationMenuTemplate(
        menuArgs(vi.fn(), {
          dispatchCommand,
          menuState: {
            commands: { "interfaceDetail.toggle": { title, enabled: true } },
            undo: { target: "text", title: "Undo", enabled: false },
            redo: { target: "text", title: "Redo", enabled: false },
          },
        }),
      );

      const items = menu.find((item) => item.label === "View")
        ?.submenu as MenuItemConstructorOptions[];

      const toggle = items.find((item) => item.label === title);
      expect(toggle?.enabled).toBe(true);
      toggle?.click?.({} as never, undefined, {} as never);
      expect(dispatchCommand).toHaveBeenCalledWith("interfaceDetail.toggle");
    },
  );

  it("routes zoom shortcuts to the focused page's clamped zoom", () => {
    const zoomFocusedPage = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(vi.fn(), { zoomFocusedPage }),
    );

    const viewMenu = template.find((item) => item.label === "View");
    const submenu = viewMenu?.submenu as MenuItemConstructorOptions[];

    for (const [label, accelerator] of [
      ["Actual Size", "CommandOrControl+0"],
      ["Zoom In", "CommandOrControl+Plus"],
      ["Zoom Out", "CommandOrControl+-"],
    ]) {
      const item = submenu.find((entry) => entry.label === label);
      expect(item?.accelerator).toBe(accelerator);
      item?.click?.({} as never, undefined, {} as never);
    }

    expect(zoomFocusedPage.mock.calls).toEqual([["reset"], ["in"], ["out"]]);
  });

  it("registers unshifted Control+Equals to zoom the focused page on Windows and Linux", () => {
    const zoomFocusedPage = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(vi.fn(), { isMac: false, zoomFocusedPage }),
    );

    const viewMenu = template.find((item) => item.label === "View");
    const submenu = viewMenu?.submenu as MenuItemConstructorOptions[];

    const shortcut = submenu.find(
      (item) => item.accelerator === "CommandOrControl+=",
    );

    expect(shortcut).toBeDefined();
    expect(shortcut?.registerAccelerator).not.toBe(false);
    shortcut?.click?.({} as never, undefined, {} as never);
    expect(zoomFocusedPage.mock.calls).toEqual([["in"]]);
  });

  it("shows reload shortcuts without globally stealing browser commands", () => {
    const reloadWindow = vi.fn();
    const template = buildApplicationMenuTemplate(menuArgs(reloadWindow));
    const viewMenu = template.find((item) => item.label === "Developer");
    const submenu = viewMenu?.submenu as MenuItemConstructorOptions[];
    const reload = submenu.find((item) => item.label === "Reload");
    const forceReload = submenu.find((item) => item.label === "Force Reload");
    const focusedWindow = {} as BaseWindow;

    expect(reload?.accelerator).toBe("CommandOrControl+R");
    expect(reload?.registerAccelerator).toBe(false);
    expect(forceReload?.accelerator).toBe("CommandOrControl+Shift+R");
    expect(forceReload?.registerAccelerator).toBe(false);
    reload?.click?.({} as never, focusedWindow, {} as never);
    forceReload?.click?.({} as never, focusedWindow, {} as never);
    expect(reloadWindow).toHaveBeenNthCalledWith(1, focusedWindow, false);
    expect(reloadWindow).toHaveBeenNthCalledWith(2, focusedWindow, true);
  });

  it("offers interactive sign-in from a Connect target", () => {
    const signInToConnect = vi.fn();

    const menu = findServerSubmenu(
      buildApplicationMenuTemplate(menuArgs(() => {}, { signInToConnect })),
    );

    menu
      .find((item) => item.label === "Sign in to Omnyo Connect…")
      ?.click?.({} as never, undefined, {} as never);
    expect(signInToConnect).toHaveBeenCalledOnce();
    const labels = menu.map((item) => item.label);
    expect(labels).not.toContain("Approve browser…");
    expect(labels).not.toContain("Open in browser");
  });

  it("keeps long server names accessible in the shared popup without changing selection", () => {
    const selectServer = vi.fn();
    const name = "a".repeat(80) + ".example";

    const [target] = findServerSubmenu(
      buildApplicationMenuTemplate(
        menuArgs(() => {}, {
          selectServer,
          servers: [{ checked: true, id: "chosen", name }],
        }),
      ),
    );

    expect(target).toMatchObject({
      label: "a".repeat(39) + "…",
      accessibilityLabel: name,
      toolTip: name,
      checked: true,
    });
    target?.click?.({} as never, undefined, {} as never);
    expect(selectServer).toHaveBeenCalledWith("chosen");
  });

  it("builds a Server menu with multiple custom targets and separate add/edit actions", () => {
    const selectServer = vi.fn();
    const setServerUrl = vi.fn();
    const addServer = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, {
        selectServer,
        servers: [
          { checked: false, id: "builtin", name: BUILTIN_SERVER_NAME },
          {
            checked: true,
            id: "custom:https://first.example",
            name: "first.example",
          },
          {
            checked: false,
            id: "custom:https://second.example",
            name: "second.example",
          },
        ],
        setServerUrl,
        addServer,
      }),
    );

    const serverSubmenu = findServerSubmenu(template);

    expect(serverSubmenu).toHaveLength(6);
    expect(
      serverSubmenu.slice(0, 3).map((item) => [item.type, item.checked]),
    ).toEqual([
      ["radio", false],
      ["radio", true],
      ["radio", false],
    ]);
    expect(serverSubmenu[3]?.type).toBe("separator");
    expect(serverSubmenu[4]?.label).toBe("Add Server…");
    expect(serverSubmenu[5]?.label).toBe(SET_SERVER_URL_MENU_LABEL);
    serverSubmenu[1]?.click?.({} as never, undefined, {} as never);
    serverSubmenu[2]?.click?.({} as never, undefined, {} as never);
    expect(selectServer).toHaveBeenNthCalledWith(
      1,
      "custom:https://first.example",
    );
    expect(selectServer).toHaveBeenNthCalledWith(
      2,
      "custom:https://second.example",
    );
    serverSubmenu[4]?.click?.({} as never, undefined, {} as never);
    expect(addServer).toHaveBeenCalledTimes(1);
    serverSubmenu[5]?.click?.({} as never, undefined, {} as never);
    expect(setServerUrl).toHaveBeenCalledTimes(1);
  });

  it("offers the Server menu under Desktop Settings with Window → Server as an alias", () => {
    const selectServer = vi.fn();
    const addServer = vi.fn();

    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, {
        addServer,
        selectServer,
        servers: [
          { checked: true, id: "builtin", name: "This Mac" },
          {
            checked: false,
            id: "custom:https://first.example",
            name: "first.example",
          },
        ],
      }),
    );

    const desktopSettingsServerSubmenu =
      findDesktopSettingsServerSubmenu(template);

    const labels = (items: MenuItemConstructorOptions[]) =>
      items.map((item) => item.label ?? `<${item.type}>`);

    expect(labels(desktopSettingsServerSubmenu)).toEqual([
      "This Mac",
      "first.example",
      "<separator>",
      "Add Server…",
      SET_SERVER_URL_MENU_LABEL,
    ]);
    expect(labels(findServerSubmenu(template))).toEqual(
      labels(desktopSettingsServerSubmenu),
    );
    desktopSettingsServerSubmenu[1]?.click?.(
      {} as never,
      undefined,
      {} as never,
    );
    desktopSettingsServerSubmenu[3]?.click?.(
      {} as never,
      undefined,
      {} as never,
    );
    expect(selectServer).toHaveBeenCalledWith("custom:https://first.example");
    expect(addServer).toHaveBeenCalledTimes(1);
  });

  it("explains an empty Connect list with a disabled row when the sync was skipped", () => {
    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, {
        connectServersSkipReason: "no-credential",
        servers: [
          { checked: false, id: "builtin", name: BUILTIN_SERVER_NAME },
          {
            checked: true,
            id: "custom",
            name: "old-host.tailnet.ts.net:38886",
          },
        ],
      }),
    );

    const serverSubmenu = findServerSubmenu(template);

    expect(serverSubmenu.map((item) => item.label ?? `<${item.type}>`)).toEqual(
      [
        BUILTIN_SERVER_NAME,
        "old-host.tailnet.ts.net:38886",
        CONNECT_SERVERS_SKIPPED_MENU_LABELS["no-credential"],
        "<separator>",
        "Add Server…",
        SET_SERVER_URL_MENU_LABEL,
      ],
    );
    const note = serverSubmenu[2];
    expect(note?.enabled).toBe(false);
    expect(note?.type).toBeUndefined();
    expect(note?.click).toBeUndefined();
    expect(note?.label).toMatch(/sign in to Omnyo Connect/u);
  });

  it("builds a native Linux menu with the Linux DevTools accelerator", () => {
    const template = buildApplicationMenuTemplate(
      menuArgs(() => {}, { isMac: false }),
    );

    const appMenu = template[0]?.submenu as MenuItemConstructorOptions[];
    const windowMenu = template.find((item) => item.label === "Window");
    const windowSubmenu = windowMenu?.submenu as MenuItemConstructorOptions[];
    const viewMenu = template.find((item) => item.label === "Developer");
    const viewSubmenu = viewMenu?.submenu as MenuItemConstructorOptions[];
    const fileMenu = template.find((item) => item.label === "File");
    const fileSubmenu = fileMenu?.submenu as MenuItemConstructorOptions[];

    const closeWindow = fileSubmenu.find(
      (item) => item.label === "Close Window",
    );

    expect(appMenu.map((item) => item.role).filter(Boolean)).toEqual(["quit"]);
    expect(windowSubmenu.map((item) => item.role).filter(Boolean)).toEqual([
      "minimize",
    ]);
    expect(windowSubmenu.some((item) => item.label === "Server")).toBe(true);
    expect(
      viewSubmenu.find((item) => item.label === "Toggle Developer Tools")
        ?.accelerator,
    ).toBe("Control+Shift+I");

    expect(closeWindow?.role).toBe("close");
    expect(closeWindow?.accelerator).toBe("CommandOrControl+Shift+W");
  });
  it("generates the complete native menu and omits development tools in production", () => {
    const template = buildApplicationMenuTemplate(
      menuArgs(vi.fn(), { showDeveloperMenu: false }),
    );

    expect(template.map((item) => item.label)).toEqual([
      "Omnyo",
      "File",
      "Edit",
      "View",
      "Go",
      "Chat",
      "Window",
      "Help",
    ]);

    const edit = template.find((item) => item.label === "Edit")
      ?.submenu as MenuItemConstructorOptions[];

    expect(
      edit.some((item) => item.role === "undo" || item.role === "redo"),
    ).toBe(false);
    expect(edit[0]?.enabled).toBe(false);
  });
  it("routes named app Undo and text Undo to their respective histories", () => {
    const dispatchCommand = vi.fn();
    const undoText = vi.fn();

    for (const target of ["app", "text"] as const) {
      const template = buildApplicationMenuTemplate(
        menuArgs(vi.fn(), {
          dispatchCommand,
          undoText,
          menuState: {
            commands: {},
            undo: {
              target,
              title: target === "app" ? "Undo Archive Chat" : "Undo",
              enabled: true,
            },
            redo: { target, title: "Redo", enabled: false },
          },
        }),
      );

      const edit = template.find((item) => item.label === "Edit")
        ?.submenu as MenuItemConstructorOptions[];

      expect(edit[0]?.label).toBe(
        target === "app" ? "Undo Archive Chat" : "Undo",
      );
      edit[0]?.click?.({} as never, undefined, {} as never);
    }

    expect(dispatchCommand).toHaveBeenCalledWith("edit.undo");
    expect(undoText).toHaveBeenCalledWith("undo");
  });
  it("does not publish duplicate key equivalents", () => {
    const flatten = (
      items: MenuItemConstructorOptions[],
    ): MenuItemConstructorOptions[] =>
      items.flatMap((item) =>
        Array.isArray(item.submenu) ? [item, ...flatten(item.submenu)] : [item],
      );

    const accelerators = flatten(
      buildApplicationMenuTemplate(menuArgs(vi.fn())),
    ).flatMap((item) => (item.accelerator ? [item.accelerator] : []));

    expect(new Set(accelerators).size).toBe(accelerators.length);
  });
});
