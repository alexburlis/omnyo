import { useCallback, useEffect, useMemo, useState } from "react";
import { experimental_copyToClipboard, useSdk } from "@omnyo/plugin-sdk/app";
import type { ProviderUsage } from "@omnyo/plugin-sdk/provider-bridge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { AccountListRow, SettingsBadge } from "./AccountListRow.js";

type ProfilesClient = ReturnType<
  typeof useSdk
>["providers"]["claudeProfiles"] & {
  usage?: (target: {
    hostId: string;
    profileId: string;
  }) => Promise<{ usage: ProviderUsage }>;
};

type ProfileList = Awaited<ReturnType<ProfilesClient["list"]>>;

type Profile = ProfileList["profiles"][number];

type RevocationKind = "retire" | "disable";

type AccountToRevoke = { id: string; name: string; kind: RevocationKind };

type RevocationFailure = { kind: RevocationKind; message: string };

type Machine = Awaited<
  ReturnType<ReturnType<typeof useSdk>["hosts"]["list"]>
>[number];

const NATIVE_CLAUDE_CACHE_TTL_MS = 60_000;

interface NativeClaudeSdkCache {
  machines?: { value: Machine[]; fetchedAt: number };
  profilesByHost: Map<string, { value: ProfileList; fetchedAt: number }>;
}

let nativeClaudeCaches = new WeakMap<object, NativeClaudeSdkCache>();

export function resetNativeClaudeProfileCacheForTests(): void {
  nativeClaudeCaches = new WeakMap<object, NativeClaudeSdkCache>();
}

function sdkCacheFor(sdk: object): NativeClaudeSdkCache {
  const existing = nativeClaudeCaches.get(sdk);

  if (existing) return existing;

  const created: NativeClaudeSdkCache = { profilesByHost: new Map() };
  nativeClaudeCaches.set(sdk, created);

  return created;
}

function cachedMachinesFor(sdk: object): Machine[] | undefined {
  const entry = nativeClaudeCaches.get(sdk)?.machines;

  if (!entry) return undefined;

  return Date.now() - entry.fetchedAt < NATIVE_CLAUDE_CACHE_TTL_MS
    ? entry.value
    : undefined;
}

function cachedProfilesFor(sdk: object, hostId: string): ProfileList | null {
  if (!hostId) return null;

  const entry = nativeClaudeCaches.get(sdk)?.profilesByHost.get(hostId);

  if (!entry) return null;

  return Date.now() - entry.fetchedAt < NATIVE_CLAUDE_CACHE_TTL_MS
    ? entry.value
    : null;
}

const STATUS_LABELS: Record<Profile["status"], { label: string; dot: string }> =
  {
    ready: { label: "Ready", dot: "bg-success" },
    "sign-in-required": { label: "Sign in required", dot: "bg-warning" },
    "duplicate-account": { label: "Account already added", dot: "bg-warning" },
    removed: { label: "Removed", dot: "bg-muted-foreground" },
    "wrong-account": {
      label: "Different account signed in",
      dot: "bg-destructive",
    },
    unavailable: { label: "Unavailable", dot: "bg-muted-foreground" },
    "check-timed-out": { label: "Check timed out", dot: "bg-warning" },
  };

