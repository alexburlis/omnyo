import { useCallback, useEffect, useRef, useState } from "react";
import {
  experimental_useProviders,
  useRealtime,
  useRealtimeConnectionState,
  useRpc,
} from "@omnyo/plugin-sdk/app";
import type { Snapshot, rpcContract } from "../contract.ts";
import { PANEL_POLL_MS, USAGE_CHANGED_CHANNEL } from "../contract.ts";
import { formatAgo } from "../lib/format.ts";
import { FooterUsage } from "./usage-footer.tsx";
import { UsageAvatarRing } from "./usage-avatar-ring.tsx";
import { ProviderGauges } from "./usage-rail.tsx";
import { invalidateResetCredits } from "./reset-credits-cache.ts";
import { useAccountSignIn } from "./account-repair.tsx";

function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);

    return () => clearInterval(timer);
  }, [intervalMs]);

  return now;
}

export type UsagePanelLayout = "rail" | "footer" | "avatar";

type UsageReadFailure = { message: string; retryAttempt: number };

type UsageRequest = { id: number; promise: Promise<void> };

const READ_RETRY_DELAYS_MS = [1_000, 2_000, 4_000];

const USAGE_SNAPSHOT_CACHE_TTL_MS = 30_000;

const usageSnapshotCache = new WeakMap<
  object,
  { snapshot: Snapshot; fetchedAt: number }
>();

const usageSnapshotInFlight = new WeakMap<object, Promise<Snapshot>>();

function readCachedUsageSnapshot(rpc: object): Snapshot | null {
  const entry = usageSnapshotCache.get(rpc);

  if (!entry) return null;

  if (Date.now() - entry.fetchedAt >= USAGE_SNAPSHOT_CACHE_TTL_MS) {
    usageSnapshotCache.delete(rpc);

    return null;
  }

  return entry.snapshot;
}

