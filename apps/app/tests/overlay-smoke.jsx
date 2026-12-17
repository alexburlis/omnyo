import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@omnyo/shared-ui/hover-card";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@omnyo/shared-ui/tooltip";
import { ResponsiveDrawerShell } from "@omnyo/shared-ui/responsive-overlay";
import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";
import { useRenameController } from "@omnyo/shared-ui/inline-rename";
import { ComposerPopupHost } from "../src/components/promptbox/ComposerPopupHost";
import { TimelineSelectionMenu } from "../src/components/thread/timeline/TimelineSelectionMenu";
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
import { installPluginRuntime } from "../src/lib/plugin-frontend";
import { ToolbarCardView } from "../../../standalone-plugins/glance/components/companion";
import { ProjectActionsBarView } from "../../../standalone-plugins/project-actions/bar-view";
import "../../../standalone-plugins/project-actions/app.css";
import { CanvasFullScreen } from "../../../standalone-plugins/canvas/components/fullscreen";
import "../../../standalone-plugins/canvas/app.css";

const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(() => resolve()));

function ProjectHeader({ failed, onRetry, peer }) {
  const [open, setOpen] = useState(false);
  const [showError, setShowError] = useState(false);
  useEffect(() => {
    if (failed) setShowError(true);
  }, [failed]);

  const action = {
    id: "launch",
    label: "Launch Mac",
    kind: "command",
    argv: [],
  };

  const headline = "Action-item editing is ready";

  const run = failed
    ? {
        id: action.id,
        status: "failed",
        detail: "Build failed. Check project settings.",
      }
    : {
        id: action.id,
        status: "running",
        startedAt: 7000,
        activity: {
          text: "Launching example",
          progress: { current: 4, total: 4 },
        },
      };

  return (
    <div
      style={{
        position: "fixed",
        display: "flex",
        left: 28,
        top: 10,
        width: peer ? 300 : 168,
        height: 28,
        overflow: "clip",
        transform: "translateZ(0)",
      }}
    >
      <TooltipProvider delayDuration={0}>
        <ProjectActionsBarView
          compact={false}
          now={10000}
          snapshot={{ revision: 1, states: [], actions: [action], runs: [run] }}
          starting={new Map()}
          actionErrors={new Map()}
          dismissedRunFailures={new Map()}
          flashing={new Set()}
          openErrorActionId={showError ? action.id : null}
          onOpenError={() => setShowError(true)}
          onCloseError={() => setShowError(false)}
          onExecute={onRetry}
        />
        {peer && (
          <ToolbarCardView
            threadId="fixture"
            open={open}
            setOpen={setOpen}
            card={{
              kind: "card",
              line: headline,
              readiness: "absent",
              work: null,
              stale: false,
              view: {
                card: {
                  status: "done",
                  phase: "done",
                  goal: "Make action-item editing work",
                  headline,
                },
                proofs: [],
              },
              presentation: {
                status: "done",
                headline,
                blocker: null,
                next: null,
                lastReported: null,
              },
            }}
            source={{ current: true, loading: false, diff: null, error: null }}
            loop={{ loop: null, refresh: async () => {} }}
            seenError={false}
          />
        )}
      </TooltipProvider>
    </div>
  );
}

async function checkHeaderInteraction() {
  installPluginRuntime();
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  let retried = false;

  const render = (failed) =>
    root.render(
      <ProjectHeader
        peer
        failed={failed}
        onRetry={() => {
          retried = true;
        }}
      />,
    );

  const status = () => document.querySelector(".pa-status");
  const failure = () => document.querySelector(".pa-error-popover");
  const card = () => document.querySelector("[data-glance-companion=popover]");

  try {
    render(false);
    await settle();
    node.querySelector(".pa-running").dispatchEvent(
      new PointerEvent("pointermove", {
        bubbles: true,
        pointerType: "mouse",
      }),
    );

    for (let i = 0; i < 80 && !status(); i++) await nextFrame();
    await settle();

    if (!status()?.textContent.includes("Step 4 of 4"))
      throw new Error("Missing progress hint");
    const trigger = node.querySelector("[data-glance-companion=toolbar]");
    assertReachable(trigger);
    trigger.click();
    await settle();

    if (!card()?.textContent.includes("4 of 4"))
      throw new Error("Missing completed Glance card");

    if (status()) throw new Error("Project Actions hint covered Glance");

    const close = card().querySelector('[aria-label="Close chat card"]');
    assertReachable(close);
    close.focus();
    render(true);
    await settle();

    if (failure() || !card() || document.activeElement !== close)
      throw new Error("A late failure displaced the active Glance card");
    const glance = window.inspectGeometry(card());
    assertReachable(close);
    close.click();
    const dismissed = () => !card() && document.activeElement === trigger;

    for (let i = 0; i < 80 && !dismissed(); i++) await nextFrame();
    await settle();

    if (card())
      throw new Error(
        "Glance remained mounted after Close, state " + card().dataset.state,
      );

    if (!trigger.isConnected || document.activeElement !== trigger)
      throw new Error(
        "Glance did not restore focus, opener connected " +
          trigger.isConnected +
          ", focused " +
          document.activeElement?.localName +
          " " +
          document.activeElement?.getAttribute("aria-label"),
      );
    const failed = node.querySelector(".pa-failed .pa-button");
    assertReachable(failed);
    failed.click();
    await settle();

    if (!failure() || node.contains(failure()) || status())
      throw new Error("Missing portaled failure");
    const error = window.inspectGeometry(failure());
    const retry = failure().querySelector(".pa-error-retry");
    assertReachable(retry);
    retry.click();

    if (!retried) throw new Error("Retry was not activated");

    return { glance, error };
  } finally {
    root.unmount();
    node.remove();
  }
}

