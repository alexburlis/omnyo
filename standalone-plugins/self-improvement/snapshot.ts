import { z } from "zod";
import type { DomTreeNode, SnapshotPayload } from "./contract";
import { visibleText, type Selection } from "./selection";

const MAX_ANCESTORS = 20;

const MAX_SIBLINGS = 24;

const MAX_SUBTREE_DEPTH = 4;

const MAX_SUBTREE_NODES = 60;

const MAX_REACT_FRAMES = 30;

const MAX_ATTR_VALUE_LENGTH = 300;

const MAX_CLASS_LENGTH = 400;

const MAX_INLINE_STYLE_LENGTH = 500;

const MAX_NODE_TEXT_LENGTH = 160;

const MAX_DIAGNOSTIC_ENTRIES = 20;

const MAX_SNAPSHOT_BYTES = 200_000;

const EDITABLE_SELECTOR = "input, textarea, select, [contenteditable]";

const PRIVATE_SELECTOR =
  'input, textarea, select, [contenteditable], [data-self-improvement], script, style, [hidden], [aria-hidden="true"]';

const COMPUTED_STYLE_PROPERTIES: readonly [key: string, cssProperty: string][] = [
  ["display", "display"],
  ["position", "position"],
  ["top", "top"],
  ["right", "right"],
  ["bottom", "bottom"],
  ["left", "left"],
  ["inset", "inset"],
  ["zIndex", "z-index"],
  ["boxSizing", "box-sizing"],
  ["width", "width"],
  ["height", "height"],
  ["minWidth", "min-width"],
  ["minHeight", "min-height"],
  ["maxWidth", "max-width"],
  ["maxHeight", "max-height"],
  ["margin", "margin"],
  ["padding", "padding"],
  ["flex", "flex"],
  ["flexDirection", "flex-direction"],
  ["flexWrap", "flex-wrap"],
  ["flexGrow", "flex-grow"],
  ["flexShrink", "flex-shrink"],
  ["flexBasis", "flex-basis"],
  ["alignItems", "align-items"],
  ["alignSelf", "align-self"],
  ["justifyContent", "justify-content"],
  ["gap", "gap"],
  ["gridTemplateColumns", "grid-template-columns"],
  ["gridTemplateRows", "grid-template-rows"],
  ["overflow", "overflow"],
  ["overflowX", "overflow-x"],
  ["overflowY", "overflow-y"],
  ["overscrollBehavior", "overscroll-behavior"],
  ["contain", "contain"],
  ["contentVisibility", "content-visibility"],
  ["opacity", "opacity"],
  ["visibility", "visibility"],
  ["pointerEvents", "pointer-events"],
  ["userSelect", "user-select"],
  ["cursor", "cursor"],
  ["transform", "transform"],
  ["filter", "filter"],
  ["backdropFilter", "backdrop-filter"],
  ["color", "color"],
  ["backgroundColor", "background-color"],
  ["border", "border"],
  ["borderRadius", "border-radius"],
  ["boxShadow", "box-shadow"],
  ["fontFamily", "font-family"],
  ["fontSize", "font-size"],
  ["fontWeight", "font-weight"],
  ["lineHeight", "line-height"],
  ["whiteSpace", "white-space"],
  ["textOverflow", "text-overflow"],
];

const ANCESTOR_LAYOUT_PROPERTIES: readonly [key: string, cssProperty: string][] = [
  ["display", "display"],
  ["position", "position"],
  ["flexDirection", "flex-direction"],
  ["flex", "flex"],
  ["minHeight", "min-height"],
  ["minWidth", "min-width"],
  ["maxHeight", "max-height"],
  ["overflow", "overflow"],
  ["overflowX", "overflow-x"],
  ["overflowY", "overflow-y"],
  ["visibility", "visibility"],
  ["opacity", "opacity"],
  ["pointerEvents", "pointer-events"],
  ["zIndex", "z-index"],
];

const performanceMemorySchema = z.object({
  usedJSHeapSize: z.number().optional(),
  totalJSHeapSize: z.number().optional(),
  jsHeapSizeLimit: z.number().optional(),
});

const fiberDebugSourceSchema = z.object({
  fileName: z.string().min(1),
  lineNumber: z.number().optional(),
  columnNumber: z.number().optional(),
});

type FiberDebugSource = z.infer<typeof fiberDebugSourceSchema>;

