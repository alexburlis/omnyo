import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { createPortal } from "react-dom";
import { useMinimalist } from "@/lib/interface-detail";
import { useAtom, useAtomValue } from "jotai";
import { atomWithStorage } from "jotai/utils";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
  isContainerContextMenuTarget,
} from "@omnyo/shared-ui/context-menu";
import { SidebarCustomizePanel } from "@omnyo/shared-ui/sidebar-customize-panel";
import { Icon } from "@omnyo/shared-ui/icon";
import {
  createBooleanPreferenceAtom,
  createJsonLocalStorage,
} from "@/lib/browser-storage";
import { cn } from "@omnyo/shared-ui/lib/utils";
import {
  arrangement,
  DEFAULT_OVERFLOW_TOOL_WIDTH_PX,
  defaultSide,
  isFixedControl,
  OVERFLOW_UNFOLD_HYSTERESIS_PX,
  place,
  placements,
  selectOverflowedTools,
  validLayout,
  type Layout,
  type OverflowToolInput,
  type Placement,
  type Side,
  type Tool,
} from "./composer-layout";

export const contextPercentageAtom = createBooleanPreferenceAtom(
  "omnyo.contextPercentage",
  false,
);

const legacyControls = atomWithStorage<string[]>(
  "omnyo.composer.unpinned",
  [],
  createJsonLocalStorage<string[]>(
    (value): value is string[] =>
      Array.isArray(value) && value.every((key) => typeof key === "string"),
  ),
  { getOnInit: true },
);

const preference = atomWithStorage<Layout | null>(
  "omnyo.composer.layout",
  null,
  createJsonLocalStorage<Layout | null>(validLayout),
  { getOnInit: true },
);

interface Slot extends Tool {
  mount: (node: HTMLDivElement | null) => void;
}

const EMPTY_OVERFLOWED: ReadonlySet<string> = new Set();

function sameSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;

  for (const value of a) {
    if (!b.has(value)) return false;
  }

  return true;
}

function isHiddenByAria(element: Element, stopAt: Element): boolean {
  let current: Element | null = element;

  while (current && current !== stopAt) {
    if (current.getAttribute("aria-hidden") === "true") return true;
    current = current.parentElement;
  }

  return false;
}

function measureToolWidth(
  node: HTMLElement,
  id: string,
): { width: number; iconCollapsed: boolean } {
  if (node.getBoundingClientRect().width <= 0 && node.offsetWidth <= 0) {
    return { width: 0, iconCollapsed: false };
  }

  if (id === "Model") {
    let iconCollapsed = false;

    const trigger = node.querySelector<HTMLElement>(
      "[data-model-trigger-collapsible]",
    );

    if (trigger) {
      const labelNodes = Array.from(
        trigger.querySelectorAll<HTMLElement>(
          "[data-promptbox-full-label], [data-promptbox-compact-label], [data-model-trigger-single-label], [data-promptbox-compact-chip], [data-model-picker-reasoning-same]",
        ),
      ).filter((el) => !isHiddenByAria(el, trigger));

      if (
        labelNodes.length > 0 &&
        labelNodes.every((el) => getComputedStyle(el).display === "none")
      ) {
        iconCollapsed = true;
      }
    }

    const favoritesBar = node.querySelector<HTMLElement>(
      "[data-model-favorites-bar]",
    );

    const target = favoritesBar
      ? (node.querySelector<HTMLElement>(
          "[data-favorite-track-root] > :not([aria-hidden]) > *",
        ) ?? node)
      : node;

    const rectWidth = target.getBoundingClientRect().width;

    let width = Math.ceil(
      Math.max(rectWidth, target.offsetWidth, target.scrollWidth),
    );

    if (!iconCollapsed) {
      const textSpans = Array.from(
        target.querySelectorAll<HTMLElement>(
          "[data-promptbox-full-label], [data-promptbox-compact-label], [data-model-trigger-single-label]",
        ),
      ).filter((el) => !isHiddenByAria(el, target));

      for (const span of textSpans) {
        if (getComputedStyle(span).display === "none") continue;
        const deficit = span.scrollWidth - span.clientWidth;

        if (deficit > 1) width += Math.ceil(deficit);
      }
    }

    return { width, iconCollapsed };
  }

  const rectWidth = node.getBoundingClientRect().width;

  let width = Math.ceil(
    Math.max(rectWidth, node.offsetWidth, node.scrollWidth),
  );

  if (id === "Send") {
    const chevron = node.querySelector<HTMLElement>(
      '[data-promptbox-send-menu] [aria-label="Send options"]',
    );

    if (chevron) {
      const chevronWidth = chevron.getBoundingClientRect().width;

      if (chevronWidth < 24) width += Math.ceil(24 - chevronWidth);
    }
  }

  return { width, iconCollapsed: false };
}

