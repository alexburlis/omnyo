import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PluginContext } from "../src/components/plugin/plugin-context";
import { GlobalContextMenuHost } from "../src/components/ui/GlobalContextMenuHost";
import { ThreadExecutionMachine } from "../src/components/promptbox/ThreadExecutionMachine";
import {
  hostsQueryKey,
  systemConfigQueryKey,
  threadStartMachinesQueryKey,
} from "../src/hooks/queries/query-keys";
import { VoiceInputButton } from "../src/components/promptbox/VoiceInputButton";
import { MicrophonePreferencesSplit } from "../src/components/promptbox/MicrophonePreferencesSplit";
import { TaskManagerToggle } from "../../../standalone-plugins/chat-topics/components/task-manager";
import {
  ComposerPanelsProvider,
  ComposerPanel,
  ComposerPanelSlot,
} from "../src/components/promptbox/ComposerPanels";
import {
  ComposerToolbar,
  ComposerLane,
  ComposerControl,
} from "../src/components/promptbox/ComposerToolbar";
import { ThreadTodoCard } from "../src/components/promptbox/banner/ThreadTodoCard";
import { ThreadGoalCard } from "../src/components/promptbox/banner/ThreadGoalCard";
import { ComposerSuggestionCard } from "../src/components/promptbox/ComposerSuggestionCard";
import { ComposerChromeProvider } from "../src/components/promptbox/chrome/composer-chrome-registry";
import { ComposerUnifiedStrip } from "../src/components/promptbox/chrome/ComposerUnifiedStrip";
import { MobileTwoTapArchiveButton } from "../src/components/promptbox/chrome/MobileTwoTapArchiveButton";
import { ComposerBannerBand } from "../src/components/promptbox/ComposerBannerStack";
import {
  DOCKED_PROMPT_SURFACE,
  promptBoxFrameClass,
} from "../src/components/promptbox/prompt-box-surface";
import { ComposerRailExtras } from "../src/components/promptbox/ComposerRailExtras";
import { createRoot } from "react-dom/client";
import { useEffect, useRef, useState } from "react";
import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@omnyo/shared-ui/hover-card";
import {
  Menubar,
  MenubarMenu,
  MenubarTrigger,
  MenubarContent,
  MenubarSub,
  MenubarSubTrigger,
  MenubarSubContent,
  MenubarItem,
} from "../../../packages/shared-ui/src/components/ui/menubar";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import { InlineRenameEditor } from "@omnyo/shared-ui/inline-rename-editor";
import { useRenameController } from "@omnyo/shared-ui/inline-rename";
import { PromptStopButton } from "../src/components/promptbox/PromptStopButton";
import { RoomSkillPicker } from "../src/components/promptbox/RoomSkillPicker";
import { ComposerPopupHost } from "../src/components/promptbox/ComposerPopupHost";
import { ThreadTableOfContents } from "../src/components/thread/toc/ThreadTableOfContents";
import { conversationRow } from "../src/test/fixtures/thread-timeline-rows";
import { TimelineSelectionMenu } from "../src/components/thread/timeline/TimelineSelectionMenu";
import { installPluginRuntime } from "../src/lib/plugin-frontend";
import {
  RealComposerAnnotated,
  SurfaceMapContext,
} from "../../../plugins/plugin-api-docs/src/wireframes";
import {
  CompanionIcon,
  ToolbarCardView,
} from "../../../standalone-plugins/glance/components/companion";
import { ProjectActionsBarView } from "../../../standalone-plugins/project-actions/bar-view";
import "../../../standalone-plugins/project-actions/app.css";
import { QueryProvider } from "../../../standalone-plugins/state-machines/src/ui/data/query";
import { UpgradeInstanceDialog } from "../../../standalone-plugins/state-machines/src/ui/instance/UpgradeInstanceDialog";
import { WorkspacePicker } from "../../../standalone-plugins/skill-discovery/workspace-picker";
import { AntigravityAccountDialog } from "../src/components/settings/AntigravityAccountDialog";
import { FolderPicker } from "../../../standalone-plugins/self-improvement/folder-picker";
import { MachinePermissionPicker } from "../src/components/machines/MachineRowControls";
import { PreviewMenu } from "../../../plugins/inline-vis/preview-menu";
import { ServiceRestartActions } from "../src/components/permissions/ServiceRestartActions";
import { MarkdownPreview } from "../src/components/ui/markdown-preview";
import { MessageReferences } from "../src/components/ui/message-reference-menu";
import { OptionPicker } from "../src/components/pickers/OptionPicker";
import {
  AutomationsStep,
  OnboardingSlackImportDialog,
} from "../src/components/onboarding/OnboardingViews";
import {
  assertReachable,
  escapeAndRestore,
  nextFrame,
  settle,
} from "./overlay-interactions.mjs";

import { measureServerOverlay } from "./overlay-dev-servers.jsx";
import { OverlayChart } from "../../../packages/shared-ui/tests/overlay-chart.jsx";

export async function ChartHint() {
  const node = document.body.appendChild(document.createElement("div"));
  node.style.cssText = "position:fixed;right:12px;bottom:8px";
  const root = createRoot(node);
  const samples = [];

  try {
    root.render(<OverlayChart />);
    await settle();
    const chart = node.querySelector(".recharts-wrapper");
    const { x, y, width, height } = chart.getBoundingClientRect();
    const content = () => node.querySelector(".recharts-tooltip-wrapper > div");

    for (const [fraction, value] of [
      [0.25, 42],
      [0.75, 0],
    ]) {
      chart.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: x + width * fraction,
          clientY: y + height / 2,
        }),
      );
      await settle();
      const tip = content();

      if (
        tip?.textContent !== "Requests" + value ||
        getComputedStyle(tip).pointerEvents !== "none"
      )
        throw new Error("Missing passive chart tooltip for " + value);
      // INVARIANT: The Recharts portal must fit inside the chart's clip and the viewport.
      samples.push(window.inspectGeometry(node, (element) => element === tip));
    }

    chart.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    await settle();

    if (content()?.checkVisibility({ visibilityProperty: true }))
      throw new Error("Chart tooltip stayed visible after leaving the chart");

    return samples;
  } finally {
    root.unmount();
    node.remove();
  }
}

