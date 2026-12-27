import { ipcRenderer } from "electron";
import {
  desktopPaletteTokens,
  omnyoDesktopToastOverlayStateSchema,
  omnyoDesktopWindowPaletteSchema,
  type OmnyoDesktopToastOverlayEvent,
  type OmnyoDesktopToastOverlayItem,
  type OmnyoDesktopToastOverlayTone,
} from "@omnyo/desktop-contract";
import { OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL } from "./desktop-update-ipc.js";
import {
  OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_EVENT_CHANNEL,
  OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_RENDER_CHANNEL,
} from "./toast-overlay-ipc.js";

const SVG_NS = "http://www.w3.org/2000/svg";

const SWIPE_HORIZONTAL_THRESHOLD_PX = 45;

const SWIPE_UP_THRESHOLD_PX = 35;

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  dx: number;
  dy: number;
  moved: boolean;
}

interface CardRecord {
  element: HTMLElement;
  signature: string;
  item: OmnyoDesktopToastOverlayItem;
}

function sendEvent(event: OmnyoDesktopToastOverlayEvent): void {
  ipcRenderer.send(OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_EVENT_CHANNEL, event);
}

function createSvgIcon(
  tone: OmnyoDesktopToastOverlayTone | "close",
): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", tone === "loading" ? "icon spin" : "icon");

  const add = (
    tag: "circle" | "path" | "line",
    attrs: Record<string, string>,
  ) => {
    const node = document.createElementNS(SVG_NS, tag);

    for (const [key, value] of Object.entries(attrs)) {
      node.setAttribute(key, value);
    }

    svg.appendChild(node);
  };

  switch (tone) {
    case "success":
      add("circle", { cx: "12", cy: "12", r: "9" });
      add("path", { d: "m8.5 12.5 2.5 2.5 4.5-5" });
      break;
    case "warning":
      add("path", { d: "M12 4 3.5 19h17Z" });
      add("line", { x1: "12", y1: "10", x2: "12", y2: "14" });
      add("circle", { cx: "12", cy: "16.5", r: "0.5", fill: "currentColor" });
      break;
    case "error":
      add("circle", { cx: "12", cy: "12", r: "9" });
      add("line", { x1: "12", y1: "8", x2: "12", y2: "12.5" });
      add("circle", { cx: "12", cy: "16", r: "0.5", fill: "currentColor" });
      break;
    case "loading":
      add("path", { d: "M21 12a9 9 0 1 1-6.219-8.56" });
      break;
    case "close":
      add("path", { d: "M6 6l12 12M18 6 6 18" });
      break;
    case "message":
    case "default":
      add("circle", { cx: "12", cy: "12", r: "9" });
      add("line", { x1: "12", y1: "11", x2: "12", y2: "16" });
      add("circle", { cx: "12", cy: "8", r: "0.5", fill: "currentColor" });
      break;
  }

  return svg;
}

function contentSignature(item: OmnyoDesktopToastOverlayItem): string {
  return JSON.stringify([
    item.variant,
    item.tone,
    item.title,
    item.description,
    item.actions,
    item.dismissible,
    item.hasCloseButton,
  ]);
}

function applyCardGeometry(
  element: HTMLElement,
  item: OmnyoDesktopToastOverlayItem,
): void {
  element.style.left = `${item.x}px`;
  element.style.top = `${item.y}px`;
  element.style.width = `${item.width}px`;
  element.style.minHeight = `${item.height}px`;
  element.style.opacity = String(item.opacity);
}

function createActionButton(
  key: string,
  action: OmnyoDesktopToastOverlayItem["actions"][number],
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "action-btn";
  button.dataset.toastAction = action.emphasis;
  button.dataset.actionIndex = String(action.index);
  button.textContent = action.label;
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    sendEvent({ type: "action", key, actionIndex: action.index });
  });

  return button;
}