function measureFixedExtraItems(container: Element): {
  width: number;
  count: number;
} {
  let width = 0;
  let count = 0;

  for (const child of container.children) {
    if (!(child instanceof HTMLElement)) continue;

    if (child.hasAttribute("data-tool-id")) continue;

    if (
      child.classList.contains("contents") ||
      getComputedStyle(child).display === "contents"
    ) {
      const nested = measureFixedExtraItems(child);
      width += nested.width;
      count += nested.count;
      continue;
    }

    const itemWidth = Math.ceil(
      Math.max(
        child.getBoundingClientRect().width,
        child.offsetWidth,
        child.scrollWidth,
      ),
    );

    if (itemWidth > 0) {
      width += itemWidth;
      count += 1;
    }
  }

  return { width, count };
}

function measureFixedExtraWidth(lanes: HTMLElement[], gap: number): number {
  let totalWidth = 0;
  let totalCount = 0;

  for (const lane of lanes) {
    const { width, count } = measureFixedExtraItems(lane);
    totalWidth += width;
    totalCount += count;
  }

  return totalWidth + totalCount * gap;
}

function useToolbarOverflow({
  enabled,
  arranged,
  narrow,
  rowRef,
  layout,
  tools,
  slotVersion,
}: {
  enabled: boolean;
  arranged: boolean;
  narrow: boolean;
  rowRef?: React.RefObject<HTMLDivElement | null>;
  layout: Layout;
  tools: readonly Slot[];
  slotVersion: number;
}): ReadonlySet<string> {
  const widthCacheRef = useRef(new Map<string, number>());

  const [overflowed, setOverflowed] = useState<ReadonlySet<string>>(
    () => EMPTY_OVERFLOWED,
  );

  const active = enabled && arranged && rowRef !== undefined;

  useLayoutEffect(() => {
    const registeredIds = new Set(tools.map((tool) => tool.id));

    for (const key of widthCacheRef.current.keys()) {
      if (!registeredIds.has(key)) widthCacheRef.current.delete(key);
    }

    const row = rowRef?.current;

    if (!active || !row) {
      setOverflowed((current) =>
        current.size === 0 ? current : EMPTY_OVERFLOWED,
      );

      return;
    }

    const toolsById = new Map(tools.map((tool) => [tool.id, tool]));

    const leftLane = row.querySelector<HTMLElement>(
      ':scope > [data-composer-side="left"]',
    );

    const rightLane = row.querySelector<HTMLElement>(
      ':scope > [data-composer-side="right"]',
    );

    const lanes = [leftLane, rightLane].filter(
      (lane): lane is HTMLElement => lane !== null,
    );

    const measure = () => {
      const style = getComputedStyle(row);
      const padLeft = parseFloat(style.paddingLeft) || 0;
      const padRight = parseFloat(style.paddingRight) || 0;
      const availableWidth = row.clientWidth - padLeft - padRight;

      if (availableWidth <= 0) {
        setOverflowed((current) =>
          current.size === 0 ? current : EMPTY_OVERFLOWED,
        );

        return;
      }

      const gap = parseFloat(style.columnGap || style.gap) || 4;
      const measuredWidths = new Map<string, number>();
      let modelIconCollapsed = false;

      const inlineNodes = row.querySelectorAll<HTMLElement>("[data-tool-id]");

      for (const node of inlineNodes) {
        const id = node.dataset.toolId;

        if (!id) continue;
        const measured = measureToolWidth(node, id);
        measuredWidths.set(id, measured.width);

        if (measured.width > 0) widthCacheRef.current.set(id, measured.width);

        if (id === "Model" && measured.iconCollapsed) modelIconCollapsed = true;
      }

      const fixedExtraWidth = measureFixedExtraWidth(lanes, gap);
      const candidates: OverflowToolInput[] = [];

      for (const side of ["left", "right"] as const) {
        for (const id of layout[side]) {
          const tool = toolsById.get(id);

          if (!tool) continue;

          if (!tool.required && tool.fold && narrow) continue;
          const freshWidth = measuredWidths.get(id);

          const width =
            freshWidth !== undefined
              ? freshWidth
              : overflowed.has(id)
                ? (widthCacheRef.current.get(id) ??
                  DEFAULT_OVERFLOW_TOOL_WIDTH_PX)
                : 0;

          candidates.push({
            id: tool.id,
            fold: tool.fold,
            required: tool.required,
            width,
            side,
          });
        }
      }

      const next = selectOverflowedTools({
        availableWidth,
        fixedExtraWidth,
        gap,
        tools: candidates,
        previousOverflowed: overflowed,
        unfoldHysteresisPx: OVERFLOW_UNFOLD_HYSTERESIS_PX,
        forceFoldAll: modelIconCollapsed,
      });

      if (sameSet(overflowed, next)) return;

      const focused =
        row.ownerDocument.activeElement?.closest<HTMLElement>("[data-tool-id]");

      const id = focused?.dataset.toolId;

      if (
        focused &&
        id &&
        row.contains(focused) &&
        next.has(id) &&
        !overflowed.has(id)
      ) {
        row
          .querySelector<HTMLElement>('[data-tool-id="More"] button')
          ?.focus({ preventScroll: true });
      }

      setOverflowed(next);
    };

    measure();

    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(row);

    for (const lane of lanes) observer.observe(lane);

    for (const node of row.querySelectorAll<HTMLElement>("[data-tool-id]")) {
      observer.observe(node);
    }

    return () => observer.disconnect();
  }, [active, narrow, rowRef, layout, tools, slotVersion, overflowed]);

  return active ? overflowed : EMPTY_OVERFLOWED;
}

