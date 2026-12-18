import { expect, it } from "vitest";
import { APP_COMMAND_IDS } from "../src/app-keybindings.js";
import {
  APP_MENU_COMMAND_IDS,
  APP_MENU_LAYOUT,
  MENU_EXCLUDED_COMMANDS,
} from "../src/app-menu-layout.js";

it("accounts for every registered command exactly once", () => {
  const ids = [...APP_MENU_COMMAND_IDS, ...Object.keys(MENU_EXCLUDED_COMMANDS)];
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.sort()).toEqual([...APP_COMMAND_IDS].sort());
  expect(APP_MENU_COMMAND_IDS).toHaveLength(72);
  expect(
    APP_MENU_LAYOUT.find((menu) => menu.title === "View")?.items,
  ).toContainEqual({
    kind: "command",
    command: "interfaceDetail.toggle",
    title: "Switch to Minimalist UI",
  });
  expect(
    Object.values(MENU_EXCLUDED_COMMANDS).every(
      (reason) => reason && reason.length > 10,
    ),
  ).toBe(true);
});
