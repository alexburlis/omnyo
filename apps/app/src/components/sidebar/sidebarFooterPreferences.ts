import { useAtom } from "jotai";
import {
  usePluginSlots,
  type PluginSidebarFooterItemSlot,
} from "@/lib/plugin-slots";
import { createSyncedPreferenceAtom } from "@/lib/ui-preferences/synced-preference-atom";
import { arrangeByStoredOrder, reorderStoredOrder } from "@/lib/stored-order";

export const sidebarFooterOrderAtom = createSyncedPreferenceAtom(
  "sidebar.footerOrder",
);

export const sidebarFooterHiddenAtom = createSyncedPreferenceAtom(
  "sidebar.hiddenFooterItems",
);

export const SIDEBAR_FOOTER_MORE_ID = "sidebar-footer-more";

const BUILTIN_KEY_PREFIX = "builtin:";

function withoutPin(entries: readonly string[], key: string): string[] {
  return entries.filter((entry) => entry !== pinnedFooterEntry(key));
}

export type BuiltinFooterId = "mobile";

export type FooterItem = { key: string; label: string; icon: string } & (
  | { kind: "builtin"; id: BuiltinFooterId }
  | { kind: "plugin"; slot: PluginSidebarFooterItemSlot }
);

export function footerPreferenceKey(item: {
  pluginId: string;
  id: string;
}): string {
  return `plugin:${encodeURIComponent(item.pluginId)}/${encodeURIComponent(item.id)}`;
}

export function pinnedFooterEntry(key: string): string {
  return `pinned:${key}`;
}

export type SidebarFooterPlacement = "sidebar" | "footer";

export function useSidebarFooterPreferences(
  placement: SidebarFooterPlacement = "sidebar",
) {
  const { sidebarFooterItems } = usePluginSlots();
  const [order, setOrder] = useAtom(sidebarFooterOrderAtom);
  const [hidden, setHidden] = useAtom(sidebarFooterHiddenAtom);

  const items: FooterItem[] = [
    {
      kind: "builtin",
      id: "mobile",
      key: "builtin:mobile",
      label: "Mobile apps",
      icon: "Smartphone",
    },
    ...sidebarFooterItems.map((slot): FooterItem => ({
      kind: "plugin",
      key: footerPreferenceKey(slot),
      label: slot.label,
      icon: slot.icon,
      slot,
    })),
  ];

  const { ordered, normalizedOrder } = arrangeByStoredOrder({
    items,
    storedOrder: order,
    getId: (item) => item.key,
  });

  const isAppFooter = placement === "footer";

  const isFoldedByDefault = (item: FooterItem) =>
    isAppFooter &&
    item.kind === "builtin" &&
    !hidden.includes(pinnedFooterEntry(item.key));

  const footer = ordered.filter(
    (item) => !hidden.includes(item.key) && !isFoldedByDefault(item),
  );

  const more = ordered.filter((item) => !footer.includes(item));

  return {
    items: ordered,
    hidden,
    footer,
    more,
    isFoldedByDefault,
    hideFromFooter(key: string) {
      setHidden((previous) => [
        ...new Set([...withoutPin(previous, key), key]),
      ]);
    },
    removeFromFooter(key: string) {
      const overflow = more
        .filter((item) => !isFoldedByDefault(item))
        .map((item) => item.key);

      setHidden((previous) => [
        ...new Set([...withoutPin(previous, key), ...overflow, key]),
      ]);
    },
    addToFooter(key: string) {
      const last = footer.at(-1)?.key;
      const rest = normalizedOrder.filter((id) => id !== key);
      const index = last === undefined ? 0 : rest.indexOf(last) + 1;
      setOrder([...rest.slice(0, index), key, ...rest.slice(index)]);

      const pin = key.startsWith(BUILTIN_KEY_PREFIX) && isAppFooter;

      setHidden((previous) => {
        const remaining = previous.filter((id) => id !== key);

        return pin
          ? [...new Set([...remaining, pinnedFooterEntry(key)])]
          : remaining;
      });
    },
    setFooterShown(shown: boolean) {
      setHidden((previous) => {
        const keys = ordered.map((item) => item.key);
        const others = previous.filter((id) => !keys.includes(id));

        return shown ? others : [...others, ...keys];
      });
    },
    move(activeId: string, overId: string) {
      const zone =
        [footer, more].find((items) =>
          [activeId, overId].every((id) =>
            items.some((item) => item.key === id),
          ),
        ) ?? ordered;

      const next = reorderStoredOrder({
        activeId,
        overId,
        order: normalizedOrder,
        visibleIds: zone.map((item) => item.key),
      });

      if (next) setOrder(next);
    },
  };
}
