// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render as renderComponent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode, Ref } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createThreadComposerDetails,
  ThreadDetailHeader,
} from "./ThreadDetailHeader";
import { PANE_MENU_GROUP } from "./thread-header-menu-items";
import { PaneContext, type PaneContextValue } from "./PaneContext";
import { ThreadTitleMentionResourcesProvider } from "@/components/thread/ThreadTitleMentions";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { sdk } from "@/lib/sdk";
import { createOmnyoDesktopApi } from "@/test/omnyo-desktop-test-utils";
import { AppCommandProvider } from "@/components/commands/AppCommandProvider";
import {
  ThreadActionCollectors,
  resetThreadActionRegistryForTest,
} from "@/lib/thread-actions/thread-action-registry";
import type { ThreadDetailHeaderActionsMenuArgs } from "./ThreadDetailHeader";
import { createQueryClientTestHarness } from "@/test/queryClientTestHarness";
import {
  environmentQueryKey,
  hostsQueryKey,
  sidebarNavigationQueryKey,
  threadQueryKey,
} from "@/hooks/queries/query-keys";
import { sharingVisibilityQueryKey } from "@/hooks/cache-owners/sharing-cache-owner";
import { teamMeQueryKey } from "@/hooks/cache-owners/team-cache-owner";
import { makeThreadResponse } from "@/test/fixtures/thread-responses";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { makeEnvironment, makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { TooltipProvider } from "@omnyo/shared-ui/tooltip";
import type { WorkspaceCheckoutDisplay } from "@/lib/workspace-checkout-display";
import { MemoryRouter } from "react-router-dom";
import { PluginThreadHeaderActions } from "@/components/plugin/PluginThreadHeaderActions";
import {
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import { makePluginRegistrationSet } from "@/test/fixtures/plugins";

const queryHarness = createQueryClientTestHarness();

function render(ui: ReactNode) {
  return renderComponent(<TooltipProvider>{ui}</TooltipProvider>, {
    wrapper: queryHarness.wrapper,
  });
}

const mocks = vi.hoisted(() => ({
  copyToClipboardWithToast: vi.fn(async () => true),
  providers: [] as { id: string; displayName: string }[],
  renameThreadAsync: vi.fn(),
  requestArchive: vi.fn(),
  unarchiveThread: vi.fn(),
}));

vi.mock("@/lib/clipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/clipboard")>()),
  copyToClipboardWithToast: mocks.copyToClipboardWithToast,
}));

vi.mock("@/lib/thread-actions/thread-actions-context", () => ({
  useThreadActions: () => ({
    renameThreadAsync: mocks.renameThreadAsync,
    requestArchive: mocks.requestArchive,
    unarchiveThread: mocks.unarchiveThread,
  }),
}));

vi.mock("@/components/layout/AppPageHeader", () => ({
  HEADER_ICON_BUTTON_CLASS: "header-icon-button",
  HEADER_PANE_ACTION_ICON_BUTTON_CLASS: "header-pane-action-button",
  AppPageHeader: ({
    actions,
    center,
    className,
    headerRef,
  }: {
    actions?: ReactNode;
    center?: ReactNode;
    className?: string;
    headerRef?: Ref<HTMLElement>;
  }) => (
    <header ref={headerRef} className={className}>
      <div data-testid="header-center">{center}</div>
      <div data-testid="header-actions">{actions}</div>
    </header>
  ),
}));

const viewportState = vi.hoisted(() => ({
  isCompactViewport: false,
  isPointerCoarse: false,
  isNarrowWindow: false,
  titleBarHostsChrome: false,
}));

vi.mock("@omnyo/shared-ui/hooks/use-media-query", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@omnyo/shared-ui/hooks/use-media-query")
  >()),
  useMediaQuery: () => viewportState.isNarrowWindow,
}));

vi.mock("@/hooks/queries/system-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/queries/system-queries")>()),
  useSystemProviders: () => ({ data: mocks.providers }),
  useSystemConfig: () => ({
    data: {
      keybindings: [
        {
          command: "thread.rename",
          desktopOnly: false,
          shortcut: {
            key: "r",
            mod: true,
            meta: false,
            control: false,
            alt: false,
            shift: true,
          },
          when: { all: ["mainSurface"], none: ["modalOpen"] },
        },
      ],
    },
  }),
}));

vi.mock("@omnyo/shared-ui/hooks/use-compact-viewport", () => ({
  useIsCompactViewport: () => viewportState.isCompactViewport,
}));

vi.mock("@omnyo/shared-ui/hooks/use-pointer-coarse", () => ({
  usePointerCoarse: () => viewportState.isPointerCoarse,
}));

const THREAD_ID = "thr_header";

const PANE_CONTEXT: PaneContextValue = {
  paneId: "main",
  isFocused: true,
  isSplitPane: false,
  onRequestClose: null,
  isMaximized: false,
  onToggleMaximize: null,
  isBoundedPane: false,
  isTopRow: true,
  ownsWindowTopLeft: true,
  navigateInPane: vi.fn(),
};

afterEach(() => {
  cleanup();
  queryHarness.queryClient.clear();
  resetThreadActionRegistryForTest();
  viewportState.isCompactViewport = false;
  viewportState.isPointerCoarse = false;
  viewportState.isNarrowWindow = false;
  viewportState.titleBarHostsChrome = false;
  document.body.replaceChildren();
  mocks.renameThreadAsync.mockReset();
  mocks.copyToClipboardWithToast.mockClear();
  mocks.providers = [];
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.removeItem("omnyo.sidebar.scope");
  delete window.omnyoDesktop;
});

