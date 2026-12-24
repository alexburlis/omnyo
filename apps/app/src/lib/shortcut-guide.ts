import { atom } from "jotai";
import type { AppShortcut } from "@omnyo/domain";

export const shortcutGuideAtom = atom<"closed" | "expanded" | "collapsed">(
  "closed",
);

export const shortcutGuideBinding: AppShortcut = {
  key: "/",
  mod: true,
  meta: false,
  control: false,
  shift: false,
  alt: false,
};
