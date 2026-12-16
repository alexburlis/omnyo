import {
  deriveConnectBaseUrl,
  listAccountServersForSession,
  type AccountServerWithUrl,
  type ConnectCredential,
  type MobileAccountSession,
} from "@omnyo/connect-client";
import { iosHaptic } from "@/lib/haptics";
import {
  Stack,
  useLocalSearchParams,
  useNavigation,
  useRouter,
} from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import { useProfiles } from "@/app-shell";
import {
  DEFAULT_CONNECT_APEX_URL,
  accountOnlyServerProfile,
  describeEnrollmentError,
  redeemEnrollment,
  resolveDefaultConnectApexUrl,
  resolveEnrollmentTarget,
  type ConnectPairingInput,
  type EnrollmentFailure,
  type EnrollmentTargetInput,
} from "@/data/connect";
import { describeError } from "@/lib/describe-error";
import { describeThisDevice } from "@/lib/device-label";
import {
  isSupportedRelayApex,
  isSupportedRelayServer,
} from "@/lib/profiles/supported-relay";
import type { SessionState } from "@/lib/session";
import { useTheme } from "@/theme";
import { Button, GroupedRow, Icon, Input, Spinner, Text, toast } from "@/ui";
import { GroupedScreen } from "../settings/GroupedScreen";
import { dismissToShell } from "../shell/dismiss-to-shell";
import { webViewShellHref } from "../shell/hrefs";
import { useBadgeColors } from "../settings/settings-badges";
import { SettingsSection } from "../settings/SettingsRows";
import { AccountServersList } from "./AccountServersList";
import { ConnectScanner } from "./ConnectScanner";
import {
  accountLabelForSession,
  resolvePostSignInOutcome,
} from "./account-sign-in";

const IS_IOS = process.env.EXPO_OS === "ios";

type Phase =
  | { kind: "form" }
  | { kind: "signing-in" }
  | { kind: "redeeming" }
  | { kind: "saving" }
  | { kind: "failed"; failure: EnrollmentFailure }
  | {
      kind: "account-signed-in";
      apexUrl: string;
      session: MobileAccountSession;
      servers: AccountServerWithUrl[];
    }
  | {
      kind: "enrolled";
      profileId: string;
      label: string;
      credential: ConnectCredential;
    };

interface FieldError {
  field: "code" | "server" | "apexUrl";
  message: string;
}

