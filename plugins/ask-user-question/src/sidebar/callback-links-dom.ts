import {
  traceLinks,
  type LinkEdge,
  type LinkGraph,
  type LinkTrace,
  type LinkTraceNode,
} from "./callback-links";

export type LinkNodeInfo = {
  title: string;
  projectName: string | null;
};

export type LinkData = {
  graph: LinkGraph;
  info: ReadonlyMap<string, LinkNodeInfo>;
};

/**
 * `hover` follows the pointer over a linked row and adds the flow card;
 * `active` keeps the chain of the open chat on screen without a card.
 */
type LinkMode = "hover" | "active";

type Tone = "live" | "attention" | "blocked" | "muted";

type Placement = "visible" | "above" | "below" | "hidden";

type Edge = "above" | "below" | "hidden";

const STYLE_ID = "needs-you-callback-links";

const ROW = ".omnyo-sidebar-hover-actions-row";

const ANCHOR = "a[data-sidebar-thread-id]";

const SCROLL_ROOT = '[data-sidebar="content"]';

const SIDEBAR_PANEL = '[data-sidebar="panel"]';

const HIDDEN_SIDEBAR =
  '[inert], [hidden], [data-collapsible="offcanvas"], [data-omnyo-retention-hidden]';

const PLACEHOLDER = "[data-sidebar-windowed-nav]";

const STICKY =
  '[data-sidebar-sticky-tier="label"], [data-sidebar-sticky-tier="project"]';

const ATTR_RELATED = "data-needs-you-link-related";

const ATTR_FOCUS = "data-needs-you-link-focus";

const HOST_CLASS = "needs-you-links-host";

const SVG_NS = "http://www.w3.org/2000/svg";

const CARD_WIDTH = 272;

const BEAD_WIDTH = 3;

const BEAD_INSET_X = 1;

const BEAD_INSET_Y = 7;

const SPINE_X = BEAD_INSET_X + BEAD_WIDTH / 2;

const CHIP_HEIGHT = 22;

const CHIP_GAP = 6;

const PULSE_MS = 1800;

const ACTIVE_PULSES = 2;

const OBSERVER_INIT: MutationObserverInit = { childList: true, subtree: true };

const SOURCE_STATE: Record<
  LinkEdge["sourceState"],
  {
    label: string;
    tone: Tone;
  }
> = {
  working: { label: "Working", tone: "live" },
  waiting: { label: "Queued", tone: "live" },
  idle: { label: "No reply", tone: "blocked" },
  "needs-input": { label: "Needs you", tone: "attention" },
  error: { label: "Failed", tone: "blocked" },
  archived: { label: "Archived", tone: "blocked" },
  unavailable: { label: "Unavailable", tone: "muted" },
  unverified: { label: "Unverified", tone: "muted" },
};

const PLACE_LABEL: Record<Exclude<Placement, "visible">, string> = {
  above: "↑ Above",
  below: "↓ Below",
  hidden: "Not in this list",
};

const EDGE_GLYPH: Record<Edge, string> = {
  above: "↑",
  below: "↓",
  hidden: "↗",
};

const SCOPES =
  ".needs-you-links-layer, .needs-you-link-card, .needs-you-link-edges";