const namedReactTypeSchema = z.object({
  displayName: z.string().min(1).optional(),
  name: z.string().min(1).optional(),
});

const wrappedReactTypeSchema = z.object({
  displayName: z.string().min(1).optional(),
  render: namedReactTypeSchema.optional(),
  type: namedReactTypeSchema.optional(),
});

const reactFiberTypeSchema = z.union([
  z.custom<(...args: never[]) => void>((value) => value instanceof Function),
  wrappedReactTypeSchema,
]);

type ReactFiberType = z.infer<typeof reactFiberTypeSchema>;

const reactFiberNodeSchema = z.object({
  type: reactFiberTypeSchema.optional().catch(undefined),
  elementType: reactFiberTypeSchema.optional().catch(undefined),
  return: z.unknown().optional(),
  _debugSource: fiberDebugSourceSchema.optional().catch(undefined),
});

interface PerformanceWithMemory extends Performance {
  memory?: unknown;
}

export interface RuntimeDiagnosticsSnapshot {
  recentErrors: SnapshotPayload["diagnostics"]["recentErrors"];
  longTasks: SnapshotPayload["diagnostics"]["longTasks"];
}

export interface RuntimeDiagnosticsCollector {
  snapshot(): RuntimeDiagnosticsSnapshot;
  dispose(): void;
}

function truncateText(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function cleanText(value: string | null | undefined, max: number): string {
  return truncateText((value ?? "").replace(/\s+/g, " ").trim(), max);
}

function classNameOf(element: Element): string {
  return cleanText(element.getAttribute("class"), MAX_CLASS_LENGTH);
}

function elementRoleName(element: Element): string {
  return cleanText(element.getAttribute("role"), 64) || element.tagName.toLowerCase();
}

function isEditableElement(element: Element): boolean {
  return element.matches(EDITABLE_SELECTOR) || element.closest(EDITABLE_SELECTOR) !== null;
}

function isPluginMarkup(element: Element): boolean {
  return (
    element.hasAttribute("data-self-improvement") ||
    element.hasAttribute("data-self-improvement-dialog") ||
    element.closest("[data-self-improvement], [data-self-improvement-dialog]") !== null
  );
}

function safeAttributes(element: Element, mode: "all" | "diagnostic") {
  const editable = isEditableElement(element);
  const result: Record<string, string> = {};

  for (const name of element.getAttributeNames()) {
    if (name.startsWith("data-self-improvement")) continue;

    if (name === "class" || name === "style") continue;

    if (editable && (name === "value" || name === "placeholder" || name === "aria-label")) {
      continue;
    }

    if (
      mode === "diagnostic" &&
      !name.startsWith("data-") &&
      !name.startsWith("aria-") &&
      name !== "role" &&
      name !== "hidden" &&
      name !== "inert" &&
      name !== "disabled" &&
      name !== "type" &&
      name !== "href"
    ) {
      continue;
    }

    const raw = element.getAttribute(name) ?? "";
    result[name] = truncateText(raw, MAX_ATTR_VALUE_LENGTH);
  }

  return result;
}

function dataAttributesOnly(element: Element) {
  const result: Record<string, string> = {};

  for (const name of element.getAttributeNames()) {
    if (!name.startsWith("data-") || name.startsWith("data-self-improvement")) continue;
    result[name] = truncateText(element.getAttribute(name) ?? "", MAX_ATTR_VALUE_LENGTH);
  }

  return result;
}

function roundedRect(element: Element) {
  const rect = element.getBoundingClientRect();

  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    top: Math.round(rect.top),
    right: Math.round(rect.right),
    bottom: Math.round(rect.bottom),
    left: Math.round(rect.left),
  };
}

function scrollMetrics(element: Element): SnapshotPayload["ancestors"][number]["scroll"] {
  return {
    clientWidth: Math.round(element.clientWidth),
    clientHeight: Math.round(element.clientHeight),
    scrollWidth: Math.round(element.scrollWidth),
    scrollHeight: Math.round(element.scrollHeight),
    scrollTop: Math.round(element.scrollTop),
    scrollLeft: Math.round(element.scrollLeft),
  };
}

function readComputedStyleProperties(
  element: Element,
  properties: readonly [key: string, cssProperty: string][],
) {
  const win = element.ownerDocument.defaultView;
  const getStyle = win?.getComputedStyle ?? globalThis.getComputedStyle;

  if (!getStyle) return {};

  const style = getStyle(element);
  const output: Record<string, string> = {};

  for (const [key, cssProperty] of properties) {
    const value = style.getPropertyValue(cssProperty).trim();

    if (value !== "") {
      output[key] = truncateText(value, MAX_ATTR_VALUE_LENGTH);
    }
  }

  return output;
}

