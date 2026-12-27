import {
  ipcMain,
  type MenuItemConstructorOptions,
  type PopupOptions,
} from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL } from "@omnyo/desktop-contract";
import { registerDesktopNativeMenuIpc } from "../src/desktop-native-menu-ipc.js";
import { asFakeIpcMain, createFakeIpcEvent } from "./helpers/fake-electron.js";

const mock = vi.hoisted(() => ({
  popup: vi.fn<(options: PopupOptions) => void>(),
  template: [] as MenuItemConstructorOptions[],
  window: { isDestroyed: () => false },
  fromWebContents: vi.fn(),
  log: vi.fn(),
}));

vi.mock("electron", async () => {
  const { createFakeIpcMain } = await import("./helpers/fake-electron.js");

  return {
    ipcMain: createFakeIpcMain(),
    BrowserWindow: { fromWebContents: mock.fromWebContents },
    Menu: {
      buildFromTemplate: (template: MenuItemConstructorOptions[]) => {
        mock.template = template;

        return { popup: mock.popup };
      },
    },
  };
});

const ipc = asFakeIpcMain(ipcMain);

const item = (id: string) => ({
  type: "item",
  id,
  label: `Action ${id}`,
  enabled: true,
});

function request(
  payload: unknown,
  options: Parameters<typeof createFakeIpcEvent>[1] = {},
  senderId = 42,
) {
  return ipc.invoke(
    OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL,
    createFakeIpcEvent(senderId, {
      url: "https://app.omnyo.test/thread/1",
      ...options,
    }),
    payload,
  );
}

function click(index = 0) {
  mock.template[index]?.click?.({} as never, undefined, {} as never);
}

function close() {
  mock.popup.mock.lastCall?.[0].callback?.();
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.template = [];
  mock.popup.mockReset();
  mock.fromWebContents.mockReturnValue(mock.window);
  ipc.clear();
  registerDesktopNativeMenuIpc({
    applicationWindowWebContentsIds: new Set([42]),
    getAllowedAppOrigin: () => "https://app.omnyo.test",
    logWarning: mock.log,
  });
});

