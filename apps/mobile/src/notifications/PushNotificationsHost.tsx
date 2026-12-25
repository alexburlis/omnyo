import * as Notifications from "expo-notifications";
import { getThreadRoutePath } from "@omnyo/client-core/route-paths";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, type AppStateStatus } from "react-native";
import {
  useAppRevealed,
  useProfiles,
  useRealtimeConnectionState,
} from "@/app-shell";
import {
  CLIENT_NOTIFICATION_DISMISS_CHANNEL,
  clientNotificationDismissSchema,
  createPresentedNotificationReconciler,
  dismissPresentedForThread,
  isDismissPushNotificationData,
  isStaleRpcUnsupportedError,
  notificationsStaleOutputSchema,
  parsePushNotificationData,
  resolvePushTargetProfile,
  isPushRegistrationAllowed,
  shouldOfferPushPrompt,
  shouldShowPushPrompt,
  type PushNotificationTarget,
} from "@/data/notifications";
import type { ServerProfile } from "@/lib/profiles";
import { ActionSheet, toast, useSheet } from "@/ui";
import { webViewShellHref } from "@/screens/shell/hrefs";
import { isVisibleChat, subscribeVisibleChat } from "./visible-chat";
import { AppBadgeSync } from "./AppBadgeSync";
import { getPushNotificationsModule } from "./expo-push-module";
import {
  getPushRegistrationController,
  getPushStore,
  getPushSubscriptionsApi,
  usePushStoreSnapshot,
} from "./push-controller";
import { probeThreadOnServer } from "./thread-probe";