function captureBoxMetrics(element: Element): SnapshotPayload["element"]["box"] {
  const rect = roundedRect(element);
  const scroll = scrollMetrics(element);
  const HtmlElementCtor = element.ownerDocument.defaultView?.HTMLElement ?? globalThis.HTMLElement;
  const isHtmlElement = HtmlElementCtor !== undefined && element instanceof HtmlElementCtor;

  const style = readComputedStyleProperties(element, [
    ["overflowX", "overflow-x"],
    ["overflowY", "overflow-y"],
  ]);

  const overflowX = style.overflowX ?? "";
  const overflowY = style.overflowY ?? "";

  return {
    rect,
    ...scroll,
    offsetWidth: isHtmlElement ? Math.round(element.offsetWidth) : 0,
    offsetHeight: isHtmlElement ? Math.round(element.offsetHeight) : 0,
    isScrollableX:
      /(auto|scroll|overlay)/.test(overflowX) && scroll.scrollWidth > scroll.clientWidth + 1,
    isScrollableY:
      /(auto|scroll|overlay)/.test(overflowY) && scroll.scrollHeight > scroll.clientHeight + 1,
  };
}

function extractReactComponentName(typeValue: ReactFiberType | undefined): string | null {
  if (typeValue === undefined) return null;

  if (typeValue instanceof Function) {
    const parsedFn = namedReactTypeSchema.safeParse(typeValue);

    if (parsedFn.success && parsedFn.data.displayName) return parsedFn.data.displayName;

    return typeValue.name.length > 0 ? typeValue.name : null;
  }

  if (typeValue.displayName) return typeValue.displayName;

  if (typeValue.render?.displayName) return typeValue.render.displayName;

  if (typeValue.render?.name) return typeValue.render.name;

  if (typeValue.type?.displayName) return typeValue.type.displayName;

  if (typeValue.type?.name) return typeValue.type.name;

  return null;
}

function formatDebugSource(source: FiberDebugSource | undefined): string | undefined {
  if (source === undefined) return undefined;

  const line = source.lineNumber !== undefined ? `:${source.lineNumber}` : "";
  const col = source.columnNumber !== undefined ? `:${source.columnNumber}` : "";

  return truncateText(`${source.fileName}${line}${col}`, 200);
}

export function captureReactComponentStack(
  element: Element,
): SnapshotPayload["react"]["components"] {
  const fiberEntry = Object.entries(element).find(
    ([key]) => key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$"),
  );

  if (!fiberEntry) return [];

  const frames: SnapshotPayload["react"]["components"] = [];
  let cursor: unknown = fiberEntry[1];
  let visited = 0;

  while (
    cursor !== null &&
    cursor !== undefined &&
    visited < 200 &&
    frames.length < MAX_REACT_FRAMES
  ) {
    visited += 1;
    const parsedFiber = reactFiberNodeSchema.safeParse(cursor);

    if (!parsedFiber.success) break;

    const name = extractReactComponentName(parsedFiber.data.type ?? parsedFiber.data.elementType);

    if (name !== null) {
      const frame: SnapshotPayload["react"]["components"][number] = {
        name: truncateText(name, 120),
      };

      const source = formatDebugSource(parsedFiber.data._debugSource);

      if (source !== undefined) frame.source = source;
      frames.push(frame);
    }

    cursor = parsedFiber.data.return;
  }

  return frames;
}

function safeDirectText(element: Element): string {
  if (element.matches(PRIVATE_SELECTOR) || element.closest(PRIVATE_SELECTOR) !== null) return "";

  const parts: string[] = [];

  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === 3) {
      const text = child.textContent?.trim();

      if (text) parts.push(text);
    }
  }

  return cleanText(parts.join(" "), MAX_NODE_TEXT_LENGTH);
}

