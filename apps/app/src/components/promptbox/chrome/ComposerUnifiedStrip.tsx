import {
  useEffect,
  useId,
  useRef,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_HOVER_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
} from "@omnyo/shared-ui/motion";
import { ComposerPanelSlot, useComposerDrawer } from "../ComposerPanels";
import {
  useComposerStripItems,
  type ComposerDrawerGroup,
  type ComposerStripEntry,
} from "./composer-chrome-registry";

const DRAWER_ORDER: readonly ComposerDrawerGroup[] = [
  "live",
  "waits",
  "notices",
];

const DRAWER_LABELS: Record<ComposerDrawerGroup, string> = {
  live: "Activity",
  waits: "Waiting",
  notices: "Notices",
};

function groupItemsByDrawer(
  items: readonly ComposerStripEntry[],
): Map<ComposerDrawerGroup, ComposerStripEntry[]> {
  const groups = new Map<ComposerDrawerGroup, ComposerStripEntry[]>();

  for (const item of items) {
    if (!item.drawerGroup || !item.renderDrawerSection) continue;
    const list = groups.get(item.drawerGroup) ?? [];
    list.push(item);
    groups.set(item.drawerGroup, list);
  }

  return groups;
}

export function ComposerUnifiedStrip({
  showPanelsSlot,
  trailingAction = null,
  resetKey,
}: {
  showPanelsSlot: boolean;
  trailingAction?: ReactNode;
  resetKey?: string | number;
}) {
  const items = useComposerStripItems();
  const { activeDrawer, closeDrawer, toggleDrawer } = useComposerDrawer();
  const drawerId = useId();
  const previousResetKeyRef = useRef(resetKey);

  useEffect(() => {
    if (previousResetKeyRef.current !== resetKey) {
      previousResetKeyRef.current = resetKey;
      closeDrawer();
    }
  }, [closeDrawer, resetKey]);

  const grouped = groupItemsByDrawer(items);

  const openItems =
    activeDrawer === null ? undefined : grouped.get(activeDrawer);

  useEffect(() => {
    if (activeDrawer !== null && (!openItems || openItems.length === 0)) {
      closeDrawer();
    }
  }, [activeDrawer, closeDrawer, openItems]);

  if (items.length === 0) {
    if (!showPanelsSlot && trailingAction === null) {
      return null;
    }

    return (
      <div
        data-composer-strip=""
        data-composer-strip-idle=""
        data-has-trailing={trailingAction ? "" : undefined}
        className="flex min-w-0 flex-wrap items-center"
      >
        {showPanelsSlot ? <ComposerPanelSlot compact={false} /> : null}
        {trailingAction ? (
          <div
            data-composer-strip-trailing=""
            className="order-3 ml-auto flex shrink-0 items-center gap-1 px-1 py-0.5"
          >
            {trailingAction}
          </div>
        ) : null}
      </div>
    );
  }

  const primary = items[0]!;
  const secondary = items.slice(1);
  const primaryGroup = primary.drawerGroup;

  const secondaryCountByGroup = new Map<ComposerDrawerGroup, number>();

  for (const item of secondary) {
    if (!item.drawerGroup || !item.renderDrawerSection) continue;
    secondaryCountByGroup.set(
      item.drawerGroup,
      (secondaryCountByGroup.get(item.drawerGroup) ?? 0) +
        (item.badgeCount ?? 1),
    );
  }

  const overflowGroups = DRAWER_ORDER.filter(
    (group) => (secondaryCountByGroup.get(group) ?? 0) > 0,
  );

  const overflowTotal = overflowGroups.reduce(
    (sum, group) => sum + (secondaryCountByGroup.get(group) ?? 0),
    0,
  );

  const hasSecondaryWarning = secondary.some(
    (item) => item.tone === "warning" || item.tone === "error",
  );

  const defaultOverflowGroup = overflowGroups[0];

  const handleStripKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      activeDrawer !== null &&
      event.key === "Escape" &&
      !event.defaultPrevented
    ) {
      event.stopPropagation();
      event.preventDefault();
      closeDrawer();
    }
  };

  return (
    <div
      data-composer-strip=""
      data-composer-strip-tone={primary.tone ?? "neutral"}
      onKeyDown={handleStripKeyDown}
      className={cn(
        "flex min-w-0 flex-wrap items-center",
        primary.tone === "warning" &&
          "bg-[color-mix(in_oklab,var(--attention)_10%,transparent)]",
        primary.tone === "error" &&
          "bg-[color-mix(in_oklab,var(--destructive)_10%,transparent)]",
        primary.tone === "mode" &&
          "bg-[color-mix(in_oklab,var(--timeline-accent)_8%,transparent)]",
      )}
    >
      {activeDrawer !== null && openItems && openItems.length > 0 ? (
        <section
          id={drawerId}
          role="region"
          aria-label={DRAWER_LABELS[activeDrawer]}
          data-panel-body=""
          data-composer-strip-drawer={activeDrawer}
          className="order-[-1] w-full flex-[0_1_100%] border-b border-border-hairline px-3 py-2 text-xs"
        >
          {overflowGroups.length > 1 ||
          (primaryGroup &&
            primary.renderDrawerSection &&
            overflowGroups.some((group) => group !== primaryGroup)) ? (
            <div className="mb-2 flex items-center gap-1 border-b border-border-hairline pb-1.5">
              {DRAWER_ORDER.filter((group) => grouped.has(group)).map(
                (group) => (
                  <button
                    key={group}
                    type="button"
                    aria-pressed={activeDrawer === group}
                    onClick={() => toggleDrawer(group)}
                    className={cn(
                      "rounded-md px-2 py-0.5 text-2xs font-medium",
                      activeDrawer === group
                        ? "bg-state-active text-foreground"
                        : "text-muted-foreground hover:bg-state-hover hover:text-foreground",
                      CONTROL_HOVER_TRANSITION,
                    )}
                  >
                    {DRAWER_LABELS[group]}
                  </button>
                ),
              )}
            </div>
          ) : null}
          <div className="flex flex-col divide-y divide-border-hairline">
            {openItems.map((entry) => (
              <div
                key={entry.id}
                data-composer-strip-drawer-item={entry.id}
                className="py-1.5 first:pt-0 last:pb-0"
              >
                {entry.renderDrawerSection?.()}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <div
        data-composer-strip-main=""
        className="order-0 flex min-h-8.5 min-w-0 flex-1 items-center gap-1.5 px-2.5 py-0.5 max-md:min-h-9"
      >
        {primary.renderStrip({
          drawerOpen:
            primaryGroup !== undefined && activeDrawer === primaryGroup,
          activeDrawer,
          toggleDrawer: (group) => {
            const target = group ?? primaryGroup ?? defaultOverflowGroup;

            if (target) toggleDrawer(target);
          },
        })}
      </div>

      {overflowTotal > 0 ? (
        <div
          data-composer-strip-overflow-wrap=""
          className="order-1 flex shrink-0 items-center gap-0.5 border-l border-border-hairline pl-1 pr-1"
        >
          {defaultOverflowGroup ? (
            <button
              type="button"
              data-composer-strip-overflow=""
              aria-expanded={
                activeDrawer !== null && overflowGroups.includes(activeDrawer)
              }
              aria-controls={activeDrawer !== null ? drawerId : undefined}
              aria-label={`Show ${overflowTotal} more active ${overflowTotal === 1 ? "item" : "items"}`}
              onClick={() => toggleDrawer(defaultOverflowGroup)}
              className={cn(
                "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs font-medium tabular-nums text-muted-foreground hover:bg-state-hover hover:text-foreground aria-expanded:bg-state-active aria-expanded:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                hasSecondaryWarning && "text-warning-text",
                CONTROL_HOVER_TRANSITION,
              )}
            >
              <span>+{overflowTotal}</span>
              <Icon
                name="ChevronUp"
                className={cn(
                  "size-3 shrink-0",
                  DISCLOSURE_CHEVRON_TRANSITION,
                  activeDrawer !== null &&
                    overflowGroups.includes(activeDrawer) &&
                    "rotate-180",
                )}
                aria-hidden="true"
              />
            </button>
          ) : null}
        </div>
      ) : null}

      {showPanelsSlot ? <ComposerPanelSlot compact /> : null}

      {trailingAction ? (
        <div
          data-composer-strip-trailing=""
          className="order-3 flex shrink-0 items-center gap-1 border-l border-border-hairline px-1 py-0.5"
        >
          {trailingAction}
        </div>
      ) : null}
    </div>
  );
}
