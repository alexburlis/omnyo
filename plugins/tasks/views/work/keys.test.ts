// @vitest-environment jsdom

import { afterEach, describe, expect, it } from "vitest";
import { bareShortcutAllowed } from "./keys";

const base = {
  defaultPrevented: false,
  repeat: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  target: document.body as EventTarget | null,
};

afterEach(() => {
  document.body.innerHTML = "";
});

describe("bare-key shortcut guards", () => {
  it("allows a plain key press on the page", () => {
    expect(bareShortcutAllowed(base)).toBe(true);
  });

  it("ignores modifiers, repeats and handled events", () => {
    for (const change of [
      { metaKey: true },
      { ctrlKey: true },
      { altKey: true },
      { shiftKey: true },
      { repeat: true },
      { defaultPrevented: true },
    ])
      expect(bareShortcutAllowed({ ...base, ...change })).toBe(false);
  });

  it("ignores typing in fields and editable content", () => {
    const input = document.createElement("input");
    const area = document.createElement("textarea");
    const select = document.createElement("select");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    Object.defineProperty(editable, "isContentEditable", { value: true });

    for (const target of [input, area, select, editable])
      expect(bareShortcutAllowed({ ...base, target })).toBe(false);
  });

  it("ignores keys while a dialog, menu or listbox is open", () => {
    for (const role of ["dialog", "alertdialog", "menu", "listbox"]) {
      document.body.innerHTML = `<div role="${role}"></div>`;
      expect(bareShortcutAllowed(base)).toBe(false);
    }
  });
});
