import { useState } from "react";
import { NAVIGATION_ICONS } from "@omnyo/shared-ui/navigation-icons";
import { Icon, type IconName } from "@omnyo/shared-ui/icon";
import {
  NavAction,
  NavStrip,
  NavStripItem,
  type NavBadge,
} from "@omnyo/shared-ui/nav-strip";

const PLACES: readonly {
  id: string;
  label: string;
  icon: IconName;
  badge?: NavBadge;
}[] = [
  {
    id: "chats",
    label: "Chats",
    icon: NAVIGATION_ICONS.agents,
    badge: { count: 5 },
  },
  { id: "bots", label: "Bots", icon: NAVIGATION_ICONS.bots },
  {
    id: "team",
    label: "Team",
    icon: NAVIGATION_ICONS.team,
    badge: { count: 3 },
  },
  { id: "work", label: "Tasks", icon: NAVIGATION_ICONS.work },
];

export function NavStripExample() {
  const [selectedId, setSelectedId] = useState("chats");

  return (
    <NavStrip
      label="Apps"
      trailing={
        <NavAction
          icon={<Icon name={NAVIGATION_ICONS.tools} aria-hidden="true" />}
          label="Tools"
        />
      }
    >
      {PLACES.map(({ id, label, icon, badge }) => (
        <NavStripItem
          key={id}
          icon={<Icon name={icon} aria-hidden="true" />}
          label={label}
          aria-label={
            badge?.count === undefined ? label : `${label} · ${badge.count}`
          }
          badge={badge}
          selected={id === selectedId}
          onClick={() => setSelectedId(id)}
        />
      ))}
    </NavStrip>
  );
}
