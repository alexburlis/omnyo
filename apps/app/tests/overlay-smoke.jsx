import { createRoot } from "react-dom/client";
import { useRef, useState } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { ResponsiveDrawerShell } from "@omnyo/shared-ui/responsive-overlay";
import { BlockingOverlay } from "../src/components/layout/BlockingOverlay";
import { observeNativeViewOcclusion } from "../src/components/secondary-panel/useIsBrowserViewOccluded";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@omnyo/shared-ui/popover";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@omnyo/shared-ui/context-menu";
import { CompactSecondaryPanelShelf } from "../src/components/secondary-panel/CompactSecondaryPanelShelf";
import { CanvasFullScreen } from "../../../standalone-plugins/canvas/components/fullscreen";
import "../../../standalone-plugins/canvas/app.css";

import {
  assertReachable,
  escapeAndRestore,
  nextFrame,
  settle,
} from "./overlay-interactions.mjs";
import * as fixtures from "./overlay-fixtures.jsx";
import { shortcuts } from "./overlay-shortcuts.jsx";
import { imagePreview } from "./overlay-image-preview.jsx";
import { checkUnlock } from "./overlay-unlock.mjs";
import { panelResize } from "./panel-resize.jsx";
import {
  observeOverlay,
  overlayRegistry,
  requireSiteHits,
} from "./overlay-registry.mjs";

async function measureSurface(entry, placement) {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  let selected = null;

  const Fixture = fixtures[entry.id];

  try {
    root.render(
      <Fixture
        placement={placement}
        activate={(index) => {
          selected = index;
        }}
      />,
    );
    await settle();
    const opener = entry.trigger && node.querySelector(entry.trigger);

    if (entry.hover) {
      node.querySelector(entry.hover).dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
        }),
      );
    }

    if (entry.trigger) {
      assertReachable(opener);
      opener.focus();

      const press = new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      });

      if (opener.dispatchEvent(press)) opener.click();
    }

    const match = () => document.querySelector(entry.selector);

    for (let i = 0; i < 80 && !match(); i++) await nextFrame();
    await settle();
    const element = match();

    const surface = element?.closest(
      "[data-omnyo-portaled-overlay],dialog[open],[popover]:popover-open,[aria-modal=true]",
    );

    if (
      !surface ||
      (node.contains(surface) && !surface.matches(":modal,:popover-open")) ||
      !element.checkVisibility({
        visibilityProperty: true,
        opacityProperty: true,
      }) ||
      !surface.textContent.includes(entry.text) ||
      surface.closest("[inert],[hidden],[data-state=closed]")
    )
      throw new Error(
        "Missing visible overlay " + entry.id + " " + entry.selector,
      );

    if (placement && surface.dataset.side !== placement)
      throw new Error("Incorrect placement " + surface.dataset.side);
    const pane = node.querySelector("[data-thread-window]");

    if (pane) {
      const area = (
        pane.firstElementChild.matches("div") ? pane.firstElementChild : pane
      ).getBoundingClientRect();

      const rect = surface.getBoundingClientRect();

      if (
        rect.left < area.left - 1 ||
        rect.top < area.top - 1 ||
        rect.right > area.right + 1 ||
        rect.bottom > area.bottom + 1
      )
        throw new Error(
          entry.id + " escaped its pane " + JSON.stringify({ rect, area }),
        );
    }

    const results = window.inspectGeometry(document.body, null);
    const target = window.inspectGeometry(surface);

    if (
      target.issues.length ||
      !target.panels ||
      !target.texts ||
      target.actions < (entry.minActions ?? 0)
    )
      throw new Error(
        "Missing geometry on " + entry.id + " " + JSON.stringify(target),
      );

    const controls = Array.from(
      surface.querySelectorAll(
        'button:not(:disabled),[role="menuitem"]:not([aria-disabled="true"]),a[href]',
      ),
    );

    if (entry.activateLast || target.scrollable) {
      for (const button of controls) {
        button.scrollIntoView({ block: "nearest", behavior: "instant" });
        await nextFrame();

        if (!surface.isConnected || surface.dataset.state === "closed")
          throw new Error(entry.id + " dismissed while scrolling");
        assertReachable(button);
        const sample = window.inspectGeometry(surface);

        if (sample.issues.length)
          throw new Error(
            entry.id + " after scroll " + JSON.stringify(sample.issues),
          );
      }
    }

    if (entry.activateLast) {
      const last = controls.at(-1);

      if (entry.activateLast === "touch") {
        for (const type of ["pointerdown", "pointerup"])
          last.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerType: "touch" }),
          );
        await settle();

        if (surface.isConnected && surface.dataset.state !== "closed")
          throw new Error(entry.id + " did not dismiss");
      } else last.click();

      if (selected !== entry.minActions - 1)
        throw new Error(entry.id + " did not activate last command");
    }

    if (entry.focus && !document.activeElement?.matches(entry.focus))
      throw new Error("Lost focus " + entry.id);

    if (opener) await escapeAndRestore(element, opener);

    return [results];
  } finally {
    root.unmount();
    node.remove();
  }
}

