// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createStore, Provider as JotaiProvider } from "jotai";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  defaultUiPreferences,
  type UiPreferenceKey,
  type UiPreferenceValue,
} from "@omnyo/domain";
import type { UiPreferencesResponse } from "@omnyo/server-contract";
import { makeThreadListEntry } from "@omnyo/test-helpers/domain-fixtures";
import { DEFAULT_SOLO_TEAM_ME, teamMeQueryKey } from "@/lib/team";
import { NativeShellChatsPage } from "@/components/native-shell/NativeShellChatsPage";
import { resetAllCrashedPluginSlotsForTest } from "@/components/plugin/PluginSlotMount";
import { SidebarProvider } from "@/components/ui/sidebar";
import { setCachedUiPreferences } from "@/hooks/cache-owners/ui-preferences-cache-owner";
import { sidebarNavigationQueryKey } from "@/hooks/queries/query-keys";
import { definePluginApp } from "@/lib/plugin-app-definition";
import {
  beginPluginFrontendDiscoveryPass,
  finishPluginFrontendDiscoveryPass,
  markPluginFrontendBootStarted,
  markPluginFrontendsSettled,
  resetPluginFrontendBootStateForTest,
  settlePluginFrontendDiscoveryPlugin,
} from "@/lib/plugin-frontend-boot-state";
import * as pluginFrontendLazy from "@/lib/plugin-frontend-lazy";
import {
  createPluginFrontendReconcileState,
  reconcilePluginFrontends,
  type PluginFrontendCandidate,
  type PluginFrontendInventoryEntry,
  type PluginFrontendReconcileDeps,
} from "@/lib/plugin-frontend";
import {
  beginPluginSlotBatch,
  flushPluginSlotChanges,
  getPluginSlotSnapshot,
  removePluginSlotRegistrations,
  resetPluginSlotStoreForTest,
  setPluginSlotRegistrations,
} from "@/lib/plugin-slots";
import {
  readEffectiveUiPreferenceValue,
  resetUiPreferencesSyncForTest,
} from "@/lib/ui-preferences/ui-preferences-sync";
import { UiPreferencesSync } from "@/lib/ui-preferences/UiPreferencesSync";
import {
  makeProjectWithThreadsResponse,
  makeSidebarBootstrapResponse,
} from "@/test/fixtures/projects";
import { PluginThreadList } from "./PluginThreadList";
import { useThreadListReplacement } from "./threadListProvider";

const sdkMocks = vi.hoisted(() => ({
  listUiPreferences: vi.fn(),
  setUiPreference: vi.fn(),
}));

vi.mock("@/lib/sdk", async () => {
  const actual = await import("@omnyo/sdk/browser");

  return {
    OmnyoHttpError: actual.OmnyoHttpError,
    sdk: {
      system: {
        uiPreferences: {
          list: sdkMocks.listUiPreferences,
          set: sdkMocks.setUiPreference,
        },
      },
    },
  };
});

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useSystemRealtimeSubscription: () => {},
  useEnvironmentListRealtimeSubscription: () => {},
  useHostListRealtimeSubscription: () => {},
  useProjectListRealtimeSubscription: () => {},
  useThreadListRealtimeSubscription: () => {},
}));

vi.mock("@/components/ui/app-toast", () => ({
  appToast: { error: vi.fn() },
}));

function makeUiPreferencesResponse(
  overrides: Partial<{
    [Key in UiPreferenceKey]: {
      revision: number;
      value: UiPreferenceValue<Key>;
    };
  }> = {},
): UiPreferencesResponse {
  const preferences = Object.fromEntries(
    Object.entries(defaultUiPreferences).map(([key, value]) => [
      key,
      { revision: 0, value },
    ]),
  ) as UiPreferencesResponse["preferences"];

  return { preferences: { ...preferences, ...overrides } };
}

function makeCandidate(
  pluginId: string,
  jsBytes: number,
  startupHints?: PluginFrontendCandidate["bundle"]["startupHints"],
): PluginFrontendCandidate {
  return {
    pluginId,
    bundle: {
      jsUrl: `/api/v1/plugins/${pluginId}/assets/app.js?h=h`,
      cssUrl: null,
      jsBytes,
      hash: "h",
      sdkMajor: 0,
      sdkVersion: "0.1.0",
      compatible: true,
      ...(startupHints === undefined ? {} : { startupHints }),
    },
  };
}

