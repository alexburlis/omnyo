import {
  listAccountServersForSession,
  type AccountServerWithUrl,
  type MobileAccountSession,
} from "@omnyo/connect-client";
import Constants from "expo-constants";
import { Stack, useNavigation, useRouter } from "expo-router";
import { useState } from "react";
import { Image, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useProfiles } from "@/app-shell";
import {
  accountOnlyServerProfile,
  resolveDefaultConnectApexUrl,
} from "@/data/connect";
import { describeError } from "@/lib/describe-error";
import { iosHaptic } from "@/lib/haptics";
import { useTheme } from "@/theme";
import { Button, GroupedRow, Icon, Spinner, Text, toast } from "@/ui";
import splashLogoDark from "../../../assets/splash-logo-dark.png";
import splashLogoDev from "../../../assets/splash-logo-dev.png";
import splashLogo from "../../../assets/splash-logo.png";
import { GroupedScreen } from "../settings/GroupedScreen";
import { PrivacyPolicyRow } from "../settings/PrivacyPolicyRow";
import { SettingsSection } from "../settings/SettingsRows";
import { useBadgeColors } from "../settings/settings-badges";
import { dismissToShell } from "../shell/dismiss-to-shell";
import { connectEnrollHref, webViewShellHref } from "../shell/hrefs";
import {
  accountLabelForSession,
  resolvePostSignInOutcome,
} from "./account-sign-in";

const LOGO_WIDTH = 56;

const LOGO_HEIGHT = Math.round((LOGO_WIDTH * 487) / 581);

const isDevApp = Constants.expoConfig?.extra?.omnyoMobileVariant === "dev";

type ChooseServerBusy =
  | null
  | { kind: "adding"; handle: string }
  | { kind: "refreshing" }
  | { kind: "signing-out" };

type WelcomePhase =
  | { kind: "welcome" }
  | { kind: "signing-in" }
  | { kind: "failed"; message: string }
  | {
      kind: "choose-server";
      apexUrl: string;
      session: MobileAccountSession;
      servers: AccountServerWithUrl[];
      busyAction: ChooseServerBusy;
      error: string | null;
    };

