import { useState } from "react";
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
  { id: "chats", label: "Chats", icon: "Sparkles", badge: { count: 5 } },
  { id: "bots", label: "Bots", icon: "Bot" },
  { id: "team", label: "Team", icon: "MessageSquare", badge: { count: 3 } },
  { id: "work", label: "Work", icon: "ListTodo" },
];

export function NavStripExample() {
  const [selectedId, setSelectedId] = useState("chats");

  return (
    <NavStrip
      label="Apps"
      trailing={
        <NavAction
          icon={<Icon name="SlidersHorizontal" aria-hidden="true" />}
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