function threadListModule(
  pluginId: string,
  slotId: string,
  label: string,
  onMount?: (providerKey: string) => void,
) {
  const providerKey = `${pluginId}/${slotId}`;

  function Component() {
    onMount?.(providerKey);

    return <div data-testid={`mounted-${providerKey}`}>{label}</div>;
  }

  return {
    default: definePluginApp((app) => {
      app.slots.experimental_threadList({
        id: slotId,
        title: label,
        component: Component,
      });
    }),
  };
}

function emptyModule() {
  return { default: definePluginApp(() => {}) };
}

function createHarness() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });

  queryClient.setQueryData(teamMeQueryKey(), DEFAULT_SOLO_TEAM_ME);
  queryClient.setQueryData(
    sidebarNavigationQueryKey(),
    makeSidebarBootstrapResponse({
      projects: [
        makeProjectWithThreadsResponse({
          id: "proj_web",
          name: "Web",
          threads: [
            makeThreadListEntry({
              id: "thr_core",
              projectId: "proj_web",
              title: "Read me now",
            }),
          ],
        }),
      ],
    }),
  );

  const store = createStore();
  const reconcileState = createPluginFrontendReconcileState();
  const mountedProviders: string[] = [];

  const recordMount = (key: string) => {
    mountedProviders.push(key);
  };

  let inventory: PluginFrontendInventoryEntry[] = [];

  const deferredImports = new Map<
    string,
    { resolve: (mod: unknown) => void; reject: (error: Error) => void }
  >();

  const moduleFactories = new Map<string, () => unknown>();

  const deps: PluginFrontendReconcileDeps = {
    fetchCandidates: async () => inventory,
    importModule: (url) => {
      const match = /\/plugins\/([^/]+)\//u.exec(url);
      const pluginId = match?.[1] ?? url;
      const factory = moduleFactories.get(pluginId);

      if (factory !== undefined) {
        return Promise.resolve(factory());
      }

      return new Promise((resolve, reject) => {
        deferredImports.set(pluginId, { resolve, reject });
      });
    },
    applyCss: () => {},
    retainCss: () => () => {},
    resetCrashedSlots: () => {},
    setRegistrations: setPluginSlotRegistrations,
    removeRegistrations: removePluginSlotRegistrations,
    beginSlotBatch: () => beginPluginSlotBatch({ maxHoldMs: 150 }),
    flushVisibleSlots: flushPluginSlotChanges,
    warn: () => {},
    routePluginId: () => null,
    threadListProviderPreference: () =>
      readEffectiveUiPreferenceValue(
        "sidebar.threadListProvider",
        queryClient,
        store,
      ),
    registeredThreadListSlots: () => getPluginSlotSnapshot().threadLists,
    discovery: {
      beginPass: beginPluginFrontendDiscoveryPass,
      settlePlugin: settlePluginFrontendDiscoveryPlugin,
      finishPass: finishPluginFrontendDiscoveryPass,
    },
  };

  function HarnessShell({
    children,
    includeSync = true,
  }: {
    children?: ReactNode;
    includeSync?: boolean;
  }) {
    const replacement = useThreadListReplacement();
    const [, setTick] = useState(0);

    return (
      <div>
        {includeSync ? <UiPreferencesSync /> : null}
        <button
          type="button"
          data-testid="force-rerender"
          onClick={() => setTick((n) => n + 1)}
        >
          rerender
        </button>
        <PluginThreadList replacement={replacement} onNavigate={() => {}} />
        {children}
      </div>
    );
  }

  function renderSidebar(options?: {
    seedPreferences?: UiPreferencesResponse;
    nativeShell?: boolean;
  }) {
    if (options?.seedPreferences !== undefined) {
      setCachedUiPreferences(queryClient, options.seedPreferences);
    }

    return render(
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <SidebarProvider>
              {options?.nativeShell ? (
                <>
                  <UiPreferencesSync />
                  <NativeShellChatsPage />
                </>
              ) : (
                <HarnessShell />
              )}
            </SidebarProvider>
          </MemoryRouter>
        </QueryClientProvider>
      </JotaiProvider>,
    );
  }

  return {
    queryClient,
    store,
    reconcileState,
    deps,
    mountedProviders,
    recordMount,
    setInventory: (entries: PluginFrontendInventoryEntry[]) => {
      inventory = entries;
    },
    setImmediateModule: (pluginId: string, factory: () => unknown) => {
      moduleFactories.set(pluginId, factory);
    },
    resolveDeferred: async (pluginId: string, mod: unknown) => {
      const handle = deferredImports.get(pluginId);

      if (handle === undefined) {
        throw new Error(`No deferred import for ${pluginId}`);
      }

      deferredImports.delete(pluginId);
      handle.resolve(mod);
      await flushMicrotasks();
    },
    rejectDeferred: async (pluginId: string, error: Error) => {
      const handle = deferredImports.get(pluginId);

      if (handle === undefined) {
        throw new Error(`No deferred import for ${pluginId}`);
      }

      deferredImports.delete(pluginId);
      handle.reject(error);
      await flushMicrotasks();
    },
    hasDeferred: (pluginId: string) => deferredImports.has(pluginId),
    renderSidebar,
  };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

