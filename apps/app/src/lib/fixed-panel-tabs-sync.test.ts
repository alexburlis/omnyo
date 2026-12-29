// @vitest-environment jsdom

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createBrowserFixedPanelTab,
  createEmptyFixedPanelTabsState,
  createNewTabFixedPanelTab,
  createTerminalFixedPanelTab,
  createThreadInfoFixedPanelTab,
  FIXED_PANEL_TABS_IDLE_EXPIRY_MS,
  getFixedPanelTabsStateStorageKey,
  pruneFixedPanelTabsStorage,
  serializeFixedPanelTabsState,
} from "./fixed-panel-tabs-state";
import {
  resetFixedPanelTabsStateForTest,
  resetFixedPanelTabsStorageMaintenanceForTest,
  useCloseFixedSecondaryPanel,
  useOpenFixedSecondaryPanel,
  useFixedPanelTabsState,
  useFixedPanelTabsStorageMaintenance,
  useSetFixedSecondaryPanelTab,
  useSetFixedRightTerminalActiveTerminal,
  useRemoveFixedRightTerminalTab,
  useUpdateFixedPanelTabsState,
} from "./fixed-panel-tabs";
import { OmnyoHttpError } from "./sdk";
import {
  getCachedThreadTabs,
  invalidateCachedThreadTabs,
  setCachedThreadTabs,
} from "@/hooks/cache-owners/thread-tabs-cache-owner";
import { useThreadTabs } from "@/hooks/queries/thread-tabs-query";
import { scheduleThreadTabsPersistence } from "./thread-tabs-sync";
import { syncTerminalTabsInFixedPanelState } from "@/components/secondary-panel/terminalPanelTabs";
import { useThreadSecondaryPanelDrawerVisibility } from "@/views/thread-detail/useThreadSecondaryPanelVisibility";

const apiMocks = vi.hoisted(() => ({
  getThreadTabs: vi.fn(),
  updateThreadTabs: vi.fn(),
}));

vi.mock("./sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sdk")>();

  return {
    ...actual,
    sdk: {
      threads: {
        tabs: {
          get: apiMocks.getThreadTabs,
          update: apiMocks.updateThreadTabs,
        },
      },
    },
  };
});

function createQueryWrapper(queryClient: QueryClient) {
  return function QueryWrapper({ children }: { children: ReactNode }) {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      children,
    );
  };
}

function createTestQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
}