export function UsagePanel({
  layout,
}: {
  layout: UsagePanelLayout;
}): React.ReactElement | null {
  const rpc = useRpc<typeof rpcContract>();
  const { providers } = experimental_useProviders();
  const now = useNow(30_000);

  const [snapshot, setSnapshot] = useState<Snapshot | null>(() =>
    readCachedUsageSnapshot(rpc),
  );

  const [failure, setFailure] = useState<UsageReadFailure | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [resetCreditsRevision, setResetCreditsRevision] = useState(0);
  const mounted = useRef(true);
  const requestId = useRef(0);

  const inFlight = useRef<{
    snapshot: UsageRequest | null;
    refresh: UsageRequest | null;
  }>({ snapshot: null, refresh: null });

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
      requestId.current += 1;
      inFlight.current = { snapshot: null, refresh: null };
    };
  }, []);

  const updateSnapshot = useCallback((next: Snapshot): string | null => {
    if (next.error === null) {
      setSnapshot(next);

      return null;
    }

    setSnapshot((current) =>
      next.groups.length > 0 &&
      (current === null || next.fetchedAt >= current.fetchedAt)
        ? next
        : current,
    );

    return `Could not read the account pool: ${next.error}`;
  }, []);

  const request = useCallback(
    (
      method: "snapshot" | "refresh",
      retryAttempt = 0,
      joinShared = false,
    ): Promise<void> => {
      const running =
        inFlight.current.refresh ??
        (method === "snapshot" &&
        inFlight.current.snapshot?.id === requestId.current
          ? inFlight.current.snapshot
          : null);

      if (running !== null) return running.promise;

      const id = ++requestId.current;

      if (method === "refresh") {
        setRefreshing(true);
        invalidateResetCredits();
        setResetCreditsRevision((revision) => revision + 1);
      }

      const promise = Promise.resolve().then(async () => {
        try {
          if (!mounted.current || requestId.current !== id) return;

          const call =
            method === "snapshot" && joinShared
              ? (usageSnapshotInFlight.get(rpc) ??
                (() => {
                  const pending = rpc.call("snapshot").finally(() => {
                    if (usageSnapshotInFlight.get(rpc) === pending) {
                      usageSnapshotInFlight.delete(rpc);
                    }
                  });

                  usageSnapshotInFlight.set(rpc, pending);

                  return pending;
                })())
              : rpc.call(method);

          const next = await call;

          if (!mounted.current || requestId.current !== id) return;

          if (next.error === null) {
            usageSnapshotCache.set(rpc, {
              snapshot: next,
              fetchedAt: Date.now(),
            });
          } else {
            usageSnapshotCache.delete(rpc);
          }

          const message = updateSnapshot(next);
          setFailure(message === null ? null : { message, retryAttempt });
        } catch (error) {
          usageSnapshotCache.delete(rpc);

          if (!mounted.current || requestId.current !== id) return;
          setFailure({
            message: error instanceof Error ? error.message : String(error),
            retryAttempt,
          });
        } finally {
          if (inFlight.current[method]?.id === id)
            inFlight.current[method] = null;

          if (method === "refresh" && mounted.current) setRefreshing(false);
        }
      });

      inFlight.current[method] = { id, promise };

      return promise;
    },
    [rpc, updateSnapshot],
  );

  const load = useCallback(
    (retryAttempt = 0) => request("snapshot", retryAttempt),
    [request],
  );

  useEffect(() => {
    const cached = readCachedUsageSnapshot(rpc);

    if (cached !== null) {
      setSnapshot(cached);

      return;
    }

    void request("snapshot", 0, true);
  }, [request, rpc]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, PANEL_POLL_MS);

    return () => clearInterval(timer);
  }, [load]);

  useEffect(() => {
    if (failure === null) return;
    const delay = READ_RETRY_DELAYS_MS[failure.retryAttempt];

    if (delay === undefined) return;

    const timer = setTimeout(() => {
      void load(failure.retryAttempt + 1);
    }, delay);

    return () => clearTimeout(timer);
  }, [failure, load]);

  useRealtime(USAGE_CHANGED_CHANNEL, () => {
    void load();
  });
  const connection = useRealtimeConnectionState();
  const wasConnected = useRef(connection === "connected");
  useEffect(() => {
    if (connection === "connected" && !wasConnected.current) void load();
    wasConnected.current = connection === "connected";
  }, [connection, load]);

  const refresh = useCallback(() => request("refresh"), [request]);
  const signIn = useAccountSignIn(load);

  const providerFor = useCallback(
    (providerId: string) =>
      providers.find((provider) => provider.id === providerId) ?? {
        id: providerId,
      },
    [providers],
  );

  if (
    snapshot !== null &&
    snapshot.groups.length === 0 &&
    snapshot.error === null &&
    snapshot.claudeError === undefined
  )
    return null;

  const stripAccounts =
    snapshot?.groups.reduce((sum, group) => sum + group.weeklyBars.length, 0) ??
    0;

  const status =
    connection !== "connected"
      ? "Offline"
      : failure !== null || snapshot?.error != null
        ? stripAccounts > 0
          ? "Stale"
          : "Unavailable"
        : snapshot === null
          ? "Loading"
          : stripAccounts === 0
            ? snapshot.claudeError === undefined
              ? "Disabled"
              : "Unavailable"
            : null;

  if (layout === "avatar") {
    return (
      <UsageAvatarRing
        snapshot={snapshot}
        now={now}
        providerFor={providerFor}
      />
    );
  }

  if (layout === "footer") {
    return (
      <FooterUsage
        snapshot={snapshot}
        status={status}
        failure={failure?.message ?? null}
        now={now}
        providerFor={providerFor}
        refreshing={refreshing}
        onRefresh={() => void refresh()}
        onUsageChanged={load}
        resetCreditsRevision={resetCreditsRevision}
        signIn={signIn}
      />
    );
  }

  return (
    <section
      aria-label="Account usage"
      className="flex w-full min-w-0 flex-col gap-2.5 pt-1"
    >
      {status !== null ? (
        <span
          role="status"
          aria-label={status}
          title={
            failure?.message ??
            snapshot?.claudeError ??
            (snapshot === null
              ? undefined
              : `Last reading ${formatAgo(snapshot.fetchedAt, now) ?? "just now"}`)
          }
          className="text-center text-2xs leading-tight whitespace-nowrap text-subtle-foreground"
        >
          {status === "Unavailable" ? "No data" : status}
        </span>
      ) : null}
      {snapshot?.groups.map((group) => (
        <ProviderGauges
          key={group.providerId}
          group={group}
          now={now}
          provider={providerFor(group.providerId)}
        />
      ))}
    </section>
  );
}
