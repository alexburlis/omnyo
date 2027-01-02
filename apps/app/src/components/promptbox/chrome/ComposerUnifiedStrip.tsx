import {
  memo,
  useEffect,
  useId,
  useRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useMinimalist } from "@/lib/interface-detail";
import { Icon } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  CONTROL_HOVER_TRANSITION,
  DISCLOSURE_CHEVRON_TRANSITION,
} from "@omnyo/shared-ui/motion";
import {
  ComposerPanelSlot,
  useComposerDrawer,
  useComposerPanelsState,
} from "../ComposerPanels";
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

function buildStripGridColumns({
  panelCount,
  isMode,
  hasItems,
  hasOverflow,
  hasTrailing,
}: {
  panelCount: number;
  isMode: boolean;
  hasItems: boolean;
  hasOverflow: boolean;
  hasTrailing: boolean;
}): string {
  if (!hasItems && panelCount === 0) return "minmax(0, 1fr)";

  const columns: string[] = Array.from(
    { length: panelCount },
    () => "minmax(0, 1fr)",
  );

  if (hasItems)
    columns.push(isMode && panelCount ? "fit-content(65%)" : "minmax(0, 2fr)");

  if (hasOverflow) columns.push("auto");

  if (hasTrailing) columns.push("auto");

  return columns.join(" ");
}

export const ComposerUnifiedStrip = memo(function ComposerUnifiedStrip({
  showPanelsSlot,
  trailingAction = null,
  resetKey,
}: {
  showPanelsSlot: boolean;
  trailingAction?: ReactNode;
  resetKey?: string | number;
}) {
  const minimalist = useMinimalist();
  const items = useComposerStripItems();
  const { panelCount, isReserved } = useComposerPanelsState();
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

  const hasItems = items.length > 0;
  const hasPanels = showPanelsSlot && panelCount > 0;

  const showTrailing = trailingAction !== null;
  const actionOnly = showTrailing && !hasItems && !hasPanels;

  if (
    !hasItems &&
    !hasPanels &&
    !showTrailing &&
    !(showPanelsSlot && isReserved)
  ) {
    return null;
  }

  const primary = minimalist
    ? (items.find(
        (entry) =>
          entry.category !== "live" ||
          entry.tone === "warning" ||
          entry.tone === "error" ||
          !entry.renderDrawerSection,
      ) ?? null)
    : (items[0] ?? null);

  const secondary = items.filter((item) => item !== primary);
  const primaryGroup = primary?.drawerGroup;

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

  const gridColumns = buildStripGridColumns({
    isMode: primary?.tone === "mode",
    panelCount: hasPanels ? panelCount : 0,
    hasItems: hasItems && (primary !== null || !hasPanels),
    hasOverflow:
      hasItems && overflowTotal > 0 && (primary !== null || hasPanels),
    hasTrailing: showTrailing,
  });

  const toneTintClass =
    primary?.tone === "warning"
      ? "bg-[color-mix(in_oklab,var(--attention)_10%,transparent)]"
      : primary?.tone === "error"
        ? "bg-[color-mix(in_oklab,var(--destructive)_10%,transparent)]"
        : primary?.tone === "mode"
          ? "bg-[color-mix(in_oklab,var(--timeline-accent)_4%,transparent)]"
          : undefined;

  const handleStripKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (
      activeDrawer !== null &&
      event.key === "Escape" &&
      !event.defaultPrevented
    ) {
      event.stopPropagation();
      event.preventDefault();

      if (
        event.target instanceof Element &&
        event.target.closest("[data-composer-strip-drawer]")
      ) {
        event.currentTarget
          .querySelector<HTMLButtonElement>(
            '[data-composer-strip-main] button[aria-expanded="true"], [data-composer-strip-overflow][aria-expanded="true"]',
          )
          ?.focus({ preventScroll: true });
      }

      closeDrawer();
    }
  };

  return (
    <div
      data-composer-strip=""
      data-composer-strip-idle={hasItems ? undefined : ""}
      data-has-trailing={showTrailing ? "" : undefined}
      data-composer-strip-action-only={actionOnly ? "" : undefined}
      data-composer-strip-panel-count={hasPanels ? panelCount : 0}
      data-composer-strip-tone={
        primary ? (primary.tone ?? "neutral") : undefined
      }
      style={{ "--composer-strip-columns": gridColumns } as CSSProperties}
      onKeyDown={handleStripKeyDown}
      className="@container/composer-strip grid w-full min-w-0 grid-rows-[auto_auto] [grid-template-columns:var(--composer-strip-columns)]"
    >
      {hasItems &&
      activeDrawer !== null &&
      openItems &&
      openItems.length > 0 ? (
        <section
          id={drawerId}
          role="region"
          aria-label={DRAWER_LABELS[activeDrawer]}
          data-panel-body=""
          data-composer-strip-drawer={activeDrawer}
          className="col-span-full row-start-1 border-b border-border-hairline px-3 py-2 text-xs"
        >
          {overflowGroups.length > 1 ||
          (primaryGroup &&
            primary?.renderDrawerSection &&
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

      {showPanelsSlot ? <ComposerPanelSlot compact={primary !== null} /> : null}

      {primary ? (
        <div
          data-composer-strip-main=""
          className={cn(
            primary.tone !== "mode" && "@container/composer-main",
            "order-10 row-start-2 flex min-h-9 min-w-0 items-stretch overflow-x-auto overscroll-x-contain [scrollbar-width:none] max-md:min-h-10",
            toneTintClass,
          )}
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
      ) : null}

      {hasItems && overflowTotal > 0 ? (
        <div
          data-composer-strip-overflow-wrap=""
          className={cn(
            "order-11 row-start-2 flex shrink-0 items-center border-l border-border-hairline px-1.5",
            toneTintClass,
          )}
        >
          {defaultOverflowGroup ? (
            <button
              type="button"
              data-composer-strip-overflow=""
              aria-expanded={
                activeDrawer !== null && overflowGroups.includes(activeDrawer)
              }
              aria-controls={activeDrawer !== null ? drawerId : undefined}
              aria-label={
                minimalist
                  ? "Show activity details"
                  : `Show ${overflowTotal} more active ${overflowTotal === 1 ? "item" : "items"}`
              }
              onClick={() => toggleDrawer(defaultOverflowGroup)}
              className={cn(
                "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 text-2xs font-medium tabular-nums text-muted-foreground hover:bg-state-hover hover:text-foreground aria-expanded:bg-state-active aria-expanded:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                hasSecondaryWarning && "text-warning-text",
                CONTROL_HOVER_TRANSITION,
              )}
            >
              <span>{minimalist ? "Details" : "+" + overflowTotal}</span>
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

      {showTrailing ? (
        <div
          data-composer-strip-trailing=""
          className={cn(
            "order-12 row-start-2 flex shrink-0 items-center gap-1 px-1",
            !actionOnly && "border-l border-border-hairline",
          )}
        >
          {trailingAction}
        </div>
      ) : null}
    </div>
  );
});