function useToolbarState(
  narrow: boolean,
  arranged: boolean,
  enabled: boolean,
  rowRef?: React.RefObject<HTMLDivElement | null>,
) {
  const minimalist = useMinimalist();
  const legacy = useAtomValue(legacyControls);
  const [saved, save] = useAtom(preference);
  const [tools, setTools] = useState<Slot[]>([]);
  const [slotVersion, setSlotVersion] = useState(0);
  const slotNodesRef = useRef(new Map<string, HTMLDivElement>());

  const register = useCallback((tool: Slot) => {
    let attached: HTMLDivElement | null = null;

    const wrappedMount = (node: HTMLDivElement | null) => {
      const prev = slotNodesRef.current.get(tool.id) ?? null;
      const prevAttached = attached;
      attached = node;

      if (node !== null) slotNodesRef.current.set(tool.id, node);
      else if (
        prevAttached !== null &&
        slotNodesRef.current.get(tool.id) === prevAttached
      )
        slotNodesRef.current.delete(tool.id);
      tool.mount(node);

      if (node !== null && node !== prev) setSlotVersion((v) => v + 1);
    };

    const entry: Slot = { ...tool, mount: wrappedMount };

    setTools((current) => [...current, entry]);

    return () => {
      if (attached !== null && slotNodesRef.current.get(tool.id) === attached) {
        slotNodesRef.current.delete(tool.id);
      }

      setTools((current) => current.filter((item) => item !== entry));
    };
  }, []);

  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [panel, setPanel] = useState<"closed" | "more" | "customize">("closed");

  const setMoreOpen = useCallback(
    (open: boolean) => setPanel(open ? "more" : "closed"),
    [],
  );

  const layout = useMemo(
    () => arrangement(tools, saved, legacy, minimalist),
    [tools, saved, legacy, minimalist],
  );

  const overflowed = useToolbarOverflow({
    enabled,
    arranged,
    narrow,
    rowRef,
    layout,
    tools,
    slotVersion,
  });

  const move = useCallback(
    (id: string, dest: Placement, before?: string) => {
      save(place(layout, id, dest, before));
    },
    [layout, save],
  );

  return useMemo(
    () => ({
      layout,
      overflowed,
      tools,
      register,
      target,
      setTarget,
      narrow,
      arranged,
      moreOpen: panel !== "closed",
      setMoreOpen,
      panel,
      setPanel,
      move,
      reset: () => save(arrangement(tools, null, [], minimalist)),
    }),
    [
      layout,
      overflowed,
      tools,
      register,
      target,
      narrow,
      arranged,
      panel,
      setMoreOpen,
      move,
      minimalist,
      save,
    ],
  );
}

