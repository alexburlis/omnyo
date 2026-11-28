// @vitest-environment jsdom

import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createNewTabFixedPanelTab,
  createTerminalFixedPanelTab,
} from "@/lib/fixed-panel-tabs-state";
import type { SecondaryPanelPluginDetailsHandle } from "./useSecondaryPanelCommands";
import { useSecondaryPanelCommands } from "./useSecondaryPanelCommands";

const commandHandlers = new Map<string, () => boolean>();

vi.mock("@/components/commands/AppCommandProvider", () => ({
  useAppCommandHandler: (id: string, handler: () => boolean) => {
    commandHandlers.set(id, handler);
  },
}));

vi.mock("./lazySecondaryPanelComponents", () => ({
  LazyBrowserTabDeck: () => null,
}));

function makePluginDetails(
  overrides: Partial<SecondaryPanelPluginDetailsHandle> = {},
): SecondaryPanelPluginDetailsHandle {
  return {
    activePluginId: null,
    destinations: [],
    dismiss: vi.fn(),
    close: vi.fn(),
    restore: vi.fn(),
    ...overrides,
  };
}

describe("useSecondaryPanelCommands", () => {
  beforeEach(() => {
    commandHandlers.clear();
  });

  it("wires panel.newTab, panel.reopenClosedTab, and file.quickOpen commands", () => {
    const openTab = vi.fn();
    const reopenClosedTab = vi.fn(() => true);
    const reveal = vi.fn();
    const onAfterOpenNewTab = vi.fn();
    const pluginDetails = makePluginDetails();

    renderHook(() =>
      useSecondaryPanelCommands({
        isFocused: true,
        isPanelOpen: false,
        activeTab: null,
        pluginDetails,
        terminals: { close: vi.fn(), open: vi.fn(() => true) },
        openTab,
        reopenClosedTab,
        closeTab: vi.fn(),
        closePanel: vi.fn(),
        activateTab: vi.fn(),
        reveal,
        onAfterOpenNewTab,
        openFilePreview: vi.fn(() => true),
        browserDeck: {
          browserTabs: [],
          environmentId: null,
          panelBrowser: {
            addressFocusRequest: null,
            handleAddressFocusRequestConsumed: vi.fn(),
          },
          threadId: "thr_1",
          updateBrowserTab: vi.fn(),
        },
      }),
    );

    expect(commandHandlers.get("panel.newTab")?.()).toBe(true);
    expect(openTab).toHaveBeenCalledWith({ kind: "new-tab" });
    expect(reveal).toHaveBeenCalledTimes(1);
    expect(onAfterOpenNewTab).toHaveBeenCalledTimes(1);

    expect(commandHandlers.get("file.quickOpen")?.()).toBe(true);
    expect(openTab).toHaveBeenCalledTimes(2);

    expect(commandHandlers.get("panel.reopenClosedTab")?.()).toBe(true);
    expect(reopenClosedTab).toHaveBeenCalledWith(pluginDetails);
    expect(reveal).toHaveBeenCalledTimes(3);
  });

  it("closes active plugin detail, terminal tab, file tab, or panel on Cmd+W", () => {
    const closePluginDetail = vi.fn();
    const closeTerminal = vi.fn();
    const closeTab = vi.fn();
    const closePanel = vi.fn();

    const baseArgs = {
      isFocused: true,
      isPanelOpen: true,
      terminals: { close: closeTerminal, open: vi.fn(() => true) },
      openTab: vi.fn(),
      reopenClosedTab: vi.fn(() => false),
      closeTab,
      closePanel,
      activateTab: vi.fn(),
      reveal: vi.fn(),
      openFilePreview: vi.fn(() => true),
      browserDeck: {
        browserTabs: [],
        environmentId: null,
        panelBrowser: {
          addressFocusRequest: null,
          handleAddressFocusRequestConsumed: vi.fn(),
        },
        threadId: null,
        updateBrowserTab: vi.fn(),
      },
    };

    const { result: pluginResult } = renderHook(() =>
      useSecondaryPanelCommands({
        ...baseArgs,
        activeTab: null,
        pluginDetails: makePluginDetails({
          activePluginId: "secrets",
          close: closePluginDetail,
        }),
      }),
    );

    expect(pluginResult.current.handleCloseWindowRequest()).toBe(true);
    expect(closePluginDetail).toHaveBeenCalledWith("secrets");

    const terminalTab = createTerminalFixedPanelTab({ terminalId: "term_1" });

    const { result: terminalResult } = renderHook(() =>
      useSecondaryPanelCommands({
        ...baseArgs,
        activeTab: terminalTab,
        pluginDetails: makePluginDetails(),
      }),
    );

    expect(terminalResult.current.handleCloseWindowRequest()).toBe(true);
    expect(closeTerminal).toHaveBeenCalledWith("term_1");

    const newTab = createNewTabFixedPanelTab();

    const { result: fileResult } = renderHook(() =>
      useSecondaryPanelCommands({
        ...baseArgs,
        activeTab: newTab,
        pluginDetails: makePluginDetails(),
      }),
    );

    expect(fileResult.current.handleCloseWindowRequest()).toBe(true);
    expect(closeTab).toHaveBeenCalledWith(newTab.id);

    const { result: closedResult } = renderHook(() =>
      useSecondaryPanelCommands({
        ...baseArgs,
        isPanelOpen: false,
        activeTab: null,
        pluginDetails: makePluginDetails(),
      }),
    );

    expect(closedResult.current.handleCloseWindowRequest()).toBe(false);
    expect(closePanel).not.toHaveBeenCalled();
  });

  it("opens attachments and activates tabs while revealing the drawer", () => {
    const openTab = vi.fn();
    const activateTab = vi.fn();
    const selectFileSearchResult = vi.fn();
    const reveal = vi.fn();

    const { result } = renderHook(() =>
      useSecondaryPanelCommands({
        isFocused: true,
        isPanelOpen: false,
        activeTab: null,
        pluginDetails: makePluginDetails(),
        terminals: { close: vi.fn(), open: vi.fn(() => true) },
        openTab,
        reopenClosedTab: vi.fn(() => false),
        closeTab: vi.fn(),
        closePanel: vi.fn(),
        activateTab,
        selectFileSearchResult,
        reveal,
        openFilePreview: vi.fn(() => true),
        browserDeck: {
          browserTabs: [],
          environmentId: null,
          panelBrowser: {
            addressFocusRequest: null,
            handleAddressFocusRequestConsumed: vi.fn(),
          },
          threadId: null,
          updateBrowserTab: vi.fn(),
        },
      }),
    );

    result.current.openAttachment({
      name: "log.txt",
      path: "/tmp/log.txt",
      projectId: "proj_1",
    });
    expect(openTab).toHaveBeenCalledWith({
      kind: "attachment-file-preview",
      name: "log.txt",
      path: "/tmp/log.txt",
      projectId: "proj_1",
    });

    result.current.handleActivateFileTab("tab_1");
    expect(activateTab).toHaveBeenCalledWith("tab_1");

    result.current.handleSelectFileSearchResult({
      source: "workspace",
      path: "src/index.ts",
    });
    expect(selectFileSearchResult).toHaveBeenCalledWith({
      source: "workspace",
      path: "src/index.ts",
    });
    expect(reveal).toHaveBeenCalledTimes(3);
  });
});