export async function ShortWorkspace() {
  return workspaceLayers(true);
}

export async function WorkspaceOverlays() {
  return workspaceLayers(false);
}

async function workspaceLayers(short) {
  const { Reply, Recording } = await import("../.ladle/playground/reply");
  const { NewChat } = await import("../.ladle/playground/new-chat");

  const { workspaceChats, inboxProjects } =
    await import("../.ladle/playground/inbox");

  const { AppCommandProvider } =
    await import("../src/components/commands/AppCommandProvider");

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });

  const chat = workspaceChats("pilot")[1];

  function WorkspaceControls() {
    const [open, setOpen] = useState(false);

    return (
      <QueryClientProvider client={client}>
        <AppCommandProvider>
          <button aria-label="New chat" onClick={() => setOpen(true)}>
            New chat
          </button>
          <NewChat
            open={open}
            project="Omnyo"
            projects={inboxProjects}
            scenario="pilot"
            onCreate={() => {}}
            onClose={() => setOpen(false)}
          />
          <div className="op-reply-footer">
            <Reply
              chat={chat}
              scenario="pilot"
              dispatch={() => {}}
              update={() => {}}
            />
          </div>
          <Recording chat={chat} />
        </AppCommandProvider>
      </QueryClientProvider>
    );
  }

  const host = document.body.appendChild(document.createElement("div"));
  host.style.cssText = "position:fixed;inset:0";
  const root = createRoot(host);
  const samples = [];

  async function panel(selector) {
    for (let i = 0; i < 100 && !document.querySelector(selector); i++)
      await nextFrame();
    await settle();
    const surface = document.querySelector(selector);

    if (!surface || host.contains(surface))
      throw new Error("Missing portaled workspace layer " + selector);
    samples.push(window.inspectGeometry(surface));

    return surface;
  }

  async function dismiss(surface) {
    surface.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );

    for (let i = 0; i < 80 && surface.isConnected; i++) await nextFrame();
    await settle();

    if (surface.isConnected) throw new Error("Workspace overlay did not close");
  }

  function open(selector) {
    const button = document.querySelector(selector);
    assertReachable(button);
    button.focus();
    button.click();
  }

  try {
    root.render(
      <TooltipProvider>
        <WorkspaceControls />
      </TooltipProvider>,
    );
    await settle();

    if (short) {
      open('[data-summary="Goal"]');
      const surface = await panel('[role="dialog"]');
      assertReachable(surface.querySelector("button"));
      await dismiss(surface);

      return samples;
    }

    for (const selector of [
      '[data-summary="Goal"]',
      'button[aria-label="Expand preview"]',
    ]) {
      const trigger = host.querySelector(selector);
      trigger.scrollIntoView({ block: "center" });
      await settle();
      open(selector);
      const surface = await panel('[role="dialog"]');
      assertReachable(surface.querySelector("button"));
      await dismiss(surface);
    }

    open('button[aria-label="New chat"]');
    const dialog = await panel(".nc-dialog");
    open('.nc-dialog button[aria-label="More chat options"]');
    const nested = await panel(".nc-menu");
    assertReachable(nested.querySelector("button"));
    await dismiss(nested);

    if (!dialog.isConnected) throw new Error("Dismissed both layers");
    await dismiss(dialog);

    return samples;
  } finally {
    root.unmount();
    host.remove();
  }
}

export async function Playground() {
  const { Preview } = await import("../.ladle/playground/preview");
  const host = document.body.appendChild(document.createElement("div"));

  host.style.cssText = "position:fixed;inset:0";
  const root = createRoot(host);
  const samples = [];

  try {
    root.render(
      <TooltipProvider>
        <Preview />
      </TooltipProvider>,
    );
    await settle();
    const menu = '[role="menu"]';

    for (const [selector, action, surface, text] of [
      ["[data-scene-projects]", "dropdown", menu, "Notebook"],
      ['[data-sidebar-thread-id="0"]', "context", menu, "Open chat"],
      [
        'button[aria-label="Profile"]',
        "popover",
        '[role="dialog"]',
        "Jamie Davis",
      ],
      [
        'button[aria-label="More chat actions"]',
        "dropdown",
        menu,
        "Unpin chat",
      ],
      ["[data-scene-model]", "dropdown", menu, "Gemini"],
      ["[data-scene-branch]", "hover", ".op-panel-padding", "origin/main"],
    ]) {
      const opener = host.querySelector(selector);
      assertReachable(opener);
      opener.focus();

      if (action === "context") {
        const { x, y } = opener.getBoundingClientRect();
        opener.dispatchEvent(
          new MouseEvent("contextmenu", {
            bubbles: true,
            cancelable: true,
            button: 2,
            clientX: x + 24,
            clientY: y + 8,
          }),
        );
      } else if (action === "popover") opener.click();
      else if (action === "hover") {
        opener.dispatchEvent(
          new PointerEvent("pointerover", {
            bubbles: true,
            pointerType: "mouse",
          }),
        );
      } else {
        opener.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            code: "Enter",
            bubbles: true,
            cancelable: true,
          }),
        );
      }

      const find = () =>
        Array.from(document.querySelectorAll(surface)).find(
          (el) => el.textContent.includes(text) && !host.contains(el),
        );

      for (let i = 0; i < 100 && !find(); i++) await nextFrame();
      await settle();
      const panel = find();

      if (!panel) throw new Error("Missing playground overlay for " + text);

      if (surface === menu)
        assertReachable(panel.querySelector('[role="menuitem"]'));
      samples.push(window.inspectGeometry(panel));
      panel.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          code: "Escape",
          cancelable: true,
          bubbles: true,
        }),
      );

      for (let i = 0; i < 80 && panel.isConnected; i++) await nextFrame();
      await settle();

      if (panel.isConnected) throw new Error("Escape did not dismiss " + text);
    }

    return samples;
  } finally {
    root.unmount();
    host.remove();
  }
}