const Context = createContext<ReturnType<typeof useToolbarState> | null>(null);

export const useComposerToolbar = () => useContext(Context);

export function ComposerToolbar({
  children,
  enabled,
  narrow,
  arranged = false,
  voiceActive = false,
  rowRef,
}: {
  children: ReactNode;
  enabled: boolean;
  narrow: boolean;
  arranged?: boolean;
  voiceActive?: boolean;
  rowRef?: React.RefObject<HTMLDivElement | null>;
}) {
  const toolbar = useToolbarState(narrow, arranged, enabled, rowRef);
  const { setPanel } = toolbar;

  useLayoutEffect(() => {
    if (voiceActive) setPanel("closed");
  }, [voiceActive, setPanel]);

  useLayoutEffect(() => {
    const row = rowRef?.current;

    if (!row || !enabled) return;

    function customize(event: MouseEvent) {
      if (
        !(event.target instanceof Element) ||
        event.target.closest("[data-tool-id],button") ||
        !isContainerContextMenuTarget(event.target)
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      setPanel("customize");
    }

    row.addEventListener("contextmenu", customize);

    return () => row.removeEventListener("contextmenu", customize);
  }, [enabled, rowRef, setPanel]);

  return (
    <Context.Provider value={enabled ? toolbar : null}>
      {children}
    </Context.Provider>
  );
}

export function ComposerLane({ side }: { side: Side }) {
  const toolbar = useComposerToolbar();

  if (!toolbar?.arranged) return null;

  return toolbar.layout[side].map((id) => {
    const tool = toolbar.tools.find((tool) => tool.id === id);

    return tool ? <div key={id} ref={tool.mount} className="contents" /> : null;
  });
}

function dropAt(source: HTMLElement, x: number, y: number) {
  const row = source.closest<HTMLElement>("[data-promptbox-action-row]");

  if (!row) return null;
  const bounds = row.getBoundingClientRect();

  if (
    x < bounds.left ||
    x > bounds.right ||
    y < bounds.top ||
    y > bounds.bottom
  )
    return null;

  const controls = Array.from(
    row.querySelectorAll<HTMLElement>("[data-tool-id]"),
  ).filter((node) => node !== source && node.offsetWidth);

  const hit = controls.find((node) => {
    const rect = node.getBoundingClientRect();

    return (
      x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom
    );
  });

  const right = row
    .querySelector<HTMLElement>('[data-composer-side="right"]')
    ?.getBoundingClientRect();

  const wrapped = right && right.top > bounds.top + bounds.height / 3;

  const side: Side =
    hit?.dataset.side === "left" || hit?.dataset.side === "right"
      ? hit.dataset.side
      : (wrapped ? y < right.top : x < bounds.left + bounds.width / 2)
        ? "left"
        : "right";

  const lane = controls.filter((node) => node.dataset.side === side);

  const before = lane.find((node) => {
    if (node.dataset.toolId === "Add") return false;

    if (node.dataset.toolId === "Send") return true;
    const rect = node.getBoundingClientRect();

    return x < rect.left + rect.width / 2;
  });

  return {
    side,
    before: before?.dataset.toolId,
    marker: before ?? lane.at(-1) ?? row,
    edge: before || (!lane.length && side === "left") ? "left" : "right",
  };
}

function useReorder(id: string, enabled: boolean) {
  const toolbar = useComposerToolbar();
  const cleanup = useRef<(() => void) | null>(null);
  const held = useRef(false);
  useLayoutEffect(() => () => cleanup.current?.(), []);

  return {
    onPointerDownCapture(event: ReactPointerEvent<HTMLDivElement>) {
      cleanup.current?.();
      held.current = false;

      const {
        currentTarget: node,
        clientX,
        clientY,
        pointerId,
        pointerType,
      } = event;

      if (
        !toolbar ||
        event.button !== 0 ||
        !node.contains(event.target as Node) ||
        !isContainerContextMenuTarget(event.target)
      )
        return;
      const doc = node.ownerDocument;
      let marker: HTMLElement | undefined;
      const touch = pointerType === "touch";
      let dragging = false;

      const timer = touch
        ? setTimeout(() => {
            held.current = true;
            finish();
            node.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                button: 2,
                clientX,
                clientY,
              }),
            );
          }, 500)
        : undefined;

      function finish() {
        clearTimeout(timer);
        delete node.dataset.dragging;

        if (marker) delete marker.dataset.drop;
        doc.removeEventListener("pointermove", move, true);
        doc.removeEventListener("pointerup", up, true);
        doc.removeEventListener("pointercancel", finish, true);
        doc.removeEventListener("keydown", key, true);
        doc.defaultView?.removeEventListener("blur", finish);
        cleanup.current = null;
      }

      function key(e: KeyboardEvent) {
        if (e.key === "Escape") finish();
      }

      function move(e: PointerEvent) {
        if (
          e.pointerId !== pointerId ||
          (!dragging &&
            Math.hypot(e.clientX - clientX, e.clientY - clientY) < 6)
        )
          return;
        clearTimeout(timer);

        if (!enabled) return finish();

        if (!dragging) {
          dragging = true;
          held.current = true;
          node.setPointerCapture?.(pointerId);
          node.dataset.dragging = "";
        }

        e.preventDefault();

        if (marker) delete marker.dataset.drop;
        const drop = dropAt(node, e.clientX, e.clientY);
        marker = drop?.marker;

        if (drop) drop.marker.dataset.drop = drop.edge;
      }

      function up(e: PointerEvent) {
        if (e.pointerId !== pointerId) return;
        finish();

        if (!dragging) return;
        const drop = dropAt(node, e.clientX, e.clientY);

        if (drop) toolbar?.move(id, drop.side, drop.before);
      }

      cleanup.current = finish;
      doc.addEventListener("pointermove", move, true);
      doc.addEventListener("pointerup", up, true);
      doc.addEventListener("pointercancel", finish, true);
      doc.addEventListener("keydown", key, true);
      doc.defaultView?.addEventListener("blur", finish);
    },
    onKeyDownCapture(event: React.KeyboardEvent<HTMLDivElement>) {
      held.current = false;
      cleanup.current?.();

      if (
        !enabled ||
        !toolbar ||
        !event.altKey ||
        !event.shiftKey ||
        !event.currentTarget.contains(event.target as Node) ||
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      const side = toolbar.layout.left.includes(id) ? "left" : "right";

      const ids = toolbar.layout[side].filter((key) =>
        toolbar.tools.some(
          (tool) =>
            tool.id === key &&
            !(tool.fold && toolbar.narrow) &&
            !toolbar.overflowed.has(key),
        ),
      );

      const index = ids.indexOf(id);

      if (index < 0) return;

      if (event.key === "ArrowLeft" && index > 0)
        toolbar.move(id, side, ids[index - 1]);

      if (event.key === "ArrowRight" && index < ids.length - 1)
        toolbar.move(id, side, ids[index + 2]);
    },
    onContextMenuCapture(event: React.MouseEvent<HTMLDivElement>) {
      if (!event.currentTarget.contains(event.target as Node)) return;

      if (held.current && event.target !== event.currentTarget)
        event.preventDefault();
      cleanup.current?.();
    },
    onClickCapture(event: React.MouseEvent<HTMLDivElement>) {
      if (!held.current || !event.currentTarget.contains(event.target as Node))
        return;
      event.preventDefault();
      event.stopPropagation();
      held.current = false;
    },
  };
}