function captureSubtree(element: Element): SnapshotPayload["subtree"] {
  const siblings: SnapshotPayload["subtree"]["siblings"] = [];
  const parent = element.parentElement;

  if (parent) {
    let index = 0;

    for (const child of Array.from(parent.children)) {
      if (siblings.length >= MAX_SIBLINGS) break;

      if (isPluginMarkup(child)) continue;
      const rect = roundedRect(child);
      const style = readComputedStyleProperties(child, [["display", "display"]]);
      siblings.push({
        index,
        isSelected: child === element,
        tag: child.tagName.toLowerCase(),
        id: truncateText(child.id, 80),
        role: elementRoleName(child),
        attributes: safeAttributes(child, "diagnostic"),
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        display: style.display ?? "",
      });
      index += 1;
    }
  }

  let visited = 0;
  let truncated = false;

  function buildNode(node: Element, depth: number): DomTreeNode | null {
    if (isPluginMarkup(node)) return null;

    if (visited >= MAX_SUBTREE_NODES) {
      truncated = true;

      return null;
    }

    visited += 1;
    const rect = roundedRect(node);
    const elementChildren = Array.from(node.children).filter((child) => !isPluginMarkup(child));
    const children: DomTreeNode[] = [];
    let nodeTruncated = false;

    if (depth < MAX_SUBTREE_DEPTH) {
      for (const child of elementChildren) {
        const built = buildNode(child, depth + 1);

        if (built === null) {
          if (visited >= MAX_SUBTREE_NODES) {
            nodeTruncated = true;
            truncated = true;
            break;
          }

          continue;
        }

        children.push(built);
      }
    } else if (elementChildren.length > 0) {
      nodeTruncated = true;
      truncated = true;
    }

    const builtNode: DomTreeNode = {
      tag: node.tagName.toLowerCase(),
      id: truncateText(node.id, 80),
      className: classNameOf(node),
      role: elementRoleName(node),
      attributes: safeAttributes(node, "diagnostic"),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      scroll: scrollMetrics(node),
      text: safeDirectText(node),
      childCount: elementChildren.length,
      children,
    };

    if (nodeTruncated) builtNode.truncated = true;

    return builtNode;
  }

  const children: DomTreeNode[] = [];
  const directChildren = Array.from(element.children).filter((child) => !isPluginMarkup(child));

  for (const child of directChildren) {
    const built = buildNode(child, 1);

    if (built === null) {
      if (visited >= MAX_SUBTREE_NODES) {
        truncated = true;
        break;
      }

      continue;
    }

    children.push(built);
  }

  const totalDescendants = element.querySelectorAll("*").length;

  return {
    siblings,
    children,
    totalDescendants,
    truncated,
  };
}

function captureAncestorsAndScrollContainers(element: Element) {
  const ancestors: SnapshotPayload["ancestors"] = [];
  const scrollContainers: SnapshotPayload["diagnostics"]["scrollContainers"] = [];

  const inspectScrollContainer = (node: Element, depth: number, layout: Record<string, string>) => {
    const scroll = scrollMetrics(node);
    const overflow = layout.overflow ?? "";
    const overflowX = layout.overflowX ?? "";
    const overflowY = layout.overflowY ?? "";

    const hasOverflowRule = /(hidden|clip|scroll|auto|overlay)/.test(
      `${overflow} ${overflowX} ${overflowY}`,
    );

    const hasVerticalOverflow = scroll.scrollHeight > scroll.clientHeight + 1;
    const hasHorizontalOverflow = scroll.scrollWidth > scroll.clientWidth + 1;

    if (!hasOverflowRule && !hasVerticalOverflow && !hasHorizontalOverflow) return;

    const testId = node.getAttribute("data-testid");

    const isClippingWithoutScroll =
      /(hidden|clip)/.test(overflowY || overflow) && hasVerticalOverflow;

    const entry: SnapshotPayload["diagnostics"]["scrollContainers"][number] = {
      depth,
      tag: node.tagName.toLowerCase(),
      id: truncateText(node.id, 80),
      role: elementRoleName(node),
      display: layout.display ?? "",
      flexDirection: layout.flexDirection ?? "",
      overflow,
      overflowX,
      overflowY,
      clientHeight: scroll.clientHeight,
      scrollHeight: scroll.scrollHeight,
      scrollTop: scroll.scrollTop,
      clientWidth: scroll.clientWidth,
      scrollWidth: scroll.scrollWidth,
      isClippingWithoutScroll,
    };

    if (testId) entry.testId = truncateText(testId, 120);

    scrollContainers.push(entry);
  };

  inspectScrollContainer(
    element,
    0,
    readComputedStyleProperties(element, ANCESTOR_LAYOUT_PROPERTIES),
  );

  let current = element.parentElement;
  let depth = 1;

  while (current && depth <= MAX_ANCESTORS) {
    const rect = roundedRect(current);
    const scroll = scrollMetrics(current);
    const layout = readComputedStyleProperties(current, ANCESTOR_LAYOUT_PROPERTIES);

    ancestors.push({
      depth,
      tag: current.tagName.toLowerCase(),
      id: truncateText(current.id, 80),
      className: classNameOf(current),
      role: elementRoleName(current),
      attributes: safeAttributes(current, "diagnostic"),
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      scroll,
      layout,
    });

    inspectScrollContainer(current, depth, layout);

    if (current.tagName.toLowerCase() === "body") break;
    current = current.parentElement;
    depth += 1;
  }

  return { ancestors, scrollContainers };
}