export async function DevServerChips() {
  return [
    await measureServerOverlay(ProjectHeader, { compact: false, count: 2 }),
    await measureServerOverlay(ProjectHeader, { compact: false, count: 3 }),
    await measureServerOverlay(ProjectHeader, { compact: false, count: 1 }),
  ];
}

export async function DevServerHeader() {
  return [
    await measureServerOverlay(ProjectHeader, { compact: true, count: 3 }),
  ];
}

function ProjectHeader({ failed, onRetry, peer, children }) {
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
        width: peer || children ? 300 : 168,
        height: children ? 32 : 28,
        overflow: "clip",
        transform: "translateZ(0)",
      }}
    >
      <TooltipProvider delayDuration={0}>
        <ProjectActionsBarView
          menuOnly={new Set()}
          onMoveToMenu={() => {}}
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
        {children}
        {peer && (
          <ToolbarCardView
            threadId="fixture"
            open={open}
            setOpen={setOpen}
            card={{
              kind: "card",
              readiness: "absent",
              work: null,
              stale: false,
              view: {
                card: {
                  status: "done",
                  phase: "done",
                  goal: "Make action-item editing work",
                  headline,
                  facts: [],
                  deliverables: [],
                  proof: [],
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

export async function ContextMenus() {
  installPluginRuntime();
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);
  const client = new QueryClient();
  const media = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");

  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: undefined,
  });
  const samples = [];

  try {
    root.render(
      <QueryClientProvider client={client}>
        <PluginContext.Provider value="chat-topics">
          <TooltipProvider>
            {}
            <GlobalContextMenuHost eventRoot={node} />
            <div
              style={{
                position: "fixed",
                right: 8,
                bottom: 8,
                display: "flex",
                gap: 6,
                overflow: "clip",
                transform: "translateZ(0)",
              }}
            >
              <button type="button" id="surface-actions">
                Workspace
              </button>
              <ComposerToolbar enabled narrow={false}>
                <ComposerControl name="Model">
                  <button type="button" id="model-actions">
                    Model
                  </button>
                </ComposerControl>
              </ComposerToolbar>
              <VoiceInputButton
                type="button"
                id="voice-actions"
                warning={null}
                aria-label="Start voice input"
              >
                Mic
              </VoiceInputButton>
              <TaskManagerToggle />
            </div>
          </TooltipProvider>
        </PluginContext.Provider>
      </QueryClientProvider>,
    );
    await settle();

    for (const [selector, label, action] of [
      ["#surface-actions", "Omnyo actions", "Reload"],
      ["#model-actions", "Model controls", "Unpin Model"],
      ["#voice-actions", "Voice preferences", "System default"],
      [".ct-task-toggle", "Task Manager", "Show usage in sidebar"],
    ]) {
      const opener = node.querySelector(selector);
      assertReachable(opener);

      const restore =
        selector === ".ct-task-toggle"
          ? node.querySelector("#surface-actions")
          : opener;

      restore.focus();
      const bounds = opener.getBoundingClientRect();
      const clickX = bounds.right - 1;
      const clickY = bounds.bottom - 1;
      opener.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: clickX,
          clientY: clickY,
        }),
      );

      if (selector === "#voice-actions")
        await MicrophonePreferencesSplit.preload();

      const menu = () =>
        document.querySelector(
          '[data-omnyo-context-menu][aria-label="' + label + '"]',
        );

      for (let i = 0; i < 100 && !menu()?.textContent.includes(action); i++)
        await nextFrame();
      await settle();
      const panel = menu();

      if (
        !panel ||
        node.contains(panel) ||
        document.querySelectorAll("[data-omnyo-context-menu]").length !== 1
      )
        throw new Error("Missing or duplicate menu for " + label);

      const panelRect = panel.getBoundingClientRect();

      const distX = Math.min(
        Math.abs(panelRect.left - clickX),
        Math.abs(panelRect.right - clickX),
      );

      const distY = Math.min(
        Math.abs(panelRect.top - clickY),
        Math.abs(panelRect.bottom - clickY),
      );

      if (distX > 24 || distY > 24)
        throw new Error(
          `Menu for ${label} spawned away from pointer (${clickX},${clickY} vs ${panelRect.left},${panelRect.top})`,
        );

      const item = Array.from(
        panel.querySelectorAll('[role^="menuitem"]'),
      ).find((el) => el.textContent.includes(action));

      if (!item) throw new Error("Missing action " + action);
      item.scrollIntoView({ block: "nearest" });
      assertReachable(item);
      samples.push(window.inspectGeometry(panel));
      await escapeAndRestore(item, restore);
    }

    return samples;
  } finally {
    root.unmount();
    client.clear();
    node.remove();

    if (media) Object.defineProperty(navigator, "mediaDevices", media);
    else delete navigator.mediaDevices;
  }
}