describe("ThreadDetailHeader", () => {
  describe("context chip", () => {
    const branchCheckout: WorkspaceCheckoutDisplay = {
      copyErrorMessage: "Failed to copy branch name",
      copyLabel: "Copy branch name",
      copySuccessMessage: "Branch name copied",
      copyValue: "omnyo/footer-move",
      label: "omnyo/footer-move",
      rowLabel: "Branch",
      title: "Copy branch name: omnyo/footer-move",
    };

    function seedThread() {
      mocks.providers = [{ id: "codex", displayName: "Codex" }];
      queryHarness.queryClient.setQueryData(
        threadQueryKey(THREAD_ID),
        makeThreadResponse({
          id: THREAD_ID,
          projectId: "proj_meta",
          providerId: "codex",
          environmentId: "env_meta",
        }),
      );
      queryHarness.queryClient.setQueryData(
        sidebarNavigationQueryKey(),
        makeSidebarBootstrapResponse({
          projects: [
            makeProjectWithThreadsResponse({ id: "proj_meta", name: "Omnyo" }),
          ],
        }),
      );
      queryHarness.queryClient.setQueryData(
        environmentQueryKey("env_meta"),
        makeEnvironment({
          id: "env_meta",
          hostId: "host_meta",
          path: "/workspace/omnyo",
        }),
      );
    }

    function renderHeader({
      checkout,
      environmentLabel,
      status = "connected",
    }: {
      checkout?: WorkspaceCheckoutDisplay;
      environmentLabel?: string;
      status?: "connected" | "disconnected";
    }) {
      const details = createThreadComposerDetails({
        checkout,
        environmentLabel,
        threadId: THREAD_ID,
        host: makeHost({ id: "host_meta", name: "Mac Studio", status }),
      });

      render(
        <TooltipProvider delayDuration={0}>
          <PaneContext.Provider value={PANE_CONTEXT}>
            {details.content}
          </PaneContext.Provider>
        </TooltipProvider>,
      );

      return details.machineId;
    }

    function openDetails() {
      fireEvent.click(screen.getByTestId("thread-composer-context"));

      const meta = screen.getByTestId("thread-composer-meta");

      return [...meta.querySelectorAll("dt")].map((term) => [
        term.textContent,
        term.nextElementSibling?.textContent,
      ]);
    }

    it("shows only the branch in the bar and lists agent, environment and creation time in its popover", () => {
      seedThread();
      expect(
        renderHeader({
          checkout: branchCheckout,
          environmentLabel: "Mac Studio",
        }),
      ).toBeNull();

      const chip = screen.getByTestId("thread-composer-context");
      expect(chip.textContent).toBe("omnyo/footer-move");
      expect(chip.querySelector('[data-icon="GitBranch"]')).not.toBeNull();
      expect(screen.queryByTestId("thread-composer-meta")).toBeNull();

      const rows = openDetails();

      expect(rows.slice(0, 3)).toEqual([
        ["Branch", "omnyo/footer-move"],
        ["Agent", "Codex"],
        ["Environment", "Mac Studio"],
      ]);
      expect(rows.at(-1)?.[0]).toBe("Created");
      expect(rows[3]).toEqual(["Folder", "/workspace/omnyo"]);
      expect(rows).toHaveLength(5);
    });

    it("returns focus on Escape without a desktop chat details exit animation", async () => {
      seedThread();
      renderHeader({});
      const chip = screen.getByTestId("thread-composer-context");
      chip.focus();
      openDetails();

      const dialog = screen
        .getByTestId("thread-composer-meta")
        .closest('[role="dialog"]');

      expect(
        dialog?.classList.contains("data-[state=closed]:animate-none!"),
      ).toBe(true);
      fireEvent.keyDown(document, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByTestId("thread-composer-meta")).toBeNull(),
      );
      await waitFor(() => expect(document.activeElement).toBe(chip));
    });

    it("keeps the connected default machine name available to assistive technology and in details", () => {
      seedThread();
      queryHarness.queryClient.setQueryData(hostsQueryKey(false), [
        makeHost({ id: "host_meta", name: "Mac Studio", status: "connected" }),
      ]);
      renderHeader({});

      const chip = screen.getByRole("button", {
        name: "Mac Studio, chat details",
      });

      expect(chip.textContent).toBe("");
      expect(chip.querySelector('[data-icon="Laptop"]')).toBeTruthy();
      expect(openDetails()).toContainEqual(["Environment", "Mac Studio"]);
    });

    it("keeps a different machine named in the bar when there is no checkout", () => {
      queryHarness.queryClient.setQueryData(hostsQueryKey(false), [
        makeHost({ id: "local", name: "MacBook", status: "connected" }),
      ]);
      seedThread();
      expect(renderHeader({})).toBe("host_meta");

      const chip = screen.getByTestId("thread-composer-context");
      expect(chip.textContent).toBe("Mac Studio");
      expect(chip.querySelector('[data-icon="Laptop"]')).not.toBeNull();
      expect(openDetails().map(([label]) => label)).toEqual([
        "Agent",
        "Environment",
        "Connection",
        "Folder",
        "Created",
      ]);
    });

    it("includes the execution status when the environment label is the machine", () => {
      seedThread();
      expect(
        renderHeader({
          environmentLabel: "Mac Studio",
          status: "disconnected",
        }),
      ).toBe("host_meta");
      expect(openDetails()).toContainEqual(["Connection", "Disconnected"]);
    });

    it("keeps a distinct environment separate from the machine", () => {
      seedThread();
      expect(renderHeader({ environmentLabel: "Worktree" })).toBeNull();
      expect(screen.getByTestId("thread-composer-context").textContent).toBe(
        "Worktree",
      );
    });

    it("copies the branch name from the popover", () => {
      seedThread();
      renderHeader({ checkout: branchCheckout, environmentLabel: "Worktree" });
      openDetails();

      fireEvent.click(screen.getByRole("button", { name: "Copy branch name" }));

      expect(mocks.copyToClipboardWithToast).toHaveBeenCalledExactlyOnceWith(
        "omnyo/footer-move",
        {
          successMessage: "Branch name copied",
          errorMessage: "Failed to copy branch name",
        },
      );
    });

    it("offers no copy action for a checkout it cannot copy", () => {
      seedThread();
      renderHeader({
        checkout: {
          copyErrorMessage: null,
          copyLabel: null,
          copySuccessMessage: null,
          copyValue: null,
          label: "detached HEAD",
          rowLabel: "Checkout",
          title: "Detached HEAD",
        },
        environmentLabel: "Worktree",
      });

      expect(openDetails()[0]).toEqual(["Checkout", "detached HEAD"]);
      expect(
        within(screen.getByTestId("thread-composer-meta")).queryByRole(
          "button",
        ),
      ).toBeNull();
    });
  });

  it("marks the open thread with a Shelved badge only while it is shelved", async () => {
    queryHarness.queryClient.setQueryData(
      threadQueryKey(THREAD_ID),
      makeThreadResponse({ id: THREAD_ID, shelvedAt: 5 }),
    );
    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Shelved chat"
        />
      </PaneContext.Provider>,
    );

    expect(await screen.findByText("Shelved")).toBeTruthy();
    queryHarness.queryClient.setQueryData(
      threadQueryKey(THREAD_ID),
      makeThreadResponse({ id: THREAD_ID, shelvedAt: null }),
    );
    await waitFor(() => expect(screen.queryByText("Shelved")).toBeNull());
  });

  it("keeps the desktop header toggle visible in place while the right panel is open", () => {
    const onToggle = vi.fn();

    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen
          onToggleSecondaryPanel={onToggle}
          threadId={THREAD_ID}
          threadTitle="Panel state"
        />
      </PaneContext.Provider>,
    );

    expect(
      screen.queryByRole("button", { name: "Show right panel" }),
    ).toBeNull();
    const hideButton = screen.getByRole("button", { name: "Hide right panel" });
    expect(hideButton.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(hideButton);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("retains the compact trigger while the open shelf hides page actions", () => {
    viewportState.isCompactViewport = true;

    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Panel state"
        />
      </PaneContext.Provider>,
    );

    const trigger = screen.getByRole("button", {
      name: "Hide right panel",
    });

    expect(trigger.closest("[data-thread-header-pane-actions]")).not.toBeNull();
  });

  it.each([
    { expectedIcon: "PanelRight", isCompactViewport: true },
    { expectedIcon: "PanelRight", isCompactViewport: false },
  ])(
    "shows the $expectedIcon glyph on the right-panel trigger",
    ({ expectedIcon, isCompactViewport }) => {
      viewportState.isCompactViewport = isCompactViewport;

      render(
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle="Panel state"
          />
        </PaneContext.Provider>,
      );

      const showButton = screen.getByRole("button", {
        name: "Show right panel",
      });

      expect(
        showButton.querySelector(`[data-icon="${expectedIcon}"]`),
      ).not.toBeNull();
    },
  );

  it("shows Pane menu, Close pane, and the open right-panel toggle in a split header while its panel is open", () => {
    render(
      <PaneContext.Provider
        value={{
          ...PANE_CONTEXT,
          isSplitPane: true,
          onRequestClose: vi.fn(),
        }}
      >
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Split panel state"
        />
      </PaneContext.Provider>,
    );

    expect(screen.getByRole("button", { name: "Pane menu" })).not.toBeNull();
    expect(screen.getByRole("button", { name: "Close pane" })).not.toBeNull();
    expect(screen.queryByRole("button", { name: /Maximize pane/ })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Show right panel" }),
    ).toBeNull();
    const hideButton = screen.getByRole("button", { name: "Hide right panel" });
    expect(hideButton.getAttribute("aria-expanded")).toBe("true");
  });

  it.each([
    { label: "narrow split panes", isSplitPane: true, withDrag: true },
    {
      label: "narrow single-pane desktop headers",
      isSplitPane: false,
      withDrag: false,
    },
  ])(
    "moves secondary controls into overflow for $label",
    ({ isSplitPane, withDrag }) => {
      queryHarness.queryClient.setQueryData(
        threadQueryKey(THREAD_ID),
        makeThreadResponse({ id: THREAD_ID }),
      );
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        bottom: 40,
        height: 40,
        left: 0,
        right: 360,
        top: 0,
        width: 360,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const paneContext: PaneContextValue = {
        ...PANE_CONTEXT,
        isFocused: true,
        isSplitPane,
        beginPaneDrag: withDrag ? vi.fn() : undefined,
      };

      render(
        <PaneContext.Provider value={paneContext}>
          <ThreadDetailHeader
            actionsMenu={({ includeResponsiveActions }) => (
              <>
                <span>Thread menu</span>
                {includeResponsiveActions ? (
                  <span>Responsive menu actions</span>
                ) : null}
              </>
            )}
            isSecondaryPanelOpen={false}
            onClosePane={isSplitPane ? vi.fn() : undefined}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle="Narrow header"
            workspaceOpenButton={<button>Open workspace</button>}
          />
        </PaneContext.Provider>,
      );

      expect(screen.queryByText("Open workspace")).toBeNull();
      expect(screen.getByText("Thread menu")).not.toBeNull();
      expect(screen.getByText("Responsive menu actions")).not.toBeNull();
      expect(screen.queryByRole("button", { name: "Archive chat" })).toBeNull();

      if (isSplitPane) {
        const closePane = screen.getByRole("button", { name: "Close pane" });
        expect(closePane.classList).toContain("header-icon-button");
        expect(closePane.classList).not.toContain("header-pane-action-button");

        const closeIcon = closePane.querySelector(
          '[data-icon="CloseThreadPane"]',
        );

        expect(closeIcon).not.toBeNull();
        expect(closeIcon?.querySelectorAll("path")).toHaveLength(1);
        expect(closeIcon?.querySelector("path")?.getAttribute("d")).toContain(
          "M18 6L6.00081 17.9992",
        );
      }
    },
  );

  it("measures the header directly instead of an enclosing wide split-pane wrapper", () => {
    queryHarness.queryClient.setQueryData(
      threadQueryKey(THREAD_ID),
      makeThreadResponse({ id: THREAD_ID }),
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const width = this.tagName === "HEADER" ? 360 : 840;

        return {
          bottom: 40,
          height: 40,
          left: 0,
          right: width,
          top: 0,
          width,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        };
      },
    );

    render(
      <div data-split-pane-id="pane-with-inspector">
        <PaneContext.Provider
          value={{
            ...PANE_CONTEXT,
            isFocused: true,
            isSplitPane: true,
            beginPaneDrag: vi.fn(),
          }}
        >
          <ThreadDetailHeader
            actionsMenu={({ includeResponsiveActions }) => (
              <>
                <span>Thread menu</span>
                {includeResponsiveActions ? (
                  <span>Responsive menu actions</span>
                ) : null}
              </>
            )}
            isSecondaryPanelOpen
            onClosePane={vi.fn()}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle="Narrow beside inspector"
            workspaceOpenButton={<button>Open workspace</button>}
          />
        </PaneContext.Provider>
      </div>,
    );

    expect(screen.queryByText("Open workspace")).toBeNull();
    expect(screen.getByText("Responsive menu actions")).not.toBeNull();
    expect(screen.queryByRole("button", { name: "Archive chat" })).toBeNull();
  });

  it.each([
    { label: "wide split panes", isSplitPane: true, withDrag: true },
    {
      label: "wide single-pane desktop headers",
      isSplitPane: false,
      withDrag: false,
    },
  ])(
    "keeps responsive controls inline and out of the menu for $label",
    ({ isSplitPane, withDrag }) => {
      queryHarness.queryClient.setQueryData(
        threadQueryKey(THREAD_ID),
        makeThreadResponse({ id: THREAD_ID }),
      );
      vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
        bottom: 40,
        height: 40,
        left: 0,
        right: 720,
        top: 0,
        width: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      const paneContext: PaneContextValue = {
        ...PANE_CONTEXT,
        isFocused: true,
        isSplitPane,
        beginPaneDrag: withDrag ? vi.fn() : undefined,
      };

      render(
        <PaneContext.Provider value={paneContext}>
          <ThreadDetailHeader
            actionsMenu={({ includeResponsiveActions }) => (
              <>
                <span>Thread menu</span>
                {includeResponsiveActions ? (
                  <span>Responsive menu actions</span>
                ) : null}
              </>
            )}
            isSecondaryPanelOpen={false}
            onClosePane={isSplitPane ? vi.fn() : undefined}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle="Wide header"
            workspaceOpenButton={<button>Open workspace</button>}
          />
        </PaneContext.Provider>,
      );

      expect(screen.getByText("Open workspace")).not.toBeNull();
      expect(screen.getByText("Thread menu")).not.toBeNull();
      expect(screen.queryByText("Responsive menu actions")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Archive chat" }),
      ).not.toBeNull();
    },
  );

  it("merges the pane rows into the one thread menu and drops the split button and seams", () => {
    const menuArgs: { current: ThreadDetailHeaderActionsMenuArgs | null } = {
      current: null,
    };

    const onSplitRight = vi.fn();
    const onClosePane = vi.fn();

    render(
      <PaneContext.Provider
        value={{
          ...PANE_CONTEXT,
          isSplitPane: true,
          beginPaneDrag: vi.fn(),
          onSplitRight,
          canSplitRight: false,
          onRequestClose: vi.fn(),
        }}
      >
        <ThreadDetailHeader
          actionsMenu={(args) => {
            menuArgs.current = args;

            return <button type="button">Thread actions</button>;
          }}
          isSecondaryPanelOpen={false}
          onClosePane={onClosePane}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Merged menu"
        />
      </PaneContext.Provider>,
    );

    expect(screen.queryByRole("button", { name: "Pane menu" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Split right" })).toBeNull();
    expect(screen.queryByTestId("pane-split-right-button")).toBeNull();
    expect(screen.getByRole("button", { name: "Close pane" })).not.toBeNull();

    const paneActions = document.querySelector(
      "[data-thread-header-pane-actions]",
    );

    expect(paneActions?.className).not.toContain("before:");
    expect(paneActions?.querySelector('[aria-hidden="true"].w-px')).toBeNull();

    const paneItems = menuArgs.current?.paneItems ?? [];

    expect(paneItems.map(({ group, action }) => [group, action.label])).toEqual(
      [
        [PANE_MENU_GROUP, "New chat beside"],
        [PANE_MENU_GROUP, "Close pane"],
      ],
    );
    expect(paneItems[0]?.action.disabled).toBe(true);
    void paneItems[1]?.action.run({ requestRename: vi.fn() });
    expect(onClosePane).toHaveBeenCalledOnce();
  });

  it("keeps the pane menu, renamed to New chat beside, when there is no thread menu and forwards custom onClosePane", () => {
    const onSplitRight = vi.fn();
    const contextClose = vi.fn();
    const customClose = vi.fn();

    render(
      <PaneContext.Provider
        value={{
          ...PANE_CONTEXT,
          isSplitPane: true,
          onSplitRight,
          onRequestClose: contextClose,
        }}
      >
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onClosePane={customClose}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Pane menu only"
        />
      </PaneContext.Provider>,
    );

    const paneMenu = screen.getByRole("button", { name: "Pane menu" });
    expect(paneMenu.classList).toContain("header-icon-button");
    fireEvent.pointerDown(paneMenu, { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "New chat beside" }));
    expect(onSplitRight).toHaveBeenCalledOnce();
    expect(screen.queryByRole("menuitem", { name: "Split right" })).toBeNull();

    fireEvent.pointerDown(paneMenu, { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: "Close pane" }));
    expect(customClose).toHaveBeenCalledOnce();
    expect(contextClose).not.toHaveBeenCalled();
  });

  it("shows each split pane's own panel toggle, not only the last pane's", () => {
    const onToggle = vi.fn();

    render(
      <PaneContext.Provider
        value={{
          ...PANE_CONTEXT,
          isSplitPane: true,
          onRequestClose: vi.fn(),
        }}
      >
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={onToggle}
          threadId={THREAD_ID}
          threadTitle="Left pane"
        />
      </PaneContext.Provider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show right panel" }));
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it("lets the split title truncate and hides companion and plugin chips in thin headers", () => {
    render(
      <PaneContext.Provider
        value={{ ...PANE_CONTEXT, isSplitPane: true, beginPaneDrag: vi.fn() }}
      >
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          pluginActions={<button type="button">Plugin chip</button>}
          threadId={THREAD_ID}
          threadTitle="A long split pane title"
        />
      </PaneContext.Provider>,
    );

    expect(screen.getByTestId("thread-header-title").classList).toContain(
      "truncate",
    );
    expect(
      screen
        .getByText("Plugin chip")
        .closest("[data-thread-header-workflow-actions]")?.classList,
    ).toContain("@max-[26rem]/page-header:hidden");
  });

  it("renders serialized mentions in the thread title as pills", () => {
    const { container } = render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Review @docs/foo.test.ts with @thread:thr_worker"
        />
      </PaneContext.Provider>,
    );

    expect(screen.getByTitle("docs/foo.test.ts")).not.toBeNull();
    expect(screen.getByText("thr_worker")).not.toBeNull();
    expect(
      container.querySelectorAll('[data-prompt-mention="true"]'),
    ).toHaveLength(2);
    expect(screen.queryByText("@thread:thr_worker")).toBeNull();
  });

  it("renders a raw thread id in the title as an unlinked mention pill", () => {
    const mentionedThread = makeThreadListEntry({
      id: "thr_dcwivn5n8w",
      projectId: "proj_target",
      title: "Raw title target",
      titleFallback: "Raw title target",
    });

    render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={new Map([[mentionedThread.id, mentionedThread]])}
      >
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle="Continue from thr_dcwivn5n8w docs/foo.ts"
          />
        </PaneContext.Provider>
      </ThreadTitleMentionResourcesProvider>,
    );

    const pill = screen.getByText("Raw title target");
    expect(pill.closest('[data-prompt-mention="true"]')).not.toBeNull();
    expect(pill.closest("a")).toBeNull();
    expect(screen.queryByText("thr_dcwivn5n8w")).toBeNull();
    expect(screen.getByText(/docs\/foo\.ts/u)).not.toBeNull();
  });

  it.each([
    ["straight closing quote", 'Review "thr_dcwivn5n8w."'],
    ["curly closing quote", "Review “thr_dcwivn5n8w.”"],
  ])(
    "renders a sentence-final raw id before a %s in a title",
    (_label, title) => {
      const mentionedThread = makeThreadListEntry({
        id: "thr_dcwivn5n8w",
        projectId: "proj_target",
        title: "Quoted title target",
        titleFallback: "Quoted title target",
      });

      render(
        <ThreadTitleMentionResourcesProvider
          sectionNamesById={new Map()}
          projectNamesById={new Map()}
          threadById={new Map([[mentionedThread.id, mentionedThread]])}
        >
          <PaneContext.Provider value={PANE_CONTEXT}>
            <ThreadDetailHeader
              actionsMenu={null}
              isSecondaryPanelOpen={false}
              onToggleSecondaryPanel={vi.fn()}
              threadId={THREAD_ID}
              threadTitle={title}
            />
          </PaneContext.Provider>
        </ThreadTitleMentionResourcesProvider>,
      );

      const pill = screen.getByText("Quoted title target");
      expect(pill.closest('[data-prompt-mention="true"]')).not.toBeNull();
      expect(pill.closest("a")).toBeNull();
      expect(screen.queryByText("thr_dcwivn5n8w")).toBeNull();
    },
  );

  it("leaves raw-id path, extension, and overlong continuations literal in titles", () => {
    const resolveMentions = vi
      .spyOn(sdk.threads, "resolveMentions")
      .mockResolvedValue([]);

    const title = [
      "thr_dcwivn5n8w.md",
      "thr_dcwivn5n8w/path",
      "thr_dcwivn5n8w2",
      "/tmp/thr_dcwivn5n8w",
      "docs/thr_dcwivn5n8w",
      "C:\\tmp\\thr_dcwivn5n8w",
      "docs\\thr_dcwivn5n8w",
      "thr_dcwivn5n8w\\logs",
    ].join(" ");

    const mentionedThread = makeThreadListEntry({
      id: "thr_dcwivn5n8w",
      title: "Should not render",
      titleFallback: "Should not render",
    });

    const { container } = render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={new Map([[mentionedThread.id, mentionedThread]])}
      >
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle={title}
          />
        </PaneContext.Provider>
      </ThreadTitleMentionResourcesProvider>,
    );

    expect(container.textContent).toContain(title);
    expect(container.querySelector('[data-prompt-mention="true"]')).toBeNull();
    expect(resolveMentions).not.toHaveBeenCalled();
  });

  it("leaves an unresolvable raw thread id literal in a title", async () => {
    const resolveMentions = vi
      .spyOn(sdk.threads, "resolveMentions")
      .mockResolvedValue([]);

    const { container } = render(
      <ThreadTitleMentionResourcesProvider
        sectionNamesById={new Map()}
        projectNamesById={new Map()}
        threadById={new Map()}
      >
        <PaneContext.Provider value={PANE_CONTEXT}>
          <ThreadDetailHeader
            actionsMenu={null}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle="Unknown thr_2222222222"
          />
        </PaneContext.Provider>
      </ThreadTitleMentionResourcesProvider>,
    );

    await waitFor(() => expect(resolveMentions).toHaveBeenCalledTimes(1));
    expect(container.textContent).toContain("thr_2222222222");
    expect(container.querySelector('[data-prompt-mention="true"]')).toBeNull();
  });

  it("edits the title inline after a double click and commits on Enter", async () => {
    mocks.renameThreadAsync.mockResolvedValue(undefined);
    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Focused thread"
        />
      </PaneContext.Provider>,
    );

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input).toHaveProperty("value", "Focused thread");
    expect(screen.queryByText("Focused thread")).toBeNull();

    fireEvent.change(input, { target: { value: "Renamed thread" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(mocks.renameThreadAsync).toHaveBeenCalledWith(
        THREAD_ID,
        "Renamed thread",
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull(),
    );
    expect(screen.getByText("Focused thread")).not.toBeNull();
  });

  it("discards an unsaved header draft when switching threads", async () => {
    const header = (threadId: string, threadTitle: string) => (
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={threadId}
          threadTitle={threadTitle}
        />
      </PaneContext.Provider>
    );

    const { rerender } = render(header(THREAD_ID, "Focused thread"));

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    fireEvent.change(input, { target: { value: "Unsaved draft" } });

    rerender(header("thr_other", "Other thread"));

    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    expect(screen.getByText("Other thread")).not.toBeNull();
    expect(mocks.renameThreadAsync).not.toHaveBeenCalled();

    fireEvent.doubleClick(screen.getByText("Other thread"));
    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Other thread");
  });

  it("keeps the header title out of the macOS window-drag region so double click renames", async () => {
    window.omnyoDesktop = createOmnyoDesktopApi({
      lastCheckedAt: null,
      latestVersion: null,
      pendingVersion: null,
      platform: "macos",
      updateAvailable: false,
      updateDownloaded: false,
      version: "0.0.0-test",
    });
    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Focused thread"
        />
      </PaneContext.Provider>,
    );

    const title = screen.getByText("Focused thread").closest("h1");
    expect(title?.className).toContain("[-webkit-app-region:no-drag]");

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    expect(input.closest("h1")?.className).toContain(
      "[-webkit-app-region:no-drag]",
    );
  });

  it("does not start a pane drag while the header title is being edited", async () => {
    const beginPaneDrag = vi.fn();
    render(
      <PaneContext.Provider
        value={{
          ...PANE_CONTEXT,
          isSplitPane: true,
          beginPaneDrag,
        }}
      >
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Focused thread"
        />
      </PaneContext.Provider>,
    );

    fireEvent.doubleClick(screen.getByText("Focused thread"));
    const input = await screen.findByRole("textbox", { name: "Thread name" });
    fireEvent.pointerDown(input, { button: 0 });

    expect(beginPaneDrag).not.toHaveBeenCalled();
  });

  function renderWithMenuArgs(focused = true) {
    const menuArgs: { current: ThreadDetailHeaderActionsMenuArgs | null } = {
      current: null,
    };

    const requestRenameDialog = vi.fn();
    render(
      <AppCommandProvider>
        <ThreadActionCollectors
          coreRegistrations={[]}
          requestRename={requestRenameDialog}
        />
        <PaneContext.Provider value={{ ...PANE_CONTEXT, isFocused: focused }}>
          <ThreadDetailHeader
            actionsMenu={(args) => {
              menuArgs.current = args;

              return null;
            }}
            isSecondaryPanelOpen={false}
            onToggleSecondaryPanel={vi.fn()}
            threadId={THREAD_ID}
            threadTitle="Focused thread"
          />
        </PaneContext.Provider>
      </AppCommandProvider>,
    );

    return { menuArgs, requestRenameDialog };
  }

  it("renames inline from the actions menu once the menu has closed on desktop", async () => {
    const { menuArgs, requestRenameDialog } = renderWithMenuArgs();
    menuArgs.current?.requestRename(THREAD_ID);
    expect(screen.queryByRole("textbox", { name: "Thread name" })).toBeNull();
    const closeEvent = new Event("focusout", { cancelable: true });
    menuArgs.current?.onCloseAutoFocus(closeEvent);

    expect(closeEvent.defaultPrevented).toBe(true);
    expect(
      await screen.findByRole("textbox", { name: "Thread name" }),
    ).toHaveProperty("value", "Focused thread");
    expect(requestRenameDialog).not.toHaveBeenCalled();
  });

  it.each([
    { compact: false, coarse: false },
    { compact: true, coarse: false },
    { compact: false, coarse: true },
    { compact: true, coarse: true },
  ])(
    "chooses rename presentation for compact=$compact coarse=$coarse",
    async ({ compact, coarse }) => {
      viewportState.isCompactViewport = compact;
      viewportState.isPointerCoarse = coarse;
      const { menuArgs, requestRenameDialog } = renderWithMenuArgs();
      const expectsDialog = compact || coarse;
      menuArgs.current?.requestRename(THREAD_ID);
      menuArgs.current?.onCloseAutoFocus(
        new Event("focusout", { cancelable: true }),
      );

      if (expectsDialog) {
        expect(requestRenameDialog).toHaveBeenCalledWith(THREAD_ID);
        expect(
          screen.queryByRole("textbox", { name: "Thread name" }),
        ).toBeNull();
      } else {
        fireEvent.keyDown(
          await screen.findByRole("textbox", { name: "Thread name" }),
          { key: "Escape" },
        );
      }

      requestRenameDialog.mockClear();
      fireEvent.keyDown(window, {
        key: "R",
        code: "KeyR",
        ctrlKey: true,
        shiftKey: true,
      });

      if (expectsDialog) {
        expect(requestRenameDialog).toHaveBeenCalledWith(THREAD_ID);
        expect(
          screen.queryByRole("textbox", { name: "Thread name" }),
        ).toBeNull();
      } else {
        fireEvent.keyDown(
          await screen.findByRole("textbox", { name: "Thread name" }),
          { key: "Escape" },
        );
      }

      requestRenameDialog.mockClear();
      fireEvent.doubleClick(screen.getByText("Focused thread"));

      if (coarse) {
        expect(requestRenameDialog).toHaveBeenCalledWith(THREAD_ID);
        expect(
          screen.queryByRole("textbox", { name: "Thread name" }),
        ).toBeNull();
      } else {
        expect(
          await screen.findByRole("textbox", { name: "Thread name" }),
        ).toHaveProperty("value", "Focused thread");
        expect(requestRenameDialog).not.toHaveBeenCalled();
      }
    },
  );

  it.each([
    [true, true],
    [false, false],
  ])(
    "starts the inline rename from the rename command when focused=%s",
    async (focused, edits) => {
      renderWithMenuArgs(focused);
      fireEvent.keyDown(window, {
        key: "R",
        code: "KeyR",
        ctrlKey: true,
        shiftKey: true,
      });

      if (edits) {
        expect(
          await screen.findByRole("textbox", { name: "Thread name" }),
        ).not.toBeNull();
      } else {
        expect(
          screen.queryByRole("textbox", { name: "Thread name" }),
        ).toBeNull();
      }
    },
  );

  describe("inside the card", () => {
    function renderCard({
      split = false,
      onToggle = vi.fn(),
    }: { split?: boolean; onToggle?: () => void } = {}) {
      return render(
        <PaneContext.Provider value={{ ...PANE_CONTEXT, isSplitPane: split }}>
          <ThreadDetailHeader
            actionsMenu={() => <button>Thread actions</button>}
            isSecondaryPanelOpen={false}
            onClosePane={vi.fn()}
            onToggleSecondaryPanel={onToggle}
            pluginActions={<button>Commit</button>}
            threadId={THREAD_ID}
            threadTitle="Focused thread"
            workspaceOpenButton={<button>Open in</button>}
          />
        </PaneContext.Provider>,
      );
    }

    it("keeps title and badge inside the card and orders its trailing actions", async () => {
      queryHarness.queryClient.setQueryData(
        threadQueryKey(THREAD_ID),
        makeThreadResponse({ id: THREAD_ID, shelvedAt: 5 }),
      );
      const view = renderCard();
      expect(view.container.querySelector("header")).not.toBeNull();
      expect(
        within(screen.getByTestId("header-center")).getByText("Focused thread"),
      ).not.toBeNull();
      expect(await screen.findByText("Shelved")).not.toBeNull();
      expect(
        within(screen.getByTestId("header-actions"))
          .getAllByRole("button")
          .map(
            (button) => button.textContent || button.getAttribute("aria-label"),
          ),
      ).toEqual([
        "Commit",
        "Open in",
        "Archive chat",
        "Thread actions",
        "Show right panel",
      ]);
      expect(screen.queryByRole("button", { name: "Close pane" })).toBeNull();
    });
    it("keeps the title editable in place", async () => {
      renderCard();
      fireEvent.doubleClick(screen.getByText("Focused thread"));
      expect(
        await screen.findByRole("textbox", { name: "Thread name" }),
      ).not.toBeNull();
    });
    it("keeps close-pane actions in split headers", () => {
      renderCard({ split: true });
      expect(screen.getByRole("button", { name: "Close pane" })).not.toBeNull();
    });
    it("routes the inspector toggle to its owning pane", () => {
      const toggle = vi.fn();
      renderCard({ onToggle: toggle });
      fireEvent.click(screen.getByRole("button", { name: "Show right panel" }));
      expect(toggle).toHaveBeenCalledOnce();
    });
  });
});