function NativeClaudeAccountRow({
  profile,
  profiles,
  hostId,
  machineName,
  supported,
  isDefault,
  pending,
  threshold,
  signIn,
  onRevoke,
  revoking,
  checking,
  failure,
  onRetry,
  run,
}: {
  profile: Profile;
  profiles: ProfilesClient;
  hostId: string;
  machineName: string;
  supported: boolean;
  isDefault: boolean;
  pending: boolean;
  threshold: number;
  signIn: () => Promise<void>;
  onRevoke: (account: AccountToRevoke) => void;
  revoking: boolean;
  checking: boolean;
  failure: RevocationFailure | null;
  onRetry: () => void;
  run: (action: () => Promise<void>) => Promise<void>;
}) {
  const [usage, setUsage] = useState<ProviderUsage | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const disabled = profile.disabledAt !== undefined;
  const ready = supported && profile.status === "ready" && !disabled;
  const usageAvailable = typeof profiles.usage === "function";
  const profileId = profile.id;

  const readUsage = useCallback(
    async () => (await profiles.usage?.({ hostId, profileId }))?.usage ?? null,
    [hostId, profileId, profiles],
  );

  useEffect(() => {
    setUsage(null);

    if (!ready || !usageAvailable) return;
    let current = true;
    void readUsage().then(
      (next) => {
        if (current) setUsage(next);
      },
      () => {
        if (current) setUsage(null);
      },
    );

    return () => {
      current = false;
    };
  }, [readUsage, ready, usageAvailable]);

  const account =
    ready && (usage?.status === "ok" || usage?.status === "error")
      ? usage
      : null;

  const email = account?.accountEmail ?? null;
  const name = email ?? profile.label;
  const free = account?.status === "ok" && account.planLabel === "Free";

  const slots =
    ready && usage?.status === "ok"
      ? usage.windows.map((window) => ({
          key: window.label,
          label: window.label,
          utilization: window.usedPercent / 100,
          status: null,
        }))
      : [];

  const atLimit = slots.some((slot) => slot.utilization >= 1);

  return (
    <AccountListRow
      name={name}
      secondaryName={
        email !== null &&
        profile.label !== email &&
        profile.label !== "Existing Claude sign-in" &&
        !/^Claude account \d+$/u.test(profile.label)
          ? profile.label
          : null
      }
      badges={
        <>
          {account?.status === "ok" && account.planLabel !== null ? (
            <SettingsBadge>{account.planLabel}</SettingsBadge>
          ) : null}
          {disabled ? <SettingsBadge>Disabled</SettingsBadge> : null}
        </>
      }
      status={
        disabled
          ? { label: "Revoked for every chat", dot: "bg-muted-foreground" }
          : free
            ? { label: "No Claude Code access", dot: "bg-muted-foreground" }
            : atLimit
              ? { label: "At subscription limit", dot: "bg-destructive" }
              : STATUS_LABELS[profile.status]
      }
      statusDetail={
        <>
          <span>{machineName}</span>
          {isDefault && !disabled ? <span>Default for new chats</span> : null}
          {checking ? <span role="status">Checking status…</span> : null}
        </>
      }
      disabled={disabled}
      error={
        failure === null
          ? null
          : failure.kind === "disable"
            ? `Couldn’t confirm that this account was disabled. ${failure.message}`
            : `Couldn’t confirm that this account was retired. ${failure.message}`
      }
      errorAction={
        failure === null ? null : (
          <Button
            type="button"
            size="xs"
            variant="soft"
            disabled={revoking || checking}
            onClick={onRetry}
          >
            Try again
          </Button>
        )
      }
      slots={slots}
      threshold={threshold}
      refreshing={refreshing}
      missingUsage={
        ready && !free ? (
          <a
            href="https://claude.ai/settings/usage"
            target="_blank"
            rel="noreferrer"
            className="relative text-xs text-subtle-foreground hover:text-foreground hover:underline"
          >
            View usage in Claude
          </a>
        ) : null
      }
      actionItems={[
        ...(ready
          ? [
              {
                label: isDefault ? "Clear default" : "Make default",
                icon: "CircleCheck" as const,
                disabled: pending,
                onSelect: () =>
                  void run(async () => {
                    await profiles.defaultsSet({
                      hostId,
                      selection: isDefault
                        ? { kind: "unprofiled" }
                        : { kind: "profile", profileId },
                    });
                  }),
              },
            ]
          : []),
        ...(ready && usageAvailable
          ? [
              {
                label: "Refresh usage",
                icon: "RotateCcw" as const,
                disabled: refreshing || pending,
                onSelect: () => {
                  setRefreshing(true);
                  void readUsage()
                    .then(setUsage, () => setUsage(null))
                    .finally(() => setRefreshing(false));
                },
              },
            ]
          : []),
        ...(disabled || !supported
          ? []
          : [
              {
                label:
                  profile.status === "duplicate-account"
                    ? "Sign in with a different account…"
                    : "Sign in again…",
                icon: "UserRound" as const,
                disabled: pending || profile.status === "unavailable",
                onSelect: () => void run(signIn),
              },
              {
                label: "Check sign-in status",
                icon: "RotateCcw" as const,
                disabled: pending,
                onSelect: () =>
                  void run(async () => {
                    await profiles.status({ hostId, profileId });
                  }),
              },
              { kind: "separator" as const },
            ]),
        {
          label: disabled ? "Remove from list…" : "Retire from new chats…",
          icon: disabled ? "Trash2" : "EyeOff",
          disabled: pending || revoking || checking,
          onSelect: () => onRevoke({ id: profileId, name, kind: "retire" }),
        },
        ...(disabled
          ? []
          : [
              {
                label: "Disable & revoke now…",
                icon: "ShieldOff" as const,
                tone: "destructive" as const,
                disabled: pending || revoking || checking,
                onSelect: () =>
                  onRevoke({ id: profileId, name, kind: "disable" }),
              },
            ]),
        ...(email
          ? [
              { kind: "separator" as const },
              {
                label: "Copy email",
                icon: "Copy" as const,
                onSelect: () =>
                  void experimental_copyToClipboard({ text: email }),
              },
            ]
          : []),
      ]}
    />
  );
}