async function checkProgressSummaries(root, node) {
  function renderPanels(blocking) {
    root.render(
      <div
        data-thread-window=""
        style={{
          position: "fixed",
          right: 12,
          bottom: 12,
          width: "min(804px, 100vw - 24px)",
          height: "min(330px, 100vh - 24px)",
          overflow: "clip",
          display: "flex",
          flexDirection: "column",
          justifyContent: "end",
        }}
      >
        <ComposerPanelsProvider blocking={blocking}>
          <ComposerChromeProvider>
            <ComposerPanel
              title="Glance"
              icon={<CompanionIcon className="size-3.5 shrink-0" />}
              summary="Checking the recording overlay"
            >
              Run summary
            </ComposerPanel>
            <ThreadGoalCard
              placement="composer"
              goal={{
                sourceSeq: 1,
                updatedAt: 1,
                status: "active",
                objective: "Polish the recording overlay",
                tokensUsed: 500,
                tokenBudget: null,
                timeUsedSeconds: 750,
              }}
              isExpanded={false}
              onExpandedChange={() => {}}
            />
            <ThreadTodoCard
              pendingTodos={{
                sourceSeq: 2,
                updatedAt: 1,
                items: [
                  {
                    id: "first",
                    status: "completed",
                    text: "Review the timer",
                  },
                  {
                    id: "next",
                    status: "in_progress",
                    text:
                      "Check very narrow widths with " +
                      "long-identifier".repeat(12),
                  },
                ],
              }}
            />
            <ComposerUnifiedStrip
              showPanelsSlot
              trailingAction={
                <MobileTwoTapArchiveButton onArchive={() => {}} />
              }
            />
          </ComposerChromeProvider>
        </ComposerPanelsProvider>
      </div>,
    );
  }

  renderPanels(false);
  await settle();
  const strip = node.querySelector("[data-composer-strip]");
  const goal = strip.querySelector('[data-panel-toggle="goal"]');
  const tasks = strip.querySelector('[data-panel-toggle="todos"]');
  const archive = strip.querySelector("[data-mobile-archive-button]");

  for (const width of [804, 456, 320, 260]) {
    strip.parentElement.style.width = `min(${width}px,100vw - 24px)`;
    await settle();

    for (const action of [
      goal,
      tasks,
      archive,
      strip.querySelector('[data-panel-toggle="Glance"]'),
    ])
      assertReachable(action);

    if (
      strip.scrollWidth > strip.clientWidth + 1 ||
      goal.offsetTop !== tasks.offsetTop
    )
      throw new Error(`Progress controls do not fit ${width}px`);

    if (
      goal.clientWidth >= 220 &&
      !goal.querySelector("[data-panel-summary]").getClientRects().length
    )
      throw new Error("Goal summary hidden in a wide pane");
  }

  tasks.focus();
  renderPanels(true);
  await settle();

  if (
    strip.querySelector('[data-panel-toggle="Glance"]') ||
    document.activeElement !== tasks
  )
    throw new Error("Blocking request displaced the focused checklist");
  assertReachable(goal);
  assertReachable(tasks);
  tasks.click();
  await settle();
  const body = strip.querySelector("[data-panel-body]");

  if (
    !body?.textContent.includes("long-identifier") ||
    body.scrollWidth > body.clientWidth + 1
  )
    throw new Error("Long task cannot be read in a split pane");
  assertReachable(tasks);
  await escapeAndRestore(body, tasks);
  renderPanels(false);
  await settle();
  assertReachable(strip.querySelector('[data-panel-toggle="Glance"]'));
}

async function checkComposerStrip(root, node) {
  root.render(
    <div
      data-follow-up-composer-anchor=""
      data-composer-prompt-visible=""
      style={{ position: "fixed", right: 12, bottom: 12, overflow: "clip" }}
    >
      <TooltipProvider>
        <ComposerPanelsProvider>
          <ComposerChromeProvider>
            <ComposerPanel
              title="Glance"
              icon={<CompanionIcon className="size-3.5 shrink-0" />}
              status={<span className="size-1.5 rounded-full bg-current" />}
            >
              Progress
            </ComposerPanel>
            <ComposerSuggestionCard
              animate={false}
              suggestion={{
                status: "none",
                reason: "Waiting for checks",
                onRequest() {},
                onDismiss() {},
              }}
            />
            <ComposerBannerBand>
              <ComposerUnifiedStrip
                showPanelsSlot
                trailingAction={
                  <MobileTwoTapArchiveButton onArchive={() => {}} />
                }
              />
            </ComposerBannerBand>
          </ComposerChromeProvider>
        </ComposerPanelsProvider>
      </TooltipProvider>
      <form
        data-promptbox=""
        className={promptBoxFrameClass(DOCKED_PROMPT_SURFACE)}
      >
        <input aria-label="Chat message" />
      </form>
    </div>,
  );
  await settle();
  const dock = node.querySelector("[data-follow-up-composer-anchor]");
  const prompt = dock.querySelector("[data-promptbox]");

  function assertFlatPrompt() {
    const style = getComputedStyle(prompt);

    if (
      style.boxShadow !== "none" ||
      style.backgroundColor !== "rgba(0, 0, 0, 0)"
    )
      throw new Error(
        "The editor painted a second frame below the composer strip",
      );
  }

  assertFlatPrompt();
  prompt.querySelector("input").focus();
  await settle();

  if (!prompt.matches(":focus-within"))
    throw new Error("Chat input did not receive focus");

  assertFlatPrompt();
  const strip = node.querySelector("[data-composer-strip]");
  const main = strip.querySelector("[data-composer-strip-main]");
  const archive = strip.querySelector("[data-mobile-archive-button]");
  const heading = main.querySelector("[aria-expanded]");
  const action = main.querySelector("[data-composer-suggestion-action]");
  const label = action.querySelector("[data-suggestion-action-label]");

  for (const width of [416, 296, 260]) {
    dock.style.width = `min(${width}px, 100vw - 24px)`;

    if (width === 260) archive.click();
    await settle();
    assertReachable(strip.querySelector("[data-panel-toggle]"));
    assertReachable(heading);
    assertReachable(archive);

    if (
      strip.scrollWidth > strip.clientWidth ||
      main.scrollWidth > main.clientWidth
    )
      throw new Error(`Composer strip overflow at ${width}px`);

    if (width !== 260) {
      assertReachable(action);
      assertReachable(main.querySelector('[aria-label="Dismiss suggestion"]'));

      if (getComputedStyle(label).display !== "none")
        throw new Error("Narrow suggestion action failed to switch to an icon");
    } else if (action.getClientRects().length) {
      throw new Error("Suggestion actions did not fold when Archive expanded");
    }
  }

  heading.click();
  await settle();

  const request = strip.querySelector(
    '[data-composer-strip-drawer] [aria-label="Suggest a reply anyway"]',
  );

  assertReachable(request);
  assertReachable(archive);
  request.focus();
  await escapeAndRestore(request, heading);
}