export function ComposerControl({
  name,
  id = name,
  children,
  fold = false,
  overflow = false,
  required = false,
  shrinkable = false,
}: {
  name: string;
  id?: string;
  children: ReactNode;
  fold?: boolean;
  overflow?: boolean;
  required?: boolean;
  shrinkable?: boolean;
}) {
  const toolbar = useComposerToolbar();
  const [slot, mount] = useState<HTMLDivElement | null>(null);
  const register = toolbar?.register;
  const present = children != null && children !== false;
  useLayoutEffect(() => {
    if (register && present)
      return register({ id, name, fold, overflow, required, mount });
  }, [register, id, name, fold, overflow, required, present]);
  const side = toolbar?.layout.left.includes(id) ? "left" : "right";

  const inMenu =
    !required &&
    (toolbar?.layout.more.includes(id) ||
      (fold && toolbar?.narrow) ||
      Boolean(toolbar?.overflowed.has(id)));

  const gestures = useReorder(
    id,
    Boolean(toolbar?.arranged && !inMenu && !isFixedControl(id)),
  );

  if (!toolbar) return children;

  if (!present || (!required && toolbar.layout.hidden.includes(id)))
    return null;
  const target = inMenu ? toolbar.target : slot;

  if (!target && (inMenu || toolbar.arranged)) return null;

  const control = (
    <ContextMenu modal={false}>
      <ContextMenuTrigger
        asChild
        shouldOpen={(event) => isContainerContextMenuTarget(event.target)}
      >
        <div
          className={cn(
            "flex min-w-0 touch-none items-center empty:hidden has-[>[data-plugin-composer-action]>[data-omnyo-plugin-root]:empty]:hidden has-[>[data-plugin-composer-status]>[data-omnyo-plugin-root]:empty]:hidden has-[>[data-composer-machine]:empty]:hidden data-dragging:opacity-40 data-[drop=left]:shadow-[-2px_0_var(--ring)] data-[drop=right]:shadow-[2px_0_var(--ring)]",
            id === "Send" && "order-last",
            shrinkable
              ? "max-w-full shrink has-[>[data-model-favorites-bar]]:flex-1"
              : "shrink-0",
          )}
          data-composer-control={name}
          data-composer-shrinkable={shrinkable ? "" : undefined}
          data-tool-id={id}
          data-side={side}
          {...gestures}
        >
          {children}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent
        aria-label={`${name} controls`}
        size="compact"
        data-composer-control-menu=""
      >
        <ControlPreferences id={id} name={name} required={required} />
      </ContextMenuContent>
    </ContextMenu>
  );

  return target ? createPortal(control, target) : control;
}