export type ClaudeSetup = "sign-in" | "adopt";

interface ClaudeSetupProps {
  setup: ClaudeSetup | null;
  onCloseSetup: () => void;
  showEmpty: boolean;
  threshold: number;
}

export function NativeClaudeProfiles(props: ClaudeSetupProps) {
  const sdk = useSdk();
  const [machines, setMachines] = useState(() => cachedMachinesFor(sdk));
  const [selected, select] = useState<string>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let current = true;

    if (sdk.providers.claudeProfiles === undefined) return;
    void Promise.all([
      sdk.system.config(),
      sdk.hosts.list({ type: "persistent" }),
    ]).then(
      ([config, hosts]) => {
        if (!current) return;

        const connected = hosts
          .filter((host) => host.status === "connected")
          .sort(
            (a, b) =>
              Number(b.id === config.primaryHostId) -
              Number(a.id === config.primaryHostId),
          );

        sdkCacheFor(sdk).machines = { value: connected, fetchedAt: Date.now() };
        setMachines(connected);
        setFailed(false);
      },
      () => {
        if (current) setFailed(true);
      },
    );

    return () => {
      current = false;
    };
  }, [sdk]);

  const target =
    machines?.find((host) => host.id === selected) ?? machines?.[0];

  const rows = machines?.length ? machines : [null];

  return (
    <>
      {failed ? (
        <p role="alert" className="text-sm text-destructive-text">
          Couldn’t load Claude machines.
        </p>
      ) : null}
      {rows.map((machine) => (
        <MachineProfiles
          {...props}
          key={machine?.id ?? "loading"}
          machine={machine}
          machines={machines ?? []}
          select={select}
          setup={machine === (target ?? null) ? props.setup : null}
          showEmpty={props.showEmpty}
        />
      ))}
    </>
  );
}

type Login =
  | { kind: "idle" }
  | { kind: "browser"; profileId: string }
  | { kind: "local"; profileId: string; command: string };