export async function ComposerControls() {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);

  try {
    root.render(
      <div
        data-follow-up-composer-anchor=""
        data-composer-prompt-visible=""
        style={{
          position: "fixed",
          right: 12,
          bottom: 12,
          width: "min(320px, 85vw)",
          overflow: "clip",
        }}
      >
        <ComposerPanelsProvider>
          <ComposerPanel title="Glance" icon={null}>
            Progress
          </ComposerPanel>
          <ComposerBannerBand>
            <ComposerPanelSlot />
          </ComposerBannerBand>
          <ComposerToolbar enabled narrow arranged>
            <div className="flex items-center" data-promptbox-action-row="">
              <ComposerLane side="left" />
              <ComposerLane side="right" />
              <ComposerPanel
                title="Dev servers"
                icon={null}
                trigger="2 servers"
              >
                <button type="button" className="p-2">
                  Open preview
                </button>
              </ComposerPanel>
              <ComposerControl name="Machine" fold>
                <button type="button" className="p-2" data-machine-option="">
                  Remote machine
                </button>
              </ComposerControl>
              <ComposerRailExtras>{null}</ComposerRailExtras>
            </div>
          </ComposerToolbar>
        </ComposerPanelsProvider>
      </div>,
    );
    await settle();
    const opener = node.querySelector("[data-panel-trigger]");
    const editor = node.querySelector("[data-follow-up-composer-anchor]");
    const glance = node.querySelector('[data-panel-toggle="Glance"]');
    assertReachable(glance);
    const row = glance.getBoundingClientRect();
    const box = editor.getBoundingClientRect();

    if (row.left !== box.left || row.right !== box.right || row.top !== box.top)
      throw new Error("Glance must fill the top row of the composer");

    glance.click();
    await settle();
    const expanded = glance.getBoundingClientRect();

    if (expanded.top !== row.top || expanded.bottom !== row.bottom)
      throw new Error("Expanding Glance moved the composer controls");
    glance.click();
    await settle();

    assertReachable(opener);
    opener.focus();
    opener.click();
    await settle();
    const panel = node.querySelector("[data-panel-body]");
    const preview = panel.querySelector("button");
    const title = node.querySelector("[data-panel-toggle]");
    assertReachable(preview);
    assertReachable(title);

    if (
      preview.getBoundingClientRect().bottom >
      title.getBoundingClientRect().top + 1
    )
      throw new Error("The server list did not expand above its title");

    const inline = window.inspectGeometry(
      node.querySelector("[data-composer-panels]"),
    );

    if (inline.issues.length) throw new Error(JSON.stringify(inline.issues));
    preview.focus();
    await escapeAndRestore(preview, opener);
    const more = node.querySelector('[aria-label="More composer controls"]');
    assertReachable(more);
    more.focus();
    more.click();

    for (
      let i = 0;
      i < 80 && !document.querySelector("[data-machine-option]");
      i++
    )
      await nextFrame();
    await settle();
    const machine = document.querySelector("[data-machine-option]");
    assertReachable(machine);

    const surface = machine.closest(
      "[data-persistent-drawer-content],[data-omnyo-portaled-overlay],[role=dialog]",
    );

    if (!surface) throw new Error("Machine picker did not move to More");
    const sample = window.inspectGeometry(surface);
    machine.focus();
    await escapeAndRestore(machine, more);
    assertReachable(more);

    await checkComposerStrip(root, node);
    await checkProgressSummaries(root, node);

    return [sample];
  } finally {
    root.unmount();
    node.remove();
  }
}

export async function ComposerGuide() {
  installPluginRuntime();
  const node = document.body.appendChild(document.createElement("div"));
  Object.assign(node.style, { position: "fixed", inset: "0" });
  const root = createRoot(node);
  const samples = [];

  try {
    for (const activeId of [
      "mention-provider",
      "composer-plus-menu",
      "composer-actions",
      null,
    ]) {
      root.render(
        <SurfaceMapContext.Provider
          value={{ activeId, setActiveId: () => {}, numberOf: () => 1 }}
        >
          <RealComposerAnnotated />
        </SurfaceMapContext.Provider>,
      );
      await settle();
      const panels = node.querySelectorAll("[data-guide-transient-for]");

      if (panels.length !== (activeId ? 1 : 0))
        throw new Error("Unexpected composer guide popover count");

      if (!activeId) continue;

      const panel = panels[0];

      if (
        panel.dataset.guideTransientFor !== activeId ||
        !panel.classList.contains("omnyo-glass-popover")
      )
        throw new Error("Missing glass popover for " + activeId);
      samples.push(window.inspectGeometry(panel));
    }

    return samples;
  } finally {
    root.unmount();
    node.remove();
  }
}