async function runOverlay({ id, placement }) {
  const entry = overlayRegistry.find((item) => item.id === id);
  globalThis.__overlayHits = new Set();
  window.__overlayObserve = observeOverlay(entry, globalThis.__overlayHits);

  try {
    const samples =
      entry.kind === "surface"
        ? await measureSurface(entry, placement)
        : await fixtures[id]();

    requireSiteHits(entry, globalThis.__overlayHits);

    return samples;
  } finally {
    delete globalThis.__overlayHits;
    delete window.__overlayObserve;
  }
}

function TestPanel() {
  const [blocking, setBlocking] = useState(false);
  const [canvas, setCanvas] = useState(false);
  const [drawer, setDrawer] = useState(null);
  window.showDrawer = setDrawer;
  const [menu, setMenu] = useState(false);
  window.showTestMenu = setMenu;
  const [hint, setHint] = useState(false);
  const [shelf, setShelf] = useState(false);
  window.showShelf = setShelf;
  window.showHint = setHint;
  window.showBlocker = (open) => setBlocking(open);
  const opener = useRef(null);

  return (
    <>
      {shelf && (
        <CompactSecondaryPanelShelf
          open
          onClose={() => setShelf(false)}
          srLabel="Browser"
        >
          <div id="browser-slot" style={{ flex: 1 }} />
        </CompactSecondaryPanelShelf>
      )}
      {drawer !== null && (
        <ResponsiveDrawerShell
          open={drawer}
          onOpenChange={setDrawer}
          srLabel="Test"
        >
          <button
            id="drawer-close"
            type="button"
            onClick={() => setDrawer(false)}
          >
            Close drawer
          </button>
        </ResponsiveDrawerShell>
      )}
      {menu && (
        <ContextMenu nativeMenu={false}>
          <ContextMenuTrigger
            id="test-menu"
            style={{ position: "fixed", right: 12, top: 42 }}
          >
            Menu
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem
              id="test-item"
              onSelect={() => {
                window.menuActivated = true;
              }}
            >
              Test command
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )}
      {hint && (
        <TooltipProvider>
          <Tooltip open>
            <TooltipTrigger style={{ position: "fixed", right: 12, top: 36 }}>
              Details
            </TooltipTrigger>
            <TooltipContent side="bottom" align="end">
              Passive progress
            </TooltipContent>
          </Tooltip>
        </TooltipProvider>
      )}
      <BlockingOverlay open={blocking} data-test-blocker="" aria-label="Test">
        <button type="button">Close</button>
      </BlockingOverlay>
      <button
        id="open-canvas"
        style={{ position: "fixed", right: 12, top: 96 }}
        ref={opener}
        type="button"
        onClick={() => setCanvas(true)}
      >
        Open Canvas
      </button>
      {canvas && (
        <CanvasFullScreen
          opener={opener.current}
          onClose={() => setCanvas(false)}
        >
          <div style={{ overflow: "clip", height: 40, width: 110 }}>
            <Popover>
              <PopoverTrigger asChild>
                <button type="button" id="share-item">
                  Share item
                </button>
              </PopoverTrigger>
              <PopoverContent
                aria-label="Share item"
                mobileTitle="Share item"
                collisionPadding={8}
                className="w-80 max-h-(--radix-popover-content-available-height) max-w-(--radix-popover-content-available-width) overflow-auto"
              >
                <button type="button" id="share-target">
                  Add member
                </button>
              </PopoverContent>
            </Popover>
          </div>
        </CanvasFullScreen>
      )}
    </>
  );
}