afterEach(() => {
  cleanup();
  apiMocks.getThreadTabs.mockReset();
  apiMocks.updateThreadTabs.mockReset();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("fixed panel tab server sync", () => {
  it("keeps a newer saved tab list when an older tab fetch lands last", async () => {
    const threadId = "sync-stale-fetch";
    const info = createThreadInfoFixedPanelTab();
    const closedTerminal = createTerminalFixedPanelTab({ terminalId: "old" });
    const newTerminal = createTerminalFixedPanelTab({ terminalId: "new" });
    let resolveStaleFetch: (response: unknown) => void = () => {};

    apiMocks.getThreadTabs
      .mockResolvedValueOnce({ revision: 1, tabs: [info, closedTerminal] })
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveStaleFetch = resolve;
        }),
      );
    apiMocks.updateThreadTabs
      .mockResolvedValueOnce({ revision: 2, tabs: [info] })
      .mockResolvedValueOnce({ revision: 3, tabs: [info, newTerminal] });
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => ({
        state: useFixedPanelTabsState(threadId, threadId),
        update: useUpdateFixedPanelTabsState(threadId, threadId),
      }),
      { wrapper: createQueryWrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.state.secondary.tabs).toEqual([
        info,
        closedTerminal,
      ]);
    });

    act(() => {
      result.current.update((current) => ({
        ...current,
        secondary: {
          activeTabId: info.id,
          isOpen: true,
          tabs: [info],
        },
      }));
    });
    await waitFor(() =>
      expect(getCachedThreadTabs(queryClient, threadId)?.revision).toBe(2),
    );
    act(() => invalidateCachedThreadTabs(queryClient, threadId));
    await waitFor(() =>
      expect(apiMocks.getThreadTabs).toHaveBeenCalledTimes(2),
    );

    act(() => {
      result.current.update((current) => ({
        ...current,
        secondary: {
          activeTabId: newTerminal.id,
          isOpen: true,
          tabs: [info, newTerminal],
        },
      }));
    });
    await waitFor(() =>
      expect(getCachedThreadTabs(queryClient, threadId)?.revision).toBe(3),
    );

    act(() => resolveStaleFetch({ revision: 2, tabs: [info] }));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));

    expect(getCachedThreadTabs(queryClient, threadId)).toEqual({
      revision: 3,
      tabs: [info, newTerminal],
    });
    expect(result.current.state.secondary.tabs).toEqual([info, newTerminal]);
    expect(result.current.state.secondary.activeTabId).toBe(newTerminal.id);
  });

  it("rejects an older direct tab cache write", () => {
    const queryClient = createTestQueryClient();
    const threadId = "sync-stale-write";
    const info = createThreadInfoFixedPanelTab();
    setCachedThreadTabs(queryClient, threadId, { revision: 3, tabs: [info] });
    setCachedThreadTabs(queryClient, threadId, { revision: 2, tabs: [] });
    expect(getCachedThreadTabs(queryClient, threadId)).toEqual({
      revision: 3,
      tabs: [info],
    });
  });

  it("keeps a newer saved revision between fetch resolution and cache commit", async () => {
    const queryClient = createTestQueryClient();
    const threadId = "sync-commit-race";
    const info = createThreadInfoFixedPanelTab();
    let resolveFetch: (response: unknown) => void = () => {};

    apiMocks.getThreadTabs.mockReturnValue(
      new Promise((resolve) => {
        resolveFetch = resolve;
      }),
    );
    renderHook(() => useThreadTabs(threadId), {
      wrapper: createQueryWrapper(queryClient),
    });
    await waitFor(() =>
      expect(apiMocks.getThreadTabs).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      resolveFetch({ revision: 2, tabs: [] });
      await Promise.resolve();
      setCachedThreadTabs(queryClient, threadId, { revision: 3, tabs: [info] });
    });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(getCachedThreadTabs(queryClient, threadId)).toEqual({
      revision: 3,
      tabs: [info],
    });
  });

  it("does not let another window's stored presentation overwrite live tab history", () => {
    const panelStateId = "window-local-history";
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => ({
        state: useFixedPanelTabsState(panelStateId, null),
        activate: useSetFixedRightTerminalActiveTerminal(panelStateId, null),
        close: useRemoveFixedRightTerminalTab(panelStateId, null),
      }),
      { wrapper: createQueryWrapper(queryClient) },
    );

    act(() => result.current.activate("source"));
    act(() => result.current.activate("detour"));
    const live = result.current.state;

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: getFixedPanelTabsStateStorageKey({ threadId: panelStateId }),
          newValue: serializeFixedPanelTabsState({
            state: {
              ...live,
              secondary: {
                ...live.secondary,
                activeTabId: createTerminalFixedPanelTab({
                  terminalId: "source",
                }).id,
              },
            },
          }),
          storageArea: window.localStorage,
        }),
      );
    });

    expect(result.current.state).toBe(live);
    act(() => result.current.close("detour"));
    expect(result.current.state.secondary.activeTabId).toBe(
      createTerminalFixedPanelTab({ terminalId: "source" }).id,
    );
  });

  it("does not restore a removed placeholder when a stale client closes a terminal", async () => {
    const queryClient = createTestQueryClient();
    const threadId = "stale-terminal-close";
    const info = createThreadInfoFixedPanelTab();
    const source = createTerminalFixedPanelTab({ terminalId: "source" });
    const detour = createTerminalFixedPanelTab({ terminalId: "detour" });
    const placeholder = createNewTabFixedPanelTab();
    setCachedThreadTabs(queryClient, threadId, {
      revision: 9,
      tabs: [info, source, detour],
    });
    apiMocks.updateThreadTabs.mockResolvedValue({
      revision: 10,
      tabs: [info, source],
    });

    scheduleThreadTabsPersistence({
      queryClient,
      threadId,
      previousTabs: [info, source, placeholder, detour],
      tabs: [info, source, placeholder],
    });

    await waitFor(() => {
      expect(apiMocks.updateThreadTabs).toHaveBeenCalledWith({
        expectedRevision: 9,
        tabs: [info, source],
        threadId,
      });
    });
  });

  it("keeps non-thread panel tabs local", () => {
    const panelStateId = "root-compose";
    const localTab = createThreadInfoFixedPanelTab();
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => ({
        state: useFixedPanelTabsState(panelStateId, null),
        update: useUpdateFixedPanelTabsState(panelStateId, null),
      }),
      { wrapper: createQueryWrapper(queryClient) },
    );

    act(() => {
      result.current.update((current) => ({
        ...current,
        secondary: {
          activeTabId: localTab.id,
          isOpen: true,
          tabs: [localTab],
        },
      }));
    });

    expect(result.current.state.secondary.tabs).toEqual([localTab]);
    expect(apiMocks.getThreadTabs).not.toHaveBeenCalled();
    expect(apiMocks.updateThreadTabs).not.toHaveBeenCalled();
  });

  it("adopts server tabs while keeping presentation state local", async () => {
    const threadId = "sync-remote-tabs";
    const localTab = createThreadInfoFixedPanelTab();
    const lastUsedAt = Date.now();

    const remoteTab = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://remote.example.com",
    });

    window.localStorage.setItem(
      getFixedPanelTabsStateStorageKey({ threadId }),
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt,
          secondary: {
            activeTabId: localTab.id,
            isOpen: true,
            tabs: [localTab],
          },
        }),
      }),
    );
    apiMocks.getThreadTabs.mockResolvedValue({
      revision: 4,
      tabs: [remoteTab],
    });
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => useFixedPanelTabsState(threadId, threadId),
      {
        wrapper: createQueryWrapper(queryClient),
      },
    );

    await waitFor(() => {
      expect(result.current.secondary.tabs).toEqual([remoteTab]);
    });
    expect(result.current).toMatchObject({
      lastUsedAt,
      secondary: { activeTabId: remoteTab.id, isOpen: true },
    });
  });

  it("closes an open thread panel when hydration leaves no tabs", async () => {
    const threadId = "sync-open-empty-panel";
    const lastUsedAt = Date.now();
    window.localStorage.setItem(
      getFixedPanelTabsStateStorageKey({ threadId }),
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt,
          secondary: {
            activeTabId: null,
            isOpen: true,
            tabs: [],
          },
        }),
      }),
    );
    apiMocks.getThreadTabs.mockResolvedValue({ revision: 2, tabs: [] });
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => useFixedPanelTabsState(threadId, threadId),
      { wrapper: createQueryWrapper(queryClient) },
    );

    await waitFor(() => expect(apiMocks.getThreadTabs).toHaveBeenCalled());

    expect(result.current.secondary).toEqual({
      activeTabId: null,
      isOpen: false,
      tabs: [],
    });
  });

  it("migrates existing local tabs when the server has no tab row", async () => {
    const threadId = "sync-local-migration";

    const localTab = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://example.com",
    });

    window.localStorage.setItem(
      getFixedPanelTabsStateStorageKey({ threadId }),
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt: Date.now(),
          secondary: {
            activeTabId: localTab.id,
            isOpen: true,
            tabs: [localTab],
          },
        }),
      }),
    );
    apiMocks.getThreadTabs.mockResolvedValue({ revision: 0, tabs: [] });
    apiMocks.updateThreadTabs.mockResolvedValue({
      revision: 1,
      tabs: [localTab],
    });
    const queryClient = createTestQueryClient();
    renderHook(() => useFixedPanelTabsState(threadId, threadId), {
      wrapper: createQueryWrapper(queryClient),
    });

    await waitFor(() => {
      expect(apiMocks.updateThreadTabs).toHaveBeenCalledWith({
        expectedRevision: 0,
        tabs: [localTab],
        threadId,
      });
    });
  });

  it("uses server tabs when local migration is stale", async () => {
    const threadId = "sync-stale-migration";

    const localTab = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://local.example.com",
    });

    const serverTab = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://server.example.com",
    });

    window.localStorage.setItem(
      getFixedPanelTabsStateStorageKey({ threadId }),
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt: Date.now(),
          secondary: {
            activeTabId: localTab.id,
            isOpen: true,
            tabs: [localTab],
          },
        }),
      }),
    );
    apiMocks.getThreadTabs
      .mockResolvedValueOnce({ revision: 0, tabs: [] })
      .mockResolvedValueOnce({ revision: 1, tabs: [serverTab] });
    apiMocks.updateThreadTabs.mockRejectedValueOnce(
      new OmnyoHttpError({
        body: null,
        code: "thread_tabs_conflict",
        message: "changed",
        status: 409,
      }),
    );
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => useFixedPanelTabsState(threadId, threadId),
      { wrapper: createQueryWrapper(queryClient) },
    );

    await waitFor(() => {
      expect(apiMocks.updateThreadTabs).toHaveBeenCalledWith({
        expectedRevision: 0,
        tabs: [localTab],
        threadId,
      });
    });
    await waitFor(() => {
      expect(apiMocks.getThreadTabs).toHaveBeenCalledTimes(2);
      expect(result.current.secondary.tabs).toEqual([serverTab]);
    });
  });

  it("persists tab-list changes but not presentation-only changes", async () => {
    const threadId = "sync-local-updates";
    apiMocks.getThreadTabs.mockResolvedValue({ revision: 2, tabs: [] });
    const savedTab = createThreadInfoFixedPanelTab();
    apiMocks.updateThreadTabs.mockResolvedValue({
      revision: 3,
      tabs: [savedTab],
    });
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => ({
        state: useFixedPanelTabsState(threadId, threadId),
        update: useUpdateFixedPanelTabsState(threadId, threadId),
      }),
      { wrapper: createQueryWrapper(queryClient) },
    );

    await waitFor(() => expect(apiMocks.getThreadTabs).toHaveBeenCalled());

    act(() => {
      result.current.update((current) => ({
        ...current,
        secondary: {
          activeTabId: savedTab.id,
          isOpen: true,
          tabs: [savedTab],
        },
      }));
    });
    await waitFor(() => {
      expect(apiMocks.updateThreadTabs).toHaveBeenCalledWith({
        expectedRevision: 2,
        tabs: [savedTab],
        threadId,
      });
    });

    apiMocks.updateThreadTabs.mockClear();
    act(() => {
      result.current.update((current) => ({
        ...current,
        secondary: { ...current.secondary, isOpen: false },
      }));
    });
    expect(apiMocks.updateThreadTabs).not.toHaveBeenCalled();
  });

  it("refreshes from the server after a stale local write", async () => {
    const threadId = "sync-stale-write";
    const originalTab = createThreadInfoFixedPanelTab();

    const localTab = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://local.example.com",
    });

    const concurrentTab = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://concurrent.example.com",
    });

    apiMocks.getThreadTabs
      .mockResolvedValueOnce({ revision: 1, tabs: [originalTab] })
      .mockResolvedValueOnce({
        revision: 2,
        tabs: [originalTab, concurrentTab],
      });
    apiMocks.updateThreadTabs.mockRejectedValueOnce(
      new OmnyoHttpError({
        body: null,
        code: "thread_tabs_conflict",
        message: "changed",
        status: 409,
      }),
    );
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => ({
        state: useFixedPanelTabsState(threadId, threadId),
        update: useUpdateFixedPanelTabsState(threadId, threadId),
      }),
      { wrapper: createQueryWrapper(queryClient) },
    );

    await waitFor(() => {
      expect(result.current.state.secondary.tabs).toEqual([originalTab]);
    });

    act(() => {
      result.current.update((current) => ({
        ...current,
        secondary: {
          ...current.secondary,
          tabs: [...current.secondary.tabs, localTab],
        },
      }));
    });

    await waitFor(() => {
      expect(apiMocks.updateThreadTabs).toHaveBeenCalledWith({
        expectedRevision: 1,
        tabs: [originalTab, localTab],
        threadId,
      });
    });
    await waitFor(() => {
      expect(apiMocks.getThreadTabs).toHaveBeenCalledTimes(2);
      expect(result.current.state.secondary.tabs).toEqual([
        originalTab,
        concurrentTab,
      ]);
    });
    expect(apiMocks.updateThreadTabs).toHaveBeenCalledTimes(1);
  });
});