export async function HeaderInteraction() {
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

    if (
      !card()?.textContent.includes("Done") ||
      !card()?.textContent.includes("Action-item editing is ready")
    )
      throw new Error("Missing completed Glance card");

    // INVARIANT: Radix can retain the closed tooltip through its exit animation.
    for (let i = 0; i < 80 && status()?.dataset.state === "closed"; i++)
      await nextFrame();

    if (status())
      throw new Error(
        "Project Actions hint covered Glance, state " + status().dataset.state,
      );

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

    return [glance, error];
  } finally {
    root.unmount();
    node.remove();
  }
}

const strip = {
  position: "fixed",
  right: 12,
  bottom: 8,
  width: 144,
  height: 32,
  overflow: "clip",
  transform: "translateZ(0)",
};

export function Header() {
  return <ProjectHeader />;
}

function ChatMarkerRail() {
  const [client] = useState(() => new QueryClient());

  const rows = [
    "Review the draft and check that all the decisions and action items are included before we finish.",
    "Check the totals",
    "Show the changes",
  ].map((text, seq) =>
    conversationRow({ id: `prompt-${seq}`, seq, role: "user", text }),
  );

  return (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <div
          data-scroll-overlay=""
          className="fixed inset-0 flex items-center justify-end overflow-hidden p-3"
        >
          <ThreadTableOfContents
            threadId=""
            contextBoundarySeq={null}
            timelineRows={rows}
            hasOlderTimelineRows={false}
            loadOlderTimelineRows={() => {}}
          />
        </div>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export async function ChatMarker() {
  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);

  try {
    root.render(<ChatMarkerRail />);
    await settle();

    const slider = node.querySelector(
      '[role="slider"][aria-label="Chat position"]',
    );

    assertReachable(slider);
    slider.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
    );
    await settle();

    const tip = document.querySelector(
      '[data-omnyo-portaled-overlay][data-side="left"]',
    );

    if (
      !tip?.textContent.includes("Prompt 1 of 3") ||
      !tip.textContent.includes("Review the draft") ||
      node.contains(tip)
    )
      throw new Error("Missing portaled message preview");
    const geometry = window.inspectGeometry(tip);
    assertReachable(slider);
    slider.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
    await settle();

    if (tip.isConnected && tip.dataset.state !== "closed")
      throw new Error("Message preview stayed open after Escape");

    return [geometry];
  } finally {
    root.unmount();
    node.remove();
  }
}

export function ComposerStop() {
  return (
    <div style={strip}>
      <TooltipProvider delayDuration={0}>
        <PromptStopButton
          className="size-7"
          onStop={() => {}}
          hint={<span className="block">Running pnpm test</span>}
        />
      </TooltipProvider>
    </div>
  );
}

export function MachinePermission() {
  return (
    <div style={strip}>
      <TooltipProvider delayDuration={0}>
        <MachinePermissionPicker
          hostName="Build"
          value="full"
          disabled={false}
          onChange={() => {}}
        />
      </TooltipProvider>
    </div>
  );
}

export function InlinePreviewMenu() {
  return (
    <div style={strip}>
      <PreviewMenu openPreview={() => {}} pageUrl={new URL("about:blank")}>
        <button
          type="button"
          onClick={({ currentTarget }) => {
            const { left, top } = currentTarget.getBoundingClientRect();

            currentTarget.dispatchEvent(
              new MouseEvent("contextmenu", {
                bubbles: true,
                cancelable: true,
                clientX: left,
                clientY: top,
              }),
            );
          }}
        >
          Preview
        </button>
      </PreviewMenu>
    </div>
  );
}

export function MenubarSubmenu() {
  return (
    <div style={strip}>
      <Menubar value="file">
        <MenubarMenu value="file">
          <MenubarTrigger>File</MenubarTrigger>
          <MenubarContent>
            <MenubarSub open>
              <MenubarSubTrigger>Move to</MenubarSubTrigger>
              <MenubarSubContent data-test-menubar-sub="">
                <MenubarItem>First project</MenubarItem>
                <MenubarItem>Second project</MenubarItem>
              </MenubarSubContent>
            </MenubarSub>
          </MenubarContent>
        </MenubarMenu>
      </Menubar>
    </div>
  );
}

export function MachineHistory() {
  const [client] = useState(() => {
    const cache = new QueryClient({
      defaultOptions: { queries: { refetchOnMount: false, retry: false } },
    });

    const key = threadStartMachinesQueryKey("history");

    cache.setQueryData(hostsQueryKey(), [
      {
        id: "laptop",
        name: "MacBook Pro",
        platform: "darwin",
        status: "connected",
      },
    ]);
    cache.setQueryData(systemConfigQueryKey(), { primaryHostId: "laptop" });
    cache.setQueryData(
      [...key, "history"],
      [
        {
          sequence: 12,
          createdAt: 1798704451198,
          message: "Started on MacBook Pro because Mac Studio was full.",
        },
        {
          sequence: 4,
          createdAt: 1798704351198,
          message: "Idle on Mac Studio.",
        },
      ],
    );
    cache.setQueryData([...key, "idle"], {
      originHostId: "laptop",
      machines: [{ hostId: "studio", name: "Mac Studio", eligible: true }],
    });

    return cache;
  });

  return (
    <QueryClientProvider client={client}>
      <div style={strip}>
        <ThreadExecutionMachine threadId="history" hostId="laptop" />
      </div>
    </QueryClientProvider>
  );
}

