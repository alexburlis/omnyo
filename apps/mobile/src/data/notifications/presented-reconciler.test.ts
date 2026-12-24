import { describe, expect, it, vi } from "vitest";
import { deferred } from "../../../test/helpers/mobile-kit";
import {
  CHECK_STALE_NOTIFICATIONS_MAX_ITEMS,
  type NotificationStaleItem,
} from "./push-contract";
import {
  createPresentedNotificationReconciler,
  dismissPresentedForThread,
} from "./presented-reconciler";
import {
  isDismissPushNotificationData,
  parsePresentedPushNotification,
} from "./push-notification-target";
import type { PresentedPushNotification } from "./push-registration";

function makePresented(
  identifier: string,
  data: Record<string, unknown>,
): PresentedPushNotification {
  return { identifier, data };
}

describe("parsePresentedPushNotification and isDismissPushNotificationData", () => {
  it("ignores dismiss payloads and preserves valid notification kind", () => {
    expect(isDismissPushNotificationData({ kind: "dismiss" })).toBe(true);
    expect(isDismissPushNotificationData({ kind: "turn-finished" })).toBe(
      false,
    );
    expect(
      parsePresentedPushNotification(
        makePresented("dismiss-1", {
          kind: "dismiss",
          threadId: "thr_1",
        }),
      ),
    ).toBeNull();
    expect(
      parsePresentedPushNotification(
        makePresented("n-1", {
          kind: "pending-interaction",
          threadId: "thr_1",
          projectId: "proj_1",
          serverUrl: "https://a.example/",
        }),
      ),
    ).toEqual({
      identifier: "n-1",
      threadId: "thr_1",
      projectId: "proj_1",
      serverUrl: "https://a.example",
      kind: "pending-interaction",
    });
    expect(
      parsePresentedPushNotification(
        makePresented("legacy-1", {
          threadId: "thr_2",
          kind: "unknown-kind",
        }),
      ),
    ).toEqual({
      identifier: "legacy-1",
      threadId: "thr_2",
      projectId: null,
      serverUrl: null,
      kind: null,
    });
  });
});

describe("dismissPresentedForThread", () => {
  it("matches threadId, serverUrl, and optional kinds (skipping legacy kindless banners on kind-scoped dismiss)", async () => {
    const dismissNotification = vi.fn<(id: string) => Promise<void>>(
      async () => undefined,
    );

    const notifications = {
      getPresentedNotifications: async () => [
        makePresented("a-finished", {
          threadId: "thr_1",
          kind: "turn-finished",
          serverUrl: "https://a.example",
        }),
        makePresented("a-input", {
          threadId: "thr_1",
          kind: "pending-interaction",
          serverUrl: "https://a.example",
        }),
        makePresented("a-legacy", {
          threadId: "thr_1",
          serverUrl: "https://a.example",
        }),
        makePresented("b-finished", {
          threadId: "thr_1",
          kind: "turn-finished",
          serverUrl: "https://b.example",
        }),
      ],
      dismissNotification,
    };

    expect(
      await dismissPresentedForThread({
        notifications,
        threadId: "thr_1",
        serverUrl: "https://a.example/",
        kinds: ["turn-finished"],
      }),
    ).toBe(1);
    expect(dismissNotification).toHaveBeenCalledExactlyOnceWith("a-finished");

    dismissNotification.mockClear();
    expect(
      await dismissPresentedForThread({
        notifications,
        threadId: "thr_1",
        serverUrl: "https://a.example",
      }),
    ).toBe(3);
    expect(dismissNotification.mock.calls.map(([id]) => id)).toEqual([
      "a-finished",
      "a-input",
      "a-legacy",
    ]);
  });
});

describe("createPresentedNotificationReconciler", () => {
  const profileA = {
    id: "p-a",
    serverUrl: "https://a.example",
  };

  const profileB = {
    id: "p-b",
    serverUrl: "https://b.example",
  };

  it("groups by profile, deduplicates, chunks at 200, and dismisses stale items despite per-profile failures", async () => {
    const presented: PresentedPushNotification[] = [
      makePresented("a1", {
        threadId: "thr_1",
        kind: "turn-finished",
        serverUrl: "https://a.example",
      }),
      makePresented("a1-dup", {
        threadId: "thr_1",
        kind: "turn-finished",
        serverUrl: "https://a.example",
      }),
      makePresented("a2", {
        threadId: "thr_2",
        kind: "pending-interaction",
        serverUrl: "https://a.example",
      }),
      makePresented("b1", {
        threadId: "thr_9",
        kind: "turn-finished",
        serverUrl: "https://b.example",
      }),
      ...Array.from(
        { length: CHECK_STALE_NOTIFICATIONS_MAX_ITEMS + 5 },
        (_, i) =>
          makePresented(`bulk-${i}`, {
            threadId: `bulk-${i}`,
            kind: "thread-error",
            serverUrl: "https://a.example",
          }),
      ),
    ];

    const dismissNotification = vi.fn<(id: string) => Promise<void>>(
      async () => undefined,
    );

    const reconciler = createPresentedNotificationReconciler({
      notifications: {
        getPresentedNotifications: async () => presented,
        dismissNotification,
      },
    });

    const checkStale = vi.fn(
      async (
        profile: typeof profileA,
        items: readonly NotificationStaleItem[],
      ): Promise<NotificationStaleItem[]> => {
        if (profile.id === "p-b") throw new Error("server B down");

        return items.filter(
          (item) => item.threadId === "thr_1" || item.threadId === "bulk-204",
        );
      },
    );

    await reconciler.reconcile({
      profiles: [profileA, profileB],
      activeProfileId: profileA.id,
      checkStale,
    });

    const callsForA = checkStale.mock.calls.filter(
      ([profile]) => profile.id === "p-a",
    );

    expect(callsForA).toHaveLength(2);
    expect(callsForA[0]?.[1]).toHaveLength(CHECK_STALE_NOTIFICATIONS_MAX_ITEMS);
    expect(callsForA[1]?.[1]).toHaveLength(7);
    expect(dismissNotification.mock.calls.map(([id]) => id).sort()).toEqual([
      "a1",
      "a1-dup",
      "bulk-204",
    ]);
  });

  it("stops checking a profile when the server returns null (unsupported) and coalesces concurrent calls", async () => {
    const gate = deferred<PresentedPushNotification[]>();

    const getPresentedNotifications = vi
      .fn<() => Promise<PresentedPushNotification[]>>()
      .mockImplementationOnce(() => gate.promise)
      .mockResolvedValueOnce([
        makePresented("only", { threadId: "thr_only", kind: "turn-finished" }),
      ]);

    const dismissNotification = vi.fn(async () => undefined);

    const reconciler = createPresentedNotificationReconciler({
      notifications: { getPresentedNotifications, dismissNotification },
    });

    const checkStale = vi.fn(async () => null);

    const first = reconciler.reconcile({
      profiles: [profileA],
      activeProfileId: profileA.id,
      checkStale,
    });

    const second = reconciler.reconcile({
      profiles: [profileA],
      activeProfileId: profileA.id,
      checkStale,
    });

    const third = reconciler.reconcile({
      profiles: [profileA],
      activeProfileId: profileA.id,
      checkStale,
    });

    gate.resolve([
      makePresented("first", { threadId: "thr_first", kind: "turn-finished" }),
    ]);

    await Promise.all([first, second, third]);
    expect(getPresentedNotifications).toHaveBeenCalledTimes(2);
    expect(checkStale).toHaveBeenCalledTimes(2);
    expect(dismissNotification).not.toHaveBeenCalled();
  });
});