describe("compact thread header", () => {
  function seedCompactThread() {
    queryHarness.queryClient.setQueryData(
      threadQueryKey(THREAD_ID),
      makeThreadResponse({
        id: THREAD_ID,
        serviceTier: "default",
        shelvedAt: 5,
      }),
    );
  }

  function renderCompactHeader({
    hasComposer = true,
    pane = PANE_CONTEXT,
    menuArgs,
  }: {
    hasComposer?: boolean;
    pane?: PaneContextValue;
    menuArgs?: { current: ThreadDetailHeaderActionsMenuArgs | null };
  } = {}) {
    setPluginSlotRegistrations(
      "header-fixture",
      makePluginRegistrationSet({
        threadHeaderActions: [
          {
            id: "branch",
            title: "Project actions",
            component: () => <button type="button">Launch Mac</button>,
          },
        ],
      }),
    );

    return render(
      <MemoryRouter>
        <div data-app-content-shell="">
          <PaneContext.Provider value={pane}>
            <ThreadDetailHeader
              hasComposer={hasComposer}
              actionsMenu={(args) => {
                if (menuArgs) menuArgs.current = args;

                return <button type="button">Thread actions</button>;
              }}
              isSecondaryPanelOpen={false}
              onClosePane={vi.fn()}
              onToggleSecondaryPanel={vi.fn()}
              pluginActions={
                <>
                  <button type="button">Continued from parent</button>
                  <PluginThreadHeaderActions
                    threadId={THREAD_ID}
                    projectId="proj_header"
                  />
                </>
              }
              threadId={THREAD_ID}
              threadTitle="Paraspeech > Support > Daily triage"
              workspaceOpenButton={<button type="button">Open in</button>}
            />
          </PaneContext.Provider>
        </div>
      </MemoryRouter>,
    );
  }

  afterEach(() => {
    resetPluginSlotStoreForTest();
  });

  it("omits AppPageHeader and toggles data-compact-chat-chromeless on the shell for active compact chats", () => {
    viewportState.isCompactViewport = true;
    seedCompactThread();

    const { container, unmount } = renderCompactHeader({ hasComposer: true });

    const shell = container.querySelector(
      "[data-app-content-shell]",
    ) as HTMLElement;

    expect(container.querySelector("header")).toBeNull();
    expect(shell.hasAttribute("data-compact-chat-chromeless")).toBe(true);
    expect(screen.queryByText("Launch Mac")).toBeNull();
    expect(screen.queryByText("Shelved")).toBeNull();

    unmount();
    expect(shell.hasAttribute("data-compact-chat-chromeless")).toBe(false);
  });

  it("keeps AppPageHeader for read-only compact chats without a composer", async () => {
    viewportState.isCompactViewport = true;
    seedCompactThread();

    const menuArgs: { current: ThreadDetailHeaderActionsMenuArgs | null } = {
      current: null,
    };

    const { container } = renderCompactHeader({
      hasComposer: false,
      menuArgs,
    });

    const header = container.querySelector("header") as HTMLElement;

    const shell = container.querySelector(
      "[data-app-content-shell]",
    ) as HTMLElement;

    expect(header).not.toBeNull();
    expect(shell.hasAttribute("data-compact-chat-chromeless")).toBe(false);

    await waitFor(() =>
      expect(
        queryHarness.queryClient.getQueryData(threadQueryKey(THREAD_ID)),
      ).toBeDefined(),
    );

    expect(
      within(header)
        .getAllByRole("button")
        .map(
          (button) => button.getAttribute("aria-label") ?? button.textContent,
        ),
    ).toEqual(["Thread actions", "Archive chat", "Show right panel"]);
    expect(
      within(header).getByText("Paraspeech > Support > Daily triage"),
    ).not.toBeNull();
    expect(screen.queryByText("Launch Mac")).toBeNull();
    expect(screen.queryByText("Shelved")).toBeNull();
    expect(screen.queryByText("Normal")).toBeNull();
    expect(screen.queryByLabelText("Session speed")).toBeNull();
    expect(menuArgs.current).toMatchObject({
      includeResponsiveActions: true,
      isCompactViewport: true,
    });
  });

  it("keeps Close pane in a real read-only split at phone width", () => {
    viewportState.isCompactViewport = true;
    renderCompactHeader({
      hasComposer: false,
      pane: { ...PANE_CONTEXT, isSplitPane: true },
    });

    expect(screen.getByRole("button", { name: "Close pane" })).not.toBeNull();
    expect(screen.queryByText("Launch Mac")).toBeNull();
  });

  it("mounts plugin header actions and Close pane inline on wider layouts", async () => {
    seedCompactThread();

    const menuArgs: { current: ThreadDetailHeaderActionsMenuArgs | null } = {
      current: null,
    };

    renderCompactHeader({
      menuArgs,
      pane: { ...PANE_CONTEXT, isSplitPane: true },
    });

    expect(await screen.findByText("Launch Mac")).not.toBeNull();
    const pluginGroup = screen.getByRole("group", { name: "Project actions" });
    expect(pluginGroup.className).toContain("shrink-0");
    expect(pluginGroup.className).not.toContain("max-w-64");
    expect(screen.getByText("Continued from parent")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Close pane" })).not.toBeNull();
    expect(await screen.findByText("Shelved")).not.toBeNull();
    expect(menuArgs.current?.isCompactViewport).toBe(false);
  });
});

it.each([false, true])(
  "never shows a session speed badge (compact=%s)",
  async (isCompactViewport) => {
    viewportState.isCompactViewport = isCompactViewport;
    queryHarness.queryClient.setQueryData(
      threadQueryKey(THREAD_ID),
      makeThreadResponse({ id: THREAD_ID, serviceTier: "fast", shelvedAt: 5 }),
    );
    render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Speed test"
        />
      </PaneContext.Provider>,
    );

    if (!isCompactViewport)
      expect(await screen.findByText("Shelved")).not.toBeNull();
    expect(screen.queryByLabelText("Session speed")).toBeNull();
    expect(screen.queryByText("Fast")).toBeNull();
  },
);

