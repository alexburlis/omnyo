import { deriveConnectBaseUrl } from "@omnyo/connect-client";
import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import { Stack, useRouter } from "expo-router";
import { useState } from "react";
import { useProfiles, useRealtimeConnectionState } from "@/app-shell";
import { resolveDefaultConnectApexUrl } from "@/data/connect";
import { describeServerConnection } from "@/lib/connection";
import { describeError } from "@/lib/describe-error";
import { iosHaptic } from "@/lib/haptics";
import type { ServerProfile } from "@/lib/profiles";
import { isSupportedRelayServer } from "@/lib/profiles/supported-relay";
import { sendShellCommand } from "@/lib/shell";
import {
  ActionSheet,
  GroupedRow,
  Text,
  confirmDestructive,
  toast,
  useSheet,
  type GroupedRowProps,
} from "@/ui";
import { GroupedScreen } from "./GroupedScreen";
import { HapticsSettingsRow } from "./HapticsSettingsRow";
import { LinkRow } from "./LinkRow";
import { PrivacyPolicyRow } from "./PrivacyPolicyRow";
import { settingsSectionHref } from "@/screens/shell/hrefs";
import { HeaderIconButton, SettingsSection } from "./SettingsRows";
import { useBadgeColors } from "./settings-badges";
import { useServerActions } from "./useServerActions";
import { ServerOptionsButton, ServerOptionsRow } from "./ServerOptions";

const IS_IOS = process.env.EXPO_OS === "ios";

function modeLabel(profile: ServerProfile): string {
  return profile.mode === "connect" ? "Omnyo connect" : "Direct";
}

function serverAddress(serverUrl: string): string {
  return serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
}