describe("fixed panel tab storage churn", () => {
  it("remembers open and explicitly closed sidebars across chat switches and reloads", () => {
    const mount = () =>
      renderHook(
        (id: string) => ({
          isOpen: useFixedPanelTabsState(id, null).secondary.isOpen,
          open: useOpenFixedSecondaryPanel(id, null),
          close: useCloseFixedSecondaryPanel(id, null),
        }),
        {
          initialProps: "thr_a",
          wrapper: createQueryWrapper(createTestQueryClient()),
        },
      );

    const first = mount();
    act(() => first.result.current.open());
    first.rerender("thr_b");
    expect(first.result.current.isOpen).toBe(false);
    act(() => first.result.current.open());
    act(() => first.result.current.close());
    first.rerender("thr_a");
    expect(first.result.current.isOpen).toBe(true);
    first.unmount();
    resetFixedPanelTabsStateForTest();

    const reload = mount();
    expect(reload.result.current.isOpen).toBe(true);
    reload.rerender("thr_b");
    expect(reload.result.current.isOpen).toBe(false);
  });

  it("keeps chat visibility when stale tab content is pruned", () => {
    const threadId = "thr_idle";
    const tab = createTerminalFixedPanelTab({ terminalId: "old" });
    const key = getFixedPanelTabsStateStorageKey({ threadId });
    window.localStorage.setItem(
      key,
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt: Date.now(),
          secondary: { activeTabId: tab.id, isOpen: false, tabs: [tab] },
        }),
      }),
    );

    const mount = () =>
      renderHook(
        () => ({
          panel: useFixedPanelTabsState(threadId, null).secondary,
          open: useOpenFixedSecondaryPanel(threadId, threadId),
          close: useCloseFixedSecondaryPanel(threadId, threadId),
        }),
        { wrapper: createQueryWrapper(createTestQueryClient()) },
      );

    const expire = () => {
      resetFixedPanelTabsStateForTest();
      pruneFixedPanelTabsStorage({
        now: Date.now() + FIXED_PANEL_TABS_IDLE_EXPIRY_MS + 1,
      });
      expect(window.localStorage.getItem(key)).toBeNull();
    };

    const first = mount();
    act(() => first.result.current.open());
    first.unmount();
    expire();
    const restored = mount();
    expect(restored.result.current.panel).toMatchObject({
      isOpen: true,
      tabs: [createThreadInfoFixedPanelTab()],
    });
    act(() => restored.result.current.close());
    restored.unmount();
    expire();
    expect(mount().result.current.panel.isOpen).toBe(false);
  });

  it("keeps panel selection in memory when localStorage rejects the write", () => {
    const threadId = "storage-write-failure";
    const storageKey = getFixedPanelTabsStateStorageKey({ threadId });
    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => ({
        selectPanel: useSetFixedSecondaryPanelTab(threadId, null),
        state: useFixedPanelTabsState(threadId, null),
      }),
      { wrapper: createQueryWrapper(queryClient) },
    );

    const setItem = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation((key) => {
        if (key === storageKey) {
          throw new DOMException("quota", "QuotaExceededError");
        }
      });

    act(() => result.current.selectPanel("thread-info"));

    expect(result.current.state.secondary).toMatchObject({
      activeTabId: createThreadInfoFixedPanelTab().id,
      isOpen: true,
    });
    expect(window.localStorage.getItem(storageKey)).toBeNull();
    expect(setItem).toHaveBeenCalledWith(storageKey, expect.any(String));
  });

  it("does not rewrite localStorage when hydration and reconciliation leave the state unchanged", async () => {
    resetFixedPanelTabsStateForTest();
    const threadId = "sync-no-rewrite";

    const remoteTab = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://remote.example.com",
    });

    const storageKey = getFixedPanelTabsStateStorageKey({ threadId });
    window.localStorage.setItem(
      storageKey,
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt: Date.now(),
          secondary: {
            activeTabId: remoteTab.id,
            isOpen: true,
            tabs: [remoteTab],
          },
        }),
      }),
    );
    apiMocks.getThreadTabs.mockResolvedValue({
      revision: 4,
      tabs: [remoteTab],
    });
    const setItem = vi.spyOn(Storage.prototype, "setItem");

    try {
      const queryClient = createTestQueryClient();

      const { result } = renderHook(
        () => ({
          state: useFixedPanelTabsState(threadId, threadId),
          update: useUpdateFixedPanelTabsState(threadId, threadId),
        }),
        { wrapper: createQueryWrapper(queryClient) },
      );

      await waitFor(() => {
        expect(apiMocks.getThreadTabs).toHaveBeenCalled();
      });
      await waitFor(() => {
        expect(result.current.state.secondary.tabs).toEqual([remoteTab]);
      });
      expect(setItem).not.toHaveBeenCalledWith(storageKey, expect.anything());

      act(() => {
        result.current.update((current) => current);
      });
      expect(setItem).not.toHaveBeenCalledWith(storageKey, expect.anything());
    } finally {
      setItem.mockRestore();
    }
  });

  it("schedules the storage prune once per page load, off the mount task", () => {
    vi.useFakeTimers();
    resetFixedPanelTabsStorageMaintenanceForTest();

    try {
      const now = Date.now();

      const expiredBlob = serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt: now - FIXED_PANEL_TABS_IDLE_EXPIRY_MS - 1,
        }),
      });

      const firstKey = getFixedPanelTabsStateStorageKey({ threadId: "one" });
      window.localStorage.setItem(firstKey, expiredBlob);

      const first = renderHook(() => useFixedPanelTabsStorageMaintenance());
      expect(window.localStorage.getItem(firstKey)).not.toBeNull();
      act(() => {
        vi.runAllTimers();
      });
      expect(window.localStorage.getItem(firstKey)).toBeNull();
      first.unmount();

      const secondKey = getFixedPanelTabsStateStorageKey({ threadId: "two" });
      window.localStorage.setItem(secondKey, expiredBlob);
      renderHook(() => useFixedPanelTabsStorageMaintenance());
      act(() => {
        vi.runAllTimers();
      });
      expect(window.localStorage.getItem(secondKey)).not.toBeNull();
    } finally {
      vi.useRealTimers();
      resetFixedPanelTabsStorageMaintenanceForTest();
    }
  });

  it("prunes expired and malformed blobs and keeps fresh ones", () => {
    const now = Date.now();
    const freshKey = getFixedPanelTabsStateStorageKey({ threadId: "fresh" });

    const expiredKey = getFixedPanelTabsStateStorageKey({
      threadId: "expired",
    });

    const garbageKey = getFixedPanelTabsStateStorageKey({
      threadId: "garbage",
    });

    const staleShapeKey = getFixedPanelTabsStateStorageKey({
      threadId: "stale-shape",
    });

    window.localStorage.setItem(
      freshKey,
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({ lastUsedAt: now }),
      }),
    );
    window.localStorage.setItem(
      expiredKey,
      serializeFixedPanelTabsState({
        state: createEmptyFixedPanelTabsState({
          lastUsedAt: now - FIXED_PANEL_TABS_IDLE_EXPIRY_MS - 1,
        }),
      }),
    );
    window.localStorage.setItem(garbageKey, "{not json");
    window.localStorage.setItem(
      staleShapeKey,
      JSON.stringify({ lastUsedAt: now, secondary: "nope" }),
    );
    window.localStorage.setItem("unrelated", "keep");

    pruneFixedPanelTabsStorage({ now });

    expect(window.localStorage.getItem(freshKey)).not.toBeNull();
    expect(window.localStorage.getItem(expiredKey)).toBeNull();
    expect(window.localStorage.getItem(garbageKey)).toBeNull();
    expect(window.localStorage.getItem(staleShapeKey)).toBeNull();
    expect(window.localStorage.getItem("unrelated")).toBe("keep");
  });
});

