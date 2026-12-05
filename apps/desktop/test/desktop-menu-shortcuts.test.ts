import { describe, expect, it } from "vitest";
import type { AppKeybindings } from "@omnyo/domain";
import {
  formatElectronAccelerator,
  menuAcceleratorForCommand,
} from "../src/desktop-menu-shortcuts.js";

function binding(
  command: AppKeybindings[number]["command"],
  key: string,
  modifiers: Partial<AppKeybindings[number]["shortcut"]> = {},
): AppKeybindings[number] {
  return {
    command,
    desktopOnly: false,
    shortcut: {
      key,
      mod: modifiers.mod ?? false,
      meta: modifiers.meta ?? false,
      control: modifiers.control ?? false,
      alt: modifiers.alt ?? false,
      shift: modifiers.shift ?? false,
    },
    when: { all: ["mainSurface"], none: ["modalOpen"] },
  };
}

describe("desktop menu shortcuts", () => {
  it("formats app shortcut modifiers as Electron accelerators", () => {
    expect(
      formatElectronAccelerator(
        binding("window.new", "n", { mod: true, shift: true }).shortcut,
      ),
    ).toBe("CommandOrControl+Shift+N");
    expect(
      formatElectronAccelerator(
        binding("window.new", "ArrowLeft", { alt: true }).shortcut,
      ),
    ).toBe("Alt+Left");
  });

  it("uses the last available platform binding and rejects bare, option-only and arrow keys", () => {
    const keys: AppKeybindings = [
      binding("thread.new", "n", { mod: true }),
      {
        ...binding("thread.new", "x", { mod: true }),
        when: { all: ["windowsPlatform"], none: [] },
      },
    ];

    expect(menuAcceleratorForCommand(keys, "thread.new", "darwin")).toBe(
      "CommandOrControl+N",
    );

    for (const [key, modifiers] of [
      ["x", {}],
      ["m", { alt: true }],
      ["ArrowLeft", { mod: true }],
      ["Escape", { mod: true }],
    ] as const) {
      expect(
        menuAcceleratorForCommand(
          [binding("thread.new", key, modifiers)],
          "thread.new",
          "darwin",
        ),
      ).toBeUndefined();
    }

    expect(
      menuAcceleratorForCommand(
        [binding("thread.new", "u", { mod: true, shift: true })],
        "thread.new",
        "darwin",
      ),
    ).toBe("CommandOrControl+Shift+U");
  });
});