function capturePerformanceMeta(doc: Document): SnapshotPayload["meta"]["performance"] {
  const perf: PerformanceWithMemory | undefined =
    doc.defaultView?.performance ?? globalThis.performance;

  const nowMs = perf ? Math.round(perf.now()) : 0;

  const parsedMemory = performanceMemorySchema.safeParse(perf?.memory);

  const metrics: SnapshotPayload["meta"]["performance"] = {
    nowMs,
    domNodeCount: doc.getElementsByTagName("*").length,
  };

  if (parsedMemory.success) {
    if (parsedMemory.data.usedJSHeapSize !== undefined) {
      metrics.jsHeapUsedBytes = parsedMemory.data.usedJSHeapSize;
    }

    if (parsedMemory.data.totalJSHeapSize !== undefined) {
      metrics.jsHeapTotalBytes = parsedMemory.data.totalJSHeapSize;
    }

    if (parsedMemory.data.jsHeapSizeLimit !== undefined) {
      metrics.jsHeapLimitBytes = parsedMemory.data.jsHeapSizeLimit;
    }
  }

  return metrics;
}

function enforceByteBudget(payload: SnapshotPayload): SnapshotPayload {
  const measure = (value: SnapshotPayload) =>
    new TextEncoder().encode(JSON.stringify(value)).length;

  if (measure(payload) <= MAX_SNAPSHOT_BYTES) return payload;

  let current: SnapshotPayload = {
    ...payload,
    truncated: true,
    subtree: {
      ...payload.subtree,
      children: [],
      truncated: true,
    },
  };

  if (measure(current) <= MAX_SNAPSHOT_BYTES) return current;

  current = {
    ...current,
    ancestors: current.ancestors.slice(0, 8),
    subtree: {
      ...current.subtree,
      siblings: current.subtree.siblings.slice(0, 8),
    },
  };

  if (measure(current) <= MAX_SNAPSHOT_BYTES) return current;

  // Attribute counts and URL lengths are unbounded, even on a single element.
  current = {
    ...current,
    ancestors: [],
    subtree: { ...current.subtree, siblings: [] },
    element: { ...current.element, attributes: {}, computedStyle: {} },
    meta: {
      ...current.meta,
      url: { ...current.meta.url, search: "", hash: "" },
      document: { ...current.meta.document, htmlDataAttributes: {} },
    },
  };

  if (measure(current) > MAX_SNAPSHOT_BYTES) {
    throw new Error("This selection is too large. Pick a smaller element.");
  }

  return current;
}