it("names a split chat's own project rather than the sidebar's open project", () => {
  localStorage.setItem(
    "omnyo.sidebar.scope",
    JSON.stringify({ kind: "project", projectId: "proj_other" }),
  );
  queryHarness.queryClient.setQueryData(
    threadQueryKey(THREAD_ID),
    makeThreadResponse({ id: THREAD_ID, projectId: "proj_scope" }),
  );
  queryHarness.queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          id: "proj_scope",
          name: "Scoped project",
        }),
        makeProjectWithThreadsResponse({
          id: "proj_other",
          name: "Other project",
        }),
      ],
    }),
  );
  render(
    <PaneContext.Provider
      value={{ ...PANE_CONTEXT, isSplitPane: true, beginPaneDrag: vi.fn() }}
    >
      <ThreadDetailHeader
        actionsMenu={null}
        isSecondaryPanelOpen={false}
        onToggleSecondaryPanel={vi.fn()}
        threadId={THREAD_ID}
        threadTitle="Split chat"
      />
    </PaneContext.Provider>,
  );
  expect(screen.getByTestId("thread-header-title").textContent).toBe(
    "Split chat",
  );
  expect(document.querySelector("[data-pane-scope-chip]")).toBeNull();
  expect(screen.queryByText("Other project")).toBeNull();
  expect(screen.queryByTestId("thread-composer-meta")).toBeNull();
  expect(screen.getByRole("img", { name: "Scoped project" })).toBeDefined();
  expect(
    screen
      .getByText("Scoped project")
      .compareDocumentPosition(screen.getByTestId("thread-header-title")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("shows the thread visibility chip only for a shared chat in a team workspace", () => {
  queryHarness.queryClient.setQueryData(teamMeQueryKey(), {
    userId: "usr_solo",
    role: "owner",
    workspaceName: null,
    hasTeam: false,
    hasExecutionHost: true,
    displayName: "Alex",
    handle: "alex",
    avatarUrl: null,
  });

  const soloRender = render(
    <PaneContext.Provider value={PANE_CONTEXT}>
      <ThreadDetailHeader
        actionsMenu={null}
        isSecondaryPanelOpen={false}
        onToggleSecondaryPanel={vi.fn()}
        threadId={THREAD_ID}
        threadTitle="Solo chat"
      />
    </PaneContext.Provider>,
  );

  expect(
    soloRender.container.querySelector("[data-thread-visibility-chip]"),
  ).toBeNull();

  soloRender.unmount();

  queryHarness.queryClient.setQueryData(teamMeQueryKey(), {
    userId: "usr_owner",
    role: "owner",
    workspaceName: "Acme",
    hasTeam: true,
    hasExecutionHost: true,
    displayName: "Alex",
    handle: "alex",
    avatarUrl: null,
  });
  queryHarness.queryClient.setQueryData(
    sharingVisibilityQueryKey("thread", THREAD_ID),
    {
      visibility: "restricted",
      canManage: true,
      effectivePermission: "owner",
    },
  );

  render(
    <PaneContext.Provider value={PANE_CONTEXT}>
      <ThreadDetailHeader
        actionsMenu={null}
        isSecondaryPanelOpen={false}
        onToggleSecondaryPanel={vi.fn()}
        threadId={THREAD_ID}
        threadTitle="Team chat"
      />
    </PaneContext.Provider>,
  );

  const chip = document.querySelector("[data-thread-visibility-chip]");
  expect(chip).not.toBeNull();
  expect(chip?.textContent?.trim()).toBe("");
});

it("offers Share through the actions menu at every width while a team chat is private", () => {
  queryHarness.queryClient.setQueryData(teamMeQueryKey(), {
    userId: "usr_owner",
    role: "owner",
    workspaceName: "Acme",
    hasTeam: true,
    hasExecutionHost: true,
    displayName: "Alex",
    handle: "alex",
    avatarUrl: null,
  });

  for (const isCompactViewport of [true, false]) {
    viewportState.isCompactViewport = isCompactViewport;

    const menuArgs: { current: ThreadDetailHeaderActionsMenuArgs | null } = {
      current: null,
    };

    const view = render(
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={(args) => {
            menuArgs.current = args;

            return <button type="button" aria-label="Thread actions" />;
          }}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Private team chat"
        />
      </PaneContext.Provider>,
    );

    expect(document.querySelector("[data-thread-visibility-chip]")).toBeNull();
    expect(typeof menuArgs.current?.requestShare).toBe("function");
    view.unmount();
  }
});

it("renders the fixed Archive chat button left of the panel toggle and archives or unarchives directly", async () => {
  const activeThread = makeThreadResponse({ id: THREAD_ID });
  queryHarness.queryClient.setQueryData(
    threadQueryKey(THREAD_ID),
    activeThread,
  );
  mocks.requestArchive.mockClear();
  mocks.unarchiveThread.mockClear();

  const view = render(
    <PaneContext.Provider value={PANE_CONTEXT}>
      <ThreadDetailHeader
        actionsMenu={null}
        isSecondaryPanelOpen={false}
        onToggleSecondaryPanel={vi.fn()}
        threadId={THREAD_ID}
        threadTitle="Active chat"
      />
    </PaneContext.Provider>,
  );

  const archiveButton = await screen.findByRole("button", {
    name: "Archive chat",
  });

  fireEvent.click(archiveButton);
  expect(mocks.requestArchive).toHaveBeenCalledWith(activeThread);

  const archivedThread = makeThreadResponse({
    id: THREAD_ID,
    archivedAt: 10,
  });

  queryHarness.queryClient.setQueryData(
    threadQueryKey(THREAD_ID),
    archivedThread,
  );
  view.rerender(
    <TooltipProvider>
      <PaneContext.Provider value={PANE_CONTEXT}>
        <ThreadDetailHeader
          actionsMenu={null}
          isSecondaryPanelOpen={false}
          onToggleSecondaryPanel={vi.fn()}
          threadId={THREAD_ID}
          threadTitle="Archived chat"
        />
      </PaneContext.Provider>
    </TooltipProvider>,
  );

  const unarchiveButton = await screen.findByRole("button", {
    name: "Unarchive chat",
  });

  fireEvent.click(unarchiveButton);
  expect(mocks.unarchiveThread).toHaveBeenCalledWith(archivedThread);
});

it("leaves Archive chat to its menu under 17rem and keeps it beside the thread menu without a seam", async () => {
  queryHarness.queryClient.setQueryData(
    threadQueryKey(THREAD_ID),
    makeThreadResponse({ id: THREAD_ID }),
  );

  const splitContext: PaneContextValue = {
    ...PANE_CONTEXT,
    isSplitPane: true,
    onRequestClose: vi.fn(),
    beginPaneDrag: vi.fn(),
  };

  render(
    <PaneContext.Provider value={splitContext}>
      <ThreadDetailHeader
        actionsMenu={() => <button type="button">Thread actions</button>}
        isSecondaryPanelOpen={false}
        onClosePane={vi.fn()}
        onToggleSecondaryPanel={vi.fn()}
        threadId={THREAD_ID}
        threadTitle="Narrow chat"
      />
    </PaneContext.Provider>,
  );

  const archiveButton = await screen.findByRole("button", {
    name: "Archive chat",
  });

  expect(archiveButton.classList).toContain("@max-[17rem]/page-header:hidden");
  const threadActions = screen.getByRole("button", { name: "Thread actions" });
  expect(
    screen.getByRole("button", { name: "Close pane" }).classList,
  ).not.toContain("@max-[17rem]/page-header:hidden");

  const paneActions = archiveButton.closest(
    "[data-thread-header-pane-actions]",
  );

  expect(paneActions?.contains(threadActions)).toBe(true);
  expect(
    archiveButton.compareDocumentPosition(threadActions) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(paneActions?.className).not.toContain("before:");
});