describe("terminal activation history", () => {
  it.each([false, true])(
    "dismisses the empty compact panel after terminal close (sessions synchronized first: %s)",
    (syncBeforeClose) => {
      const panelId = `terminal-close-drawer-${syncBeforeClose}`;
      const queryClient = createTestQueryClient();

      const { result } = renderHook(
        () => {
          const drawer = useThreadSecondaryPanelDrawerVisibility({
            isCompactViewport: true,
            threadId: panelId,
          });

          return {
            drawer,
            state: useFixedPanelTabsState(panelId, null),
            update: useUpdateFixedPanelTabsState(panelId, null),
            activate: useSetFixedRightTerminalActiveTerminal(panelId, null),
            close: useRemoveFixedRightTerminalTab(
              panelId,
              null,
              drawer.closeDrawer,
            ),
          };
        },
        { wrapper: createQueryWrapper(queryClient) },
      );

      act(() => {
        result.current.activate("closing-terminal");
        result.current.drawer.openDrawer();
      });
      expect(result.current.drawer.isDrawerVisible).toBe(true);

      if (syncBeforeClose) {
        act(() =>
          result.current.update((state) =>
            syncTerminalTabsInFixedPanelState({
              state,
              terminalSessions: [],
            }),
          ),
        );
      }

      act(() => result.current.close("closing-terminal"));
      expect(result.current.state.secondary.tabs).toEqual([]);
      expect(result.current.drawer.isDrawerVisible).toBe(false);
    },
  );

  it("returns to the prior tab through the terminal-specific hooks", () => {
    const panelId = "terminal-history";

    const source = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://source.example.com",
    });

    const neighbor = createBrowserFixedPanelTab({
      environmentId: null,
      url: "https://neighbor.example.com",
    });

    const queryClient = createTestQueryClient();

    const { result } = renderHook(
      () => ({
        state: useFixedPanelTabsState(panelId, null),
        update: useUpdateFixedPanelTabsState(panelId, null),
        activate: useSetFixedRightTerminalActiveTerminal(panelId, null),
        close: useRemoveFixedRightTerminalTab(panelId, null),
      }),
      { wrapper: createQueryWrapper(queryClient) },
    );

    act(() =>
      result.current.update(() =>
        createEmptyFixedPanelTabsState({
          secondary: {
            tabs: [source, neighbor],
            activeTabId: source.id,
            isOpen: true,
          },
        }),
      ),
    );
    act(() => result.current.activate("terminal-history"));
    act(() => result.current.close("terminal-history"));
    expect(result.current.state.secondary.activeTabId).toBe(source.id);
  });
});
