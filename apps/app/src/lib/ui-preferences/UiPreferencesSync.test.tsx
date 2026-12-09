// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { createStore, Provider as JotaiProvider, useSetAtom } from "jotai";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultUiPreferences } from "@omnyo/domain";
import type { UiPreferencesResponse } from "@omnyo/server-contract";
import { setCachedUiPreferences } from "@/hooks/cache-owners/ui-preferences-cache-owner";
import { createSyncedPreferenceAtom } from "./synced-preference-atom";
import {
  readEffectiveUiPreferenceValue,
  resetUiPreferencesSyncForTest,
} from "./ui-preferences-sync";
import {
  UiPreferencesSync,
  useEffectiveUiPreference,
  useUiPreferencesLoadState,
  useUiPreferencesReady,
} from "./UiPreferencesSync";

const mocks = vi.hoisted(() => ({ list: vi.fn(), set: vi.fn() }));

vi.mock("@/lib/sdk", async () => {
  const actual = await import("@omnyo/sdk/browser");

  return {
    OmnyoHttpError: actual.OmnyoHttpError,
    sdk: {
      system: { uiPreferences: { list: mocks.list, set: mocks.set } },
    },
  };
});

vi.mock("@/hooks/useRealtimeSubscription", () => ({
  useSystemRealtimeSubscription: () => {},
}));

