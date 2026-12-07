import { useCallback, useEffect, useMemo, useState } from "react";
import type { ExperimentalPluginNavPanelBadge } from "@omnyo/plugin-sdk";
import { PluginHookBoundary } from "@/components/plugin/PluginHookBoundary";
import type { PluginNavPanelChromeEntry } from "@/lib/plugin-nav-panel-chrome";
import type { PluginNavPanelSlot } from "@/lib/plugin-slots";

type Badge = ExperimentalPluginNavPanelBadge;

type Change = (key: string, badge: Badge | null) => void;

function sameBadge(first: Badge | undefined, second: Badge): boolean {
  return (
    first?.count === second.count &&
    first?.tone === second.tone &&
    first?.dot === second.dot &&
    first?.running === second.running &&
    first?.stale === second.stale &&
    first?.label === second.label
  );
}

function BadgeObserver({
  panelId,
  pluginId,
  useBadge,
  onChange,
}: {
  panelId: string;
  pluginId: string;
  useBadge: NonNullable<PluginNavPanelSlot["experimental_useBadge"]>;
  onChange: Change;
}) {
  const raw = useBadge();
  const count = raw?.count;
  const tone = raw?.tone;
  const dot = raw?.dot;
  const running = raw?.running;
  const stale = raw?.stale;
  const label = raw?.label;
  const present = raw != null;

  const badge = useMemo(
    () => (present ? { count, tone, dot, running, stale, label } : null),
    [count, tone, dot, running, stale, label, present],
  );

  const key = `${pluginId}/${panelId}`;

  useEffect(() => {
    onChange(key, badge);

    return () => onChange(key, null);
  }, [key, badge, onChange]);

  return null;
}

export function useRailPluginBadges(
  entries: readonly PluginNavPanelChromeEntry[],
) {
  const [badges, setBadges] = useState<ReadonlyMap<string, Badge>>(
    () => new Map(),
  );

  const onChange = useCallback<Change>(
    (key, badge) =>
      setBadges((current) => {
        if (badge === null && !current.has(key)) return current;

        if (badge !== null && sameBadge(current.get(key), badge))
          return current;
        const next = new Map(current);

        if (badge === null) next.delete(key);
        else next.set(key, badge);

        return next;
      }),
    [],
  );

  const observers = entries.map(({ panel }) =>
    panel && panel.experimental_useBadge ? (
      <PluginHookBoundary
        key={`${panel.pluginId}/${panel.id}/${panel.generation}`}
        pluginId={panel.pluginId}
        scope={`railBadge:${panel.id}`}
        resetKey={String(panel.generation)}
      >
        <BadgeObserver
          panelId={panel.id}
          pluginId={panel.pluginId}
          useBadge={panel.experimental_useBadge}
          onChange={onChange}
        />
      </PluginHookBoundary>
    ) : null,
  );

  return { badges, observers };
}
