// @vitest-environment jsdom

import { createDeferredPromise } from "@omnyo/test-helpers";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  readSendOutboxSnapshot,
  startSendOutbox,
  subscribeSendOutbox,
} from "@/lib/send-outbox/send-outbox";
import type { SendOutboxStore } from "@/lib/send-outbox/send-outbox-store";
import { useOutboxCreatedChatId } from "./WaitingToSendCard";

const storage = vi.hoisted(() => {
  const listeners = new Set<() => void>();

  const store = {
    list: async () => [],
    readAlias: vi.fn<SendOutboxStore["readAlias"]>(),
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  } satisfies Pick<SendOutboxStore, "list" | "readAlias" | "subscribe">;

  return { listeners, store };
});

vi.mock("@/lib/send-outbox/send-outbox-store", () => ({
  createIndexedDbSendOutboxStore: () => storage.store,
}));

vi.mock("@/lib/send-outbox/send-outbox-drain", () => ({
  createSendOutboxDrainer: () => ({ wake: () => undefined }),
}));

vi.mock("@/lib/send-outbox/send-outbox-failure", () => ({
  classifyOutboxFailure: () => ({ kind: "retry" }),
  sdkSendOutboxTransport: { readStoreId: async () => "store" },
}));

vi.mock("@/lib/ws", () => ({
  wsManager: {
    onConnected: () => () => undefined,
    onResumed: () => () => undefined,
  },
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("recovers a chat settled in another tab without an entry snapshot change", async () => {
  vi.stubGlobal("indexedDB", {});
  const queryClient = new QueryClient();
  await startSendOutbox(queryClient);

  const entries = readSendOutboxSnapshot();
  expect(entries).toEqual([]);

  const entriesChanged = vi.fn();
  const unsubscribe = subscribeSendOutbox(entriesChanged);
  const oldRead = createDeferredPromise<string | null>();
  storage.store.readAlias.mockReturnValueOnce(oldRead.promise);

  try {
    const { result } = renderHook(() => useOutboxCreatedChatId("pending-chat"));
    await waitFor(() =>
      expect(storage.store.readAlias).toHaveBeenCalledExactlyOnceWith(
        "pending-chat",
      ),
    );
    expect(result.current).toBeNull();

    await act(async () => {
      storage.store.readAlias.mockResolvedValue("thr_created");

      for (const listener of storage.listeners) listener();
    });

    expect(result.current).toBe("thr_created");
    expect(readSendOutboxSnapshot()).toBe(entries);
    expect(entriesChanged).not.toHaveBeenCalled();

    await act(async () => {
      oldRead.resolve(null);
    });
    expect(result.current).toBe("thr_created");
  } finally {
    oldRead.resolve(null);
    unsubscribe();
    queryClient.clear();
  }
});