function populateCard(
  element: HTMLElement,
  item: OmnyoDesktopToastOverlayItem,
): void {
  element.replaceChildren();
  element.dataset.toastKey = item.key;
  element.dataset.variant = item.variant;
  element.setAttribute("role", item.tone === "error" ? "alert" : "status");

  if (item.variant === "app") {
    const row = document.createElement("div");
    row.className = "app-row";

    const tile = document.createElement("div");
    tile.className = `tone-tile tone-${item.tone}`;
    tile.appendChild(createSvgIcon(item.tone));
    row.appendChild(tile);

    const body = document.createElement("div");
    body.className = "app-body";

    const text = document.createElement("div");
    text.className = "app-text";

    const title = document.createElement("div");
    title.className = "app-title";
    title.textContent = item.title;
    text.appendChild(title);

    if (item.description !== null && item.description.length > 0) {
      const description = document.createElement("div");
      description.className = "app-description";
      description.textContent = item.description;
      text.appendChild(description);
    }

    body.appendChild(text);

    if (item.actions.length > 0) {
      const actions = document.createElement("div");
      actions.className = "actions";

      if (item.actions.length > 1) {
        actions.dataset.wrap = "true";
      }

      for (const action of item.actions) {
        actions.appendChild(createActionButton(item.key, action));
      }

      body.appendChild(actions);
    }

    row.appendChild(body);

    if (item.hasCloseButton) {
      const closeButton = document.createElement("button");
      closeButton.type = "button";
      closeButton.className = "close-btn";
      closeButton.dataset.toastClose = "";
      closeButton.setAttribute("aria-label", "Dismiss notification");
      closeButton.appendChild(createSvgIcon("close"));
      closeButton.addEventListener("click", (event) => {
        event.stopPropagation();
        sendEvent({ type: "close", key: item.key });
      });
      row.appendChild(closeButton);
    }

    element.appendChild(row);

    return;
  }

  if (item.tone !== "default") {
    const iconWrap = document.createElement("div");
    iconWrap.className = `sonner-icon tone-${item.tone}`;
    iconWrap.appendChild(createSvgIcon(item.tone));
    element.appendChild(iconWrap);
  }

  const content = document.createElement("div");
  content.className = "sonner-content";

  const title = document.createElement("div");
  title.className = "sonner-title";
  title.textContent = item.title;
  content.appendChild(title);

  if (item.description !== null && item.description.length > 0) {
    const description = document.createElement("div");
    description.className = "sonner-description";
    description.textContent = item.description;
    content.appendChild(description);
  }

  element.appendChild(content);

  if (item.actions.length > 0) {
    const actions = document.createElement("div");
    actions.className = "sonner-actions";

    for (const action of item.actions) {
      actions.appendChild(createActionButton(item.key, action));
    }

    element.appendChild(actions);
  }

  if (item.hasCloseButton) {
    const closeButton = document.createElement("button");
    closeButton.type = "button";
    closeButton.className = "close-btn";
    closeButton.dataset.toastClose = "";
    closeButton.setAttribute("aria-label", "Dismiss notification");
    closeButton.appendChild(createSvgIcon("close"));
    closeButton.addEventListener("click", (event) => {
      event.stopPropagation();
      sendEvent({ type: "close", key: item.key });
    });
    element.appendChild(closeButton);
  }
}

function attachSwipeHandlers(record: CardRecord): void {
  const { element } = record;
  let drag: DragState | null = null;

  const reset = () => {
    drag = null;
    element.style.transform = "";
  };

  element.addEventListener("pointerdown", (event) => {
    if (!record.item.dismissible || event.button !== 0) return;

    if (event.target instanceof Element && event.target.closest("button")) {
      return;
    }

    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      dx: 0,
      dy: 0,
      moved: false,
    };
    element.setPointerCapture?.(event.pointerId);
  });

  element.addEventListener("pointermove", (event) => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    drag.dx = event.clientX - drag.startX;
    drag.dy = Math.min(0, event.clientY - drag.startY);

    if (Math.abs(drag.dx) > 4 || Math.abs(drag.dy) > 4) {
      drag.moved = true;
    }

    if (drag.moved) {
      element.style.transform = `translate3d(${drag.dx}px, ${drag.dy}px, 0)`;
    }
  });

  const finish = (event: PointerEvent, cancelled: boolean) => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    const { dx, dy } = drag;

    const shouldDismiss =
      !cancelled &&
      (Math.abs(dx) >= SWIPE_HORIZONTAL_THRESHOLD_PX ||
        dy <= -SWIPE_UP_THRESHOLD_PX);

    reset();

    if (shouldDismiss) {
      sendEvent({ type: "dismiss", key: record.item.key });
    }
  };

  element.addEventListener("pointerup", (event) => finish(event, false));
  element.addEventListener("pointercancel", (event) => finish(event, true));
  element.addEventListener("lostpointercapture", (event) =>
    finish(event, true),
  );
}

window.addEventListener("DOMContentLoaded", () => {
  const root = document.querySelector<HTMLElement>("#omnyo-toast-overlay-root");

  if (root === null) {
    return;
  }

  const cards = new Map<string, CardRecord>();
  let hovered = false;

  const setHovered = (next: boolean) => {
    if (hovered === next) return;
    hovered = next;
    sendEvent({ type: "hover", hovered: next });
  };

  document.documentElement.addEventListener("mouseenter", () =>
    setHovered(true),
  );
  document.documentElement.addEventListener("mouseleave", () =>
    setHovered(false),
  );

  ipcRenderer.on(
    OMNYO_DESKTOP_SET_WINDOW_PALETTE_CHANNEL,
    (_event, payload) => {
      const parsed = omnyoDesktopWindowPaletteSchema.safeParse(payload);

      if (!parsed.success) return;

      const style = document.documentElement.style;
      style.colorScheme = parsed.data.scheme;

      for (const token of desktopPaletteTokens) {
        style.setProperty(`--${token}`, parsed.data.colors[token]);
      }
    },
  );

  ipcRenderer.on(
    OMNYO_DESKTOP_TOAST_OVERLAY_VIEW_RENDER_CHANNEL,
    (_event, payload) => {
      const parsed = omnyoDesktopToastOverlayStateSchema.safeParse(payload);

      if (!parsed.success) return;

      const seen = new Set<string>();

      for (const item of parsed.data.items) {
        seen.add(item.key);
        const signature = contentSignature(item);
        let record = cards.get(item.key);

        if (record === undefined) {
          const element = document.createElement("article");
          element.className = "toast-card";
          record = { element, signature, item };
          populateCard(element, item);
          applyCardGeometry(element, item);
          attachSwipeHandlers(record);
          cards.set(item.key, record);
          root.appendChild(element);
        } else {
          record.item = item;

          if (record.signature !== signature) {
            record.signature = signature;
            populateCard(record.element, item);
          }

          applyCardGeometry(record.element, item);
        }
      }

      for (const [key, record] of cards) {
        if (!seen.has(key)) {
          record.element.remove();
          cards.delete(key);
        }
      }
    },
  );
});