export function ConnectEnrollScreen() {
  const router = useRouter();
  const navigation = useNavigation();
  const colors = useBadgeColors();

  const params = useLocalSearchParams<{
    code?: string;
    serverUrl?: string;
    apex?: string;
    profileId?: string;
  }>();

  const {
    profiles,
    activeProfile,
    connection,
    addProfile,
    updateProfile,
    setActiveProfile,
    signInConnectAccount,
  } = useProfiles();

  const reauthProfile =
    params.profileId !== undefined
      ? (profiles.find(
          (profile) =>
            profile.id === params.profileId && profile.mode === "connect",
        ) ?? null)
      : null;

  const reauth = reauthProfile?.mode === "connect" ? reauthProfile : null;

  const fixedServerUrl =
    reauth !== null && isSupportedRelayServer(reauth.serverUrl)
      ? reauth.serverUrl
      : null;

  const [code, setCode] = useState(params.code ?? "");

  const [server, setServer] = useState(
    params.serverUrl ?? fixedServerUrl ?? "",
  );

  const [apexUrl, setApexUrl] = useState(params.apex ?? "");
  const [showAdvanced, setShowAdvanced] = useState(Boolean(params.apex));
  const [scanning, setScanning] = useState(false);
  const [phase, setPhase] = useState<Phase>({ kind: "form" });
  const [fieldError, setFieldError] = useState<FieldError | null>(null);

  const [addingServerHandle, setAddingServerHandle] = useState<string | null>(
    null,
  );

  const busy =
    phase.kind === "signing-in" ||
    phase.kind === "redeeming" ||
    phase.kind === "saving";

  const firstRun = profiles.length === 0;

  const session: SessionState | null =
    connection !== null &&
    connection.client !== null &&
    phase.kind === "enrolled" &&
    connection.profile.id === phase.profileId
      ? connection.session
      : null;

  const submitTarget = async (input: EnrollmentTargetInput) => {
    setFieldError(null);
    const target = resolveEnrollmentTarget(input);

    if (!target.ok) {
      iosHaptic("error");
      setFieldError({ field: target.field, message: target.message });

      return;
    }

    setPhase({ kind: "redeeming" });

    try {
      const redeemed = await redeemEnrollment({
        apexUrl: target.apexUrl,
        code: target.code,
        deviceName: describeThisDevice(),
        label: reauth?.label,
      });

      setPhase({ kind: "saving" });
      let profileId: string;

      if (reauth) {
        const updated = await updateProfile(reauth.id, {
          serverUrl: redeemed.profile.serverUrl,
          handle: redeemed.profile.handle,
          credential: redeemed.profile.credential,
        });

        profileId = updated.id;
      } else {
        const added = await addProfile(redeemed.profile);
        profileId = added.id;
      }

      await setActiveProfile(profileId);
      setPhase({
        kind: "enrolled",
        profileId,
        label: reauth?.label ?? redeemed.profile.label,
        credential: redeemed.credential,
      });
      iosHaptic("success");
      toast.success(
        reauth
          ? `Paired ${reauth.label} again`
          : `Paired with ${redeemed.profile.label}`,
      );
    } catch (error) {
      iosHaptic("error");
      setPhase({ kind: "failed", failure: describeEnrollmentError(error) });
    }
  };

  const submit = () => void submitTarget({ code, server, apexUrl });

  const startAccountSignIn = async () => {
    setFieldError(null);
    const trimmedApex = apexUrl.trim();

    const targetApex =
      fixedServerUrl !== null
        ? deriveConnectBaseUrl(fixedServerUrl)
        : trimmedApex.length > 0
          ? trimmedApex
          : resolveDefaultConnectApexUrl();

    if (!isSupportedRelayApex(targetApex)) {
      iosHaptic("error");
      setShowAdvanced(true);
      setFieldError({
        field: "apexUrl",
        message: "Omnyo connect signs in only through omnyo.link.",
      });

      return;
    }

    setPhase({ kind: "signing-in" });

    try {
      const result = await signInConnectAccount(targetApex);

      if (result.status !== "signed-in") {
        setPhase({ kind: "form" });

        return;
      }

      const servers = await listAccountServersForSession({
        apexUrl: result.apexUrl,
        sessionToken: result.session.sessionToken,
      });

      const outcome = resolvePostSignInOutcome({
        profiles,
        servers,
        reauthProfileId: reauth?.id ?? null,
        firstRun,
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
            kind: "account-signed-in",
            apexUrl: result.apexUrl,
            session: result.session,
            servers,
          });

          return;
        }
      }
    } catch (error) {
      iosHaptic("error");
      setPhase({
        kind: "failed",
        failure: {
          code: "unknown",
          title: "Account sign-in failed",
          message: describeError(error),
        },
      });
    }
  };

  const addOrUseAccountServer = async (srv: AccountServerWithUrl) => {
    setAddingServerHandle(srv.handle);

    try {
      const existing = profiles.find(
        (p) => p.mode === "connect" && p.serverUrl === srv.url,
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
      toast.success(`Added ${added.label}`);
    } catch (error) {
      iosHaptic("error");
      toast.error("Could not add server", {
        description: describeError(error),
      });
    } finally {
      setAddingServerHandle(null);
    }
  };

  const onScanned = (input: ConnectPairingInput) => {
    setScanning(false);
    setCode(input.code);

    if (input.serverUrl) setServer(input.serverUrl);

    if (input.apexUrl) {
      setApexUrl(input.apexUrl);
      setShowAdvanced(true);
    }

    void submitTarget({
      code: input.code,
      server: input.serverUrl ?? server,
      apexUrl: input.apexUrl ?? apexUrl,
    });
  };

  const done = () => dismissToShell(router, navigation, webViewShellHref());

  const openDirectUrlForm = () => {
    const state = navigation.getState();
    const below = state ? state.routes[state.index - 1] : undefined;

    if (below?.name === "settings/servers/add") router.back();
    else router.replace("/settings/servers/add");
  };

  if (phase.kind === "account-signed-in") {
    const accountLabel = accountLabelForSession(phase.session);

    const canFinish =
      activeProfile !== null &&
      phase.servers.some((srv) => srv.url === activeProfile.serverUrl);

    return (
      <>
        <Stack.Screen options={{ title: "Signed in" }} />
        {IS_IOS && canFinish ? (
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button
              variant="done"
              accessibilityLabel="Done"
              onPress={done}
            >
              Done
            </Stack.Toolbar.Button>
          </Stack.Toolbar>
        ) : null}
        <GroupedScreen testID="connect-account-signed-in-screen">
          <SettingsSection footnote="Signed in with full owner access to updates, plugins, machines, and settings.">
            <View
              className="flex-row items-center gap-3 px-4 py-3"
              testID="connect-account-signed-in-card"
            >
              <Icon
                name="CircleCheckFilled"
                symbol="checkmark.circle.fill"
                size={28}
                color={colors.green}
              />
              <View className="min-w-0 flex-1">
                <Text variant="headline" numberOfLines={1}>
                  {accountLabel}
                </Text>
                <Text variant="caption" mono numberOfLines={1} selectable>
                  {phase.apexUrl}
                </Text>
              </View>
            </View>
          </SettingsSection>

          <SettingsSection
            title="Servers on this account"
            footnote="Select a server to open it on this phone."
          >
            {phase.servers.length === 0 ? (
              <View className="px-4 py-3">
                <Text variant="footnote" tone="muted">
                  No servers are paired with this account yet.
                </Text>
              </View>
            ) : (
              phase.servers.map((srv) => {
                const existing = profiles.find(
                  (p) => p.mode === "connect" && p.serverUrl === srv.url,
                );

                const isActive =
                  existing !== undefined && activeProfile?.id === existing.id;

                return (
                  <GroupedRow
                    key={srv.handle}
                    title={srv.name}
                    subtitle={`${srv.live ? "Online" : "Offline"} · ${srv.url}`}
                    leading="Globe"
                    trailing={
                      isActive ? (
                        "checkmark"
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          loading={addingServerHandle === srv.handle}
                          disabled={addingServerHandle !== null}
                          onPress={() => {
                            void addOrUseAccountServer(srv);
                          }}
                          testID={`connect-account-server-${srv.handle}`}
                        >
                          {existing ? "Use" : "Add"}
                        </Button>
                      )
                    }
                    testID={`connect-account-server-row-${srv.handle}`}
                  />
                );
              })
            )}
          </SettingsSection>

          {canFinish ? (
            <Button
              onPress={done}
              icon="ArrowRight"
              iconPosition="right"
              testID="connect-account-done"
            >
              Done
            </Button>
          ) : null}
        </GroupedScreen>
      </>
    );
  }

  if (phase.kind === "enrolled") {
    return (
      <>
        <Stack.Screen
          options={{
            title: reauth ? "Paired again" : "Paired with Omnyo connect",
          }}
        />
        {IS_IOS ? (
          <Stack.Toolbar placement="right">
            <Stack.Toolbar.Button
              variant="done"
              accessibilityLabel="Done"
              onPress={done}
            >
              Done
            </Stack.Toolbar.Button>
          </Stack.Toolbar>
        ) : null}
        <GroupedScreen testID="connect-enrolled-screen">
          <SettingsSection footnote="Manage this phone’s access in the Omnyo connect dashboard → Machines.">
            <View
              className="flex-row items-center gap-3 px-4 py-3"
              testID="connect-enrolled-card"
            >
              <Icon
                name="CircleCheckFilled"
                symbol="checkmark.circle.fill"
                size={28}
                color={colors.green}
              />
              <View className="min-w-0 flex-1">
                <Text variant="headline" numberOfLines={1}>
                  {phase.label}
                </Text>
                <Text variant="caption" mono numberOfLines={1} selectable>
                  {phase.credential.serverUrl}
                </Text>
                <SessionStatusLine session={session} />
              </View>
            </View>
          </SettingsSection>

          <AccountServersList credential={phase.credential} />

          <Button
            onPress={done}
            icon="ArrowRight"
            iconPosition="right"
            testID="connect-done"
          >
            Done
          </Button>
        </GroupedScreen>
      </>
    );
  }

  return (
    <>
      <Stack.Screen
        options={{
          title: reauth
            ? `Sign in again to ${reauth.label}`
            : firstRun
              ? "Connect to Omnyo"
              : "Pair with Omnyo connect",
        }}
      />
      {IS_IOS && router.canGoBack() ? (
        <Stack.Toolbar placement="left">
          <Stack.Toolbar.Button
            accessibilityLabel="Cancel"
            disabled={busy}
            onPress={() => router.back()}
          >
            Cancel
          </Stack.Toolbar.Button>
        </Stack.Toolbar>
      ) : null}
      <GroupedScreen testID="connect-screen">
        <SettingsSection footnote="Sign in with your Omnyo account for full access to updates, plugins, machines, and settings.">
          <GroupedRow
            title={
              phase.kind === "signing-in"
                ? "Signing in…"
                : "Sign in with Omnyo account"
            }
            badge={{ icon: "Globe", symbol: "globe", color: colors.blue }}
            trailing="chevron"
            onPress={() => {
              void startAccountSignIn();
            }}
            disabled={busy}
            testID="connect-account-sign-in"
          />
        </SettingsSection>

        <SettingsSection
          title="Or pair with code"
          footnote={
            reauth
              ? "Generate a new pairing code on the server to reconnect this phone. Your saved server keeps its place."
              : "Pair this phone with your Omnyo server through Omnyo connect. Generate a code in Omnyo Settings → Mobile → Add mobile device, or run `omnyo connect machine-code`."
          }
        >
          <GroupedRow
            title={scanning ? "Stop scanning" : "Scan QR code"}
            badge={{
              icon: "GridView",
              symbol: "qrcode.viewfinder",
              color: scanning ? colors.gray : colors.blue,
            }}
            onPress={() => setScanning((value) => !value)}
            disabled={busy}
            testID="connect-scan-toggle"
          />
        </SettingsSection>
        {scanning ? (
          <ConnectScanner active={!busy} onScanned={onScanned} />
        ) : null}

        <SettingsSection
          title="Pairing code"
          footnote={
            fieldError?.field === "code" ? (
              <Text variant="footnote" tone="destructive">
                {fieldError.message}
              </Text>
            ) : undefined
          }
        >
          <View className="px-1">
            <Input
              value={code}
              onChangeText={(next) => {
                setCode(next);

                if (phase.kind === "failed") setPhase({ kind: "form" });
              }}
              placeholder="ABCD-EFGH"
              autoCapitalize="characters"
              autoCorrect={false}
              returnKeyType="next"
              invalid={fieldError?.field === "code"}
              mono
              grouped
              editable={!busy}
              testID="connect-code-input"
            />
          </View>
        </SettingsSection>

        <SettingsSection
          title="Server (handle or URL)"
          footnote={
            fieldError?.field === "server" ? (
              <Text variant="footnote" tone="destructive">
                {fieldError.message}
              </Text>
            ) : fixedServerUrl !== null ? (
              "The server is fixed when signing in again."
            ) : (
              "Optional: the code already names the server. A URL also sets the Omnyo connect address for self-hosted gates."
            )
          }
        >
          <View className="px-1">
            <Input
              value={server}
              onChangeText={setServer}
              placeholder="bee or https://bee.example.com"
              keyboardType="url"
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="go"
              onSubmitEditing={submit}
              invalid={fieldError?.field === "server"}
              mono
              grouped
              editable={!busy && fixedServerUrl === null}
              testID="connect-server-input"
            />
          </View>
        </SettingsSection>

        {showAdvanced ? (
          <SettingsSection
            title="Omnyo connect address"
            footnote={
              fieldError?.field === "apexUrl" ? (
                <Text variant="footnote" tone="destructive">
                  {fieldError.message}
                </Text>
              ) : (
                "The self-hosted Omnyo connect gate this phone pairs through."
              )
            }
          >
            <View className="px-1">
              <Input
                value={apexUrl}
                onChangeText={setApexUrl}
                placeholder={DEFAULT_CONNECT_APEX_URL}
                keyboardType="url"
                autoCapitalize="none"
                autoCorrect={false}
                invalid={fieldError?.field === "apexUrl"}
                mono
                grouped
                editable={!busy}
                testID="connect-apex-input"
              />
            </View>
          </SettingsSection>
        ) : (
          <Button
            variant="link"
            size="sm"
            className="self-start"
            onPress={() => setShowAdvanced(true)}
            testID="connect-advanced-toggle"
          >
            Self-hosted Omnyo connect…
          </Button>
        )}

        <View className="gap-2">
          {phase.kind === "failed" ? (
            <View className="gap-0.5 px-4" testID="connect-error">
              <Text
                variant="footnote"
                weight="semibold"
                tone="destructive"
                selectable
              >
                {phase.failure.title}
              </Text>
              <Text variant="footnote" tone="destructive" selectable>
                {phase.failure.message}
              </Text>
            </View>
          ) : null}
          <Button
            onPress={submit}
            loading={busy}
            disabled={code.trim().length === 0}
            icon="ArrowRight"
            iconPosition="right"
            testID="connect-submit"
          >
            {phase.kind === "redeeming"
              ? "Pairing…"
              : phase.kind === "saving"
                ? "Saving…"
                : reauth
                  ? "Sign in again"
                  : "Pair"}
          </Button>
          {!reauth ? (
            <Button
              variant="ghost"
              onPress={openDirectUrlForm}
              disabled={busy}
              testID="connect-use-direct"
            >
              Use a direct URL instead
            </Button>
          ) : null}
        </View>
      </GroupedScreen>
    </>
  );
}