function Surface({ name, activate }) {
  const composerRef = useRef(null);
  const popupRef = useRef(null);
  const controller = useRenameController();
  const [dismissed, setDismissed] = useState(false);

  const strip = {
    position: "fixed",
    right: 12,
    bottom: 8,
    width: 144,
    height: 32,
    overflow: "clip",
    transform: "translateZ(0)",
  };

  if (name === "header") return <ProjectHeader />;

  if (name === "rename") {
    return (
      <div style={strip}>
        <InlineRenameEditor
          controller={controller}
          session={{
            kind: "thread",
            id: "fixture",
            label: "Rename",
            draft: "",
            name: "Old",
            error: "Name cannot be empty. Enter a name to continue.",
          }}
        />
      </div>
    );
  }

  if (name === "hover") {
    return (
      <div style={strip}>
        <HoverCard open>
          <HoverCardTrigger asChild>
            <button type="button">Preview</button>
          </HoverCardTrigger>
          <HoverCardContent>
            Image preview at the composer boundary
          </HoverCardContent>
        </HoverCard>
      </div>
    );
  }

  const pane = {
    position: "fixed",
    left: 16,
    top: 16,
    bottom: 24,
    width: 288,
    overflow: "clip",
  };

  if (name === "selection") {
    return (
      <div data-thread-window="" style={pane}>
        <TimelineSelectionMenu
          selection={
            dismissed
              ? null
              : {
                  text: "Selected",
                  rect: new DOMRect(20, 72, 100, 20),
                  sourceSeqEnd: 12,
                }
          }
          onAddToChat={() => {}}
          onDraftNote={() => {}}
          onDismiss={() => setDismissed(true)}
          pluginActions={Array.from({ length: 10 }, (_, index) => ({
            key: String(index),
            label:
              "ActionWithAnUnbrokenLabelLongerThanTheAvailableWidth" + index,
            icon: null,
            pluginId: null,
            onSelect: () => activate(index),
          }))}
        />
      </div>
    );
  }

  return (
    <div data-thread-window="" style={pane}>
      <div style={{ position: "absolute", inset: 12, overflow: "hidden" }}>
        <form
          ref={composerRef}
          style={{
            position: "absolute",
            left: 4,
            right: 4,
            [name === "top" ? "bottom" : "top"]: 4,
            height: 48,
          }}
        >
          Composer
          <ComposerPopupHost
            composerRef={composerRef}
            popupRef={popupRef}
            open
            interactive={false}
            placement={name}
            onClose={() => {}}
            label="Suggestions"
            reportLayout={null}
            popupKey={null}
          >
            <div
              style={{
                overflowY: "auto",
                maxHeight: "var(--promptbox-typeahead-max-height)",
              }}
            >
              {Array.from({ length: 10 }, (_, index) => (
                <button
                  key={index}
                  type="button"
                  style={{ display: "block", height: 36 }}
                  onClick={() => activate(index)}
                >
                  Suggestion {index}
                </button>
              ))}
            </div>
          </ComposerPopupHost>
        </form>
      </div>
    </div>
  );
}

async function settle() {
  await nextFrame();
  await nextFrame();
  await Promise.all(
    document
      .getAnimations()
      .filter((a) => a.effect?.getTiming().iterations !== Infinity)
      .map((a) => a.finished.catch(() => undefined)),
  );
  await nextFrame();
}

function assertReachable(button) {
  const rect = button.getBoundingClientRect();

  if (
    !rect.width ||
    !button.contains(
      document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      ),
    )
  )
    throw new Error(
      "Unreachable action " + button.id + " " + JSON.stringify(rect),
    );
}

