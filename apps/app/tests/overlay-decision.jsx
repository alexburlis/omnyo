import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { toast as sonnerToast } from "sonner";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { threadAttentionQueryKey } from "../src/hooks/cache-owners/thread-attention-cache-owner";
import { ThreadDecisionViewLayer } from "../src/components/thread/decision-view/ThreadDecisionViewLayer";
import {
  desktopUpdatePromptOptions,
  desktopUpdateTitle,
} from "../src/components/app-update/DesktopUpdatePromptHost";
import { ArchivedThreadToastDescription } from "../src/components/thread/ArchivedThreadToastDescription";
import { appToast } from "../src/components/ui/app-toast";
import { whenToasterSettled } from "../src/components/ui/app-toast-runtime";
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
              onClose={noop}
              onToggle={noop}
              renderPanel={panel}
              main={
                <div className="flex min-h-0 min-w-0 flex-1 flex-col justify-end px-3">
                  <button type="button" data-conversation="">
                    Chat
                  </button>
                  <ThreadDecisionViewLayer
                    threadId={threadId}
                    providerName="Codex"
                    pendingInteractions={[]}
                  />
                </div>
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

    let later = false;

    const id = appToast.message(desktopUpdateTitle("1.2.3"), {
      ...desktopUpdatePromptOptions("desktop-only", {
        onLater: () => {
          later = true;
        },
        onRelaunch: noop,
      }),
      duration: Infinity,
    });

    try {
      await whenToasterSettled();

      const mounted = () =>
        document.querySelector(
          '[data-sonner-toast][data-mounted="true"] [data-app-toast-surface]',
        );

      for (let i = 0; i < 60 && !mounted(); i++) await nextFrame();
      await settle();
      const toast = mounted();

      if (!toast?.textContent.includes(desktopUpdateTitle("1.2.3")))
        throw new Error("Missing desktop update notification");

      const [install, defer] = toast.querySelectorAll(
        "[data-app-toast-action]",
      );

      const close = toast.querySelector("[data-app-toast-close]");

      if (!install || !defer || !close || defer.textContent !== "Later")
        throw new Error("Missing update notification controls");

      yield toast.getBoundingClientRect().toJSON();

      for (let i = 0; i < 80 && toast.isConnected; i++) await nextFrame();

      if (!later || toast.isConnected)
        throw new Error("Later did not dismiss the browser notification");
    } finally {
      if (!later) appToast.dismiss(id);
    }

    yield "dismissed";

    let opened = false;
    let undone = false;
    let followed = false;

    const archiveId = appToast.success("Thread archived", {
      description: (
        <ArchivedThreadToastDescription
          archivedThreadCount={2}
          threadTitle="Investigate intermittent build failures when switching between several long-running projects on the same development machine"
          onOpenThread={() => {
            followed = true;
          }}
        />
      ),
      undo: () => {
        undone = true;
      },
      duration: Infinity,
    });

    const pluginId = sonnerToast("Build verification finished", {
      className: "omnyo-chat-toast",
      description:
        "The app passed all checks. You can review the latest build results and the remaining changes in the original conversation before publishing.",
      action: {
        label: "Open chat",
        onClick: () => {
          opened = true;
        },
      },
      duration: Infinity,
    });

    try {
      const mountedPlugin = () =>
        Array.from(
          document.querySelectorAll('[data-sonner-toast][data-mounted="true"]'),
        ).find((el) => el.textContent?.includes("Open chat"));

      for (let i = 0; i < 60 && !mountedPlugin(); i++) await nextFrame();
      await settle();
      const pluginToast = mountedPlugin();

      if (!pluginToast) throw new Error("Missing plugin notification toast");

      const card = pluginToast.getBoundingClientRect();
      const action = pluginToast.querySelector("[data-action]");
      const hit = action.getBoundingClientRect();

      if (
        getComputedStyle(action).fontSize !== "0px" ||
        getComputedStyle(action).cursor !== "pointer" ||
        ["top", "left", "bottom", "right"].some(
          (edge) => Math.abs(card[edge] - hit[edge]) > 1,
        )
      )
        throw new Error(
          "Chat action must cover the entire toast without a visible label " +
            JSON.stringify({
              card,
              hit,
              font: getComputedStyle(action).fontSize,
              cursor: getComputedStyle(action).cursor,
              classes: pluginToast.className,
            }),
        );

      yield card.toJSON();

      for (let i = 0; i < 80 && !followed; i++) await nextFrame();

      if (!followed || undone)
        throw new Error("Archive title must open its thread without undoing");
      yield "archive-opened";

      for (let i = 0; i < 80 && pluginToast.isConnected; i++) await nextFrame();

      if (!opened || pluginToast.isConnected)
        throw new Error("Open chat did not run from the native toast overlay");
      yield "plugin-dismissed";

      for (let i = 0; i < 80 && !undone; i++) await nextFrame();

      if (!undone)
        throw new Error("Undo did not reach the archive notification");
    } finally {
      if (!opened) sonnerToast.dismiss(pluginId);

      if (!undone) appToast.dismiss(archiveId);
    }

    yield "archive-dismissed";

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
            context: [
              "Choose how to arrange the **side panel**.",
              "- Tabs keep each section one click away.",
              "- A list keeps longer names readable.",
              "- Both layouts keep the active section when you return to chat.",
              "- Both layouts support keyboard navigation.",
            ].join("\n"),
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

    if (!view || covered)
      throw new Error("Decision must leave the side tab active");
    assertReachable(stripTab);
    assertReachable(node.querySelector("[data-conversation]"));
    const [firstOption, secondOption] = view.querySelectorAll('[role="radio"]');
    const actions = view.querySelector("[data-question-form-actions]");
    const brief = view.querySelector("[data-decision-context]");
    const prompt = view.querySelector("[data-question-form-prompt]");
    assertReachable(firstOption);
    assertReachable(secondOption);
    firstOption.click();
    await settle();
    const submit = actions.querySelector("button:last-child");
    assertReachable(submit);

    const title = prompt.getBoundingClientRect();
    const context = brief.getBoundingClientRect();
    const choice = firstOption.getBoundingClientRect();
    const lastChoice = secondOption.getBoundingClientRect();
    const footer = actions.getBoundingClientRect();

    if (
      title.bottom > context.top ||
      context.bottom > choice.top ||
      Math.abs(context.left - choice.left) > 1 ||
      Math.abs(choice.left - footer.left) > 1 ||
      Math.abs(choice.top - lastChoice.top) > 1 ||
      choice.right > lastChoice.left ||
      Math.abs(lastChoice.right - footer.right) > 1
    )
      throw new Error(
        "Decision content and actions must share one reading column",
      );

    view.style.width = "360px";
    view.style.height = "300px";
    await settle();

    const jump = Array.from(view.querySelectorAll("button")).find((button) =>
      button.textContent.includes("Jump to answer"),
    );

    assertReachable(jump);
    assertReachable(submit);
    jump.click();
    await settle();
    assertReachable(firstOption);
    assertReachable(secondOption);
    assertReachable(submit);

    if (
      view.scrollWidth > view.clientWidth ||
      brief.scrollWidth > brief.clientWidth
    )
      throw new Error("Narrow decision overflows the pane");
    view.style.removeProperty("width");
    view.style.removeProperty("height");
    await settle();

    assertReachable(stripTab);
    assertReachable(node.querySelector("[data-conversation]"));
    const tabBounds = stripTab.getBoundingClientRect();
    const cardBounds = view.getBoundingClientRect();

    if (
      cardBounds.right > tabBounds.left &&
      cardBounds.bottom > tabBounds.top &&
      cardBounds.left < tabBounds.right &&
      cardBounds.top < tabBounds.bottom
    )
      throw new Error("Decision crossed into the neighboring pane");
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