export function ServiceRestart() {
  return (
    <div style={strip}>
      <ServiceRestartActions
        inUpdates
        hostName="Mac Pro"
        permissions={{
          launchAgentRepair: { pendingWhenIdle: true, activeThreadCount: 2 },
          launchAgentAttribution: { plistUpdatedPendingRestart: true },
        }}
        repairPhase="scheduled_when_idle"
        repairLaunchAgent={async () => {
          throw new Error("Escape must not restart the service");
        }}
      />
    </div>
  );
}

export function ReferenceDetails() {
  const [client] = useState(() => new QueryClient());

  return (
    <QueryClientProvider client={client}>
      <div style={{ ...strip, width: 220, height: 48 }}>
        <MessageReferences>
          <MarkdownPreview
            content="`feature/preview-links`"
            threadMentions={{ mentions: [], preserveSoftBreaks: false }}
          />
        </MessageReferences>
      </div>
    </QueryClientProvider>
  );
}

export function Picker() {
  return (
    <div style={strip}>
      <OptionPicker
        label="Test options"
        value="first"
        options={[
          { value: "first", label: "First" },
          { value: "second", label: "Second option" },
        ]}
        onChange={() => {}}
        contentClassName="fixture-picker"
      />
    </div>
  );
}

export function AntigravitySetup() {
  return (
    <div style={strip}>
      <AntigravityAccountDialog
        trigger={<button type="button">Add account</button>}
        machines={[
          { id: "one", name: "Workstation" },
          { id: "two", name: "Laptop" },
        ]}
        loadOverflow={async () => ["one", "two"]}
      />
    </div>
  );
}

export function Rename() {
  const controller = useRenameController();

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

export function Hover() {
  return (
    <div style={strip}>
      <HoverCard open>
        <HoverCardTrigger asChild>
          <button type="button">Preview</button>
        </HoverCardTrigger>
        <HoverCardContent data-test-hover="">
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

export function Selection({ activate }) {
  const [dismissed, setDismissed] = useState(false);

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
          label: "ActionWithAnUnbrokenLabelLongerThanTheAvailableWidth" + index,
          icon: null,
          pluginId: null,
          onSelect: () => activate(index),
        }))}
      />
    </div>
  );
}