async function measureSurface(name) {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  let selected = null;

  try {
    root.render(
      <Surface
        name={name}
        activate={(index) => {
          selected = index;
        }}
      />,
    );

    if (name === "header") {
      await settle();
      node.querySelector(".pa-running").dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
        }),
      );
    }

    const selector = "[data-omnyo-portaled-overlay]";

    for (let i = 0; i < 80 && !document.querySelector(selector); i++)
      await nextFrame();
    await settle();
    const surface = document.querySelector(selector);

    if (
      !surface ||
      node.contains(surface) ||
      !surface.checkVisibility({ visibilityProperty: true })
    )
      throw new Error("Missing visible portal for " + name);

    if (name === "header" && !surface.textContent.includes("Step 4 of 4"))
      throw new Error("Missing progress description");

    if (["top", "bottom"].includes(name) && surface.dataset.side !== name)
      throw new Error("Incorrect composer placement " + surface.dataset.side);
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
          name + " escaped its pane " + JSON.stringify({ rect, area }),
        );
    }

    const results = window.inspectGeometry();

    if (pane) {
      const buttons = Array.from(surface.querySelectorAll("button"));

      for (const button of buttons) {
        button.scrollIntoView({ block: "nearest", behavior: "instant" });
        await nextFrame();

        if (!surface.isConnected || surface.dataset.state === "closed")
          throw new Error(name + " dismissed while scrolling");
        assertReachable(button);
        const sample = window.inspectGeometry(surface);

        if (sample.issues.length)
          throw new Error(
            name + " after scroll " + JSON.stringify(sample.issues),
          );
      }

      const last = buttons.at(-1);

      if (name === "selection") {
        for (const type of ["pointerdown", "pointerup"])
          last.dispatchEvent(
            new PointerEvent(type, { bubbles: true, pointerType: "touch" }),
          );
        await settle();

        if (surface.isConnected && surface.dataset.state !== "closed")
          throw new Error("Selection menu did not dismiss");
      } else last.click();

      if (selected !== 9)
        throw new Error(name + " did not activate last command");
    } else if (
      name === "rename" &&
      document.activeElement?.getAttribute("aria-label") !== "Rename"
    )
      throw new Error("Rename error stole editor focus");

    return results;
  } finally {
    root.unmount();
    node.remove();
  }
}

function TestPanel() {
  const [blocking, setBlocking] = useState(false);
  const [canvas, setCanvas] = useState(false);
  const [drawer, setDrawer] = useState(null);
  window.showDrawer = setDrawer;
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

  let stop = observeNativeViewOcclusion(
    () =>
      new DOMRect(
        (innerWidth * 400) / 920,
        0,
        (innerWidth * 520) / 920,
        (innerWidth * 350) / 920,
      ),
    (covered) =>
      window.omnyoDesktop.browser.setVisibleWithoutFocus({
        tabId: "test",
        visible: !covered,
      }),
  );

  createRoot(container).render(<TestPanel />);
  window.prepareSurfaces = () => {
    stop();
    movable.remove();
  };

  window.checkHeaderInteraction = checkHeaderInteraction;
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

  window.measureSurface = measureSurface;
  window.openTestMenu = () => {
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

  window.checkDefects = () => {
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
      .inspectGeometry(portal)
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

    if (!check().issues.some((issue) => issue.kind === "clipped-text"))
      throw new Error("Horizontal ellipsis masked vertical clipping");

    broken.style.cssText =
      "position:fixed;left:25px;top:50px;width:120px;height:60px";
    action.style.cssText = "display:block;width:100px;height:36px";
    broken.replaceChildren(action);
    cover.style.cssText =
      "position:fixed;left:25px;top:50px;width:25px;height:36px;background:black";
    portal.append(cover);

    if (!check().issues.some((issue) => issue.kind === "covered-control"))
      throw new Error("Missed partial control coverage");

    cover.style.width = "100px";
    cover.style.pointerEvents = "none";
    const sheets = document.adoptedStyleSheets.length;
    const painted = check();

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
    portal.remove();

    return negative;
  };

  window.checkCanvas = async () => {
    const opener = document.querySelector("#open-canvas");
    opener.focus();
    opener.click();

    for (let i = 0; i < 80 && !document.querySelector("#share-item"); i++)
      await nextFrame();
    await settle();
    const trigger = document.querySelector("#share-item");
    assertReachable(trigger);
    const parent = window.inspectGeometry();
    trigger.focus();
    trigger.click();

    for (let i = 0; i < 80 && !document.querySelector("#share-target"); i++)
      await nextFrame();
    const button = document.querySelector("#share-target");
    await settle();
    assertReachable(button);

    // INVARIANT: A modal drawer deliberately covers its parent until dismissal.
    const active =
      button.closest("[data-persistent-drawer-content]") ?? document.body;

    const samples = Array.from({ length: 21 }, () =>
      window.inspectGeometry(active),
    );

    const times = samples.map((sample) => sample.ms).sort((a, b) => a - b);

    const escape = async (target, restore) => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          cancelable: true,
          bubbles: true,
        }),
      );

      const dismissed = () =>
        (!target.isConnected || target.closest("[inert]")) &&
        document.activeElement === restore;

      for (let i = 0; i < 80 && !dismissed(); i++) await nextFrame();
      await settle();

      if (!dismissed())
        throw new Error(
          "Escape failed to dismiss and restore focus to " + restore.id,
        );
    };

    await escape(button, trigger);
    assertReachable(trigger);
    await escape(trigger, opener);
    assertReachable(opener);

    return {
      parent,
      fixed: samples[0],
      medianMs: times[10],
      p95Ms: times[19],
    };
  };
}