export const LINKS_CSS = `
${ROW} {
  transition: opacity var(--motion-duration-fast, 150ms) var(--motion-ease-standard, cubic-bezier(0.25, 0.1, 0.25, 1));
}
html[${ATTR_FOCUS}="hover"] ${ROW}:not(:has(${ANCHOR}[${ATTR_RELATED}])) {
  opacity: 0.55;
}

:is(${SCOPES}) [data-tone="live"] { --needs-you-tone: var(--timeline-accent); }
:is(${SCOPES}) [data-tone="attention"] { --needs-you-tone: var(--attention); }
:is(${SCOPES}) [data-tone="blocked"] { --needs-you-tone: var(--destructive-text); }
:is(${SCOPES}) [data-tone="muted"] { --needs-you-tone: var(--subtle-foreground); }

@keyframes needs-you-link-in { from { opacity: 0; } }
@keyframes needs-you-link-pulse {
  0% { stroke-dashoffset: 18; opacity: 0; }
  15%, 85% { opacity: 1; }
  100% { stroke-dashoffset: -100; opacity: 0; }
}

.needs-you-links-host {
  position: relative;
  z-index: 1;
  flex: none;
  height: 0;
  margin-top: 0;
  padding: 0;
  pointer-events: none;
}
.needs-you-links-layer {
  position: absolute;
  left: 0;
  top: 0;
  width: 1px;
  height: 1px;
  overflow: visible;
  pointer-events: none;
  animation: needs-you-link-in 140ms ease-out;
}
.needs-you-links-layer .nyl-spine {
  fill: none;
  stroke: var(--needs-you-tone);
  stroke-width: 1.5;
  stroke-linecap: round;
  stroke-linejoin: round;
  opacity: 0.7;
}
.needs-you-links-layer .nyl-spine.blocked { stroke-dasharray: 0.5 4; opacity: 1; }
.needs-you-links-layer .nyl-pulse {
  fill: none;
  stroke: var(--needs-you-tone);
  stroke-width: 2.5;
  stroke-linecap: round;
  stroke-dasharray: 18 100;
  stroke-dashoffset: 18;
  opacity: 0;
  animation: needs-you-link-pulse ${PULSE_MS}ms cubic-bezier(0.45, 0, 0.55, 1) infinite both;
}
.needs-you-links-layer .nyl-pulse.settle { animation-iteration-count: ${ACTIVE_PULSES}; }
.needs-you-links-layer .nyl-bead { fill: var(--needs-you-tone); }

.needs-you-link-edges {
  position: fixed;
  inset: 0;
  pointer-events: none;
  z-index: 41;
}
.needs-you-link-edges[data-sidebar-owned] { position: absolute; }
.needs-you-link-edge {
  position: absolute;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  box-sizing: border-box;
  height: ${CHIP_HEIGHT}px;
  margin: 0;
  padding: 0 8px 0 0;
  border: 1px solid var(--border-hairline);
  border-radius: 6px;
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: var(--shadow-sm);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  white-space: nowrap;
  animation: needs-you-link-in 140ms ease-out;
}
.needs-you-link-edge:hover {
  background: color-mix(in oklab, var(--needs-you-tone) 10%, var(--popover));
}
.needs-you-link-edge:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: 1px;
}
.needs-you-link-edge .nyl-glyph {
  flex: none;
  width: 13px;
  text-align: center;
  font-weight: 600;
  color: var(--needs-you-tone);
}
.needs-you-link-edge .nyl-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.needs-you-link-edge .nyl-more { flex: none; color: var(--muted-foreground); }

.needs-you-link-card {
  position: fixed;
  z-index: 41;
  width: ${CARD_WIDTH}px;
  box-sizing: border-box;
  pointer-events: none;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 12px;
  background: var(--popover);
  color: var(--popover-foreground);
  box-shadow: var(--shadow-md);
  font-size: 12px;
  line-height: 16px;
  animation: needs-you-link-in 140ms ease-out;
}
body:has([data-omnyo-portaled-overlay]:is([role="dialog"], [role="menu"], [role="listbox"]):not([data-state="closed"]):not([data-omnyo-retention-hidden])) .needs-you-link-card {
  visibility: hidden;
}
.needs-you-link-card .nyl-node {
  display: grid;
  grid-template-columns: 14px minmax(0, 1fr) auto;
  column-gap: 6px;
  align-items: start;
}
.needs-you-link-card .nyl-node + .nyl-node { margin-top: 6px; }
.needs-you-link-card .nyl-dot {
  justify-self: center;
  width: 8px;
  height: 8px;
  margin-top: 4px;
  box-sizing: border-box;
  border: 1.5px solid var(--needs-you-tone);
  border-radius: 999px;
  background: var(--popover);
}
.needs-you-link-card .nyl-node.owes .nyl-dot { background: var(--needs-you-tone); }
.needs-you-link-card .nyl-node.subject .nyl-dot {
  box-shadow: 0 0 0 3px color-mix(in oklab, var(--needs-you-tone) 24%, transparent);
}
.needs-you-link-card .nyl-title {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.needs-you-link-card .nyl-node.subject .nyl-title { font-weight: 600; }
.needs-you-link-card .nyl-pill {
  padding: 0 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  color: var(--needs-you-tone);
  background: color-mix(in oklab, var(--needs-you-tone) 14%, transparent);
}
.needs-you-link-card .nyl-pill[data-tone="muted"] { color: var(--muted-foreground); }
.needs-you-link-card .nyl-note,
.needs-you-link-card .nyl-where {
  grid-column: 2 / 4;
  font-size: 11.5px;
  line-height: 15px;
}
.needs-you-link-card .nyl-note {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  color: var(--muted-foreground);
}
.needs-you-link-card .nyl-where { color: var(--subtle-foreground); }
.needs-you-link-card .nyl-flow {
  display: grid;
  grid-template-columns: 14px 1fr;
  column-gap: 6px;
  align-items: center;
  margin: 2px 0;
  font-size: 11px;
  color: var(--subtle-foreground);
}
.needs-you-link-card .nyl-arrow {
  position: relative;
  justify-self: center;
  width: 14px;
  height: 20px;
}
.needs-you-link-card .nyl-arrow::before {
  content: "";
  position: absolute;
  left: 6.25px;
  top: 1px;
  bottom: 3px;
  border-left: 1.5px solid var(--needs-you-tone);
  opacity: 0.7;
}
.needs-you-link-card .nyl-flow.blocked .nyl-arrow::before { border-left-style: dotted; opacity: 1; }
.needs-you-link-card .nyl-arrow::after {
  content: "";
  position: absolute;
  left: 4.25px;
  bottom: 3px;
  width: 4px;
  height: 4px;
  border-right: 1.5px solid var(--needs-you-tone);
  border-bottom: 1.5px solid var(--needs-you-tone);
  transform: rotate(45deg);
}

@media (prefers-reduced-motion: reduce) {
  ${ROW} { transition: none; }
  .needs-you-links-layer,
  .needs-you-link-card,
  .needs-you-link-edge { animation: none; }
  .needs-you-links-layer .nyl-pulse { display: none; }
}
`;