function MachineProfiles({
  setup,
  onCloseSetup,
  showEmpty,
  threshold,
  machine,
  machines,
  select,
}: ClaudeSetupProps & {
  machine: Machine | null;
  machines: Machine[];
  select: (id: string) => void;
}) {
  const sdk = useSdk();
  const profiles = useMemo(() => sdk.providers.claudeProfiles, [sdk]);
  const hostId = machine?.id ?? "";
  const machineName = machine?.name ?? "the worker";

  const [data, setData] = useState<ProfileList | null>(() =>
    cachedProfilesFor(sdk, hostId),
  );

  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [login, setLogin] = useState<Login>({ kind: "idle" });
  const loginProfileId = login.kind === "browser" ? login.profileId : null;

  const [accountToRevoke, setAccountToRevoke] =
    useState<AccountToRevoke | null>(null);

  const [revoking, setRevoking] = useState<ReadonlyMap<string, RevocationKind>>(
    () => new Map(),
  );

  const [checking, setChecking] = useState<ReadonlySet<string>>(
    () => new Set(),
  );

  const [failures, setFailures] = useState<
    ReadonlyMap<string, RevocationFailure>
  >(() => new Map());

  const [label, setLabel] = useState("");

  const refresh = useCallback(async () => {
    if (!hostId || profiles === undefined) return;
    const next = await profiles.list({ hostId });
    sdkCacheFor(sdk).profilesByHost.set(hostId, {
      value: next,
      fetchedAt: Date.now(),
    });
    setData(next);
  }, [hostId, profiles, sdk]);

  useEffect(() => {
    setLogin({ kind: "idle" });
    setAccountToRevoke(null);
    setRevoking(new Map());
    setChecking(new Set());
    setFailures(new Map());
    setError(null);

    if (!hostId || profiles === undefined) {
      setData(null);

      return;
    }

    const cached = cachedProfilesFor(sdk, hostId);

    if (cached !== null) {
      setData(cached);

      return;
    }

    setData(null);
    let current = true;
    void Promise.resolve()
      .then(() => profiles.list({ hostId }))
      .then(
        (next) => {
          sdkCacheFor(sdk).profilesByHost.set(hostId, {
            value: next,
            fetchedAt: Date.now(),
          });

          if (current) setData(next);
        },
        () => {
          if (current)
            setError("Claude accounts are unavailable on this machine.");
        },
      );

    return () => {
      current = false;
    };
  }, [hostId, profiles, sdk]);

  useEffect(() => {
    if (loginProfileId === null || !hostId || profiles === undefined || pending)
      return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    const check = async () => {
      try {
        const result = await profiles.loginGet({
          hostId,
          profileId: loginProfileId,
        });

        if (cancelled) return;

        if (result.loginState === "running") {
          timer = setTimeout(check, 1_000);

          return;
        }

        setData((current) => {
          if (current === null) return null;

          const updated = {
            ...current,
            profiles: current.profiles.map((profile) =>
              profile.id === result.profile.id ? result.profile : profile,
            ),
          };

          sdkCacheFor(sdk).profilesByHost.set(hostId, {
            value: updated,
            fetchedAt: Date.now(),
          });

          return updated;
        });
        setLogin({ kind: "idle" });

        if (result.loginState === "failed")
          setError("Claude sign-in did not finish. Try signing in again.");
      } catch {
        if (cancelled) return;
        setLogin({ kind: "idle" });
        setError(
          "Couldn’t check Claude sign-in. Reopen Account Pooler to check again.",
        );
      }
    };

    timer = setTimeout(check, 1_000);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [hostId, loginProfileId, pending, profiles, sdk]);

  const run = async (action: () => Promise<void>) => {
    setPending(true);
    setError(null);

    try {
      await action();
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "The Claude account could not be updated.",
      );
    } finally {
      await refresh().catch(() => {
        setError(
          (current) => current ?? "The Claude accounts could not be refreshed.",
        );
      });
      setPending(false);
    }
  };

  const signIn = async (profileId: string) => {
    const result = await profiles.loginStart({ hostId, profileId });

    if (result.localSignInCommand) {
      setLogin({
        kind: "local",
        profileId,
        command: result.localSignInCommand,
      });

      return;
    }

    setLogin(
      result.loginState === "running"
        ? { kind: "browser", profileId }
        : { kind: "idle" },
    );

    if (result.loginState === "failed")
      throw new Error("Claude sign-in did not finish. Try signing in again.");
  };

  const storeProfiles = (
    update: (current: ProfileList) => ProfileList,
  ): void => {
    setData((current) => {
      if (current === null) return null;

      const updated = update(current);

      sdkCacheFor(sdk).profilesByHost.set(hostId, {
        value: updated,
        fetchedAt: Date.now(),
      });

      return updated;
    });
  };

  /**
   * Retires or disables an account. The row changes at once; a refusal puts
   * it back with the reason under its name. When the request ends without an
   * answer the machine may still have applied it, so the list is read back
   * ("Checking status") before anything is reported as failed.
   */
  const revoke = async ({ id, kind }: AccountToRevoke): Promise<void> => {
    if (revoking.has(id) || profiles === undefined) return;

    setAccountToRevoke(null);
    setError(null);
    setFailures((current) => {
      const next = new Map(current);
      next.delete(id);

      return next;
    });
    setRevoking((current) => new Map(current).set(id, kind));

    const applied = (list: ProfileList): boolean => {
      const listed = list.profiles.find((profile) => profile.id === id);

      return kind === "retire"
        ? listed === undefined
        : listed?.disabledAt !== undefined;
    };

    try {
      if (kind === "disable") {
        const { disabledAt } = await profiles.disable({
          hostId,
          profileId: id,
        });

        storeProfiles((current) => ({
          ...current,
          profiles: current.profiles.map((profile) =>
            profile.id === id
              ? { ...profile, status: "unavailable", disabledAt }
              : profile,
          ),
          defaultSelection:
            current.defaultSelection.kind === "profile" &&
            current.defaultSelection.profileId === id
              ? { kind: "unprofiled" }
              : current.defaultSelection,
        }));
      } else {
        await profiles.remove({ hostId, profileId: id });
        storeProfiles((current) => ({
          ...current,
          profiles: current.profiles.filter((profile) => profile.id !== id),
          defaultSelection:
            current.defaultSelection.kind === "profile" &&
            current.defaultSelection.profileId === id
              ? { kind: "unprofiled" }
              : current.defaultSelection,
        }));
      }

      setLogin((current) =>
        current.kind !== "idle" && current.profileId === id
          ? { kind: "idle" }
          : current,
      );
    } catch (cause) {
      setChecking((current) => new Set(current).add(id));

      const listed = await profiles.list({ hostId }).catch(() => null);

      const confirmedList =
        listed && (listed.supported || listed.profiles.length > 0)
          ? listed
          : null;

      if (confirmedList !== null) storeProfiles(() => confirmedList);

      if (confirmedList === null || !applied(confirmedList))
        setFailures((current) =>
          new Map(current).set(id, {
            kind,
            message:
              cause instanceof Error && cause.message.trim().length > 0
                ? cause.message
                : "Try again.",
          }),
        );

      setChecking((current) => {
        const next = new Set(current);
        next.delete(id);

        return next;
      });
    } finally {
      setRevoking((current) => {
        const next = new Map(current);
        next.delete(id);

        return next;
      });
    }
  };

  const visibleProfiles = (data?.profiles ?? []).flatMap((profile) => {
    const optimistic = revoking.get(profile.id);

    if (optimistic === "retire") return [];

    return [
      optimistic === "disable" && profile.disabledAt === undefined
        ? {
            ...profile,
            status: "unavailable" as const,
            disabledAt: new Date(0).toISOString(),
          }
        : profile,
    ];
  });

  const revokeTargetDisabled =
    accountToRevoke !== null &&
    visibleProfiles.find((profile) => profile.id === accountToRevoke.id)
      ?.disabledAt !== undefined;

  const supported = data?.supported === true;
  const hasProfiles = visibleProfiles.length > 0;
  const unavailable = data?.supported === false || profiles === undefined;

  function closeSetup() {
    setLabel("");
    setError(null);
    onCloseSetup();
  }

  return (
    <>
      {setup === null && login.kind !== "local" && error !== null ? (
        <p role="alert" className="text-sm text-destructive-text">
          {error}
        </p>
      ) : null}
      {showEmpty &&
      !hasProfiles &&
      (supported || (machines.length === 1 && unavailable)) ? (
        <p className="py-2.5 text-sm text-subtle-foreground">
          {machines.length > 1 ? machineName + " · " : ""}No accounts yet.
        </p>
      ) : null}
      <div className="divide-y divide-border">
        {visibleProfiles.map((profile) => (
          <NativeClaudeAccountRow
            key={profile.id}
            profile={profile}
            profiles={profiles}
            hostId={hostId}
            machineName={machineName}
            supported={supported}
            isDefault={
              data?.defaultSelection.kind === "profile" &&
              data.defaultSelection.profileId === profile.id
            }
            pending={pending}
            threshold={threshold}
            signIn={() => signIn(profile.id)}
            onRevoke={(target) => {
              setError(null);
              setAccountToRevoke(target);
            }}
            revoking={revoking.has(profile.id)}
            checking={checking.has(profile.id)}
            failure={failures.get(profile.id) ?? null}
            onRetry={() => {
              const failure = failures.get(profile.id);

              if (failure !== undefined)
                void revoke({
                  id: profile.id,
                  name: profile.label,
                  kind: failure.kind,
                });
            }}
            run={run}
          />
        ))}
      </div>
      {login.kind === "local" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !pending) setLogin({ kind: "idle" });
          }}
        >
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Sign in on {machineName}</DialogTitle>
              <DialogDescription>
                Run this as the worker user in a private shell on {machineName}.
                Complete the prompts in Claude Code, then check the sign-in
                here.
              </DialogDescription>
            </DialogHeader>
            <code className="block select-all whitespace-pre-wrap break-all rounded-lg bg-muted p-3 text-xs">
              {login.command}
            </code>
            {error ? (
              <p role="alert" className="text-sm text-destructive-text">
                {error}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                variant="outline"
                onClick={async () => {
                  if (
                    !(await experimental_copyToClipboard({
                      text: login.command,
                    }))
                  )
                    setError("Select the command above to copy it.");
                }}
              >
                Copy command
              </Button>
              <Button
                disabled={pending}
                onClick={() =>
                  void run(async () => {
                    const { profile } = await profiles.status({
                      hostId,
                      profileId: login.profileId,
                    });

                    if (profile.status !== "ready")
                      throw new Error(STATUS_LABELS[profile.status].label);
                    setLogin({ kind: "idle" });
                  })
                }
              >
                Check sign-in
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {loginProfileId === null ? null : (
        <p className="text-xs text-muted-foreground" role="status">
          Finish sign-in in the browser on {machineName}.
        </p>
      )}
      <Dialog
        open={accountToRevoke !== null}
        onOpenChange={(open) => {
          if (!open) setAccountToRevoke(null);
        }}
      >
        {accountToRevoke === null ? null : (
          <DialogContent hideCloseButton>
            <DialogHeader>
              <DialogTitle>
                {accountToRevoke.kind === "disable"
                  ? `Disable ${accountToRevoke.name} and revoke it now?`
                  : revokeTargetDisabled
                    ? `Remove ${accountToRevoke.name} from the list?`
                    : `Retire ${accountToRevoke.name} from new chats?`}
              </DialogTitle>
              <DialogDescription>
                {accountToRevoke.kind === "disable"
                  ? `Chats using this account on ${machineName} stop right away, and no chat can use it again. This can’t be undone. To use the account later, remove it from the list and sign in again.`
                  : revokeTargetDisabled
                    ? "This account is already disabled. Removing it only clears it from this list."
                    : !supported
                      ? "New chats can’t use this account. Existing chats and their history are preserved. You’ll need Claude Code to resume them."
                      : "New chats can’t pick this account. Existing chats keep their Claude sign-in and carry on. To stop those too, use Disable & revoke now."}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                variant="outline"
                onClick={() => setAccountToRevoke(null)}
              >
                Cancel
              </Button>
              <Button
                variant={
                  accountToRevoke.kind === "disable" ? "destructive" : "default"
                }
                onClick={() => void revoke(accountToRevoke)}
              >
                {accountToRevoke.kind === "disable"
                  ? "Disable & revoke now"
                  : revokeTargetDisabled
                    ? "Remove from list"
                    : "Retire from new chats"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
      <Dialog
        open={setup !== null}
        onOpenChange={(open) => {
          if (!open && !pending) closeSetup();
        }}
      >
        {setup === null ? null : (
          <DialogContent hideCloseButton>
            <DialogHeader>
              <DialogTitle>
                {setup === "adopt"
                  ? "Use existing Claude sign-in"
                  : "Sign in to Claude"}
              </DialogTitle>
              <DialogDescription>
                {setup === "adopt"
                  ? `Use the Claude Code account already signed in on ${machineName}.`
                  : "Sign in with Claude Code on " + machineName + "."}
              </DialogDescription>
            </DialogHeader>
            {machines.length > 1 ? (
              <select
                aria-label="Claude machine"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                disabled={pending}
                value={hostId}
                onChange={(event) => select(event.target.value)}
              >
                {machines.map((host) => (
                  <option key={host.id} value={host.id}>
                    {host.name}
                  </option>
                ))}
              </select>
            ) : null}
            {setup === "sign-in" ? (
              <Input
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                aria-label="Claude account name"
                placeholder="Account name (optional)"
                maxLength={80}
                disabled={pending || !supported}
              />
            ) : null}
            {unavailable ? (
              <p className="text-sm text-muted-foreground">
                <span>
                  Claude account setup is unavailable on this machine.
                </span>{" "}
                Check that Claude Code 2.1.331 or later is installed and native
                profiles are enabled.
              </p>
            ) : hostId === "" && error === null ? (
              <p className="text-sm text-muted-foreground">
                Connect {machineName} to set up a Claude account.
              </p>
            ) : null}
            {error === null ? null : (
              <p role="alert" className="text-sm text-destructive-text">
                {error}
              </p>
            )}
            <DialogFooter>
              <Button variant="outline" disabled={pending} onClick={closeSetup}>
                Cancel
              </Button>
              <Button
                disabled={pending || !supported}
                onClick={() =>
                  void run(async () => {
                    if (setup === "adopt") {
                      await profiles.add({
                        hostId,
                        label: "Existing Claude sign-in",
                        adoptExisting: true,
                      });
                      closeSetup();
                    } else {
                      const { profile } = await profiles.add({
                        hostId,
                        label:
                          label.trim() ||
                          `Claude account ${(data?.profiles.length ?? 0) + 1}`,
                      });

                      closeSetup();
                      await signIn(profile.id);
                    }
                  })
                }
              >
                {setup === "adopt" ? "Use existing sign-in" : "Sign in"}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}
