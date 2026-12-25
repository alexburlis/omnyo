import {
  matchProfileForWebLink,
  type LinkProfileLike,
} from "@/lib/links/incoming-link";
import {
  CHECK_STALE_NOTIFICATIONS_MAX_ITEMS,
  type NotificationStaleItem,
  type PushNotificationKind,
} from "./push-contract";
import {
  parsePresentedPushNotification,
  type PresentedPushTarget,
} from "./push-notification-target";
import type { PushNotificationsModule } from "./push-registration";

function normalizeServerUrl(url: string): string {
  try {
    const parsed = new URL(url);

    return parsed.pathname === "/"
      ? parsed.origin
      : `${parsed.origin}${parsed.pathname.replace(/\/+$/u, "")}`;
  } catch {
    return url.replace(/\/+$/u, "");
  }
}

export async function dismissPresentedForThread(args: {
  notifications: Pick<
    PushNotificationsModule,
    "getPresentedNotifications" | "dismissNotification"
  >;
  threadId: string;
  serverUrl: string | null;
  kinds?: readonly PushNotificationKind[];
}): Promise<number> {
  const presented = await args.notifications.getPresentedNotifications();

  const normalizedServer =
    args.serverUrl === null ? null : normalizeServerUrl(args.serverUrl);

  const matchingIds: string[] = [];

  for (const item of presented) {
    const target = parsePresentedPushNotification(item);

    if (!target || target.threadId !== args.threadId) continue;

    if (
      normalizedServer !== null &&
      target.serverUrl !== null &&
      normalizeServerUrl(target.serverUrl) !== normalizedServer
    ) {
      continue;
    }

    if (
      args.kinds !== undefined &&
      (target.kind === null || !args.kinds.includes(target.kind))
    ) {
      continue;
    }

    matchingIds.push(target.identifier);
  }

  if (matchingIds.length === 0) return 0;

  const results = await Promise.allSettled(
    matchingIds.map((id) => args.notifications.dismissNotification(id)),
  );

  return results.filter((result) => result.status === "fulfilled").length;
}

export interface ReconcilePresentedInput<TProfile extends LinkProfileLike> {
  profiles: readonly TProfile[];
  activeProfileId: string | null;
  checkStale(
    profile: TProfile,
    items: readonly NotificationStaleItem[],
  ): Promise<readonly NotificationStaleItem[] | null>;
}

function resolveProfileForTarget<TProfile extends LinkProfileLike>(
  target: PresentedPushTarget,
  profiles: readonly TProfile[],
  activeProfileId: string | null,
): TProfile | null {
  if (target.serverUrl !== null) {
    try {
      const hint = new URL(target.serverUrl);

      return (
        matchProfileForWebLink(profiles, hint.origin, hint.pathname)?.profile ??
        null
      );
    } catch {
      return null;
    }
  }

  if (profiles.length === 1) {
    return (
      profiles.find((profile) => profile.id === activeProfileId) ??
      profiles[0] ??
      null
    );
  }

  return null;
}

export function createPresentedNotificationReconciler(args: {
  notifications: Pick<
    PushNotificationsModule,
    "getPresentedNotifications" | "dismissNotification"
  >;
}) {
  let active: Promise<void> | null = null;
  let queuedInput: ReconcilePresentedInput<LinkProfileLike> | null = null;

  async function runOnce<TProfile extends LinkProfileLike>(
    input: ReconcilePresentedInput<TProfile>,
  ): Promise<void> {
    if (input.profiles.length === 0) return;

    const presented = await args.notifications.getPresentedNotifications();

    const byProfile = new Map<
      string,
      { profile: TProfile; targets: PresentedPushTarget[] }
    >();

    for (const item of presented) {
      const target = parsePresentedPushNotification(item);

      if (!target) continue;

      const profile = resolveProfileForTarget(
        target,
        input.profiles,
        input.activeProfileId,
      );

      if (!profile) continue;
      const existing = byProfile.get(profile.id);

      if (existing) existing.targets.push(target);
      else byProfile.set(profile.id, { profile, targets: [target] });
    }

    if (byProfile.size === 0) return;

    await Promise.allSettled(
      [...byProfile.values()].map(async ({ profile, targets }) => {
        const uniquePairs = new Map<string, NotificationStaleItem>();

        for (const target of targets) {
          uniquePairs.set(`${target.threadId}\0${target.kind ?? ""}`, {
            threadId: target.threadId,
            kind: target.kind,
          });
        }

        const pairs = [...uniquePairs.values()];
        const staleItems: NotificationStaleItem[] = [];

        for (
          let offset = 0;
          offset < pairs.length;
          offset += CHECK_STALE_NOTIFICATIONS_MAX_ITEMS
        ) {
          const chunk = pairs.slice(
            offset,
            offset + CHECK_STALE_NOTIFICATIONS_MAX_ITEMS,
          );

          const result = await input.checkStale(profile, chunk);

          if (result === null) return;
          staleItems.push(...result);
        }

        if (staleItems.length === 0) return;

        const staleAllThreads = new Set<string>();
        const staleByThread = new Map<string, Set<PushNotificationKind>>();

        for (const stale of staleItems) {
          if (stale.kind == null) {
            staleAllThreads.add(stale.threadId);
            continue;
          }

          const kinds = staleByThread.get(stale.threadId) ?? new Set();
          kinds.add(stale.kind);
          staleByThread.set(stale.threadId, kinds);
        }

        const idsToDismiss = targets
          .filter(
            (target) =>
              staleAllThreads.has(target.threadId) ||
              (target.kind !== null &&
                staleByThread.get(target.threadId)?.has(target.kind) === true),
          )
          .map((target) => target.identifier);

        if (idsToDismiss.length === 0) return;

        await Promise.allSettled(
          idsToDismiss.map((id) => args.notifications.dismissNotification(id)),
        );
      }),
    );
  }

  return {
    reconcile<TProfile extends LinkProfileLike>(
      input: ReconcilePresentedInput<TProfile>,
    ): Promise<void> {
      queuedInput = input as ReconcilePresentedInput<LinkProfileLike>;

      if (active) return active;

      active = (async () => {
        while (queuedInput !== null) {
          const next = queuedInput;
          queuedInput = null;
          await runOnce(next).catch(() => undefined);
        }
      })().finally(() => {
        active = null;
      });

      return active;
    },
  };
}