type Viewport = {
  root: Element;
  left: number;
  right: number;
  top: number;
  bottom: number;
};

type NodePoint = {
  placement: Placement;
  /** Spine x and row centre; the spine x falls back to the list's own gutter. */
  x: number;
  y: number;
  /** The rendered row's box, when there is one. */
  row: DOMRect | null;
};

type SpineSpec = {
  d: string;
  tone: Tone;
  blocked: boolean;
};

type BeadSpec = {
  id: string;
  tone: Tone;
  x: number;
  y: number;
  height: number;
};

type RootIndex = {
  rows: Map<string, Element>;
  placeholders: Map<string, Element>;
};

let warned = false;

function warn(cause: unknown): void {
  if (warned) return;
  warned = true;
  console.warn("[needs-you] callback links stopped after an error:", cause);
}

function svg<K extends keyof SVGElementTagNameMap>(
  name: K,
  attributes: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, name);

  for (const [key, value] of Object.entries(attributes))
    element.setAttribute(key, String(value));

  return element;
}

function html(
  tag: keyof HTMLElementTagNameMap,
  className: string,
  text?: string,
): HTMLElement {
  const element = document.createElement(tag);
  element.className = className;

  if (text !== undefined) element.textContent = text;

  return element;
}

function setAttribute(
  element: Element,
  name: string,
  value: string | null,
): void {
  if (value === null) {
    if (element.hasAttribute(name)) element.removeAttribute(name);

    return;
  }

  if (element.getAttribute(name) !== value) element.setAttribute(name, value);
}

function idOf(anchor: Element): string | null {
  return anchor.getAttribute("data-sidebar-thread-id");
}

function rowOf(anchor: Element): Element {
  return anchor.closest(ROW) ?? anchor;
}

function toneOf(state: LinkEdge["sourceState"]): Tone {
  return SOURCE_STATE[state].tone;
}

/** An orthogonal polyline with softened corners. */
export function roundedPath(
  input: ReadonlyArray<readonly [number, number]>,
  radius: number,
): string {
  const points = input.filter(
    (point, index) =>
      index === 0 ||
      point[0] !== input[index - 1]?.[0] ||
      point[1] !== input[index - 1]?.[1],
  );

  const first = points[0];
  const last = points.at(-1);

  if (first === undefined || last === undefined || points.length < 2) return "";
  let path = `M ${first[0]} ${first[1]}`;

  for (let index = 1; index < points.length - 1; index += 1) {
    const [px, py] = points[index - 1] ?? first;
    const [x, y] = points[index] ?? first;
    const [nx, ny] = points[index + 1] ?? last;
    const before = Math.hypot(x - px, y - py);
    const after = Math.hypot(nx - x, ny - y);
    const r = Math.min(radius, before / 2, after / 2);

    if (r <= 0) {
      path += ` L ${x} ${y}`;
      continue;
    }

    path += ` L ${x - ((x - px) / before) * r} ${y - ((y - py) / before) * r}`;
    path += ` Q ${x} ${y} ${x + ((nx - x) / after) * r} ${y + ((ny - y) / after) * r}`;
  }

  return `${path} L ${last[0]} ${last[1]}`;
}

/** The decorator's own connector redraws must not wake it again. */
function isOwnMutation(record: MutationRecord): boolean {
  if (
    record.target instanceof Element &&
    record.target.closest(`.${HOST_CLASS}`) !== null
  )
    return true;
  const nodes = [...record.addedNodes, ...record.removedNodes];

  return (
    nodes.length > 0 &&
    nodes.every(
      (node) => node instanceof Element && node.classList.contains(HOST_CLASS),
    )
  );
}