export function Composer({ placement, activate }) {
  const composerRef = useRef(null);
  const popupRef = useRef(null);

  return (
    <div data-thread-window="" style={pane}>
      <div style={{ position: "absolute", inset: 12, overflow: "hidden" }}>
        <form
          ref={composerRef}
          style={{
            position: "absolute",
            left: 4,
            right: 4,
            [placement === "top" ? "bottom" : "top"]: 4,
            height: 48,
          }}
        >
          Composer
          <ComposerPopupHost
            composerRef={composerRef}
            popupRef={popupRef}
            open
            interactive={false}
            placement={placement}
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

export function RoomSkills({ activate }) {
  const anchor = useRef(null);

  function Results({ initialSkillQuery }) {
    return (
      <div data-room-skills="">
        {["check", "review", "cleanup"].map((name, index) => (
          <button
            key={name}
            type="button"
            style={{ display: "block", height: 36 }}
            onClick={() => activate(index)}
          >
            {initialSkillQuery}-{name}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div style={pane}>
      <div
        ref={anchor}
        style={{ position: "absolute", bottom: 8, left: 8, right: 8 }}
      >
        <textarea aria-label="Room message" />
        <RoomSkillPicker
          anchor={anchor}
          projectId="fixture"
          query="safe"
          contribution={{
            key: "skills",
            pluginId: "skill-discovery",
            popup: {
              id: "find-skills",
              label: "Find skills",
              component: Results,
            },
          }}
          onInsert={() => {}}
          onClose={() => {}}
        />
      </div>
    </div>
  );
}

export async function Canvas() {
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

  await escapeAndRestore(button, trigger);
  assertReachable(trigger);
  await escapeAndRestore(trigger, opener);
  assertReachable(opener);

  return [parent, { ...samples[0], medianMs: times[10], p95Ms: times[19] }];
}

export function OnboardingAutomationsProject() {
  return (
    <div
      style={{
        position: "fixed",
        left: 28,
        top: 10,
        width: 320,
        height: 120,
        overflow: "clip",
        transform: "translateZ(0)",
      }}
    >
      <AutomationsStep
        projects={[
          { id: "proj_1", name: "omnyo" },
          { id: "proj_2", name: "mailwerk" },
        ]}
        projectId="proj_1"
        agentName="Claude Code"
        starters={[]}
        sentry={{ status: "hidden" }}
        contentFeedQueued={false}
        onSelectProject={() => {}}
        onToggleStarter={() => {}}
        onToggleSentrySetup={() => {}}
        onToggleContentFeed={() => {}}
      />
    </div>
  );
}

export function OnboardingAutomationsModel() {
  return (
    <div
      style={{
        position: "fixed",
        left: 16,
        right: 16,
        top: 10,
        bottom: 10,
        overflow: "clip",
        transform: "translateZ(0)",
      }}
    >
      <AutomationsStep
        projects={[{ id: "proj_1", name: "omnyo" }]}
        projectId="proj_1"
        agentName="Claude Code"
        modelOptions={[
          { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6" },
          { id: "claude-opus-4-6", label: "Claude Opus 4.6" },
        ]}
        selectedModel="claude-sonnet-4-6"
        onSelectModel={() => {}}
        starters={[]}
        sentry={{ status: "hidden" }}
        contentFeedQueued={false}
        onSelectProject={() => {}}
        onToggleStarter={() => {}}
        onToggleSentrySetup={() => {}}
        onToggleContentFeed={() => {}}
      />
    </div>
  );
}

export function OnboardingSlackImport() {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);

  return (
    <div style={strip}>
      <button
        ref={triggerRef}
        type="button"
        aria-label="Open Slack import"
        onClick={() => setOpen(true)}
      >
        Import from Slack
      </button>
      <OnboardingSlackImportDialog
        open={open}
        onOpenChange={setOpen}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          triggerRef.current?.focus();
        }}
      >
        <div>
          <p>Upload a Slack export archive</p>
          <button type="button">Select export</button>
        </div>
      </OnboardingSlackImportDialog>
    </div>
  );
}

export function SkillWorkspacePicker() {
  const [workspace, setWorkspace] = useState({
    projectId: "project",
    environmentId: null,
  });

  const [provider, setProvider] = useState("");
  const [scope, setScope] = useState("");

  return (
    <div style={strip}>
      <WorkspacePicker
        state={{
          workspace,
          setWorkspace,
          projectList: [{ id: "project", name: "Test workspace" }],
          environmentList: [],
          sources: [{ provider: null, scope: "omnyo-project" }],
          reload: () => {},
        }}
        destinationLocked={false}
        provider={provider}
        scope={scope}
        providerLabel={() => "Shared"}
        scopeLabel={() => "Project"}
        providerFilter={setProvider}
        scopeFilter={setScope}
      />
    </div>
  );
}

export function CustomizerFolderPicker() {
  const [value, setValue] = useState("omnyo-main");

  return (
    <div style={strip}>
      <FolderPicker
        variant="field"
        value={value}
        onChange={setValue}
        targets={[
          {
            id: "omnyo-main",
            projectId: "proj-omnyo",
            projectName: "Omnyo",
            hostId: "host-mac",
            hostName: "Mac Pro",
            path: "/Users/alex/projects/omnyo",
            name: "omnyo",
            isWorktree: false,
            branchName: "main",
          },
          {
            id: "paraspeech-main",
            projectId: "proj-ps",
            projectName: "Paraspeech",
            hostId: "host-mac",
            hostName: "Mac Pro",
            path: "/Users/alex/projects/paraspeech",
            name: "paraspeech",
            isWorktree: false,
          },
          {
            id: "omnyo-wt",
            projectId: "proj-omnyo",
            projectName: "Omnyo",
            hostId: "host-mac",
            hostName: "Mac Pro",
            path: "/Users/alex/worktrees/omnyo/feat-picker",
            name: "feat-picker",
            isWorktree: true,
            branchName: "feat/picker",
          },
        ]}
      />
    </div>
  );
}

export async function StateMachineUpgradeDialog() {
  installPluginRuntime();
  const runtime = globalThis.__omnyoPluginRuntime;
  const previous = runtime.pluginSdkApp;

  runtime.pluginSdkApp = {
    ...previous,
    useRpc: () => ({ call: async () => ({ ok: true, value: {} }) }),
    useRealtime: () => {},
    useRealtimeConnectionState: () => "connected",
    experimental_useAppNavigate: () => ({
      toPluginPanel: () => {},
      toThread: () => {},
    }),
  };

  const fixtureInstance = {
    machineId: "mch_fixture",
    instanceId: "ins_fixture_v2",
    versionNumber: 2,
    lifecycle: "running",
    controlRevision: 0,
    unknownOutcomes: [],
    steps: [],
    context: [],
    definition: { states: [] },
  };

  function Harness() {
    const [open, setOpen] = useState(false);

    return (
      <div
        style={{
          position: "fixed",
          left: 28,
          top: 10,
          width: 180,
          height: 32,
          overflow: "clip",
          transform: "translateZ(0)",
        }}
      >
        <QueryProvider>
          <button
            id="open-upgrade-dialog"
            type="button"
            onClick={() => setOpen(true)}
          >
            Switch to v3…
          </button>
          {open ? (
            <UpgradeInstanceDialog
              instance={fixtureInstance}
              latestVersionId="ver_3"
              latestVersionNumber={3}
              onClose={() => {
                setOpen(false);
                requestAnimationFrame(() =>
                  document.querySelector("#open-upgrade-dialog")?.focus(),
                );
              }}
            />
          ) : null}
        </QueryProvider>
      </div>
    );
  }

  const node = document.body.appendChild(document.createElement("div"));
  const root = createRoot(node);

  try {
    root.render(<Harness />);
    await settle();
    const opener = node.querySelector("#open-upgrade-dialog");
    assertReachable(opener);
    opener.focus();
    opener.click();

    const findBody = () => document.querySelector("[data-stm-upgrade-dialog]");

    for (let i = 0; i < 80 && !findBody(); i++) await nextFrame();
    await settle();
    const element = findBody();

    const surface = element?.closest(
      "[data-omnyo-portaled-overlay],dialog[open],[popover]:popover-open,[aria-modal=true]",
    );

    if (
      !surface ||
      node.contains(surface) ||
      !surface.textContent?.includes("Switch to v3?")
    )
      throw new Error("Missing portaled StateMachineUpgradeDialog");

    const buttons = Array.from(surface.querySelectorAll("button"));
    const cancel = buttons.find((btn) => btn.textContent?.includes("Cancel"));

    const confirm = buttons.find((btn) =>
      btn.textContent?.includes("Switch to v3"),
    );

    assertReachable(cancel);
    assertReachable(confirm);

    const sample = window.inspectGeometry(surface);

    if (
      sample.issues.length ||
      !sample.panels ||
      !sample.texts ||
      sample.actions < 2
    )
      throw new Error(
        "Missing geometry on StateMachineUpgradeDialog " +
          JSON.stringify(sample),
      );

    await escapeAndRestore(element, opener);
    assertReachable(opener);

    return [sample];
  } finally {
    runtime.pluginSdkApp = previous;
    root.unmount();
    node.remove();
  }
}