function SessionStatusLine({ session }: { session: SessionState | null }) {
  const { tokens } = useTheme();

  if (session === null || session.status === "idle") {
    return (
      <View className="flex-row items-center gap-2 pt-1">
        <Spinner size="small" />
        <Text variant="caption">Activating…</Text>
      </View>
    );
  }

  switch (session.status) {
    case "authenticating":
      return (
        <View className="flex-row items-center gap-2 pt-1">
          <Spinner size="small" />
          <Text variant="caption" testID="connect-session-authenticating">
            Signing in…
          </Text>
        </View>
      );
    case "authenticated":
      return (
        <View className="flex-row items-center gap-2 pt-1">
          <Icon
            name="Check"
            size={14}
            weight="semibold"
            color={tokens.success}
          />
          <Text
            variant="caption"
            tone="success"
            testID="connect-session-authenticated"
          >
            Signed in
          </Text>
        </View>
      );
    case "auth-required":
      return (
        <Text
          variant="caption"
          tone="destructive"
          selectable
          testID="connect-session-auth-required"
        >
          Omnyo connect could not sign this phone in. Try pairing with a new
          code.
        </Text>
      );
    case "error":
      return (
        <Text
          variant="caption"
          tone="warning"
          selectable
          testID="connect-session-error"
        >
          Could not sign in yet ({session.detail}). Retrying…
        </Text>
      );
  }
}