export function PushNotificationsHost() {
  const { status, profiles, activeProfile, connection } = useProfiles();
  const realtimeState = useRealtimeConnectionState();
  const revealed = useAppRevealed();
  const connected = connection !== null && realtimeState === "connected";
  const controller = getPushRegistrationController();
  const notifications = getPushNotificationsModule();
  const storeSnapshot = usePushStoreSnapshot();
  const router = useRouter();
  const profilesRef = useRef(profiles);
  const activeProfileIdRef = useRef(activeProfile?.id ?? null);
  const connectionRef = useRef(connection);

  const reconcilerRef = useRef<ReturnType<
    typeof createPresentedNotificationReconciler
  > | null>(null);

  reconcilerRef.current ??= createPresentedNotificationReconciler({
    notifications,
  });
  useEffect(() => {
    profilesRef.current = profiles;
    activeProfileIdRef.current = activeProfile?.id ?? null;
    connectionRef.current = connection;
  }, [profiles, activeProfile, connection]);

  const reconcileNow = useCallback(() => {
    const reconciler = reconcilerRef.current;

    if (!reconciler) return;

    void reconciler.reconcile({
      profiles: profilesRef.current,
      activeProfileId: activeProfileIdRef.current,
      async checkStale(profile, items) {
        const activeConnection = connectionRef.current;

        if (
          activeConnection?.client &&
          activeConnection.profile.id === profile.id
        ) {
          try {
            const result = await activeConnection.client.sdk.plugins.callRpc({
              pluginId: "push-notifications",
              method: "notifications.stale",
              input: { items: [...items] },
              outputSchema: notificationsStaleOutputSchema,
            });

            return result.stale;
          } catch (error) {
            if (isStaleRpcUnsupportedError(error)) return null;
            throw error;
          }
        }

        return getPushSubscriptionsApi().checkStale(profile.serverUrl, items);
      },
    });
  }, []);

  const activeEnabled =
    activeProfile !== null &&
    storeSnapshot.enabledProfileIds.includes(activeProfile.id);

  const openTarget = useCallback(
    async (target: PushNotificationTarget) => {
      const profile = await resolvePushTargetProfile(target, {
        profiles: profilesRef.current,
        activeProfileId: activeProfileIdRef.current,
        probeThread: probeThreadOnServer,
      });

      if (!profile) {
        toast.error("Could not open the thread", {
          description: "None of your saved servers has it.",
        });

        return;
      }

      router.push(
        webViewShellHref({
          profileId: profile.id,
          path:
            target.projectId === null
              ? `/threads/${target.threadId}`
              : getThreadRoutePath({
                  projectId: target.projectId,
                  threadId: target.threadId,
                }),
        }),
      );
    },
    [router],
  );

  useEffect(() => {
    Notifications.setNotificationHandler({
      handleNotification: async ({ request: { content } }) => {
        if (isDismissPushNotificationData(content.data)) {
          return {
            shouldShowBanner: false,
            shouldShowList: false,
            shouldPlaySound: false,
            shouldSetBadge: false,
          };
        }

        const target = parsePushNotificationData(content.data);
        const title = content.title?.trim();
        const body = content.body?.trim();
        const message = title || body;

        if (message && !(target && isVisibleChat(target))) {
          toast.message(message, {
            description: title && body && title !== body ? body : undefined,
            action: target
              ? { label: "Open", onClick: () => void openTarget(target) }
              : undefined,
          });
        }

        return {
          shouldShowBanner: false,
          shouldShowList: false,
          shouldPlaySound: false,
          shouldSetBadge: false,
        };
      },
    });

    return () => Notifications.setNotificationHandler(null);
  }, [openTarget]);

  useEffect(() => {
    const handle = (response: Notifications.NotificationResponse) => {
      const target = parsePushNotificationData(
        response.notification.request.content.data,
      );

      if (target) void openTarget(target);
    };

    const subscription =
      Notifications.addNotificationResponseReceivedListener(handle);

    const last = Notifications.getLastNotificationResponse();

    if (last) {
      Notifications.clearLastNotificationResponse();
      handle(last);
    }

    return () => subscription.remove();
  }, [openTarget]);

  useEffect(() => {
    if (!revealed || !activeProfile || !connected) return;
    void controller.sync(activeProfile);
    reconcileNow();
  }, [
    revealed,
    controller,
    activeProfile,
    connected,
    activeEnabled,
    reconcileNow,
  ]);

  useEffect(() => {
    const onChange = (state: AppStateStatus) => {
      if (state !== "active") return;
      void controller.refreshPermission().then(() => {
        if (activeProfile) void controller.sync(activeProfile);
      });

      if (activeProfile && connected) reconcileNow();
    };

    const subscription = AppState.addEventListener("change", onChange);

    return () => subscription.remove();
  }, [controller, activeProfile, connected, reconcileNow]);

  useEffect(
    () =>
      subscribeVisibleChat(({ serverUrl, threadId }) => {
        void dismissPresentedForThread({
          notifications,
          threadId,
          serverUrl,
        }).catch(() => undefined);
      }),
    [notifications],
  );

  useEffect(() => {
    const realtime = connection?.client?.realtime;
    const serverUrl = connection?.profile.serverUrl;

    if (!realtime || !serverUrl) return;

    const unsubscribeSignal = realtime.onPluginSignal((signal) => {
      if (
        signal.pluginId !== "push-notifications" ||
        signal.channel !== CLIENT_NOTIFICATION_DISMISS_CHANNEL
      ) {
        return;
      }

      const parsed = clientNotificationDismissSchema.safeParse(signal.payload);

      if (!parsed.success) return;

      void dismissPresentedForThread({
        notifications,
        threadId: parsed.data.threadId,
        serverUrl,
        kinds: parsed.data.kinds,
      }).catch(() => undefined);
    });

    const unsubscribeChanged = realtime.onChanged((message) => {
      if (message.entity !== "thread" || !message.id) return;

      const shouldDismiss =
        message.changes.includes("thread-deleted") ||
        (message.changes.includes("read-state-changed") &&
          typeof message.metadata?.listEntry?.lastReadAt === "number");

      if (!shouldDismiss) return;

      void dismissPresentedForThread({
        notifications,
        threadId: message.id,
        serverUrl,
      }).catch(() => undefined);
    });

    return () => {
      unsubscribeSignal();
      unsubscribeChanged();
    };
  }, [connection, notifications]);

  useEffect(
    () =>
      notifications.addTokenListener((deviceToken) => {
        void controller.handleTokenRolled(profilesRef.current, deviceToken);
      }),
    [controller, notifications],
  );

  useEffect(() => {
    if (!revealed || status !== "ready") return;
    void controller
      .reconcileRemovedProfiles(profiles.map((p) => p.id))
      .catch((error) => {
        console.warn("Could not clean up push registrations", error);
      });
  }, [revealed, controller, status, profiles]);

  return (
    <>
      {connection ? <AppBadgeSync /> : null}
      <FirstRunPrompt
        profile={activeProfile}
        connected={connected}
        serversLoaded={status === "ready"}
        hasServers={profiles.length > 0}
        available={
          notifications.projectId !== null &&
          (activeProfile === null || isPushRegistrationAllowed(activeProfile))
        }
        prompted={storeSnapshot.prompted}
        enabled={activeEnabled}
      />
    </>
  );
}

