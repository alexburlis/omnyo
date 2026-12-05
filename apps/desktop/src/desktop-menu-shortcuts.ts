import {
  type AppCommandId,
  type AppKeybindings,
  type AppShortcut,
} from "@omnyo/domain";

const ELECTRON_KEY_NAMES: Readonly<Record<string, string>> = {
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ArrowUp: "Up",
  Escape: "Esc",
  " ": "Space",
};

const ELECTRON_NAMED_KEYS = new Set([
  "Backspace",
  "Delete",
  "Down",
  "End",
  "Enter",
  "Esc",
  "Home",
  "Insert",
  "Left",
  "PageDown",
  "PageUp",
  "Right",
  "Space",
  "Tab",
  "Up",
]);

export function formatElectronAccelerator(
  shortcut: AppShortcut,
): string | undefined {
  const parts: string[] = [];

  if (shortcut.mod) parts.push("CommandOrControl");

  if (shortcut.control) parts.push("Control");

  if (shortcut.alt) parts.push("Alt");

  if (shortcut.shift) parts.push("Shift");

  if (shortcut.meta) parts.push("Command");
  const rawKey = ELECTRON_KEY_NAMES[shortcut.key] ?? shortcut.key;
  const key = rawKey === "+" ? "Plus" : rawKey;

  if (
    key.length !== 1 &&
    !/^F(?:[1-9]|1[0-9]|2[0-4])$/u.test(key) &&
    !ELECTRON_NAMED_KEYS.has(key)
  ) {
    return undefined;
  }

  parts.push(key.length === 1 ? key.toUpperCase() : key);

  return parts.join("+");
}

export function menuAcceleratorForCommand(
  keybindings: AppKeybindings,
  command: AppCommandId,
  platform: NodeJS.Platform,
): string | undefined {
  for (let index = keybindings.length - 1; index >= 0; index -= 1) {
    const binding = keybindings[index];

    if (binding?.command !== command) continue;

    const os =
      platform === "darwin"
        ? "macPlatform"
        : platform === "win32"
          ? "windowsPlatform"
          : "linuxPlatform";

    if (
      binding.when.all.some(
        (key) =>
          [
            "macPlatform",
            "windowsPlatform",
            "linuxPlatform",
            "webSurface",
          ].includes(key) && key !== os,
      ) ||
      binding.when.none.includes(os)
    )
      continue;
    const shortcut = binding.shortcut;

    if (
      !(shortcut.mod || shortcut.meta) ||
      shortcut.key.startsWith("Arrow") ||
      ["Escape", "Esc"].includes(shortcut.key)
    )
      return undefined;

    return formatElectronAccelerator(shortcut);
  }

  return undefined;
}
