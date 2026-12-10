import { atom } from "jotai";

import type { SidebarSpace } from "./sidebarScope";

export const hoveredRailSpaceAtom = atom<SidebarSpace | null>(null);
