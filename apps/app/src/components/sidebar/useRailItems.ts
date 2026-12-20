import { useAtom, useAtomValue } from "jotai";
import {
  pluginNavVisiblePanelKeysAtom,
  railHiddenSpacesAtom,
  railItemsAtom,
  railPinnedToolsAtom,
} from "@/components/plugin/pluginNavSidebarAtoms";
import { defaultPinnedToolKeys } from "@/components/plugin/pluginNavSidebarOrder";
import type { SidebarSpace } from "./sidebarScope";

const defaultSpaces: SidebarSpace[] = [
  "inbox",
  "agents",
  "bots",
  "team",
  "work",
  "canvas",
];

export function useRailItems() {
  const [stored, setStored] = useAtom(railItemsAtom);
  const oldPins = useAtomValue(railPinnedToolsAtom);
  const hidden = new Set<string>(useAtomValue(railHiddenSpacesAtom));
  const legacy = useAtomValue(pluginNavVisiblePanelKeysAtom);

  const defaults = [
    ...defaultSpaces.filter((id) => !hidden.has(id)),
    ...(oldPins ?? defaultPinnedToolKeys(legacy)),
    ...(oldPins !== null || legacy !== null || hidden.size ? ["tools"] : []),
  ];

  const keys = stored ?? defaults;

  function togglePin(id: string) {
    const show = !keys.includes(id);
    setStored((current) => {
      const order = current ?? defaults;

      return show ? [...order, id] : order.filter((key) => key !== id);
    });
  }

  function movePin(id: string, target: string) {
    setStored((current) => {
      const order = current ?? defaults;
      const to = order.indexOf(target);

      if (to < 0 || id === target) return order;
      const next = order.filter((key) => key !== id);
      next.splice(to, 0, id);

      return next;
    });
  }

  return { keys, togglePin, movePin };
}