export function WelcomeScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const colors = useBadgeColors();
  const { mode } = useTheme();
  const insets = useSafeAreaInsets();

  const {
    profiles,
    addProfile,
    setActiveProfile,
    signInConnectAccount,
    signOutConnectAccount,
  } = useProfiles();

  const [phase, setPhase] = useState<WelcomePhase>({ kind: "welcome" });

  const done = () => dismissToShell(router, navigation, webViewShellHref());

  const openOrAddServer = async (
    srv: AccountServerWithUrl,
    options: { announceAdded: boolean },
  ) => {
    const existing = profiles.find(
      (profile) => profile.mode === "connect" && profile.serverUrl === srv.url,
    );

    if (existing !== undefined) {
      await setActiveProfile(existing.id);
      iosHaptic("selection");
      done();

      return;
    }

    const added = await addProfile(accountOnlyServerProfile(srv));
    await setActiveProfile(added.id);
    iosHaptic("success");

    if (options.announceAdded) {
      toast.success(`Added ${added.label}`);
    }

    done();
  };

  const handleSignIn = async () => {
    if (phase.kind === "signing-in") return;
    setPhase({ kind: "signing-in" });

    try {
      const result = await signInConnectAccount(resolveDefaultConnectApexUrl());

      if (result.status !== "signed-in") {
        setPhase({ kind: "welcome" });

        return;
      }

      const servers = await listAccountServersForSession({
        apexUrl: result.apexUrl,
        sessionToken: result.session.sessionToken,
      });

      const outcome = resolvePostSignInOutcome({
        profiles,
        servers,
        reauthProfileId: null,
        firstRun: true,
      });

      switch (outcome.kind) {
        case "open-existing": {
          await setActiveProfile(outcome.profileId);
          iosHaptic("success");
          toast.success("Signed in with Omnyo account");
          done();

          return;
        }

        case "add-and-open": {
          const added = await addProfile(
            accountOnlyServerProfile(outcome.server),
          );

          await setActiveProfile(added.id);
          iosHaptic("success");
          toast.success("Signed in with Omnyo account");
          done();

          return;
        }

        case "choose-server": {
          iosHaptic("success");
          toast.success("Signed in with Omnyo account");
          setPhase({
            kind: "choose-server",
            apexUrl: result.apexUrl,
            session: result.session,
            servers,
            busyAction: null,
            error: null,
          });

          return;
        }
      }
    } catch (error) {
      iosHaptic("error");
      setPhase({ kind: "failed", message: describeError(error) });
    }
  };

  const refreshServers = async () => {
    if (phase.kind !== "choose-server" || phase.busyAction !== null) return;

    const { apexUrl, session } = phase;
    setPhase((current) =>
      current.kind === "choose-server"
        ? { ...current, busyAction: { kind: "refreshing" }, error: null }
        : current,
    );

    try {
      const servers = await listAccountServersForSession({
        apexUrl,
        sessionToken: session.sessionToken,
      });

      if (servers.length === 1 && servers[0] !== undefined) {
        await openOrAddServer(servers[0], { announceAdded: true });

        return;
      }

      setPhase((current) =>
        current.kind === "choose-server"
          ? { ...current, servers, busyAction: null, error: null }
          : current,
      );
    } catch (error) {
      iosHaptic("error");
      const message = describeError(error);
      setPhase((current) =>
        current.kind === "choose-server"
          ? { ...current, busyAction: null, error: message }
          : current,
      );
    }
  };

  const selectServer = async (srv: AccountServerWithUrl) => {
    if (phase.kind !== "choose-server" || phase.busyAction !== null) return;

    setPhase((current) =>
      current.kind === "choose-server"
        ? {
            ...current,
            busyAction: { kind: "adding", handle: srv.handle },
            error: null,
          }
        : current,
    );

    try {
      await openOrAddServer(srv, { announceAdded: true });
    } catch (error) {
      iosHaptic("error");
      const message = describeError(error);
      setPhase((current) =>
        current.kind === "choose-server"
          ? { ...current, busyAction: null, error: message }
          : current,
      );
      toast.error("Could not add server", { description: message });
    }
  };

  const signOut = async () => {
    if (phase.kind !== "choose-server" || phase.busyAction !== null) return;

    const { apexUrl } = phase;
    setPhase((current) =>
      current.kind === "choose-server"
        ? { ...current, busyAction: { kind: "signing-out" }, error: null }
        : current,
    );

    try {
      await signOutConnectAccount(apexUrl);
      iosHaptic("success");
      setPhase({ kind: "welcome" });
    } catch (error) {
      iosHaptic("error");
      const message = describeError(error);
      setPhase((current) =>
        current.kind === "choose-server"
          ? { ...current, busyAction: null, error: message }
          : current,
      );
    }
  };

  if (phase.kind === "choose-server") {
    const busy = phase.busyAction !== null;

    return (
      <>
        <Stack.Screen
          options={{
            headerShown: true,
            title:
              phase.servers.length === 0 ? "No servers yet" : "Choose a server",
          }}
        />
        <GroupedScreen testID="welcome-choose-server-screen">
          <SettingsSection footnote="Signed in with full owner access to updates, plugins, machines, and settings.">
            <View className="flex-row items-center gap-3 px-4 py-3">
              <Icon
                name="CircleCheckFilled"
                symbol="checkmark.circle.fill"
                size={28}
                color={colors.green}
              />
              <View className="min-w-0 flex-1">
                <Text variant="headline" numberOfLines={1}>
                  {accountLabelForSession(phase.session)}
                </Text>
                <Text variant="caption" mono numberOfLines={1} selectable>
                  {phase.apexUrl}
                </Text>
              </View>
            </View>
          </SettingsSection>

          <SettingsSection
            title="Servers on this account"
            footnote={
              phase.servers.length === 0
                ? "Turn on Omnyo Connect on your Mac, then refresh."
                : "Select a server to open it on this phone."
            }
          >
            {phase.servers.length === 0 ? (
              <View className="gap-3 px-4 py-3">
                <Text variant="footnote" tone="muted">
                  No servers are connected to this account yet.
                </Text>
                <Button
                  variant="outline"
                  loading={phase.busyAction?.kind === "refreshing"}
                  disabled={busy}
                  onPress={() => {
                    void refreshServers();
                  }}
                  testID="welcome-refresh-servers"
                >
                  Refresh servers
                </Button>
              </View>
            ) : (
              phase.servers.map((srv) => {
                const adding =
                  phase.busyAction?.kind === "adding" &&
                  phase.busyAction.handle === srv.handle;

                return (
                  <GroupedRow
                    key={srv.handle}
                    title={srv.name}
                    subtitle={`${srv.live ? "Online" : "Offline"} · ${srv.url}`}
                    badge={{
                      icon: "Globe",
                      symbol: "globe",
                      color: colors.blue,
                    }}
                    trailing={adding ? <Spinner size="small" /> : "chevron"}
                    disabled={busy}
                    onPress={() => {
                      void selectServer(srv);
                    }}
                    testID={`welcome-account-server-${srv.handle}`}
                  />
                );
              })
            )}
          </SettingsSection>

          {phase.error !== null ? (
            <Text
              variant="footnote"
              tone="destructive"
              className="px-4"
              selectable
              testID="welcome-error"
            >
              {phase.error}
            </Text>
          ) : null}

          <SettingsSection title="Other ways to connect">
            <GroupedRow
              title="Connect with LAN or Tailscale URL"
              badge={{ icon: "Laptop", color: colors.gray }}
              trailing="chevron"
              disabled={busy}
              onPress={() => router.push("/settings/servers/add")}
              testID="welcome-lan-url"
            />
            <GroupedRow
              title="Pair with a code"
              badge={{
                icon: "GridView",
                symbol: "qrcode.viewfinder",
                color: colors.gray,
              }}
              trailing="chevron"
              disabled={busy}
              onPress={() => router.push(connectEnrollHref())}
              testID="welcome-pair-code"
            />
            <GroupedRow
              title={
                phase.busyAction?.kind === "signing-out"
                  ? "Signing out…"
                  : "Sign out"
              }
              destructive
              disabled={busy}
              onPress={() => {
                void signOut();
              }}
              testID="welcome-sign-out"
            />
          </SettingsSection>
        </GroupedScreen>
      </>
    );
  }

  const signingIn = phase.kind === "signing-in";

  const logo = isDevApp
    ? splashLogoDev
    : mode === "dark"
      ? splashLogoDark
      : splashLogo;

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <ScrollView
        className="flex-1 bg-surface-grouped"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          flexGrow: 1,
          paddingHorizontal: 16,
          paddingLeft: 16 + insets.left,
          paddingRight: 16 + insets.right,
          paddingTop: Math.max(24, insets.top + 16),
          paddingBottom: Math.max(24, insets.bottom + 16),
        }}
        keyboardShouldPersistTaps="handled"
        testID="welcome-screen"
      >
        <View className="w-full max-w-md flex-1 justify-between gap-6 self-center">
          <View className="flex-1 items-center justify-center gap-6 py-4">
            <Image
              source={logo}
              resizeMode="contain"
              accessibilityLabel="Omnyo"
              style={{ width: LOGO_WIDTH, height: LOGO_HEIGHT }}
            />
            <View className="items-center gap-2">
              <Text
                className="text-center text-2xl font-semibold text-foreground"
                accessibilityRole="header"
              >
                Omnyo
              </Text>
              <Text
                variant="body"
                tone="muted"
                className="max-w-xs text-center"
              >
                Sign in to access your servers, updates, and settings.
              </Text>
            </View>
            <View className="w-full gap-2">
              <Button
                onPress={() => {
                  void handleSignIn();
                }}
                loading={signingIn}
                icon="ArrowRight"
                iconPosition="right"
                testID="welcome-sign-in"
              >
                {signingIn ? "Signing in…" : "Sign in with Omnyo account"}
              </Button>
              {phase.kind === "failed" ? (
                <Text
                  variant="footnote"
                  tone="destructive"
                  className="px-2 text-center"
                  selectable
                  testID="welcome-error"
                >
                  {phase.message}
                </Text>
              ) : null}
            </View>
          </View>

          <View className="gap-4">
            <SettingsSection title="Other ways to connect">
              <GroupedRow
                title="Connect with LAN or Tailscale URL"
                badge={{ icon: "Laptop", color: colors.gray }}
                trailing="chevron"
                disabled={signingIn}
                onPress={() => router.push("/settings/servers/add")}
                testID="welcome-lan-url"
              />
              <GroupedRow
                title="Pair with a code"
                badge={{
                  icon: "GridView",
                  symbol: "qrcode.viewfinder",
                  color: colors.gray,
                }}
                trailing="chevron"
                disabled={signingIn}
                onPress={() => router.push(connectEnrollHref())}
                testID="welcome-pair-code"
              />
            </SettingsSection>
            <SettingsSection>
              <PrivacyPolicyRow />
            </SettingsSection>
          </View>
        </View>
      </ScrollView>
    </>
  );
}