function FirstRunPrompt({
  profile,
  connected,
  serversLoaded,
  hasServers,
  available,
  prompted,
  enabled,
}: {
  profile: ServerProfile | null;
  connected: boolean;
  serversLoaded: boolean;
  hasServers: boolean;
  available: boolean;
  prompted: boolean;
  enabled: boolean;
}) {
  const sheet = useSheet();
  const controller = getPushRegistrationController();
  const store = getPushStore();
  const notifications = getPushNotificationsModule();
  const [presented, setPresented] = useState(false);
  const revealed = useAppRevealed();

  const shouldAsk = shouldShowPushPrompt({
    revealed,
    available,
    prompted,
    presented,
    serversLoaded,
    hasServers,
    serverConnected: profile !== null && connected,
  });

  const markPrompted = useCallback(() => {
    if (!store.hasPrompted()) store.markPrompted();
  }, [store]);

  const enableNotifications = useCallback(() => {
    if (!profile) {
      void controller.enableForFirstServer();

      return;
    }

    void controller.setEnabled(profile, true).then((outcome) => {
      if (outcome.action === "failed") {
        toast.error("Could not turn on notifications", {
          description: outcome.error,
        });
      }
    });
  }, [controller, profile]);

  useEffect(() => {
    if (!shouldAsk) return;
    let cancelled = false;
    void notifications.getPermission().then((permission) => {
      if (cancelled || !shouldOfferPushPrompt({ permission, enabled })) {
        return;
      }

      setPresented(true);

      if (process.env.EXPO_OS === "ios") {
        Alert.alert(
          "Get notified when a thread needs you?",
          "Omnyo can send a push notification when a thread finishes, hits an error, or is waiting for your input. You can change this per server in Settings.",
          [
            { text: "Not now", style: "cancel", onPress: markPrompted },
            {
              text: "Turn on notifications",
              onPress: () => {
                markPrompted();
                enableNotifications();
              },
            },
          ],
          { cancelable: true, onDismiss: markPrompted },
        );
      } else sheet.present();
    });

    return () => {
      cancelled = true;
    };
  }, [
    shouldAsk,
    enabled,
    notifications,
    sheet,
    markPrompted,
    enableNotifications,
  ]);

  if (process.env.EXPO_OS === "ios") return null;

  return (
    <ActionSheet
      presentation="prompt"
      controller={sheet}
      title="Get notified when a thread needs you?"
      cancelLabel="Not now"
      message="Omnyo can send a push notification when a thread finishes, hits an error, or is waiting for your input. You can change this per server in Settings."
      actions={[
        {
          key: "enable",
          label: "Turn on notifications",
          icon: "Bell",
          onPress: enableNotifications,
        },
      ]}
      onDismiss={markPrompted}
    />
  );
}