export function captureClickSnapshot(
  element: Element,
  selection: Selection,
  diagnostics?: RuntimeDiagnosticsSnapshot,
): SnapshotPayload {
  const now = new Date();
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  const loc = win?.location;
  const active = doc.activeElement;
  const { ancestors, scrollContainers } = captureAncestorsAndScrollContainers(element);
  const subtree = captureSubtree(element);
  const components = captureReactComponentStack(element);

  const payload: SnapshotPayload = {
    version: 1,
    capturedAt: now.toISOString(),
    capturedAtMs: now.getTime(),
    truncated: subtree.truncated,
    selection,
    meta: {
      url: {
        origin: loc?.origin ?? "",
        pathname: selection.pathname,
        search: loc?.search ?? "",
        hash: loc?.hash ?? "",
      },
      threadId: selection.threadId,
      viewport: {
        width: Math.round(win?.innerWidth ?? globalThis.innerWidth ?? 0),
        height: Math.round(win?.innerHeight ?? globalThis.innerHeight ?? 0),
        devicePixelRatio: Number((win?.devicePixelRatio ?? 1).toFixed(2)),
        scrollX: Math.round(win?.scrollX ?? 0),
        scrollY: Math.round(win?.scrollY ?? 0),
      },
      document: {
        title: cleanText(doc.title, 200),
        visibilityState: doc.visibilityState ?? "visible",
        htmlClasses: classNameOf(doc.documentElement),
        htmlDataAttributes: dataAttributesOnly(doc.documentElement),
        bodyClasses: doc.body ? classNameOf(doc.body) : "",
        activeElement:
          active && active !== doc.body && !isPluginMarkup(active)
            ? {
                tag: active.tagName.toLowerCase(),
                id: truncateText(active.id, 80),
                role: elementRoleName(active),
              }
            : null,
      },
      performance: capturePerformanceMeta(doc),
    },
    element: {
      tag: selection.tag,
      id: truncateText(element.id, 80),
      className: classNameOf(element),
      role: selection.role,
      accessibleName: selection.name,
      attributes: safeAttributes(element, "all"),
      inlineStyle: truncateText(element.getAttribute("style") ?? "", MAX_INLINE_STYLE_LENGTH),
      box: captureBoxMetrics(element),
      computedStyle: readComputedStyleProperties(element, COMPUTED_STYLE_PROPERTIES),
      text: visibleText(element),
    },
    ancestors,
    subtree,
    react: {
      components,
    },
    diagnostics: {
      scrollContainers,
      recentErrors: [...(diagnostics?.recentErrors ?? [])],
      longTasks: [...(diagnostics?.longTasks ?? [])],
    },
  };

  return enforceByteBudget(payload);
}

function pushRing<Item>(items: Item[], entry: Item, max: number): void {
  items.push(entry);

  if (items.length > max) items.splice(0, items.length - max);
}

export function createRuntimeDiagnosticsCollector(
  target: Window = window,
): RuntimeDiagnosticsCollector {
  const recentErrors: SnapshotPayload["diagnostics"]["recentErrors"] = [];
  const longTasks: SnapshotPayload["diagnostics"]["longTasks"] = [];
  const controller = new AbortController();

  const onError = (event: ErrorEvent) => {
    const location =
      event.filename && event.lineno
        ? `${event.filename}:${event.lineno}${event.colno ? `:${event.colno}` : ""}`
        : event.filename || undefined;

    const entry: SnapshotPayload["diagnostics"]["recentErrors"][number] = {
      kind: "error",
      message: cleanText(event.message || String(event.error ?? "Unknown error"), 300),
      at: new Date().toISOString(),
    };

    if (location !== undefined) entry.source = truncateText(location, 200);

    pushRing(recentErrors, entry, MAX_DIAGNOSTIC_ENTRIES);
  };

  const onUnhandledRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;

    const message =
      reason instanceof Error ? reason.message : String(reason ?? "Unhandled rejection");

    pushRing(
      recentErrors,
      {
        kind: "unhandledrejection",
        message: cleanText(message || "Unhandled rejection", 300),
        at: new Date().toISOString(),
      },
      MAX_DIAGNOSTIC_ENTRIES,
    );
  };

  target.addEventListener("error", onError, { signal: controller.signal });
  target.addEventListener("unhandledrejection", onUnhandledRejection, {
    signal: controller.signal,
  });

  let observer: PerformanceObserver | null = null;
  const ObserverCtor = globalThis.PerformanceObserver;

  if (
    ObserverCtor !== undefined &&
    Array.isArray(ObserverCtor.supportedEntryTypes) &&
    ObserverCtor.supportedEntryTypes.includes("longtask")
  ) {
    try {
      observer = new ObserverCtor((list) => {
        for (const entry of list.getEntries()) {
          pushRing(
            longTasks,
            {
              startTimeMs: Math.round(entry.startTime),
              durationMs: Math.round(entry.duration),
              name: truncateText(entry.name || "longtask", 80),
            },
            MAX_DIAGNOSTIC_ENTRIES,
          );
        }
      });
      observer.observe({ type: "longtask", buffered: true });
    } catch {
      observer?.disconnect();
      observer = null;
    }
  }

  return {
    snapshot(): RuntimeDiagnosticsSnapshot {
      return {
        recentErrors: [...recentErrors],
        longTasks: [...longTasks],
      };
    },
    dispose(): void {
      controller.abort();
      observer?.disconnect();
    },
  };
}