beforeEach(() => {
  localStorage.clear();
  resetPluginFrontendBootStateForTest();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  resetUiPreferencesSyncForTest();
  sdkMocks.listUiPreferences.mockReset();
  sdkMocks.setUiPreference.mockReset();
});

afterEach(() => {
  cleanup();
  resetPluginFrontendBootStateForTest();
  resetPluginSlotStoreForTest();
  resetAllCrashedPluginSlotsForTest();
  resetUiPreferencesSyncForTest();
  vi.restoreAllMocks();
});

describe("threadListProvider boot flash prevention (end-to-end)", () => {
  it("reports preference failure without assuming an automatic provider", async () => {
    sdkMocks.listUiPreferences.mockRejectedValue(new Error("offline"));
    const h = createHarness();
    h.renderSidebar();
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toContain(
        "Couldn’t load chat list preferences.",
      ),
    );
    expect(screen.queryByRole("link", { name: "Read me now" })).toBeNull();
    expect(h.mountedProviders).toEqual([]);
  });

  it("shows core navigation without flashing bundled chat-topics in automatic mode even when chat-topics settles before b-custom-list (with startupHints and on an old server without startupHints)", async () => {
    for (const withHints of [true, false]) {
      resetPluginFrontendBootStateForTest();
      resetPluginSlotStoreForTest();
      resetAllCrashedPluginSlotsForTest();
      resetUiPreferencesSyncForTest();

      const h = createHarness();
      h.setInventory([
        makeCandidate(
          "chat-topics",
          284_000,
          withHints ? ["sidebar-items", "thread-list"] : undefined,
        ),
        makeCandidate(
          "b-custom-list",
          352_000,
          withHints ? ["thread-list"] : undefined,
        ),
        makeCandidate("tasks", 1_160_000),
      ]);

      h.renderSidebar({ seedPreferences: makeUiPreferencesResponse() });
      expect(screen.getByRole("link", { name: "Read me now" })).toBeTruthy();
      expect(h.mountedProviders).toEqual([]);

      let reconcileDone = Promise.resolve();
      await act(async () => {
        markPluginFrontendBootStarted();
        reconcileDone = reconcilePluginFrontends(h.reconcileState, h.deps);
        await flushMicrotasks();
      });

      if (h.hasDeferred("chat-topics")) {
        await act(async () => {
          await h.resolveDeferred(
            "chat-topics",
            threadListModule(
              "chat-topics",
              "topics",
              "Chat Topics",
              h.recordMount,
            ),
          );
          flushPluginSlotChanges();
        });
      }

      await act(async () => {
        fireEvent.click(screen.getByTestId("force-rerender"));
      });

      expect(h.mountedProviders).toEqual([]);
      expect(screen.getByRole("link", { name: "Read me now" })).toBeTruthy();

      await act(async () => {
        await h.resolveDeferred(
          "b-custom-list",
          threadListModule(
            "b-custom-list",
            "inbox",
            "Custom List",
            h.recordMount,
          ),
        );
      });

      expect(h.mountedProviders).toEqual(["b-custom-list/inbox"]);
      expect(screen.getByTestId("mounted-b-custom-list/inbox")).toBeTruthy();

      await act(async () => {
        await h.resolveDeferred("tasks", emptyModule());
        await reconcileDone;
        markPluginFrontendsSettled();
      });

      expect(h.mountedProviders).toEqual(["b-custom-list/inbox"]);
      cleanup();
    }
  });

  it("keeps core navigation when b-custom-list is starting on pass 1 even after pass 1 finishes, then mounts b-custom-list on pass 2", async () => {
    const h = createHarness();
    h.setImmediateModule("chat-topics", () =>
      threadListModule("chat-topics", "topics", "Chat Topics", h.recordMount),
    );
    h.setInventory([
      makeCandidate("chat-topics", 284_000, ["sidebar-items", "thread-list"]),
      { pluginId: "b-custom-list", starting: true },
    ]);

    h.renderSidebar({ seedPreferences: makeUiPreferencesResponse() });

    await act(async () => {
      markPluginFrontendBootStarted();
      await reconcilePluginFrontends(h.reconcileState, h.deps);
      markPluginFrontendsSettled();
    });

    expect(h.mountedProviders).toEqual([]);
    expect(screen.getByRole("link", { name: "Read me now" })).toBeTruthy();

    h.setInventory([
      makeCandidate("chat-topics", 284_000, ["sidebar-items", "thread-list"]),
      makeCandidate("b-custom-list", 352_000, ["thread-list"]),
    ]);

    let pass2 = Promise.resolve();
    await act(async () => {
      pass2 = reconcilePluginFrontends(h.reconcileState, h.deps);
      await flushMicrotasks();
    });

    expect(h.mountedProviders).toEqual([]);

    await act(async () => {
      await h.resolveDeferred(
        "b-custom-list",
        threadListModule(
          "b-custom-list",
          "inbox",
          "Custom List",
          h.recordMount,
        ),
      );
      await pass2;
    });

    expect(h.mountedProviders).toEqual(["b-custom-list/inbox"]);
  });

  it("keeps an already-mounted sidebar across a later server restart transition", async () => {
    const h = createHarness();
    h.setImmediateModule("b-custom-list", () =>
      threadListModule("b-custom-list", "inbox", "Custom List", h.recordMount),
    );
    h.setImmediateModule("chat-topics", () =>
      threadListModule("chat-topics", "topics", "Chat Topics", h.recordMount),
    );
    h.setInventory([
      makeCandidate("b-custom-list", 352_000, ["thread-list"]),
      makeCandidate("chat-topics", 284_000, ["sidebar-items", "thread-list"]),
    ]);

    h.renderSidebar({ seedPreferences: makeUiPreferencesResponse() });

    await act(async () => {
      markPluginFrontendBootStarted();
      await reconcilePluginFrontends(h.reconcileState, h.deps);
      markPluginFrontendsSettled();
    });

    expect(screen.getByTestId("mounted-b-custom-list/inbox")).toBeTruthy();

    h.setInventory([{ pluginId: "b-custom-list", starting: true }]);

    await act(async () => {
      await reconcilePluginFrontends(h.reconcileState, h.deps);
    });

    expect(screen.getByTestId("mounted-b-custom-list/inbox")).toBeTruthy();
    expect(
      document.querySelector('[data-thread-list-placeholder="loading"]'),
    ).toBeNull();
  });

  it("waits for an alphabetically earlier pending provider before mounting a later non-bundled provider", async () => {
    const h = createHarness();
    h.setInventory([
      makeCandidate("alpha", 900_000, ["thread-list"]),
      makeCandidate("beta", 50_000, ["thread-list"]),
    ]);

    h.renderSidebar({ seedPreferences: makeUiPreferencesResponse() });

    let reconcileDone = Promise.resolve();
    await act(async () => {
      markPluginFrontendBootStarted();
      reconcileDone = reconcilePluginFrontends(h.reconcileState, h.deps);
      await flushMicrotasks();
    });

    await act(async () => {
      await h.resolveDeferred(
        "beta",
        threadListModule("beta", "list", "Beta List", h.recordMount),
      );
      flushPluginSlotChanges();
    });

    expect(h.mountedProviders).toEqual([]);

    await act(async () => {
      await h.resolveDeferred(
        "alpha",
        threadListModule("alpha", "list", "Alpha List", h.recordMount),
      );
      await reconcileDone;
      markPluginFrontendsSettled();
    });

    expect(h.mountedProviders).toEqual(["alpha/list"]);
  });

  it("falls back cleanly to bundled chat-topics if the non-bundled provider fails to load", async () => {
    const h = createHarness();
    h.setInventory([
      makeCandidate("b-custom-list", 352_000, ["thread-list"]),
      makeCandidate("chat-topics", 284_000, ["sidebar-items", "thread-list"]),
    ]);

    h.renderSidebar({ seedPreferences: makeUiPreferencesResponse() });

    let reconcileDone = Promise.resolve();
    await act(async () => {
      markPluginFrontendBootStarted();
      reconcileDone = reconcilePluginFrontends(h.reconcileState, h.deps);
      await flushMicrotasks();
    });

    await act(async () => {
      await h.rejectDeferred("b-custom-list", new Error("network failure"));
      await flushMicrotasks();
    });

    await act(async () => {
      await h.resolveDeferred(
        "chat-topics",
        threadListModule("chat-topics", "topics", "Chat Topics", h.recordMount),
      );
      await reconcileDone;
      markPluginFrontendsSettled();
    });

    expect(h.mountedProviders).toEqual(["chat-topics/topics"]);
  });

  it("holds bundled list while cold preferences load, then mounts explicit pin immediately and shows Retry when pinned plugin fails", async () => {
    let resolvePrefs: ((value: UiPreferencesResponse) => void) | null = null;
    sdkMocks.listUiPreferences.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePrefs = resolve;
        }),
    );

    const h = createHarness();
    h.setImmediateModule("chat-topics", () =>
      threadListModule("chat-topics", "topics", "Chat Topics", h.recordMount),
    );
    h.setInventory([
      makeCandidate("chat-topics", 284_000, ["sidebar-items", "thread-list"]),
      makeCandidate("b-custom-list", 352_000, ["thread-list"]),
    ]);

    h.renderSidebar();

    await waitFor(() =>
      expect(sdkMocks.listUiPreferences).toHaveBeenCalledTimes(1),
    );

    let reconcileDone = Promise.resolve();
    await act(async () => {
      markPluginFrontendBootStarted();
      reconcileDone = reconcilePluginFrontends(h.reconcileState, h.deps);
      await flushMicrotasks();
    });

    expect(h.mountedProviders).toEqual([]);

    await act(async () => {
      resolvePrefs!(
        makeUiPreferencesResponse({
          "sidebar.threadListProvider": {
            revision: 1,
            value: "b-custom-list/inbox",
          },
        }),
      );
      await flushMicrotasks();
    });

    expect(h.mountedProviders).toEqual([]);

    await act(async () => {
      await h.rejectDeferred("b-custom-list", new Error("missing bundle"));
      await reconcileDone;
      markPluginFrontendsSettled();
    });

    expect(h.mountedProviders).toEqual([]);
    expect(
      document.querySelector('[data-thread-list-placeholder="missing"]'),
    ).not.toBeNull();

    const retrySpy = vi
      .spyOn(pluginFrontendLazy, "schedulePluginFrontendReconcile")
      .mockImplementation(() => {});

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(retrySpy).toHaveBeenCalledWith({ startIfUnrequested: true });
  });

  it("prevents flashing on the native mobile Chats page too", async () => {
    const h = createHarness();
    h.setInventory([
      makeCandidate("chat-topics", 284_000, ["sidebar-items", "thread-list"]),
      makeCandidate("b-custom-list", 352_000, ["thread-list"]),
    ]);

    h.renderSidebar({
      seedPreferences: makeUiPreferencesResponse(),
      nativeShell: true,
    });

    let reconcileDone = Promise.resolve();
    await act(async () => {
      markPluginFrontendBootStarted();
      reconcileDone = reconcilePluginFrontends(h.reconcileState, h.deps);
      await flushMicrotasks();
    });

    expect(h.mountedProviders).toEqual([]);

    await act(async () => {
      await h.resolveDeferred(
        "b-custom-list",
        threadListModule(
          "b-custom-list",
          "inbox",
          "Custom List",
          h.recordMount,
        ),
      );
      await h.resolveDeferred(
        "chat-topics",
        threadListModule("chat-topics", "topics", "Chat Topics", h.recordMount),
      );
      await reconcileDone;
      markPluginFrontendsSettled();
    });

    expect(h.mountedProviders).toEqual(["b-custom-list/inbox"]);
    expect(screen.getByTestId("mounted-b-custom-list/inbox")).toBeTruthy();
  });
});
