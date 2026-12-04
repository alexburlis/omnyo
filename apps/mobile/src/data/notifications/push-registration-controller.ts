import { describeError } from "@/lib/describe-error";
import {
  adoptFirstServer,
  enablePushForFirstServer,
  enablePushForProfile,
  syncPushRegistration,
  unregisterPushRegistration,
  type PushPermissionState,
  type PushSyncDeps,
  type PushSyncOutcome,
  type PushSyncProfile,
} from "./push-registration";

export interface PushProfileSyncState {
  syncing: boolean;
  lastOutcome: PushSyncOutcome | null;
  permission: PushPermissionState | null;
}

export interface PushRegistrationControllerSnapshot {
  byProfileId: Readonly<Record<string, PushProfileSyncState>>;
}

export interface PushRegistrationController {
  getSnapshot(): PushRegistrationControllerSnapshot;
  subscribe(listener: () => void): () => void;
  sync(profile: PushSyncProfile): Promise<PushSyncOutcome>;
  setEnabled(
    profile: PushSyncProfile,
    enabled: boolean,
  ): Promise<PushSyncOutcome>;
  enableForFirstServer(): Promise<PushPermissionState>;
  reconcileRemovedProfiles(currentProfileIds: readonly string[]): Promise<void>;
  handleTokenRolled(
    profiles: readonly PushSyncProfile[],
    deviceToken: string,
  ): Promise<void>;
  refreshPermission(): Promise<PushPermissionState>;
}

const IDLE: PushProfileSyncState = {
  syncing: false,
  lastOutcome: null,
  permission: null,
};

const PUSH_VERIFY_COOLDOWN_MS = 5 * 60_000;

