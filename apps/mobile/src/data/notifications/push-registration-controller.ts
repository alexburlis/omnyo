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

type ProfileSyncSlot =
  | { kind: "idle"; lastOutcome: PushSyncOutcome | null }
  | {
      kind: "syncing";
      promise: Promise<PushSyncOutcome>;
      lastOutcome: PushSyncOutcome | null;
      tokenEpoch: number;
    }
  | {
      kind: "syncing-rerun";
      promise: Promise<PushSyncOutcome>;
      nextProfile: PushSyncProfile;
      lastOutcome: PushSyncOutcome | null;
      tokenEpoch: number;
    };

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

  const slots = new Map<string, ProfileSyncSlot>();

  const lastVerifiedAt = new Map<string, { serverUrl: string; at: number }>();

  let permission: PushPermissionState | null = null;
  let lastDeviceToken: string | null = null;
  let expoPushToken: string | null = null;
  let tokenEpoch = 0;

  const syncDeps: PushSyncDeps = {
    ...deps,
    notifications: {
      ...deps.notifications,
      async getExpoPushToken(projectId) {
        if (expoPushToken !== null) return expoPushToken;
        const callEpoch = tokenEpoch;
        const fetched = await deps.notifications.getExpoPushToken(projectId);

        if (callEpoch === tokenEpoch) {
          expoPushToken = fetched;
        }

        return fetched;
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

  function publishSlot(profileId: string, slot: ProfileSyncSlot): void {
    const current = snapshot.byProfileId[profileId] ?? IDLE;
    snapshot = {
      byProfileId: {
        ...snapshot.byProfileId,
        [profileId]: {
          syncing: slot.kind !== "idle",
          lastOutcome: slot.lastOutcome,
          permission: permission ?? current.permission,
        },
      },
    };

    for (const listener of listeners) listener();
  }

  function broadcastPermission(next: PushPermissionState): void {
    if (permission === next) return;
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
    runTokenEpoch: number,
  ): Promise<PushSyncOutcome> {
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

      if (runTokenEpoch === tokenEpoch) {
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

      return outcome;
    });
  }

  function sync(profile: PushSyncProfile): Promise<PushSyncOutcome> {
    const existing = slots.get(profile.id);

    if (existing && existing.kind !== "idle") {
      slots.set(profile.id, {
        kind: "syncing-rerun",
        promise: existing.promise,
        nextProfile: profile,
        lastOutcome: existing.lastOutcome,
        tokenEpoch: existing.tokenEpoch,
      });

      return existing.promise;
    }

    let lastOutcome = existing?.lastOutcome ?? null;
    let resolvePromise!: (outcome: PushSyncOutcome) => void;
    let rejectPromise!: (error: unknown) => void;

    const promise = new Promise<PushSyncOutcome>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });

    void (async () => {
      let currentProfile = profile;
      let tokenError: string | null = null;
      let outcome: PushSyncOutcome = { action: "skipped", reason: "disabled" };

      try {
        for (;;) {
          const runEpoch = tokenEpoch;

          const activeSlot: ProfileSyncSlot = {
            kind: "syncing",
            promise,
            lastOutcome,
            tokenEpoch: runEpoch,
          };

          slots.set(profile.id, activeSlot);
          publishSlot(profile.id, activeSlot);
          outcome = await runSync(currentProfile, tokenError, runEpoch);
          lastOutcome = outcome;

          const latest = slots.get(profile.id);

          if (latest?.kind === "syncing-rerun") {
            currentProfile = latest.nextProfile;
            tokenError =
              latest.tokenEpoch !== tokenEpoch
                ? null
                : outcome.action === "failed" && outcome.step === "token"
                  ? outcome.error
                  : null;
            continue;
          }

          return outcome;
        }
      } finally {
        const idleSlot: ProfileSyncSlot = { kind: "idle", lastOutcome };
        slots.set(profile.id, idleSlot);
        publishSlot(profile.id, idleSlot);
      }
    })().then(resolvePromise, rejectPromise);

    return promise;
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
      const isInitialObservation = lastDeviceToken === null;
      lastDeviceToken = deviceToken;

      if (
        isInitialObservation &&
        [...slots.values()].some((slot) => slot.kind !== "idle")
      ) {
        return;
      }

      tokenEpoch += 1;
      expoPushToken = null;

      for (const profile of profiles) {
        if (!deps.store.getRegistration(profile.id)) continue;

        lastVerifiedAt.delete(profile.id);

        const existing = slots.get(profile.id);

        if (existing && existing.kind !== "idle") {
          slots.set(profile.id, {
            kind: "syncing-rerun",
            promise: existing.promise,
            nextProfile: profile,
            lastOutcome: existing.lastOutcome,
            tokenEpoch: existing.tokenEpoch,
          });
          continue;
        }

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
