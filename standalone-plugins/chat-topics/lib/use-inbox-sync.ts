import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useRealtime, useRpc, useSdk } from "@omnyo/plugin-sdk/app";
import { z } from "zod";
import type { rpcContract } from "./contract.ts";
import {
  inboxStatusOrderSchema,
  readInboxStatusOrder,
  sameStatusOrder,
  statusOrderFromEntries,
  writeInboxStatusOrder,
} from "./inbox-layout.ts";
import {
  applySyncedInboxSections,
  inboxSectionsPayloadSchema,
  isDefaultSections,
  readCurrentInboxSections,
  sameInboxSectionsPayload,
  serializeInboxSections,
  setInboxSectionsPersister,
  type InboxSections,
} from "./inbox-order.ts";
import { CHANGED_CHANNEL, changedPayloadSchema } from "./records.ts";

type RpcClient = ReturnType<typeof useRpc<typeof rpcContract>>;

const preferencesOutputSchema = z.object({
  sections: inboxSectionsPayloadSchema.nullable(),
  statusOrder: inboxStatusOrderSchema.nullable(),
});

let activeRpc: RpcClient | null = null;

let mountCount = 0;

let sectionsRequest = 0;

let statusOrderState: ReadonlyMap<string, readonly string[]> = readInboxStatusOrder();

let lastServerStatusOrder: ReadonlyMap<string, readonly string[]> | null = null;

let statusOrderHydrated = false;

let statusSnapshot = {
  statusOrder: statusOrderState,
  hydrated: statusOrderHydrated,
};

const statusListeners = new Set<() => void>();

function emitStatusOrder() {
  statusSnapshot = {
    statusOrder: statusOrderState,
    hydrated: statusOrderHydrated,
  };

  for (const listener of statusListeners) listener();
}

function subscribeStatusOrder(listener: () => void) {
  statusListeners.add(listener);

  return () => {
    statusListeners.delete(listener);
  };
}

function getStatusOrderSnapshot() {
  return statusSnapshot;
}

export function setLocalInboxStatusOrder(next: ReadonlyMap<string, readonly string[]>) {
  if (next === statusOrderState || sameStatusOrder(next, statusOrderState)) return;
  statusOrderState = next;
  emitStatusOrder();
}

function applyRemoteStatusOrder(entries: readonly (readonly [string, readonly string[]])[]) {
  const remote = statusOrderFromEntries(entries);
  lastServerStatusOrder = remote;
  statusOrderHydrated = true;

  if (!sameStatusOrder(statusOrderState, remote)) {
    statusOrderState = remote;
    writeInboxStatusOrder(remote);
  }

  emitStatusOrder();
}

function pushSectionsToServer(next: InboxSections) {
  const rpc = activeRpc;

  if (rpc === null) return;
  const payload = serializeInboxSections(next);

  void rpc.call("inbox.sections.set", payload).catch((error) => {
    console.warn("Chat Topics could not save inbox section preferences", error);
  });
}

function pushStatusOrderToServer(next: ReadonlyMap<string, readonly string[]>) {
  const rpc = activeRpc;

  if (rpc === null || !statusOrderHydrated) return;

  if (lastServerStatusOrder !== null && sameStatusOrder(next, lastServerStatusOrder)) return;

  const sent = next;
  lastServerStatusOrder = sent;

  void rpc
    .call("inbox.statusOrder.set", {
      statusOrder: Array.from(sent, ([group, ids]) => [group, [...ids]]),
    })
    .then(
      (response) => {
        const parsed = z.object({ statusOrder: inboxStatusOrderSchema }).safeParse(response);

        if (parsed.success && lastServerStatusOrder === sent) {
          lastServerStatusOrder = statusOrderFromEntries(parsed.data.statusOrder);
        }
      },
      (error) => {
        if (lastServerStatusOrder === sent) lastServerStatusOrder = null;
        console.warn("Chat Topics could not save inbox status order", error);
      },
    );
}

function syncPreferences(rpc: RpcClient) {
  const request = ++sectionsRequest;
  const localSections = readCurrentInboxSections();

  const canApplySections = () =>
    request === sectionsRequest && readCurrentInboxSections() === localSections;

  void rpc.call("inbox.preferences.get", {}).then(
    (raw) => {
      const parsed = preferencesOutputSchema.safeParse(raw);

      if (!parsed.success) return;
      const { sections, statusOrder } = parsed.data;

      if (canApplySections()) {
        if (sections !== null) {
          applySyncedInboxSections(sections);
        } else if (!isDefaultSections(localSections)) {
          const payload = serializeInboxSections(localSections);

          void rpc.call("inbox.sections.set", payload).then(
            (saved) => {
              const savedParsed = z
                .object({ sections: inboxSectionsPayloadSchema })
                .safeParse(saved);

              if (
                canApplySections() &&
                savedParsed.success &&
                !sameInboxSectionsPayload(savedParsed.data.sections, payload)
              ) {
                applySyncedInboxSections(savedParsed.data.sections);
              }
            },
            (error) => {
              console.warn("Chat Topics could not seed inbox section preferences", error);
            },
          );
        }
      }

      if (statusOrder !== null) {
        applyRemoteStatusOrder(statusOrder);
      } else {
        lastServerStatusOrder = new Map();
        statusOrderHydrated = true;
        emitStatusOrder();
      }
    },
    (error) => {
      console.warn("Chat Topics could not load inbox preferences", error);
    },
  );
}

export function useInboxPreferencesSync(): void {
  const rpc = useRpc<typeof rpcContract>();
  const sdk = useSdk();

  useEffect(() => {
    activeRpc = rpc;
    mountCount += 1;

    if (mountCount === 1) {
      setInboxSectionsPersister(pushSectionsToServer);
      syncPreferences(rpc);
    }

    return () => {
      mountCount -= 1;

      if (mountCount <= 0) {
        mountCount = 0;
        activeRpc = null;
        sectionsRequest += 1;
        setInboxSectionsPersister(null);
      }
    };
  }, [rpc]);

  useEffect(
    () =>
      sdk.subscribe({
        event: "realtime:connection",
        callback: (event) => {
          if (event.state === "connected") syncPreferences(rpc);
        },
      }),
    [sdk, rpc],
  );

  useRealtime(CHANGED_CHANNEL, (payload) => {
    const parsed = changedPayloadSchema.safeParse(payload);

    if (!parsed.success) return;

    if (parsed.data.kind === "inbox-sections") {
      sectionsRequest += 1;
      applySyncedInboxSections(parsed.data.sections);
    } else if (parsed.data.kind === "inbox-status-order") {
      applyRemoteStatusOrder(parsed.data.statusOrder);
    }
  });
}

export function useSyncedInboxStatusOrder() {
  const snapshot = useSyncExternalStore(
    subscribeStatusOrder,
    getStatusOrderSnapshot,
    getStatusOrderSnapshot,
  );

  const push = useCallback((next: ReadonlyMap<string, readonly string[]>) => {
    pushStatusOrderToServer(next);
  }, []);

  return {
    statusOrder: snapshot.statusOrder,
    hydrated: snapshot.hydrated,
    push,
  };
}
