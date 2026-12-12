import { atom } from "jotai";
import type { TerminalCreateTarget } from "@omnyo/server-contract";

interface ParkedTab {
  panelId: string;
  target: TerminalCreateTarget;
  title: string;
}

export const backgroundTerminalsAtom = atom(new Map<string, ParkedTab>());
