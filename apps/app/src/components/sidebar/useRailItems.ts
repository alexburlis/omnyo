import { useAtom, useAtomValue } from "jotai";
import {
  pluginNavVisiblePanelKeysAtom,
  railHiddenSpacesAtom,
  railItemsAtom,
  railPinnedToolsAtom,
} from "@/components/plugin/pluginNavSidebarAtoms";
import { defaultPinnedToolKeys } from "@/components/plugin/pluginNavSidebarOrder";
import { haveSameOrder } from "@/lib/stored-order";
import type { SidebarSpace } from "./sidebarScope";

export const DEFAULT_RAIL_SPACES: readonly SidebarSpace[] = [
  "inbox",
  "agents",
  "bots",
  "team",
  "work",
  "canvas",
];

export function sortRailKeysToDefaultOrder(
  keys: readonly string[],
  options: {
    defaultToolKeys: readonly string[];
    titleById?: ReadonlyMap<string, string>;
  },
): string[] {
  const spaceRank = new Map<string, number>(
    DEFAULT_RAIL_SPACES.map((id, index) => [id, index]),
  );

  const defaultToolRank = new Map<string, number>(
    options.defaultToolKeys.map((id, index) => [id, index]),
  );

  const groupOf = (id: string) => {
    if (spaceRank.has(id)) return 0;

    if (defaultToolRank.has(id)) return 1;

    if (id === "tools") return 3;

    return 2;
  };

  return [...new Set(keys)].sort((left, right) => {
    const leftGroup = groupOf(left);
    const rightGroup = groupOf(right);

    if (leftGroup !== rightGroup) return leftGroup - rightGroup;

    if (leftGroup === 0) return spaceRank.get(left)! - spaceRank.get(right)!;

    if (leftGroup === 1)
      return defaultToolRank.get(left)! - defaultToolRank.get(right)!;

    if (leftGroup === 2) {
      const leftTitle = options.titleById?.get(left) ?? left;
      const rightTitle = options.titleById?.get(right) ?? right;
      const byTitle = leftTitle.localeCompare(rightTitle);

      if (byTitle !== 0) return byTitle;

      return left.localeCompare(right);
    }

    return 0;
  });
}

export function useRailItems(titleById?: ReadonlyMap<string, string>) {
  const [stored, setStored] = useAtom(railItemsAtom);
  const oldPins = useAtomValue(railPinnedToolsAtom);
  const hidden = new Set<string>(useAtomValue(railHiddenSpacesAtom));
  const legacy = useAtomValue(pluginNavVisiblePanelKeysAtom);
  const defaultToolKeys = oldPins ?? defaultPinnedToolKeys(legacy);

  const defaults = [
    ...DEFAULT_RAIL_SPACES.filter((id) => !hidden.has(id)),
    ...defaultToolKeys,
    ...(oldPins !== null || legacy !== null || hidden.size ? ["tools"] : []),
  ];

  const keys = stored ?? defaults;

  const defaultOrderedKeys = sortRailKeysToDefaultOrder(keys, {
    defaultToolKeys,
    titleById,
  });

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

  function resetOrder() {
    setStored((current) => {
      const order = current ?? defaults;

      const sorted = sortRailKeysToDefaultOrder(order, {
        defaultToolKeys,
        titleById,
      });

      return haveSameOrder(sorted, defaults) ? null : sorted;
    });
  }

  return { keys, defaultOrderedKeys, togglePin, movePin, resetOrder };
}