describe("native menu IPC", () => {
  it("anchors the popup to the sender's owning window without injecting frame", async () => {
    const event = createFakeIpcEvent(42);

    const result = ipc.invoke(OMNYO_DESKTOP_SHOW_CONTEXT_MENU_CHANNEL, event, {
      items: [item("open")],
      x: 12,
      y: 34,
    });

    expect(mock.fromWebContents).toHaveBeenCalledWith(event.sender);
    expect(mock.popup.mock.lastCall?.[0]).toMatchObject({
      window: mock.window,
      x: 12,
      y: 34,
    });
    expect(mock.popup.mock.lastCall?.[0]).not.toHaveProperty("frame");
    click();
    await expect(result).resolves.toBe("open");
  });
  it("lets the click win when close arrives first", async () => {
    const result = request({ items: [item("open")] });
    close();
    click();
    close();
    await expect(result).resolves.toBe("open");
  });
  it("defers dismissal and resolves null", async () => {
    const result = request({ items: [item("open")] });
    const settled = vi.fn();
    void result.then(settled);
    close();
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    await expect(result).resolves.toBeNull();
  });
  it("returns the first selected id only once", async () => {
    const result = request({ items: [item("first"), item("second")] });
    click(0);
    click(1);
    close();
    await expect(result).resolves.toBe("first");
  });
  it("maps headings, separators, disabled items and check types", async () => {
    const result = request({
      items: [
        { type: "label", id: "heading", label: "Actions" },
        { type: "separator", id: "separator" },
        { ...item("disabled"), enabled: false },
        { ...item("checked"), checked: true, checkKind: "checkbox" },
        {
          ...item("radio"),
          checked: false,
          checkKind: "radio",
          submenu: [item("child")],
        },
      ],
    });

    expect(mock.template[0]).toEqual({ label: "Actions", enabled: false });
    expect(mock.template[1]).toEqual({ type: "separator" });
    expect(mock.template[3]).toMatchObject({ type: "checkbox", checked: true });
    expect(mock.template[4]).toMatchObject({
      type: "radio",
      checked: false,
      submenu: [{ label: "Action child", enabled: true }],
    });
    click(2);
    close();
    await expect(result).resolves.toBeNull();
  });
  it("bounds headings, triggers and choices without losing names or dispatch identity", async () => {
    const heading = "会".repeat(48);
    const title = "A".repeat(38) + "👩‍💻" + "B".repeat(5);
    const common = "Path ".repeat(9);

    const result = request({
      items: [
        { type: "label", id: "heading", label: heading },
        {
          ...item("parent"),
          label: title,
          submenu: [
            { ...item("first"), label: common + "first" },
            {
              ...item("second"),
              label: common + "second",
              checked: true,
              checkKind: "checkbox",
            },
          ],
        },
      ],
    });

    expect(mock.template[0]).toMatchObject({
      label: "会".repeat(19) + "…",
      accessibilityLabel: heading,
      toolTip: heading,
      enabled: false,
    });
    expect(mock.template[1]).toMatchObject({
      label: "A".repeat(38) + "…",
      accessibilityLabel: title,
      toolTip: title,
    });
    const children = mock.template[1]?.submenu as MenuItemConstructorOptions[];
    expect(children[0]?.label).toBe(children[1]?.label);
    expect(children[1]).toMatchObject({
      type: "checkbox",
      checked: true,
      accessibilityLabel: common + "second",
      toolTip: common + "second",
    });
    children[1]?.click?.({} as never, undefined, {} as never);
    await expect(result).resolves.toBe("second");
  });
  it("accepts exactly three levels and two hundred nodes", async () => {
    const result = request({
      items: [
        {
          ...item("root"),
          submenu: [
            {
              ...item("middle"),
              submenu: Array.from({ length: 198 }, (_, i) =>
                item(`child-${i}`),
              ),
            },
          ],
        },
      ],
    });

    close();
    await expect(result).resolves.toBeNull();
  });
  it.each([
    { items: [] },
    {
      items: [
        {
          ...item("root"),
          submenu: [
            {
              ...item("middle"),
              submenu: [{ ...item("leaf"), submenu: [item("deep")] }],
            },
          ],
        },
      ],
    },
    {
      items: [
        {
          ...item("a"),
          submenu: Array.from({ length: 100 }, (_, i) => item(`a-${i}`)),
        },
        {
          ...item("b"),
          submenu: Array.from({ length: 100 }, (_, i) => item(`b-${i}`)),
        },
      ],
    },
    {
      items: [
        item("duplicate"),
        { ...item("parent"), submenu: [item("duplicate")] },
      ],
    },
    { items: [{ ...item("a"), id: "" }] },
    { items: [{ ...item("a"), id: "x".repeat(65) }] },
    { items: [{ ...item("a"), label: "" }] },
    { items: [{ ...item("a"), label: "x".repeat(121) }] },
    { items: [{ ...item("a"), enabled: "yes" }] },
    { items: [{ ...item("a"), checked: true }] },
    { items: [{ ...item("a"), checkKind: "radio" }] },
    { items: [{ ...item("a"), checked: true, checkKind: "invalid" }] },
    { items: [{ ...item("a"), unknown: true }] },
    { items: [{ type: "separator", id: "separator", label: "unsupported" }] },
    { items: [item("a")], x: Number.POSITIVE_INFINITY },
    { items: [item("a")], y: 0.5 },
  ])("rejects invalid requests before popup construction", async (payload) => {
    await expect(request(payload)).rejects.toThrow(
      "Invalid native context menu request",
    );
    expect(mock.popup).not.toHaveBeenCalled();
    expect(mock.log).toHaveBeenCalledWith(
      "Native context menu request failed validation",
    );
  });
  it("rejects unowned, subframe, foreign and destroyed senders", async () => {
    await expect(request({ items: [item("a")] }, {}, 99)).rejects.toThrow(
      "Context menus are limited to Omnyo windows",
    );

    for (const options of [
      { subframe: true },
      { url: "https://foreign.example" },
      { destroyed: true },
      { senderFrame: null },
    ])
      await expect(request({ items: [item("a")] }, options)).rejects.toThrow(
        "Context menus are limited to Omnyo windows",
      );
    expect(mock.popup).not.toHaveBeenCalled();
  });
  it("requires an owning live window", async () => {
    mock.fromWebContents.mockReturnValue(null);
    await expect(request({ items: [item("a")] })).rejects.toThrow(
      "Native context menu window is unavailable",
    );
    mock.fromWebContents.mockReturnValue({ isDestroyed: () => true });
    await expect(request({ items: [item("a")] })).rejects.toThrow(
      "Native context menu window is unavailable",
    );
  });
  it("keeps private native failure details out of errors and logs", async () => {
    mock.popup.mockImplementation(() => {
      throw new Error("private renderer text");
    });
    await expect(request({ items: [item("private")] })).rejects.toThrow(
      "Native context menu could not open",
    );
    expect(mock.log.mock.calls).toEqual([
      ["Native context menu could not open"],
    ]);
  });
});