export function ControlPreferences({
  name,
  id = name,
  required = false,
}: {
  name: string;
  id?: string;
  required?: boolean;
}) {
  const toolbar = useComposerToolbar();
  const [percent, setPercent] = useAtom(contextPercentageAtom);

  if (!toolbar) return null;
  const pinned = !toolbar.layout.more.includes(id);

  return (
    <>
      {toolbar.arranged && !isFixedControl(id) && (
        <>
          <ContextMenuItem onSelect={() => toolbar.move(id, "left")}>
            Move left
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => toolbar.move(id, "right")}>
            Move right
          </ContextMenuItem>
        </>
      )}
      {!required && !isFixedControl(id) && (
        <>
          <ContextMenuItem
            onSelect={() => toolbar.move(id, pinned ? "more" : defaultSide(id))}
          >
            <Icon name="Pin" className="size-4" />
            {pinned ? "Unpin" : "Pin"} {name}
            {pinned && (
              <span
                aria-hidden
                className="ml-auto text-xs text-muted-foreground"
              >
                To More
              </span>
            )}
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => toolbar.move(id, "hidden")}>
            Hide {name}
          </ContextMenuItem>
        </>
      )}
      {name === "Context" && (
        <ContextMenuItem onSelect={() => setPercent(!percent)}>
          {percent ? "Show ring" : "Show percentage"}
        </ContextMenuItem>
      )}
      <ContextMenuItem onSelect={() => toolbar.setPanel("customize")}>
        Customize toolbar…
      </ContextMenuItem>
    </>
  );
}

