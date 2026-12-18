import { SIGN_IN_REQUIRED, SUBSCRIPTION_BLOCKED } from "./account-problem.ts";
import type { PluginApi } from "@omnyo/plugin-sdk";
import {
  providerUsageSchema,
  type ProviderUsage,
} from "@omnyo/plugin-sdk/provider-bridge";
import { z } from "zod";
import {
  NATIVE_CLAUDE_KIND,
  accountSummarySchema,
  type AccountSummary,
} from "./pool-contracts.ts";

const SUBSCRIPTION_DENIAL = "oauth_not_allowed_for_organization";

const PROFILE_USAGE_MAX_AGE_MS = 5 * 60_000;

const PROFILE_USAGE_CONCURRENCY = 2;

const COLD_WAIT_MS = 2_500;

const NATIVE_CLAUDE_KV_KEY = "native-claude-accounts:v1";

const persistedNativeAccountsSchema = z.array(accountSummarySchema);

type ClaudeProfiles = PluginApi["sdk"]["providers"]["claudeProfiles"] & {
  usage?: (target: { hostId: string; profileId: string }) => Promise<unknown>;
};

type Profile = Awaited<ReturnType<ClaudeProfiles["list"]>>["profiles"][number];

type NativeReading = {
  accounts: AccountSummary[];
  error?: string;
  checkTimedOut?: true;
};

const profileUsageResult = z.object({
  action: z.literal("usage"),
  usage: providerUsageSchema,
});

function resetTime(value: string | null | undefined): number | null {
  const time = value == null ? NaN : Date.parse(value);

  return Number.isFinite(time) ? time : null;
}

function profileAccount(
  profile: Profile,
  usage: ProviderUsage | null,
  error: string | null,
): AccountSummary {
  const windows = usage?.status === "ok" ? usage.windows : [];
  const fiveHour = windows.find(({ label }) => label === "5H");
  const week = windows.find(({ label }) => label === "7D");
  const now = Date.now();

  const exhausted = windows.some(
    ({ usedPercent, resetsAt }) =>
      usedPercent === 100 && (resetTime(resetsAt) ?? Infinity) > now,
  );

  const identity =
    usage?.status === "ok" || usage?.status === "error" ? usage : null;

  const free = error === null && identity?.planLabel === "Free";

  return {
    id: profile.id,
    kind: NATIVE_CLAUDE_KIND,
    provider: "claude",
    label: profile.label,
    email: identity?.accountEmail ?? null,
    subscriptionType: error === null ? (identity?.planLabel ?? null) : null,
    enabled: true,
    priority: 0,
    lastUsedAt: null,
    fiveHourUtilization:
      fiveHour === undefined ? null : fiveHour.usedPercent / 100,
    fiveHourResetAt: resetTime(fiveHour?.resetsAt),
    fiveHourStatus: null,
    sevenDayUtilization: week === undefined ? null : week.usedPercent / 100,
    sevenDayResetAt: resetTime(week?.resetsAt),
    sevenDayStatus: null,
    familyWeekly: {},
    limitWindows: [],
    observedAt: windows.length === 0 ? null : now,
    heldUntil: null,
    inFlight: 0,
    error,
    status:
      error !== null
        ? "error"
        : free
          ? "no-access"
          : exhausted
            ? "exhausted"
            : "ready",
  };
}

async function readProfile(
  profiles: ClaudeProfiles,
  hostId: string,
  profile: Profile,
): Promise<AccountSummary> {
  if (profile.status !== "ready") {
    const message =
      profile.status === "check-timed-out"
        ? "Claude took too long to check this account. Refresh to try again."
        : profile.status === "sign-in-required"
          ? SIGN_IN_REQUIRED
          : profile.status === "wrong-account" ||
              profile.status === "duplicate-account"
            ? "Sign in again with the original Claude account."
            : "This Claude profile is unavailable.";

    return profileAccount(profile, null, message);
  }

  if (typeof profiles.usage !== "function")
    return profileAccount(
      profile,
      null,
      "Claude profile usage requires a newer Omnyo runtime.",
    );

  try {
    const { usage } = profileUsageResult.parse(
      await profiles.usage({ hostId, profileId: profile.id }),
    );

    if (
      usage.status === "ok" &&
      (usage.planLabel === "Free" || usage.windows.length > 0)
    )
      return profileAccount(profile, usage, null);

    return profileAccount(
      profile,
      usage,
      usage.status === "expired" || usage.status === "unauthenticated"
        ? SIGN_IN_REQUIRED
        : usage.status === "not_installed"
          ? "Claude Code is not installed on this machine."
          : "Claude Code did not report usage limits. Check your plan in Claude.",
    );
  } catch {
    return profileAccount(
      profile,
      null,
      "Claude profile usage could not be loaded.",
    );
  }
}