export function createPushRegistrationController(
  deps: PushSyncDeps,
): PushRegistrationController {
  const listeners = new Set<() => void>();
  let snapshot: PushRegistrationControllerSnapshot = { byProfileId: {} };

  const inFlight = new Map<
    string,
    { promise: Promise<PushSyncOutcome>; rerun: PushSyncProfile | null }
  >();

  const lastVerifiedAt = new Map<string, { serverUrl: string; at: number }>();

  let permission: PushPermissionState | null = null;
  let lastDeviceToken: string | null = null;
  let expoPushToken: string | null = null;

  const syncDeps: PushSyncDeps = {
    ...deps,
    notifications: {
      ...deps.notifications,
      async getExpoPushToken(projectId) {
        expoPushToken ??= await deps.notifications.getExpoPushToken(projectId);

        return expoPushToken;
      },
    },
  };

  let operations: Promise<void> = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = operations.then(operation);
    operations = result.then(
      () => undefined,
      () => undefined,
    );

    return result;
  }

  async function releaseUnusedDeviceToken(): Promise<void> {
    if (deps.notifications.platform !== "android") return;

    if (
      deps.store.getSnapshot().enabledProfileIds.length === 0 ||
      (await deps.notifications.getPermission()) === "denied"
    ) {
      await deps.notifications.unregisterDevicePushToken();
      lastDeviceToken = null;
      expoPushToken = null;
    }
  }

  function patch(profileId: string, next: Partial<PushProfileSyncState>): void {
    const current = snapshot.byProfileId[profileId] ?? IDLE;
    snapshot = {
      byProfileId: {
        ...snapshot.byProfileId,
        [profileId]: { ...current, ...next },
      },
    };

    for (const listener of listeners) listener();
  }

  function broadcastPermission(next: PushPermissionState): void {
    permission = next;
    const byProfileId: Record<string, PushProfileSyncState> = {};

    for (const [id, state] of Object.entries(snapshot.byProfileId)) {
      byProfileId[id] = { ...state, permission: next };
    }

    snapshot = { byProfileId };

    for (const listener of listeners) listener();
  }

  function withFailedToken(error: string): PushSyncDeps {
    return {
      ...syncDeps,
      notifications: {
        ...syncDeps.notifications,
        getExpoPushToken: () => Promise.reject(new Error(error)),
      },
    };
  }

  async function runSync(
    profile: PushSyncProfile,
    tokenError: string | null,
  ): Promise<PushSyncOutcome> {
    patch(profile.id, { syncing: true, permission });

    return enqueue(async () => {
      await adoptFirstServer(deps, profile);
      const now = deps.now ?? Date.now;
      const checkedAt = now();
      const cached = lastVerifiedAt.get(profile.id);

      const skipServerVerify =
        cached !== undefined &&
        cached.serverUrl === profile.serverUrl &&
        checkedAt - cached.at < PUSH_VERIFY_COOLDOWN_MS;

      let outcome = await syncPushRegistration(
        tokenError === null ? syncDeps : withFailedToken(tokenError),
        profile,
        {
          skipServerVerify,
        },
      );

      if (
        outcome.action === "registered" ||
        (outcome.action === "skipped" &&
          outcome.reason === "up-to-date" &&
          !skipServerVerify)
      ) {
        lastVerifiedAt.set(profile.id, {
          serverUrl: profile.serverUrl,
          at: now(),
        });
      } else if (outcome.action === "unregistered") {
        lastVerifiedAt.delete(profile.id);
      }

      try {
        await releaseUnusedDeviceToken();
      } catch (error) {
        outcome = {
          action: "failed",
          step: "unregister",
          error: describeError(error),
        };
      }

      patch(profile.id, { syncing: false, lastOutcome: outcome, permission });

      return outcome;
    });
  }

  function sync(profile: PushSyncProfile): Promise<PushSyncOutcome> {
    const existing = inFlight.get(profile.id);

    if (existing) {
      existing.rerun = profile;

      return existing.promise;
    }

    const entry: {
      promise: Promise<PushSyncOutcome>;
      rerun: PushSyncProfile | null;
    } = {
      promise: Promise.resolve({ action: "skipped", reason: "disabled" }),
      rerun: null,
    };

    entry.promise = (async () => {
      let outcome = await runSync(profile, null);

      while (entry.rerun) {
        const next = entry.rerun;
        entry.rerun = null;
        outcome = await runSync(
          next,
          outcome.action === "failed" && outcome.step === "token"
            ? outcome.error
            : null,
        );
      }

      inFlight.delete(profile.id);

      return outcome;
    })();
    inFlight.set(profile.id, entry);

    return entry.promise;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    sync,
    async setEnabled(profile, enabled) {
      if (enabled) {
        const next = await enablePushForProfile(deps, profile.id);
        broadcastPermission(next);
      } else {
        deps.store.setEnabled(profile.id, false);
        lastVerifiedAt.delete(profile.id);
      }

      return sync(profile);
    },
    async enableForFirstServer() {
      const next = await enablePushForFirstServer(deps);
      broadcastPermission(next);

      return next;
    },
    async reconcileRemovedProfiles(currentProfileIds) {
      await enqueue(async () => {
        const current = new Set(currentProfileIds);

        const known = new Set([
          ...deps.store.registeredProfileIds(),
          ...deps.store.getSnapshot().enabledProfileIds,
        ]);

        for (const profileId of known) {
          if (current.has(profileId)) continue;
          deps.store.setEnabled(profileId, false);
          lastVerifiedAt.delete(profileId);
          const outcome = await unregisterPushRegistration(deps, profileId);

          if (outcome.action !== "failed") deps.store.forgetProfile(profileId);
        }

        await releaseUnusedDeviceToken();
      });
    },
    async handleTokenRolled(profiles, deviceToken) {
      if (deviceToken === lastDeviceToken) return;
      lastDeviceToken = deviceToken;
      expoPushToken = null;

      for (const profile of profiles) {
        if (!deps.store.getRegistration(profile.id)) continue;

        lastVerifiedAt.delete(profile.id);

        if (inFlight.has(profile.id)) continue;
        await sync(profile);
      }
    },
    async refreshPermission() {
      const next = await deps.notifications.getPermission();

      if (next !== permission) broadcastPermission(next);

      return next;
    },
  };
}
