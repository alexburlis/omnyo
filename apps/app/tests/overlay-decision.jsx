import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { threadAttentionQueryKey } from "../src/hooks/cache-owners/thread-attention-cache-owner";
import { ThreadDecisionViewLayer } from "../src/components/thread/decision-view/ThreadDecisionViewLayer";
import { BrowserTabDeck } from "../src/components/secondary-panel/BrowserTabDeck";
import { SecondaryPanelLayout } from "../src/components/secondary-panel/SecondaryPanelLayout";
import { ThreadSecondaryPanel } from "../src/components/secondary-panel/ThreadSecondaryPanel";
import { assertReachable, nextFrame, settle } from "./overlay-interactions.mjs";

const threadId = "decision-fixture";

const tab = {
  kind: "browser",
  id: "decision-tab",
  url: new URL("/favicon-32x32.png", location.origin).href,
  title: "Open page",
  environmentId: null,
};

const noop = () => {};

function panel({ canShowNativeBrowserView }) {
  return (
    <ThreadSecondaryPanel
      appearance="inspector"
      isOpen
      activeTab={tab}
      tabs={[{ tab, label: tab.title, onSelect: noop, onClose: noop }]}
      fixedTabs={[]}
      onTabReorder={noop}
      onPanelFocus={noop}
      onClose={noop}
      onCollapse={noop}
      renderBrowserDeck={(activeBrowserTabId) => (
        <BrowserTabDeck
          browserTabs={[tab]}
          activeBrowserTabId={activeBrowserTabId}
          canShowNativeBrowserView={canShowNativeBrowserView}
          threadId={threadId}
          environmentId={null}
          onUpdate={noop}
        />
      )}
    />
  );
}

export async function* decisionBrowser() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  client.setQueryData(threadAttentionQueryKey, {
    questions: [],
    callbacks: [],
  });
  const node = document.body.appendChild(document.createElement("div"));
  node.style.cssText = "position:fixed;inset:0;display:flex";
  const root = createRoot(node);

  try {
    root.render(
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <SecondaryPanelLayout
              open
              resetKey={threadId}
              mainPanelId="decision-main"
              main="Chat"
              onClose={noop}
              onToggle={noop}
              renderPanel={panel}
              mainTakeover={
                <ThreadDecisionViewLayer
                  threadId={threadId}
                  providerName="Codex"
                  pendingInteractions={[]}
                />
              }
            />
          </TooltipProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    await settle();
    const stripTab = node.querySelector("[data-secondary-panel-tab]");
    assertReachable(stripTab);
    yield "open";

    client.setQueryData(threadAttentionQueryKey, {
      callbacks: [],
      questions: [
        {
          id: "layout",
          threadId,
          revision: 1,
          state: "open",
          createdAt: Date.now(),
          question: {
            mode: "required",
            shortLabel: "Layout",
            multiSelect: false,
            allowFreeText: true,
            additiveNotes: true,
            prompt: "Which layout should we use?",
            context: "Choose how to arrange the side panel.",
            options: ["Tabs", "List"].map((label) => ({
              value: label.toLowerCase(),
              label,
              preview: null,
              description: null,
              recommended: false,
            })),
          },
        },
      ],
    });
    const question = () => node.querySelector("[data-decision-view]");

    for (let i = 0; i < 60 && !question(); i++) await nextFrame();
    await settle();
    const view = question();
    const covered = stripTab.closest("[inert]");

    if (!view || !covered)
      throw new Error("Missing decision or active background tab");
    assertReachable(view.querySelector('[role="radio"]'));

    const rect = stripTab.getBoundingClientRect();
    covered.inert = false;

    try {
      if (
        !view.contains(
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ),
        )
      )
        throw new Error("Side tab painted over Needs you");
    } finally {
      covered.inert = true;
    }

    yield "question";

    const form = view.querySelector("[data-question-form]");
    form.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();

    if (question() || !stripTab.isConnected || stripTab.closest("[inert]"))
      throw new Error("Escape did not restore the original side tab");
    assertReachable(stripTab);
    yield "escape";
  } finally {
    root.unmount();
    node.remove();
    client.clear();
  }
}