export class CallbackLinksDecorator {
  private data: LinkData | null = null;
  private activeId: string | null = null;
  private openThread: ((threadId: string) => void) | null = null;
  private roots: Element[] = [];
  private rowObserver: MutationObserver | null = null;
  private shellObserver: MutationObserver | null = null;
  private resizeObserver: ResizeObserver | null = null;
  /**
   * The connector lives inside the scrolled list, so it moves with the rows
   * on the compositor instead of being redrawn a frame after each scroll.
   */
  private host: HTMLDivElement | null = null;
  private layer: SVGSVGElement | null = null;
  private drawn: string | null = null;
  private card: HTMLDivElement | null = null;
  private edges: HTMLDivElement | null = null;
  private readonly chips = new Map<Edge, HTMLButtonElement>();
  private pulse: {
    key: string;
    start: number;
  } | null = null;
  private frame = 0;
  private pointer: {
    x: number;
    y: number;
  } | null = null;
  private stopped = false;
  private failed = false;
  private readonly onLayout = () => this.schedule();
  private readonly onSidebarTransition = (event: Event) => {
    const target = event.target;

    if (
      target instanceof Element &&
      this.roots.some((root) => target.contains(root))
    ) {
      this.schedule();
    }
  };
  private readonly onPointerBoundary = (event: PointerEvent) => {
    const target =
      event.type === "pointerout" ? event.relatedTarget : event.target;

    if (
      event.pointerType === "touch" ||
      !(target instanceof Element) ||
      target.closest(SCROLL_ROOT) === null
    ) {
      this.onPointerExit();

      return;
    }

    this.pointer = { x: event.clientX, y: event.clientY };
    this.schedule();
  };
  private readonly onPointerMove = (event: PointerEvent) => {
    if (this.pointer !== null && event.pointerType !== "touch") {
      this.pointer.x = event.clientX;
      this.pointer.y = event.clientY;
    }
  };
  private readonly onPointerExit = () => {
    if (this.pointer === null) return;
    this.pointer = null;
    this.schedule();
  };
  private readonly onChipClick = (event: MouseEvent) => {
    const id =
      event.currentTarget instanceof HTMLElement
        ? event.currentTarget.dataset.threadId
        : undefined;

    if (id !== undefined && id !== "") this.openThread?.(id);
  };
  start(): void {
    try {
      this.injectStyle();
      this.rowObserver = new MutationObserver((records) => {
        if (records.some((record) => !isOwnMutation(record))) this.schedule();
      });
      this.shellObserver = new MutationObserver((records) => {
        if (
          this.roots.length > 0 &&
          this.roots.every((root) => root.isConnected) &&
          !records.some(
            (record) =>
              record.type === "attributes" &&
              this.roots.some((root) => record.target.contains(root)),
          )
        )
          return;
        this.schedule();
      });
      this.shellObserver.observe(document.body, {
        ...OBSERVER_INIT,
        attributes: true,
        attributeFilter: [
          "inert",
          "hidden",
          "data-collapsible",
          "data-omnyo-retention-hidden",
        ],
      });
      this.resizeObserver = new ResizeObserver(() => this.schedule());
      document.addEventListener("pointerover", this.onPointerBoundary, true);
      document.addEventListener("pointerout", this.onPointerBoundary, true);
      document.addEventListener("pointermove", this.onPointerMove, true);
      window.addEventListener("blur", this.onPointerExit);
      window.addEventListener("resize", this.onLayout);
      window.visualViewport?.addEventListener("resize", this.onLayout);
      window.visualViewport?.addEventListener("scroll", this.onLayout);
      document.addEventListener(
        "transitionend",
        this.onSidebarTransition,
        true,
      );
      this.schedule();
    } catch (cause) {
      this.fail(cause);
    }
  }
  setData(data: LinkData | null): void {
    this.data = data;
    this.schedule();
  }
  /** The chat the window shows; its chain stays visible without hovering. */
  setActiveThread(threadId: string | null): void {
    if (this.activeId === threadId) return;
    this.activeId = threadId;
    this.schedule();
  }
  setOpenThread(open: ((threadId: string) => void) | null): void {
    this.openThread = open;
  }
  stop(): void {
    this.stopped = true;

    try {
      this.teardown();
    } catch (cause) {
      warn(cause);
    }
  }
  private teardown(): void {
    if (this.frame !== 0) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.rowObserver?.disconnect();
    this.shellObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.rowObserver = null;
    this.shellObserver = null;
    this.resizeObserver = null;

    for (const root of this.roots)
      root.removeEventListener("scroll", this.onLayout);
    this.roots = [];
    document.removeEventListener("pointerover", this.onPointerBoundary, true);
    document.removeEventListener("pointerout", this.onPointerBoundary, true);
    document.removeEventListener("pointermove", this.onPointerMove, true);
    window.removeEventListener("blur", this.onPointerExit);
    window.removeEventListener("resize", this.onLayout);
    window.visualViewport?.removeEventListener("resize", this.onLayout);
    window.visualViewport?.removeEventListener("scroll", this.onLayout);
    document.removeEventListener(
      "transitionend",
      this.onSidebarTransition,
      true,
    );
    this.hide();
    document.getElementById(STYLE_ID)?.remove();
  }
  private fail(cause: unknown): void {
    this.failed = true;
    warn(cause);

    try {
      this.teardown();
    } catch {}
  }
  private schedule(): void {
    if (this.stopped || this.failed || this.frame !== 0) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;

      if (this.stopped || this.failed) return;

      try {
        this.sync();
      } catch (cause) {
        this.fail(cause);
      }
    });
  }
  private injectStyle(): void {
    if (document.getElementById(STYLE_ID) !== null) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = LINKS_CSS;
    document.head.appendChild(style);
  }
  private reobserve(): void {
    const roots = Array.from(document.querySelectorAll(SCROLL_ROOT));

    if (
      roots.length === this.roots.length &&
      roots.every((root, i) => root === this.roots[i])
    )
      return;

    for (const root of this.roots)
      root.removeEventListener("scroll", this.onLayout);
    this.rowObserver?.disconnect();
    this.resizeObserver?.disconnect();
    this.roots = roots;

    for (const root of roots) {
      this.rowObserver?.observe(root, OBSERVER_INIT);
      this.resizeObserver?.observe(root);
      root.addEventListener("scroll", this.onLayout, { passive: true });
    }
  }
  private hide(): void {
    if (document.documentElement.hasAttribute(ATTR_FOCUS)) {
      for (const anchor of document.querySelectorAll(`[${ATTR_RELATED}]`))
        anchor.removeAttribute(ATTR_RELATED);
      document.documentElement.removeAttribute(ATTR_FOCUS);
    }

    this.host?.remove();
    this.host = null;
    this.layer = null;
    this.drawn = null;
    this.hideCard();
    this.hideEdges();
    this.pulse = null;
  }
  private hideCard(): void {
    this.card?.remove();
    this.card = null;
  }
  private hideEdges(): void {
    this.edges?.remove();
    this.edges = null;
    this.chips.clear();
  }
  private hovered(graph: LinkGraph): {
    id: string;
    anchor: Element;
    root: Element;
  } | null {
    if (this.pointer === null) return null;

    const anchor = document
      .elementFromPoint(this.pointer.x, this.pointer.y)
      ?.closest(ROW)
      ?.querySelector(ANCHOR);

    const root = anchor?.closest(SCROLL_ROOT);
    const id = anchor ? idOf(anchor) : null;

    if (!anchor || !root || id === null || !graph.linked.has(id)) return null;

    return { id, anchor, root };
  }
  private sync(): void {
    this.reobserve();
    const { data } = this;

    if (data === null || data.graph.linked.size === 0) {
      this.hide();

      return;
    }

    const hovered = this.hovered(data.graph);

    const subject =
      hovered?.id ??
      (this.activeId !== null && data.graph.linked.has(this.activeId)
        ? this.activeId
        : null);

    const trace = subject === null ? null : traceLinks(data.graph, subject);

    if (subject === null || trace === null) {
      this.hide();

      return;
    }

    const mode: LinkMode = hovered === null ? "active" : "hover";
    const focus = this.focus(trace, hovered?.root ?? null);

    if (focus === null) {
      this.hide();

      return;
    }

    this.paintMarks(trace, mode);
    const points = this.locate(trace, focus.view, focus.index);
    const spineX = this.spineX(points, focus.view);

    if (mode === "active")
      this.showEdges(data, trace, subject, focus.view, points, spineX);
    else this.hideEdges();

    this.draw(trace, subject, mode, focus.view.root, points, spineX);

    if (hovered === null) this.hideCard();
    else
      this.showCard(
        data,
        trace,
        subject,
        rowOf(hovered.anchor),
        focus.view,
        points,
      );
  }
  private paintMarks(trace: LinkTrace, mode: LinkMode): void {
    for (const root of this.roots) {
      for (const anchor of root.querySelectorAll(ANCHOR)) {
        const id = idOf(anchor);
        const related = id === null ? undefined : trace.nodes.get(id);
        setAttribute(anchor, ATTR_RELATED, related?.relation ?? null);
      }
    }

    setAttribute(document.documentElement, ATTR_FOCUS, mode);
  }
  private index(root: Element): RootIndex {
    const rows = new Map<string, Element>();
    const placeholders = new Map<string, Element>();

    for (const anchor of root.querySelectorAll(ANCHOR)) {
      const id = idOf(anchor);

      if (id !== null && !rows.has(id)) rows.set(id, rowOf(anchor));
    }

    for (const placeholder of root.querySelectorAll(PLACEHOLDER)) {
      for (const pair of (
        placeholder.getAttribute("data-sidebar-windowed-nav") ?? ""
      ).split(/\s+/u)) {
        const id = pair.split(":")[0];

        if (id !== undefined && id !== "" && !placeholders.has(id))
          placeholders.set(id, placeholder);
      }
    }

    return { rows, placeholders };
  }
  /** The list that shows the chain: the hovered one, else the first holding a member. */
  private focus(
    trace: LinkTrace,
    hoveredRoot: Element | null,
  ): {
    view: Viewport;
    index: RootIndex;
  } | null {
    const roots = hoveredRoot === null ? this.roots : [hoveredRoot];

    for (const root of roots) {
      if (root.closest(HIDDEN_SIDEBAR)) continue;
      const index = this.index(root);

      if (
        hoveredRoot === null &&
        ![...trace.nodes.keys()].some(
          (id) => index.rows.has(id) || index.placeholders.has(id),
        )
      )
        continue;
      const view = this.viewport(root);

      if (view.bottom > view.top && view.right > view.left)
        return { view, index };
    }

    return null;
  }
  private viewport(root: Element): Viewport {
    const bounds = root.getBoundingClientRect();
    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportLeft = viewport?.offsetLeft ?? 0;
    let top = Math.max(viewportTop, bounds.top + root.clientTop);

    const bottom = Math.min(
      viewportTop + (viewport?.height ?? window.innerHeight),
      bounds.top + root.clientTop + root.clientHeight,
    );

    for (const header of Array.from(root.querySelectorAll(STICKY))) {
      const rect = header.getBoundingClientRect();

      if (rect.height === 0 || getComputedStyle(header).position !== "sticky")
        continue;

      if (rect.top <= top + 1 && rect.bottom > top)
        top = Math.max(top, rect.bottom);
    }

    return {
      root,
      left: Math.max(viewportLeft, bounds.left),
      right: Math.min(
        viewportLeft + (viewport?.width ?? window.innerWidth),
        bounds.right,
      ),
      top,
      bottom,
    };
  }
  private locate(
    trace: LinkTrace,
    view: Viewport,
    index: RootIndex,
  ): Map<string, NodePoint> {
    const points = new Map<string, NodePoint>();

    const place = (top: number, bottom: number): Placement =>
      bottom <= view.top ? "above" : top >= view.bottom ? "below" : "visible";

    for (const id of trace.nodes.keys()) {
      const row = index.rows.get(id)?.getBoundingClientRect();

      if (row !== undefined && row.height > 0) {
        const y = row.top + row.height / 2;
        points.set(id, {
          placement: place(y, y),
          x: row.left + SPINE_X,
          y,
          row,
        });
        continue;
      }

      const placeholder = index.placeholders.get(id)?.getBoundingClientRect();

      if (placeholder !== undefined) {
        points.set(id, {
          placement: place(placeholder.top, placeholder.bottom),
          x: Number.NaN,
          y: placeholder.top + placeholder.height / 2,
          row: null,
        });
        continue;
      }

      points.set(id, {
        placement: "hidden",
        x: Number.NaN,
        y: Number.NaN,
        row: null,
      });
    }

    return points;
  }
  /** Rows share one spine on their leading edge; nested rows step in to it. */
  private spineX(points: Map<string, NodePoint>, view: Viewport): number {
    let x = Number.POSITIVE_INFINITY;

    for (const point of points.values())
      if (point.row !== null) x = Math.min(x, point.x);

    if (Number.isFinite(x)) return x;
    const first = view.root.querySelector(ANCHOR);

    return first === null
      ? view.left + 6 + SPINE_X
      : rowOf(first).getBoundingClientRect().left + SPINE_X;
  }
  private ensureLayer(root: Element): {
    host: HTMLDivElement;
    layer: SVGSVGElement;
  } {
    let { host, layer } = this;

    if (host === null || layer === null || host.parentElement !== root) {
      host?.remove();
      host = document.createElement("div");
      host.className = HOST_CLASS;
      host.setAttribute("aria-hidden", "true");
      layer = svg("svg", { class: "needs-you-links-layer" });
      host.appendChild(layer);
      root.insertBefore(host, root.firstChild);
      this.host = host;
      this.layer = layer;
      this.drawn = null;
    }

    const style = getComputedStyle(root);

    const gap = /flex|grid/u.test(style.display)
      ? Number.parseFloat(style.rowGap) || 0
      : 0;

    // INVARIANT: a flex or grid list adds its gap after the host; cancelling it keeps every row in place.
    const margin = gap === 0 ? "" : `${-gap}px`;

    if (host.style.marginBottom !== margin) host.style.marginBottom = margin;

    return { host, layer };
  }
  private draw(
    trace: LinkTrace,
    subject: string,
    mode: LinkMode,
    root: Element,
    points: Map<string, NodePoint>,
    spineX: number,
  ): void {
    const { host, layer } = this.ensureLayer(root);
    const origin = host.getBoundingClientRect();
    const x = (value: number) => Math.round((value - origin.left) * 2) / 2;
    const y = (value: number) => Math.round((value - origin.top) * 2) / 2;
    const rail = x(spineX);
    const spines: SpineSpec[] = [];
    const beads: BeadSpec[] = [];

    for (const edge of trace.edges) {
      const from = points.get(edge.source);
      const to = points.get(edge.consumer);

      if (from === undefined || to === undefined) continue;

      if (from.placement === "hidden" || to.placement === "hidden") continue;
      const y1 = y(from.y);
      const y2 = y(to.y);

      const d = roundedPath(
        [
          [Number.isNaN(from.x) ? rail : x(from.x), y1],
          [rail, y1],
          [rail, y2],
          [Number.isNaN(to.x) ? rail : x(to.x), y2],
        ],
        4,
      );

      if (d !== "")
        spines.push({
          d,
          tone: toneOf(edge.sourceState),
          blocked: edge.blocked,
        });
    }

    const owes = new Map<string, Tone>();

    for (const edge of trace.edges)
      owes.set(edge.source, toneOf(edge.sourceState));

    for (const [id, point] of points) {
      if (point.row === null) continue;
      const { row } = point;
      const inset = Math.min(BEAD_INSET_Y, Math.max(2, row.height / 2 - 4));
      beads.push({
        id,
        tone: owes.get(id) ?? "live",
        x: x(row.left + BEAD_INSET_X),
        y: y(row.top + inset),
        height: Math.max(4, Math.round(row.height - inset * 2)),
      });
    }

    const signature = JSON.stringify([mode, subject, spines, beads]);

    if (signature === this.drawn) return;
    this.drawn = signature;
    const now = performance.now();
    const key = `${mode}:${subject}`;

    if (this.pulse?.key !== key) this.pulse = { key, start: now };
    const delay = `animation-delay: ${-(now - this.pulse.start)}ms`;
    const spineGroup = svg("g", {});
    const pulseGroup = svg("g", {});
    const beadGroup = svg("g", {});

    for (const { d, tone, blocked } of spines) {
      spineGroup.appendChild(
        svg("path", {
          class: blocked ? "nyl-spine blocked" : "nyl-spine",
          "data-tone": tone,
          d,
        }),
      );

      if (!blocked)
        pulseGroup.appendChild(
          svg("path", {
            class: mode === "active" ? "nyl-pulse settle" : "nyl-pulse",
            "data-tone": tone,
            pathLength: 100,
            style: delay,
            d,
          }),
        );
    }

    for (const bead of beads)
      beadGroup.appendChild(
        svg("rect", {
          class: "nyl-bead",
          "data-tone": bead.tone,
          "data-thread-id": bead.id,
          x: bead.x,
          y: bead.y,
          width: BEAD_WIDTH,
          height: bead.height,
          rx: BEAD_WIDTH / 2,
        }),
      );

    layer.replaceChildren(spineGroup, pulseGroup, beadGroup);
  }
  /** Linked chats outside the visible list get one chip per edge of the list. */
  private showEdges(
    data: LinkData,
    trace: LinkTrace,
    subject: string,
    view: Viewport,
    points: Map<string, NodePoint>,
    spineX: number,
  ): void {
    const groups: Record<Edge, string[]> = { above: [], below: [], hidden: [] };

    for (const [id, point] of points) {
      if (id === subject || point.placement === "visible") continue;
      groups[point.placement].push(id);
    }

    const y = (id: string) => points.get(id)?.y ?? 0;
    groups.above.sort((a, b) => y(b) - y(a));
    groups.below.sort((a, b) => y(a) - y(b));

    const left = Math.max(view.left + 2, spineX - 7);
    const maxWidth = Math.max(0, view.right - left - 8);
    const panel = view.root.closest(SIDEBAR_PANEL);
    const panelBounds = panel?.getBoundingClientRect();
    const originLeft = (panelBounds?.left ?? 0) + (panel?.clientLeft ?? 0);
    const originTop = (panelBounds?.top ?? 0) + (panel?.clientTop ?? 0);
    let topOffset = CHIP_GAP;
    let bottomOffset = CHIP_GAP;
    const used = new Set<Edge>();

    for (const edge of ["above", "below", "hidden"] as const) {
      const ids = groups[edge];
      const first = ids[0];

      if (first === undefined) continue;

      if (
        maxWidth < 32 ||
        topOffset + bottomOffset + CHIP_HEIGHT > view.bottom - view.top
      )
        continue;
      const chip = this.ensureChip(edge, panel);
      used.add(edge);

      const top =
        edge === "above"
          ? view.top + topOffset
          : view.bottom - bottomOffset - CHIP_HEIGHT;

      if (edge === "above") topOffset += CHIP_HEIGHT + 4;
      else bottomOffset += CHIP_HEIGHT + 4;
      const info = data.info.get(first);
      const title = info?.title ?? first;
      const label = chip.querySelector(".nyl-label");
      const more = chip.querySelector(".nyl-more");
      const glyph = chip.querySelector(".nyl-glyph");

      if (label) label.textContent = title;

      if (more) more.textContent = ids.length > 1 ? `+${ids.length - 1}` : "";

      if (glyph) glyph.textContent = EDGE_GLYPH[edge];
      const via = trace.nodes.get(first)?.via;
      chip.dataset.threadId = first;
      chip.dataset.tone = via ? toneOf(via.sourceState) : "live";
      chip.setAttribute(
        "aria-label",
        `Open ${title}, linked by a callback${ids.length > 1 ? `, and ${ids.length - 1} more` : ""}`,
      );
      chip.title = info?.projectName ? `${title} · ${info.projectName}` : title;
      chip.style.left = `${left - originLeft}px`;
      chip.style.top = `${top - originTop}px`;
      chip.style.maxWidth = `${maxWidth}px`;
    }

    for (const [edge, chip] of this.chips) {
      if (used.has(edge)) continue;
      chip.remove();
      this.chips.delete(edge);
    }

    if (this.chips.size === 0) this.hideEdges();
  }
  private ensureChip(edge: Edge, panel: Element | null): HTMLButtonElement {
    const owner = panel ?? document.body;

    if (!this.edges?.isConnected) {
      this.edges = document.createElement("div");
      this.edges.className = "needs-you-link-edges";
    }

    if (this.edges.parentElement !== owner) owner.append(this.edges);
    this.edges.toggleAttribute("data-sidebar-owned", panel !== null);
    const existing = this.chips.get(edge);

    if (existing?.isConnected) return existing;

    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "needs-you-link-edge";
    chip.setAttribute("data-omnyo-portaled-overlay", "");
    chip.dataset.edge = edge;
    chip.append(
      html("span", "nyl-glyph"),
      html("span", "nyl-label"),
      html("span", "nyl-more"),
    );
    chip.querySelector(".nyl-glyph")?.setAttribute("aria-hidden", "true");
    chip.addEventListener("click", this.onChipClick);
    this.edges.appendChild(chip);
    this.chips.set(edge, chip);

    return chip;
  }
  private ensureCard(): HTMLDivElement {
    if (this.card?.isConnected) return this.card;
    const card = document.createElement("div");
    card.className = "needs-you-link-card";
    card.setAttribute("aria-hidden", "true");
    card.hidden = true;
    document.body.appendChild(card);
    this.card = card;

    return card;
  }
  /**
   * The chain as a top-to-bottom flow: what the hovered chat waits on, the
   * chat itself, then the chats it reports back to.
   */
  private showCard(
    data: LinkData,
    trace: LinkTrace,
    subject: string,
    row: Element,
    view: Viewport,
    points: Map<string, NodePoint>,
  ): void {
    const card = this.ensureCard();

    const viewport = window.visualViewport;
    const viewportTop = viewport?.offsetTop ?? 0;
    const viewportHeight = viewport?.height ?? window.innerHeight;

    const viewportRight =
      (viewport?.offsetLeft ?? 0) + (viewport?.width ?? window.innerWidth);

    if (view.right + 8 + CARD_WIDTH > viewportRight) {
      card.hidden = true;

      return;
    }

    const tiers = new Map<number, Array<[string, LinkTraceNode]>>();

    for (const entry of trace.nodes) {
      const [, node] = entry;
      const tier = node.relation === "upstream" ? -node.depth : node.depth;
      const list = tiers.get(tier) ?? [];
      list.push(entry);
      tiers.set(tier, list);
    }

    const owes = new Map<string, LinkEdge["sourceState"]>();

    for (const edge of trace.edges) owes.set(edge.source, edge.sourceState);
    const ownProject = data.info.get(subject)?.projectName ?? null;
    const children: HTMLElement[] = [];
    const order = [...tiers.keys()].sort((a, b) => a - b);

    for (const [position, tier] of order.entries()) {
      if (position > 0) {
        const farther = tier > 0 ? tier : (order[position - 1] ?? tier);

        const vias = (tiers.get(farther) ?? []).flatMap(([, node]) =>
          node.via === null ? [] : [node.via],
        );

        const blocked = vias.find((edge) => edge.blocked);
        const flow = html("div", blocked ? "nyl-flow blocked" : "nyl-flow");
        flow.dataset.tone = toneOf(
          (blocked ?? vias[0])?.sourceState ?? "working",
        );
        flow.append(
          html("span", "nyl-arrow"),
          html("span", "", "reports back to"),
        );
        children.push(flow);
      }

      for (const [id, node] of tiers.get(tier) ?? []) {
        const state = owes.get(id);
        const classes = ["nyl-node"];

        if (id === subject) classes.push("subject");

        if (state !== undefined) classes.push("owes");
        const item = html("div", classes.join(" "));
        item.dataset.tone = state === undefined ? "live" : toneOf(state);
        item.dataset.threadId = id;
        item.append(
          html("span", "nyl-dot"),
          html("span", "nyl-title", data.info.get(id)?.title ?? id),
        );

        if (state !== undefined) {
          const pill = html("span", "nyl-pill", SOURCE_STATE[state].label);
          pill.dataset.tone = toneOf(state);
          item.append(pill);
        } else item.append(html("span", ""));

        if (node.via !== null && node.via.reason !== "")
          item.append(html("span", "nyl-note", node.via.reason));
        const project = data.info.get(id)?.projectName ?? null;
        const placement = points.get(id)?.placement ?? "hidden";

        const where = [
          project !== null && project !== ownProject ? project : null,
          id !== subject && placement !== "visible"
            ? PLACE_LABEL[placement]
            : null,
        ].filter((part) => part !== null);

        if (where.length > 0)
          item.append(html("span", "nyl-where", where.join(" · ")));
        children.push(item);
      }
    }

    card.replaceChildren(...children);
    card.hidden = false;
    const rect = row.getBoundingClientRect();
    const height = card.offsetHeight;

    const top = Math.min(
      Math.max(viewportTop + 8, rect.top - 6),
      viewportTop + Math.max(8, viewportHeight - height - 8),
    );

    card.style.left = `${view.right + 8}px`;
    card.style.top = `${top}px`;
  }
}
