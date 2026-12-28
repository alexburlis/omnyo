import { getHost } from "@omnyo/db";
import type { LoggedWorkSessionDeps } from "../../types.js";
import { createConcurrencySemaphore } from "../lib/concurrency.js";
import { runtimeErrorLogFields } from "../lib/error-log-fields.js";
import { listSystemProviderInfosForHost } from "../system/execution-options.js";
import { whenProviderCliStartupSettled } from "../system/provider-cli-startup.js";
import { isServerMoveFrozen } from "../server-move/freeze-state.js";

const PER_HOST_CONCURRENCY = 2;

const GLOBAL_CONCURRENCY = 4;

const HOST_RECONNECT_PREWARM_COOLDOWN_MS = 5 * 60_000;

export function installProviderModelCatalogPrewarm(
  deps: LoggedWorkSessionDeps,
): { stop(): void } {
  const pendingHosts = new Set<string>();
  const runningHosts = new Set<string>();
  const lastSuccessAtByHost = new Map<string, number>();
  const globalSlots = createConcurrencySemaphore(GLOBAL_CONCURRENCY);
  let stopped = false;

  function request(
    hostId: string,
    options?: { bypassCooldown?: boolean },
  ): void {
    if (stopped) {
      return;
    }

    if (!options?.bypassCooldown) {
      const lastSuccessAt = lastSuccessAtByHost.get(hostId);

      if (
        lastSuccessAt !== undefined &&
        Date.now() - lastSuccessAt < HOST_RECONNECT_PREWARM_COOLDOWN_MS
      ) {
        return;
      }
    }

    pendingHosts.add(hostId);

    if (!runningHosts.has(hostId)) {
      void runPasses(hostId);
    }
  }

  async function runPasses(hostId: string): Promise<void> {
    runningHosts.add(hostId);

    try {
      while (!stopped && pendingHosts.delete(hostId)) {
        try {
          await runPass(hostId);
        } catch (error) {
          deps.logger.error(
            { hostId, ...runtimeErrorLogFields(deps.config, error) },
            "Provider model catalog prewarm pass failed",
          );
        }
      }
    } finally {
      runningHosts.delete(hostId);
    }
  }

  async function runPass(hostId: string): Promise<void> {
    const startedAt = Date.now();
    await deps.providerRegistry.whenRegistrationsSettled();
    await whenProviderCliStartupSettled(deps.db, hostId);
    const sessionId = deps.hub.getDaemonSessionIdForHost(hostId);
    const host = getHost(deps.db, hostId);

    if (
      stopped ||
      isServerMoveFrozen(deps.db) ||
      sessionId === null ||
      host === null ||
      host.destroyedAt !== null ||
      host.type === "ephemeral" ||
      host.phase !== "active"
    ) {
      return;
    }

    const providers = await listSystemProviderInfosForHost(deps, hostId);
    const defaultProviderId = deps.providerRegistry.getUserDefaultProviderId();

    const queue = providers
      .filter((provider) => provider.available)
      .sort(
        (left, right) =>
          Number(right.id === defaultProviderId) -
          Number(left.id === defaultProviderId),
      );

    const providerCount = queue.length;
    await Promise.all(
      Array.from({ length: PER_HOST_CONCURRENCY }, async () => {
        for (
          let provider = queue.shift();
          provider !== undefined;
          provider = queue.shift()
        ) {
          await globalSlots.run(async () => {
            try {
              if (
                stopped ||
                isServerMoveFrozen(deps.db) ||
                deps.hub.getDaemonSessionIdForHost(hostId) !== sessionId
              ) {
                return;
              }

              await deps.lifecycleDedupers.providerModelCatalogs.refreshForPrewarm(
                deps,
                { hostId, provider, actorUserId: host.ownerUserId },
              );
            } catch (error) {
              deps.logger.error(
                {
                  hostId,
                  providerId: provider.id,
                  ...runtimeErrorLogFields(deps.config, error),
                },
                "Provider model catalog prewarm task failed",
              );
            }
          });
        }
      }),
    );

    if (
      !stopped &&
      !isServerMoveFrozen(deps.db) &&
      deps.hub.getDaemonSessionIdForHost(hostId) === sessionId
    ) {
      lastSuccessAtByHost.set(hostId, Date.now());
    }

    deps.logger.info(
      { hostId, providerCount, durationMs: Date.now() - startedAt },
      "Provider model catalog prewarm pass finished",
    );
  }

  const unsubscribe = deps.hub.onChangedMessage((message) => {
    if (
      message.entity === "host" &&
      message.changes.includes("host-connected")
    ) {
      request(message.id);
    } else if (
      message.entity === "system" &&
      message.changes.includes("provider-registrations-changed")
    ) {
      for (const hostId of deps.hub.listConnectedHostIds()) {
        lastSuccessAtByHost.delete(hostId);
        request(hostId, { bypassCooldown: true });
      }
    }
  });

  for (const hostId of deps.hub.listConnectedHostIds()) {
    request(hostId, { bypassCooldown: true });
  }

  return {
    stop() {
      stopped = true;
      unsubscribe();
      pendingHosts.clear();
      lastSuccessAtByHost.clear();
    },
  };
}