const labels = { left: "Left", right: "Right", more: "More", hidden: "Hidden" };

export function ToolbarPreferences() {
  const toolbar = useComposerToolbar();
  const [percent, setPercent] = useAtom(contextPercentageAtom);

  if (!toolbar) return null;
  const { tools, layout, move } = toolbar;

  const item =
    "flex w-full items-center gap-2 rounded-md p-2 text-left text-sm hover:bg-state-hover";

  if (toolbar.panel === "customize")
    return (
      <SidebarCustomizePanel
        title="Customize toolbar"
        variant="compact"
        onDone={() => toolbar.setMoreOpen(false)}
      >
        <p className="px-2 py-1 text-xs text-muted-foreground">
          Add and Send stay at the edges. Drag other icons to reorder, or focus
          one and press Alt + Shift + ← or →.
        </p>
        {placements.flatMap((dest) =>
          layout[dest].map((id) => {
            const tool = tools.find((tool) => tool.id === id);

            if (!tool || isFixedControl(id)) return null;

            return (
              <label
                key={id}
                className="flex min-h-8 items-center gap-2 rounded-md px-2 text-xs hover:bg-state-hover"
              >
                <span className="min-w-0 flex-1 truncate">{tool.name}</span>
                <select
                  aria-label={`Placement for ${tool.name}`}
                  className="rounded bg-background px-2 py-1 text-foreground"
                  value={dest}
                  onChange={(event) =>
                    move(id, event.target.value as Placement)
                  }
                >
                  {placements
                    .filter(
                      (key) =>
                        id !== "More" || key === "left" || key === "right",
                    )
                    .map((key) => (
                      <option key={key} value={key}>
                        {labels[key]}
                      </option>
                    ))}
                </select>
              </label>
            );
          }),
        )}
        <button type="button" className={item} onClick={toolbar.reset}>
          Reset toolbar
        </button>
      </SidebarCustomizePanel>
    );

  return (
    <div className="w-full border-t border-border pt-1">
      {layout.more.map((id) => {
        const tool = tools.find((tool) => tool.id === id);

        return tool && !tool.overflow ? (
          <button
            type="button"
            className={item}
            key={id}
            onClick={() => move(id, defaultSide(id))}
          >
            <Icon name="Pin" className="size-4" />
            Pin {tool.name}
          </button>
        ) : null;
      })}
      <button
        type="button"
        className={item}
        onClick={() => setPercent(!percent)}
      >
        {percent ? "Show context ring" : "Show context percentage"}
      </button>
      <button
        type="button"
        className={item}
        onClick={() => toolbar.setPanel("customize")}
      >
        Customize toolbar…
      </button>
    </div>
  );
}
