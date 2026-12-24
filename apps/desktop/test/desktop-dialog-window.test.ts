import type { MenuItemConstructorOptions } from "electron";
import { describe, expect, it, vi } from "vitest";
import {
  clampDialogContentHeight,
  createDesktopDialogWindow,
} from "../src/desktop-dialog-window.js";

const on = vi.fn();

const close = vi.fn();

const popup = vi.fn();

const menus: MenuItemConstructorOptions[][] = [];

vi.mock("electron", () => ({
  BrowserWindow: class {
    webContents = { on, isDestroyed: () => false };
    isDestroyed = () => false;
    close = close;
  },
  Menu: {
    buildFromTemplate(template: MenuItemConstructorOptions[]) {
      menus.push(template);

      return { popup };
    },
  },
  screen: { getDisplayMatching: () => ({ workAreaSize: { height: 0 } }) },
}));

const TALL_WORK_AREA = 1_080;

it("keeps the auxiliary menu and dismissal on the originating dialog", () => {
  const window = createDesktopDialogWindow({
    parentWindow: null,
    preloadPath: "/tmp/dialog.cjs",
    title: "Server",
    width: 400,
  });

  expect(on).toHaveBeenCalledExactlyOnceWith(
    "context-menu",
    expect.any(Function),
  );
  const frame = {};
  on.mock.calls[0]?.[1](
    {},
    {
      frame,
      mediaType: "none",
      isEditable: false,
      linkURL: "",
      selectionText: "",
      editFlags: { canSelectAll: false },
    },
  );
  expect(popup).toHaveBeenCalledExactlyOnceWith({ window, frame });
  const action = menus[0]?.[0];
  expect(action?.label).toBe("Close Window");
  action?.click?.(undefined as never, undefined as never, undefined as never);
  expect(close).toHaveBeenCalledOnce();
});

describe("clampDialogContentHeight", () => {
  it("keeps the whole dialog visible when the display has room", () => {
    expect(
      clampDialogContentHeight({
        contentHeight: 273,
        workAreaHeight: TALL_WORK_AREA,
      }),
    ).toBe(273);
  });

  it("rounds fractional content up so the last row is not cut off", () => {
    expect(
      clampDialogContentHeight({
        contentHeight: 272.4,
        workAreaHeight: TALL_WORK_AREA,
      }),
    ).toBe(273);
  });

  it("clamps to the work area so the dialog never runs off a short display", () => {
    expect(
      clampDialogContentHeight({ contentHeight: 900, workAreaHeight: 600 }),
    ).toBe(520);
  });

  it("keeps a usable height when the work area is smaller than the margin", () => {
    expect(
      clampDialogContentHeight({ contentHeight: 900, workAreaHeight: 60 }),
    ).toBe(120);
  });

  it("never shrinks below the minimum height", () => {
    expect(
      clampDialogContentHeight({
        contentHeight: 10,
        workAreaHeight: TALL_WORK_AREA,
      }),
    ).toBe(120);
  });
});