function createWrapper(queryClient: QueryClient) {
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

function defaultPreferencesResponse(): UiPreferencesResponse {
  return {
    preferences: Object.fromEntries(
      Object.entries(defaultUiPreferences).map(([key, value]) => [
        key,
        { revision: 0, value },
      ]),
    ) as UiPreferencesResponse["preferences"],
  };
}

describe("useUiPreferencesReady", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    mocks.list.mockReset();
    mocks.set.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  afterEach(() => {
    resetUiPreferencesSyncForTest();
    queryClient.clear();
  });

  it("stays not ready until the preferences query resolves", async () => {
    let resolve: ((value: unknown) => void) | null = null;
    mocks.list.mockImplementation(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );

    const { result } = renderHook(() => useUiPreferencesReady(), {
      wrapper: createWrapper(queryClient),
    });

    expect(result.current).toBe(false);
    await act(async () => {
      resolve!(defaultPreferencesResponse());
    });
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("becomes ready with defaults when the query fails", async () => {
    mocks.list.mockRejectedValue(new Error("offline"));

    const { result } = renderHook(() => useUiPreferencesReady(), {
      wrapper: createWrapper(queryClient),
    });

    expect(result.current).toBe(false);
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("stays ready while a failed query fetches again for a new observer", async () => {
    let resolve: ((value: unknown) => void) | null = null;
    mocks.list
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      );
    const wrapper = createWrapper(queryClient);

    const first = renderHook(
      () => ({
        ready: useUiPreferencesReady(),
        state: useUiPreferencesLoadState(),
      }),
      { wrapper },
    );

    await waitFor(() => expect(first.result.current.state).toBe("failed"));

    const second = renderHook(() => useUiPreferencesReady(), { wrapper });

    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(second.result.current).toBe(true);
    expect(first.result.current).toEqual({ ready: true, state: "failed" });

    await act(async () => {
      resolve!(defaultPreferencesResponse());
    });
    await waitFor(() => expect(first.result.current.state).toBe("loaded"));
  });
});

describe("useEffectiveUiPreference", () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    mocks.list.mockReset();
    mocks.set.mockReset();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
  });

  afterEach(() => {
    resetUiPreferencesSyncForTest();
    queryClient.clear();
  });

  it("reads warm cached preference synchronously on first render and normalizes __builtin__", () => {
    const store = createStore();

    const providerAtom = createSyncedPreferenceAtom(
      "sidebar.threadListProvider",
    );

    const response = defaultPreferencesResponse();
    response.preferences["sidebar.threadListProvider"] = {
      revision: 2,
      value: "__builtin__",
    };
    setCachedUiPreferences(queryClient, response);

    const observedOnFirstRender: Array<{
      value: string;
      ready: boolean;
      loadState: string;
    }> = [];

    const { result } = renderHook(
      () => {
        const effective = useEffectiveUiPreference(
          "sidebar.threadListProvider",
          providerAtom,
        );

        observedOnFirstRender.push(effective);

        return effective;
      },
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <JotaiProvider store={store}>
            <QueryClientProvider client={queryClient}>
              {children}
            </QueryClientProvider>
          </JotaiProvider>
        ),
      },
    );

    expect(observedOnFirstRender[0]).toEqual({
      value: "chat-topics/topics",
      ready: true,
      loadState: "loaded",
    });
    expect(result.current.value).toBe("chat-topics/topics");
    expect(
      readEffectiveUiPreferenceValue(
        "sidebar.threadListProvider",
        queryClient,
        store,
      ),
    ).toBe("chat-topics/topics");

    response.preferences["sidebar.threadListProvider"] = {
      revision: 3,
      value: "thread-list/thread-list",
    };
    setCachedUiPreferences(queryClient, response);
    expect(
      readEffectiveUiPreferenceValue(
        "sidebar.threadListProvider",
        queryClient,
        store,
      ),
    ).toBe("chat-topics/topics");
  });

  it("reports not ready while cold preferences are loading, then reflects optimistic writes over cached data", async () => {
    let resolveList: ((value: unknown) => void) | null = null;
    mocks.list.mockImplementation(
      () =>
        new Promise((r) => {
          resolveList = r;
        }),
    );

    let resolveSet: ((value: unknown) => void) | null = null;
    mocks.set.mockImplementation(
      () =>
        new Promise((r) => {
          resolveSet = r;
        }),
    );

    const store = createStore();

    const providerAtom = createSyncedPreferenceAtom(
      "sidebar.threadListProvider",
    );

    const { result } = renderHook(
      () => ({
        effective: useEffectiveUiPreference(
          "sidebar.threadListProvider",
          providerAtom,
        ),
        setProvider: useSetAtom(providerAtom),
      }),
      {
        wrapper: ({ children }: { children: ReactNode }) => (
          <JotaiProvider store={store}>
            <QueryClientProvider client={queryClient}>
              <UiPreferencesSync />
              {children}
            </QueryClientProvider>
          </JotaiProvider>
        ),
      },
    );

    expect(result.current.effective).toEqual({
      value: "__automatic__",
      ready: false,
      loadState: "loading",
    });

    await act(async () => {
      const response = defaultPreferencesResponse();
      response.preferences["sidebar.threadListProvider"] = {
        revision: 1,
        value: "__automatic__",
      };
      resolveList!(response);
    });

    await waitFor(() =>
      expect(result.current.effective).toEqual({
        value: "__automatic__",
        ready: true,
        loadState: "loaded",
      }),
    );

    act(() => {
      result.current.setProvider("chat-topics/topics");
    });

    expect(result.current.effective.value).toBe("chat-topics/topics");
    expect(
      readEffectiveUiPreferenceValue(
        "sidebar.threadListProvider",
        queryClient,
        store,
      ),
    ).toBe("chat-topics/topics");

    await waitFor(() => expect(mocks.set).toHaveBeenCalledTimes(1));

    await act(async () => {
      resolveSet!({
        key: "sidebar.threadListProvider",
        revision: 2,
        value: "chat-topics/topics",
      });
    });

    await waitFor(() =>
      expect(
        readEffectiveUiPreferenceValue(
          "sidebar.threadListProvider",
          queryClient,
          store,
        ),
      ).toBe("chat-topics/topics"),
    );
  });

  it("stays ready across remounts when ui preferences fetch failed", async () => {
    let resolveSecond: ((value: unknown) => void) | null = null;
    mocks.list
      .mockRejectedValueOnce(new Error("offline"))
      .mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolveSecond = r;
          }),
      );

    const store = createStore();

    const providerAtom = createSyncedPreferenceAtom(
      "sidebar.threadListProvider",
    );

    const wrapper = ({ children }: { children: ReactNode }) => (
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      </JotaiProvider>
    );

    const first = renderHook(
      () =>
        useEffectiveUiPreference("sidebar.threadListProvider", providerAtom),
      { wrapper },
    );

    await waitFor(() =>
      expect(first.result.current).toEqual({
        value: "__automatic__",
        loadState: "failed",
        ready: true,
      }),
    );

    const second = renderHook(
      () =>
        useEffectiveUiPreference("sidebar.threadListProvider", providerAtom),
      { wrapper },
    );

    await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));
    expect(second.result.current.ready).toBe(true);
    expect(first.result.current.loadState).toBe("failed");

    await act(async () => {
      const response = defaultPreferencesResponse();
      response.preferences["sidebar.threadListProvider"] = {
        revision: 5,
        value: "chat-topics/topics",
      };
      resolveSecond!(response);
    });

    await waitFor(() =>
      expect(first.result.current).toEqual({
        value: "chat-topics/topics",
        loadState: "loaded",
        ready: true,
      }),
    );
  });
});