export function start() {
  const container = document.body.appendChild(document.createElement("div"));
  const portal = document.body.appendChild(document.createElement("div"));
  const movable = portal.appendChild(document.createElement("div"));
  movable.setAttribute("data-omnyo-portaled-overlay", "");
  movable.setAttribute("role", "menu");
  movable.style.cssText =
    "position:fixed;left:8px;top:8px;width:120px;height:110px";
  window.positionOverlay = (where) => {
    movable.hidden = false;
    movable.style.left = where === "away" ? "8px" : "calc(100% - 130px)";
    movable.style.top = where === "browser" ? "140px" : "8px";
    movable.style.width = "120px";
    movable.style.height = "110px";

    if (where === "zoom-edge")
      Object.assign(movable.style, {
        left: "480px",
        top: "42px",
        width: "10px",
        height: "10px",
      });

    if (where === "passive") movable.dataset.omnyoNativeOcclusion = "passive";
    else if (where === "modal") {
      movable.style.left = "8px";
      movable.setAttribute("aria-modal", "true");
      movable.dataset.omnyoNativeOcclusion = "window";
    } else {
      movable.removeAttribute("aria-modal");
      delete movable.dataset.omnyoNativeOcclusion;
    }
  };

  let stop;
  window.observeBrowser = ({ x, y, width, height }, hostWidth) => {
    stop?.();
    stop = observeNativeViewOcclusion(
      () => {
        const scale = innerWidth / hostWidth;

        return new DOMRect(x * scale, y * scale, width * scale, height * scale);
      },
      (covered) =>
        window.omnyoDesktop.browser.setVisibleWithoutFocus({
          tabId: "test",
          visible: !covered,
        }),
    );
  };

  window.nativeFlows = { Shortcuts: shortcuts, ImagePreview: imagePreview };
  window.checkUnlock = checkUnlock;
  window.panelResize = panelResize;

  createRoot(container).render(<TestPanel />);
  window.prepareSurfaces = () => {
    stop?.();
    movable.remove();
  };

  window.runOverlay = runOverlay;
  window.observeShelf = async () => {
    await settle();
    const slot = document.querySelector("#browser-slot");

    if (
      !slot?.closest("[data-omnyo-portaled-overlay]") ||
      !slot.getBoundingClientRect().height
    )
      throw new Error("Missing browser owner surface");
    movable.hidden = true;
    stop();
    stop = observeNativeViewOcclusion(
      () => slot.getBoundingClientRect(),
      (covered) =>
        window.omnyoDesktop.browser.setVisibleWithoutFocus({
          tabId: "test",
          visible: !covered,
        }),
      slot,
    );
  };

  window.openTestMenu = async () => {
    // INVARIANT: Mount the memoized menu inside the active fixture's recording interval.
    window.showTestMenu(true);
    await settle();
    window.menuActivated = false;
    document.querySelector("#test-menu").dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
        clientX: innerWidth - 60,
        clientY: 52,
      }),
    );
  };

  window.selectTestItem = async () => {
    await settle();
    const item = document.querySelector("#test-item");
    assertReachable(item);
    const menu = item.closest("[data-omnyo-portaled-overlay]");

    if (getComputedStyle(menu).webkitAppRegion !== "no-drag")
      throw new Error("Menu did not opt out of window dragging");
    item.click();

    return window.menuActivated;
  };

  window.checkDefects = async () => {
    const offscreen = portal.appendChild(document.createElement("div"));
    offscreen.setAttribute("data-omnyo-portaled-overlay", "");
    offscreen.style.cssText =
      "position:fixed;left:-32px;top:10px;width:64px;height:20px";
    const broken = portal.appendChild(document.createElement("div"));
    broken.setAttribute("data-omnyo-portaled-overlay", "");
    broken.style.cssText =
      "position:fixed;left:25px;top:160px;width:100px;height:64px;overflow:clip;white-space:nowrap";
    broken.append("Deliberately clipped status text for regression");
    const action = broken.appendChild(document.createElement("button"));
    action.style.cssText = "display:block;width:60px;height:30px";
    action.textContent = "Save";
    const cover = portal.appendChild(document.createElement("div"));
    cover.style.cssText =
      "position:fixed;left:25px;top:160px;width:100px;height:64px;background:black";

    const negative = window
      .inspectGeometry(portal, null, { deliberate: true })
      .issues.map((issue) => issue.kind);

    const check = () => window.inspectGeometry(portal);
    portal.replaceChildren(broken);
    broken.style.cssText =
      "position:fixed;left:25px;top:50px;width:80px;height:24px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:16px/24px sans-serif";
    broken.textContent = "A long intentionally truncated action label";
    const intended = check();

    if (!intended.ellipses || intended.issues.length)
      throw new Error(
        "Intentional ellipsis rejected " + JSON.stringify(intended),
      );
    broken.style.height = "8px";

    if (
      !window
        .inspectGeometry(portal, null, { deliberate: true })
        .issues.some((issue) => issue.kind === "clipped-text")
    )
      throw new Error("Horizontal ellipsis masked vertical clipping");

    broken.style.cssText =
      "position:fixed;left:25px;top:50px;width:120px;height:60px";
    action.style.cssText = "display:block;width:100px;height:36px";
    broken.replaceChildren(action);
    cover.style.cssText =
      "position:fixed;left:25px;top:50px;width:25px;height:36px;background:black";
    portal.append(cover);

    cover.id = "private-cover-id";
    cover.setAttribute("aria-label", "private-cover-name");

    await nextFrame();

    const intercepted = check().issues.find(
      (issue) => issue.kind === "covered-control",
    )?.evidence;

    if (
      intercepted?.cause !== "intercepted" ||
      intercepted.overlap.width !== 25 ||
      intercepted.point.x >= 50 ||
      intercepted.hit.bounds.left !== 25 ||
      !intercepted.target.path.includes("button") ||
      JSON.stringify(intercepted).includes("private-cover")
    )
      throw new Error(
        "Incorrect partial control diagnostic " + JSON.stringify(intercepted),
      );

    await nextFrame();
    cover.style.width = "100px";
    cover.style.pointerEvents = "none";
    const sheets = document.adoptedStyleSheets.length;
    const painted = check();
    const evidence = painted.issues[0]?.evidence;

    if (
      evidence?.cause !== "paint-only" ||
      evidence.cover.pointerEvents !== "none" ||
      !evidence.hit.path.includes("button")
    )
      throw new Error(
        "Expected paint-only diagnostic with original hit target " +
          JSON.stringify(evidence),
      );

    for (const kind of ["covered-text", "covered-control"])
      if (!painted.issues.some((issue) => issue.kind === kind))
        throw new Error("Missed pointer-transparent cover " + kind);
    cover.style.background = "transparent";

    if (document.adoptedStyleSheets.length !== sheets || check().issues.length)
      throw new Error(
        "Passive paint check altered the document or rejected transparent decoration",
      );
    cover.remove();
    broken.style.overflow = "auto";
    broken.style.height = "20px";

    if (!check().issues.some((issue) => issue.kind === "clipped-control"))
      throw new Error("Scroll area cannot reveal the entire control");

    broken.style.height = "60px";
    action.style.marginTop = "40px";
    const partial = check();

    if (!partial.scrollable || partial.issues.length)
      throw new Error(
        "Reachable scroll content rejected " + JSON.stringify(partial),
      );

    cover.style.cssText =
      "position:fixed;left:25px;top:90px;width:25px;height:20px;background:black";
    portal.append(cover);

    if (!check().issues.some((issue) => issue.kind === "covered-control"))
      throw new Error(
        "Missed obstruction on visible portion of scrolling control",
      );

    cover.remove();
    broken.scrollTop = broken.scrollHeight;

    if (check().issues.length)
      throw new Error("Unobstructed action failed after scrolling");
    assertReachable(action);

    const row = document.createElement("span");
    row.style.cssText =
      "display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;font:16px/24px sans-serif";
    row.textContent = "A long, scrollable shortcut label";
    action.replaceChildren(row);
    action.style.marginTop = "100px";
    broken.scrollTop = 0;
    const below = check();

    if (!below.scrollable || !below.ellipses || below.issues.length)
      throw new Error(
        "Reachable nested label rejected " + JSON.stringify(below),
      );

    row.style.height = "8px";

    if (!check().issues.some((issue) => issue.kind === "clipped-text"))
      throw new Error("Outer scroll masked a clipped nested label");

    row.style.height = "24px";
    broken.scrollTop = broken.scrollHeight;
    assertReachable(action);

    if (check().issues.length)
      throw new Error("Revealed nested label was clipped");
    portal.remove();

    if (window.__firstBlocked !== intercepted)
      throw new Error("First blocked interaction was overwritten");

    return { negative, intercepted };
  };
}
