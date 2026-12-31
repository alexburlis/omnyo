import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { SecondaryPanelLayout } from "../src/components/secondary-panel/SecondaryPanelLayout";
import { ThreadSecondaryPanel } from "../src/components/secondary-panel/ThreadSecondaryPanel";
import { nextFrame, settle } from "./overlay-interactions.mjs";

const noop = () => {};

const thread = "thr_panel_resize";

const widthKey = "omnyo.thread.secondaryPanel.widthPercent-" + thread;

export async function* panelResize() {
  const node = document.body.appendChild(document.createElement("div"));
  node.style.cssText = "position:fixed;inset:0;display:flex";
  const root = createRoot(node);
  const client = new QueryClient();

  const render = async (open, collapsed = false) => {
    root.render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <SecondaryPanelLayout
            open={open}
            onClose={noop}
            onToggle={noop}
            resetKey={thread}
            widthThreadId={thread}
            mainPanelId="chat"
            main={<input aria-label="Message" />}
            drawerLabel="Details"
            drawerFallback={null}
            collapse={{ active: collapsed, onToggle: noop }}
            renderPanel={({
              isMainCollapsed,
              presentation,
              resizablePanelId,
            }) => (
              <ThreadSecondaryPanel
                isOpen={open}
                resizablePanelId={resizablePanelId}
                isConversationCollapsed={isMainCollapsed}
                renderAsDrawer={presentation === "drawer"}
                activeTab={null}
                canUseGitUi={false}
                fixedTabs={[]}
                tabs={[]}
                metadataContent={null}
                onTabReorder={noop}
                onCollapse={noop}
                onClose={noop}
                onPanelFocus={noop}
                onOpenNewTab={noop}
                onToggleConversationCollapse={noop}
              />
            )}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await settle();
  };

  try {
    localStorage.setItem(widthKey, "37");
    await render(true);
    const handle = () => node.querySelector("[data-panel-resize-snap-handle]");

    const guide = () =>
      document.querySelector("[data-split-resize-snap-guide]");

    const input = node.querySelector("input");

    const check = (percent) => {
      const expected = (innerWidth * percent) / 100;
      const divider = handle();
      const left = divider.previousElementSibling.getBoundingClientRect().width;
      const right = divider.nextElementSibling.getBoundingClientRect().width;

      if (
        Math.abs(right - expected) > 1 ||
        Math.abs(left + right - innerWidth) > 1
      )
        throw new Error(
          `Expected ${percent}% right panel, measured ${left} / ${right}px`,
        );
    };

    check(37);
    input.focus();
    const y = innerHeight / 2;
    yield { type: "mousePressed", x: handle().getBoundingClientRect().left, y };
    yield { type: "mouseMoved", x: innerWidth - 10, y };
    await settle();
    check(24);
    yield { type: "mouseMoved", x: innerWidth / 2 + 8, y };
    await settle();
    check(50);

    if (!guide() || Number(localStorage.getItem(widthKey)) !== 37)
      throw new Error("Missing snap guide or width committed before release");

    // INVARIANT: Crossing the release threshold takes two distinct pointer updates.
    yield { type: "mouseMoved", x: innerWidth / 2 + 56, y };
    await nextFrame();
    yield { type: "mouseMoved", x: innerWidth * 0.6, y };
    await settle();
    check(40);
    yield { type: "mouseReleased", x: innerWidth * 0.6, y };
    await settle();

    if (
      guide() ||
      !(Math.abs(Number(localStorage.getItem(widthKey)) - 40) < 0.1)
    )
      throw new Error(
        "Failed to finish dragging and commit the right panel width",
      );

    if (handle().tabIndex !== -1 || document.activeElement !== input)
      throw new Error("The resize handle took focus from chat");

    await render(false);
    check(0);
    await render(true);
    check(40);
    await render(true, true);
    check(100);
    await render(true);
    check(40);

    // INVARIANT: Only the full-screen control may collapse chat below 360px.
    yield { type: "mousePressed", x: handle().getBoundingClientRect().left, y };

    for (const x of [400, 200, 10]) {
      yield { type: "mouseMoved", x, y };
      await nextFrame();
    }

    yield { type: "mouseReleased", x: 10, y };
    await settle();
    check(64);
  } finally {
    root.unmount();
    client.clear();
    node.remove();
    localStorage.removeItem(widthKey);
  }
}