export function DeviceSettingsScreen() {
  const router = useRouter();
  const colors = useBadgeColors();
  const clearDataSheet = useSheet();
  const signOutSheet = useSheet();
  const servers = useServerActions();
  const [accountBusy, setAccountBusy] = useState(false);

  const {
    profiles,
    activeProfile,
    connection,
    accountSessions,
    signInConnectAccount,
    signOutConnectAccount,
  } = useProfiles();

  const realtime = useRealtimeConnectionState();

  const connectProfile =
    activeProfile?.mode === "connect"
      ? activeProfile
      : (profiles.find((p) => p.mode === "connect") ?? null);

  const savedApex = Object.keys(accountSessions)[0] ?? null;

  const targetApex =
    connectProfile !== null && isSupportedRelayServer(connectProfile.serverUrl)
      ? deriveConnectBaseUrl(connectProfile.serverUrl)
      : (savedApex ??
        (connectProfile !== null ? resolveDefaultConnectApexUrl() : null));

  const accountSession =
    targetApex !== null ? (accountSessions[targetApex] ?? null) : null;

  const accountLabel = accountSession
    ? accountSession.user.githubLogin !== null
      ? `@${accountSession.user.githubLogin}`
      : accountSession.user.email || accountSession.user.name
    : null;

  const handleAccountSignIn = async () => {
    if (accountBusy) return;
    setAccountBusy(true);

    try {
      const result = await signInConnectAccount(
        targetApex ?? resolveDefaultConnectApexUrl(),
      );

      if (result.status === "signed-in") {
        iosHaptic("success");
        toast.success("Signed in with Omnyo account");
      }
    } catch (error) {
      iosHaptic("error");
      toast.error("Could not sign in", {
        description: describeError(error),
      });
    } finally {
      setAccountBusy(false);
    }
  };

  const performAccountSignOut = async () => {
    if (targetApex === null || accountBusy) return;
    setAccountBusy(true);

    try {
      const { remoteRevoked } = await signOutConnectAccount(targetApex);
      iosHaptic("success");

      if (remoteRevoked) {
        toast.success("Signed out of Omnyo account");
      } else {
        toast.info("Signed out on this phone", {
          description:
            "Could not reach Omnyo Connect to revoke the session remotely.",
        });
      }
    } catch (error) {
      iosHaptic("error");
      toast.error("Could not sign out", {
        description: describeError(error),
      });
    } finally {
      setAccountBusy(false);
    }
  };

  const signOutMessage =
    "Paired servers will fall back to limited device access until you sign in again.";

  const confirmAccountSignOut = () => {
    if (IS_IOS) {
      confirmDestructive({
        title: "Sign out of Omnyo account?",
        message: signOutMessage,
        actionLabel: "Sign out",
        onConfirm: () => {
          void performAccountSignOut();
        },
      });
    } else {
      signOutSheet.present();
    }
  };

  const otherProfiles = profiles.filter(
    (profile) => profile.id !== activeProfile?.id,
  );

  const addServer = () => router.push("/settings/servers/add");

  const serverBadge = (profile: ServerProfile): GroupedRowProps["badge"] =>
    profile.mode === "connect"
      ? { icon: "Globe", color: colors.blue }
      : { icon: "Laptop", color: colors.gray };

  const optionsButton = (profile: ServerProfile) => (
    <ServerOptionsButton
      label={profile.label}
      actions={servers.actionsFor(profile)}
      onPress={() => servers.openOptions(profile)}
      testID={`server-options-${profile.id}`}
    />
  );

  const clearWebsiteData = () => {
    if (!sendShellCommand({ kind: "clear-website-data" })) {
      toast.info("Open the web interface first");
    }
  };

  const clearDataMessage =
    "The cached page and this device's session cookie are removed, then the page reloads. Your servers and pairing stay.";

  const version = nativeApplicationVersion ?? "0.0.0";
  const build = nativeBuildVersion ?? "dev";

  const connectionValue =
    activeProfile === null
      ? null
      : describeServerConnection({
          profileId: activeProfile.id,
          connection,
          realtime,
        });

  return (
    <>
      {IS_IOS ? (
        <Stack.Toolbar placement="right">
          <Stack.Toolbar.Button
            icon="plus"
            accessibilityLabel="Add server"
            onPress={addServer}
          />
        </Stack.Toolbar>
      ) : (
        <Stack.Screen
          options={{
            headerRight: () => (
              <HeaderIconButton
                icon="Plus"
                accessibilityLabel="Add server"
                onPress={addServer}
                testID="servers-add"
              />
            ),
          }}
        />
      )}
      <GroupedScreen testID="device-settings-screen">
        {activeProfile !== null && connectionValue !== null ? (
          <SettingsSection
            title="Current server"
            footnote="Reload or clear cached data if the app gets stuck. Your saved servers stay paired."
          >
            <ServerOptionsRow
              actions={servers.actionsFor(activeProfile)}
              title={activeProfile.label}
              subtitle={`${modeLabel(activeProfile)} · ${serverAddress(activeProfile.serverUrl)}`}
              badge={serverBadge(activeProfile)}
              value={
                servers.isPending(activeProfile.id)
                  ? "Removing…"
                  : connectionValue
              }
              selected
              accessibilityLabel={`${activeProfile.label}, current server, ${servers.isPending(activeProfile.id) ? "Removing" : connectionValue}, ${modeLabel(activeProfile)}, ${serverAddress(activeProfile.serverUrl)}`}
              trailing={optionsButton(activeProfile)}
              onPress={
                IS_IOS ? undefined : () => servers.openOptions(activeProfile)
              }
              {...servers.rowActions(activeProfile)}
              testID={`server-row-${activeProfile.id}`}
            />
            <GroupedRow
              title="Reload the page"
              badge={{
                icon: "RotateCcw",
                symbol: "arrow.clockwise",
                color: colors.gray,
              }}
              onPress={() => {
                const delivered = sendShellCommand({ kind: "reload" });
                toast[delivered ? "success" : "info"](
                  delivered ? "Reloading" : "Open the web interface first",
                );
              }}
              testID="device-reload-page"
            />
            <GroupedRow
              title="Clear website data"
              destructive
              badge={{ icon: "Trash2", symbol: "trash", color: colors.red }}
              onPress={() => {
                if (process.env.EXPO_OS === "ios") {
                  confirmDestructive({
                    title: "Clear website data?",
                    message: clearDataMessage,
                    actionLabel: "Clear",
                    onConfirm: clearWebsiteData,
                  });
                } else {
                  clearDataSheet.present();
                }
              }}
              testID="device-clear-website-data"
            />
          </SettingsSection>
        ) : null}

        <SettingsSection
          title={activeProfile === null ? "Servers" : "Other servers"}
          footnote={
            otherProfiles.length > 0
              ? IS_IOS
                ? "Tap a server to switch to it. Tap (i) to rename, sign in again or remove it."
                : "Tap a server to switch to it. Tap (i) to sign in again or remove it."
              : profiles.length === 0
                ? "No servers saved yet. Sign in with your Omnyo account, pair with a code, or enter a direct URL."
                : undefined
          }
          testID="servers-list"
        >
          {otherProfiles.map((profile) => (
            <ServerOptionsRow
              actions={servers.actionsFor(profile)}
              key={profile.id}
              title={profile.label}
              subtitle={`${modeLabel(profile)} · ${serverAddress(profile.serverUrl)}`}
              badge={serverBadge(profile)}
              value={servers.isPending(profile.id) ? "Removing…" : undefined}
              accessibilityLabel={`${profile.label}, ${modeLabel(profile)}, ${serverAddress(profile.serverUrl)}`}
              trailing={optionsButton(profile)}
              onPress={() => servers.switchTo(profile)}
              {...servers.rowActions(profile)}
              testID={`server-row-${profile.id}`}
            />
          ))}
          <GroupedRow
            title="Add server"
            badge={{ icon: "Plus", color: colors.green }}
            onPress={addServer}
            testID="servers-add-row"
          />
        </SettingsSection>

        <SettingsSection
          title="This phone"
          footnote="Preferences for this phone."
        >
          <HapticsSettingsRow />
          <LinkRow
            title="Notifications"
            badge={{ icon: "Bell", symbol: "bell.badge", color: colors.red }}
            href={settingsSectionHref("notifications")}
            testID="device-notifications"
          />
        </SettingsSection>

        {targetApex !== null ? (
          <SettingsSection
            title="Omnyo Connect account"
            footnote={
              accountSession !== null
                ? "Signed in with full owner access to updates, plugins, machines, and settings."
                : "Sign in with your Omnyo account for full access to updates, plugins, machines, and settings."
            }
          >
            {accountSession !== null && accountLabel !== null ? (
              <>
                <GroupedRow
                  title={accountLabel}
                  subtitle="Signed in · Full access"
                  badge={{
                    icon: "CircleCheckFilled",
                    symbol: "checkmark.circle.fill",
                    color: colors.green,
                  }}
                  testID="device-connect-account-status"
                />
                <GroupedRow
                  title={accountBusy ? "Signing out…" : "Sign out"}
                  destructive
                  badge={{
                    icon: "CircleX",
                    symbol: "xmark.circle",
                    color: colors.red,
                  }}
                  disabled={accountBusy}
                  onPress={confirmAccountSignOut}
                  testID="device-connect-account-sign-out"
                />
              </>
            ) : (
              <GroupedRow
                title={
                  accountBusy ? "Signing in…" : "Sign in with Omnyo account"
                }
                subtitle="Unlock updates, plugins, machines & settings"
                badge={{ icon: "Globe", symbol: "globe", color: colors.blue }}
                trailing="chevron"
                disabled={accountBusy}
                onPress={() => {
                  void handleAccountSignIn();
                }}
                testID="device-connect-account-sign-in"
              />
            )}
          </SettingsSection>
        ) : null}

        <SettingsSection title="About">
          <GroupedRow
            title="Version"
            trailing={
              <Text className="text-sm text-muted-foreground">
                {version} ({build})
              </Text>
            }
            testID="device-version"
          />
          <PrivacyPolicyRow />
        </SettingsSection>
      </GroupedScreen>
      {servers.sheet}
      {process.env.EXPO_OS !== "ios" ? (
        <ActionSheet
          controller={signOutSheet}
          presentation="prompt"
          title="Sign out of Omnyo account?"
          message={signOutMessage}
          actions={[
            {
              key: "sign-out",
              label: "Sign out",
              icon: "CircleX",
              destructive: true,
              onPress: () => {
                void performAccountSignOut();
              },
            },
          ]}
        />
      ) : null}
      {process.env.EXPO_OS !== "ios" ? (
        <ActionSheet
          controller={clearDataSheet}
          presentation="prompt"
          title="Clear website data?"
          message={clearDataMessage}
          actions={[
            {
              key: "clear",
              label: "Clear website data",
              icon: "Trash2",
              destructive: true,
              onPress: clearWebsiteData,
            },
          ]}
        />
      ) : null}
    </>
  );
}