type FetchOutcome = {
  reading: NativeReading;
  notify: boolean;
};

export function createNativeClaudeUsageReader(
  api: PluginApi,
  options?: { onUpdated?: () => void; coldWaitMs?: number },
) {
  let checkExistingFailures = false;
  const blocked = new Map<string, number>();
  const blockedKey = "native-claude-blocked:v1";

  const persistBlocks = async () => {
    await api.storage.kv.set(blockedKey, Object.fromEntries(blocked));
    safeOnUpdated();
  };

  api.events.on("turn.failed", async ({ threadId, errorInfo }) => {
    if (errorInfo?.providerCode !== SUBSCRIPTION_DENIAL) return;
    const at = Date.now();

    const [thread] = await Promise.all([
      api.sdk.threads.get({ threadId }),
      ensureHydrated(),
    ]);

    const binding = thread.claudeProfileBinding;

    if (thread.providerId !== "claude-code" || !binding) return;
    const id = binding.hostId + ":" + binding.profileId;
    blocked.set(id, at);
    await persistBlocks();
  });

  api.events.on("thread.idle", async ({ thread }) => {
    const binding = thread.claudeProfileBinding;

    if (thread.providerId !== "claude-code" || !binding) return;
    await ensureHydrated();
    const id = binding.hostId + ":" + binding.profileId;
    const deniedAt = blocked.get(id);

    if (deniedAt === undefined) return;

    const [last] = await api.sdk.threads.events.list({
      threadId: thread.id,
      types: ["turn/completed"],
      order: "desc",
      limit: "1",
    });

    if (
      last?.type === "turn/completed" &&
      last.data.status === "completed" &&
      last.createdAt > deniedAt &&
      blocked.get(id) === deniedAt
    ) {
      blocked.delete(id);
      await persistBlocks();
    }
  });

  let hydrated = false;
  let hydrationPending: Promise<void> | undefined;
  let lastAccounts: AccountSummary[] | null = null;
  let lastError: string | undefined;
  let previousCheckTimedOut = false;
  let freshUntil = 0;
  let pending: Promise<FetchOutcome> | undefined;
  let notifyAttached = false;

  async function readPersistedAccounts(): Promise<AccountSummary[] | null> {
    try {
      const stored = await api.storage.kv.get<unknown>(NATIVE_CLAUDE_KV_KEY);

      if (stored === undefined) return null;
      const parsed = persistedNativeAccountsSchema.safeParse(stored);

      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }

  async function writePersistedAccounts(
    accounts: AccountSummary[],
  ): Promise<void> {
    try {
      if (accounts.length > 0) {
        await api.storage.kv.set(NATIVE_CLAUDE_KV_KEY, accounts);
      } else {
        await api.storage.kv.delete(NATIVE_CLAUDE_KV_KEY);
      }
    } catch {
      return;
    }
  }

  async function ensureHydrated(): Promise<void> {
    if (hydrated) return;

    hydrationPending ??= Promise.all([
      readPersistedAccounts(),
      api.storage.kv.get<unknown>(blockedKey),
    ])
      .then(([stored, denials]) => {
        const parsed = z.record(z.string(), z.number()).safeParse(denials);

        checkExistingFailures = denials === undefined;

        if (parsed.success)
          for (const [id, at] of Object.entries(parsed.data))
            blocked.set(id, at);

        if (stored !== null && stored.length > 0 && lastAccounts === null) {
          lastAccounts = stored.map((account) => ({
            ...account,
            nativeOffline: true,
          }));
        }

        hydrated = true;
      })
      .finally(() => {
        hydrationPending = undefined;
      });

    await hydrationPending;
  }

  function safeOnUpdated(): void {
    try {
      options?.onUpdated?.();
    } catch {
      return;
    }
  }

  function currentReading(): NativeReading {
    const accounts = (lastAccounts ?? []).map((account) =>
      blocked.has(account.id) && account.error !== SIGN_IN_REQUIRED
        ? { ...account, status: "error" as const, error: SUBSCRIPTION_BLOCKED }
        : account,
    );

    return lastError === undefined
      ? { accounts }
      : { accounts, error: lastError };
  }

  async function checkInboxFailures(accounts: AccountSummary[]) {
    const signal = AbortSignal.timeout(3000);
    const { inbox } = await api.sdk.experimental_inbox.snapshot({ signal });

    const ids = inbox
      .filter((entry) => entry.reason.kind === "failure")
      .slice(0, 8)
      .map((entry) => entry.reason.threadId);

    if (ids.length) {
      const threads = await api.sdk.threads.list({ threadIds: ids, signal });
      await Promise.all(
        threads.map(async (thread) => {
          const binding = thread.claudeProfileBinding;

          if (
            thread.providerId !== "claude-code" ||
            thread.status !== "error" ||
            !binding
          )
            return;
          const id = binding.hostId + ":" + binding.profileId;

          if (!accounts.some((row) => row.id === id)) return;

          const [end, error] = await api.sdk.threads.events.list({
            threadId: thread.id,
            types: ["turn/completed", "provider/error"],
            order: "desc",
            limit: "2",
            signal,
          });

          if (
            end?.type === "turn/completed" &&
            end.data.status === "failed" &&
            error?.type === "provider/error" &&
            end.scope.kind === "turn" &&
            error.scope.kind === "turn" &&
            end.scope.turnId === error.scope.turnId &&
            error.data.errorInfo?.providerCode === SUBSCRIPTION_DENIAL &&
            !blocked.has(id)
          ) {
            blocked.set(id, error.createdAt);
          }
        }),
      );
    }

    await api.storage.kv.set(blockedKey, Object.fromEntries(blocked));
    checkExistingFailures = false;
  }

  async function authoritativeUnsupported(): Promise<FetchOutcome> {
    const hadState =
      (lastAccounts !== null && lastAccounts.length > 0) ||
      lastError !== undefined;

    lastAccounts = [];
    lastError = undefined;
    previousCheckTimedOut = false;
    freshUntil = Date.now() + PROFILE_USAGE_MAX_AGE_MS;
    await writePersistedAccounts([]);

    return { reading: { accounts: [] }, notify: hadState };
  }

  async function fetchReading(): Promise<FetchOutcome> {
    try {
      const profiles = api.sdk.providers.claudeProfiles;

      if (profiles === undefined) return await authoritativeUnsupported();

      const [{ primaryHostId, primaryHostPlatform }, hosts] = await Promise.all(
        [api.sdk.system.config(), api.sdk.hosts.list({ type: "persistent" })],
      );

      const targets = new Map(hosts.map((host) => [host.id, host.name]));

      if (primaryHostId && !targets.has(primaryHostId))
        targets.set(primaryHostId, "");

      if (targets.size === 0) return await authoritativeUnsupported();

      let disconnected = false;
      let failed = false;
      const accounts: AccountSummary[] = [];
      const active: { hostId: string; profile: Profile }[] = [];

      const inventories = await Promise.all(
        Array.from(targets.keys(), async (hostId) => {
          if (hostId === primaryHostId && primaryHostPlatform === null)
            return { hostId, kind: "disconnected" } as const;

          try {
            const inventory = await profiles.list({ hostId });

            if (
              !inventory.supported &&
              "unavailableReason" in inventory &&
              inventory.unavailableReason === "host-disconnected"
            )
              return { hostId, kind: "disconnected" } as const;

            return {
              hostId,
              kind: "listed",
              profiles: inventory.supported ? inventory.profiles : [],
            } as const;
          } catch {
            return { hostId, kind: "failed" } as const;
          }
        }),
      );

      for (const inventory of inventories) {
        const { hostId } = inventory;

        if (inventory.kind !== "listed") {
          failed ||= inventory.kind === "failed";
          disconnected ||= inventory.kind === "disconnected";

          for (const account of lastAccounts ?? []) {
            if ((account.nativeHostId ?? primaryHostId) === hostId)
              accounts.push({
                ...account,
                nativeHostId: hostId,
                nativeOffline: true,
              });
          }

          continue;
        }

        for (const profile of inventory.profiles) {
          if (profile.status !== "removed" && profile.disabledAt === undefined)
            active.push({ hostId, profile });
        }
      }

      for (
        let offset = 0;
        offset < active.length;
        offset += PROFILE_USAGE_CONCURRENCY
      ) {
        accounts.push(
          ...(await Promise.all(
            active
              .slice(offset, offset + PROFILE_USAGE_CONCURRENCY)
              .map(async ({ hostId, profile }) => {
                const account = await readProfile(profiles, hostId, profile);
                const hostName = targets.get(hostId);
                const id = hostId + ":" + profile.id;

                const previous = lastAccounts?.find((row) => row.id === id);

                return {
                  ...account,
                  id,
                  email:
                    account.email ??
                    (account.status === "error"
                      ? (previous?.email ?? null)
                      : null),
                  nativeHostId: hostId,
                  ...(hostName ? { nativeHostName: hostName } : {}),
                };
              }),
          )),
        );
      }

      if (checkExistingFailures && active.length > 0) {
        try {
          await checkInboxFailures(accounts);
        } catch {
          api.log.warn(
            "Could not check previous Claude subscription failures.",
          );
        }
      }

      const checkTimedOut = active.some(
        ({ profile }) => profile.status === "check-timed-out",
      );

      const hadCheckTimedOut = previousCheckTimedOut;

      const nextError = failed
        ? "Claude accounts could not be loaded."
        : undefined;

      const changed =
        lastError !== nextError ||
        lastAccounts?.length !== accounts.length ||
        accounts.some(
          (account, index) =>
            account.id !== lastAccounts?.[index]?.id ||
            account.nativeOffline !== lastAccounts?.[index]?.nativeOffline,
        );

      lastAccounts = accounts;
      lastError = nextError;
      previousCheckTimedOut = checkTimedOut;
      freshUntil =
        checkTimedOut || ((failed || disconnected) && targets.size === 1)
          ? 0
          : Date.now() +
            (failed || disconnected ? 30_000 : PROFILE_USAGE_MAX_AGE_MS);
      await writePersistedAccounts(accounts);

      return {
        reading: checkTimedOut
          ? { ...currentReading(), checkTimedOut: true }
          : currentReading(),
        notify: checkTimedOut
          ? !hadCheckTimedOut
          : changed || active.length > 0,
      };
    } catch {
      const nextError = "Claude accounts could not be loaded.";
      const errorChanged = lastError !== nextError;
      lastError = nextError;
      previousCheckTimedOut = false;
      freshUntil = 0;

      const lostLiveReading = lastAccounts?.some(
        (account) => !account.nativeOffline,
      );

      if (lastAccounts && lostLiveReading)
        lastAccounts = lastAccounts.map((account) => ({
          ...account,
          nativeOffline: true,
        }));

      return {
        reading: currentReading(),
        notify: errorChanged || lostLiveReading === true,
      };
    }
  }

  function ensurePending(): Promise<FetchOutcome> {
    if (pending !== undefined) return pending;

    notifyAttached = false;
    pending = fetchReading().finally(() => {
      pending = undefined;
      notifyAttached = false;
    });

    return pending;
  }

  function attachBackgroundNotify(inFlight: Promise<FetchOutcome>): void {
    if (notifyAttached) return;
    notifyAttached = true;
    void inFlight.then((outcome) => {
      if (outcome.notify) safeOnUpdated();
    });
  }

  return async (
    mode: "snapshot" | "refresh" | "after-login" = "snapshot",
  ): Promise<NativeReading> => {
    await ensureHydrated();

    if (
      mode === "snapshot" &&
      lastAccounts !== null &&
      Date.now() < freshUntil
    ) {
      return currentReading();
    }

    if (mode !== "snapshot") {
      if (mode === "after-login" && pending) await pending;
      const outcome = await ensurePending();

      return outcome.reading;
    }

    if (lastAccounts !== null && lastAccounts.length > 0) {
      const inFlight = ensurePending();
      attachBackgroundNotify(inFlight);

      return currentReading();
    }

    const inFlight = ensurePending();
    const waitMs = options?.coldWaitMs ?? COLD_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      const outcome = await Promise.race([
        inFlight,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), waitMs);
          timer.unref?.();
        }),
      ]);

      if (outcome !== null) return outcome.reading;
      attachBackgroundNotify(inFlight);

      return { accounts: [] };
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  };
}
