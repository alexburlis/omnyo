import { Stack, useLocalSearchParams, useRouter } from "expo-router";
import { useRef, useState } from "react";
import { View, type TextInput } from "react-native";
import { useProfiles } from "@/app-shell";
import {
  PROFILE_LABEL_MAX_LENGTH,
  validateDirectServerUrl,
} from "@/lib/profiles";
import { Button, GroupedRow, Input, Text } from "@/ui";
import { connectEnrollHref } from "../shell/hrefs";
import { GroupedScreen } from "./GroupedScreen";
import { PrivacyPolicyRow } from "./PrivacyPolicyRow";
import { useBadgeColors } from "./settings-badges";
import { SettingsSection } from "./SettingsRows";
import {
  defaultServerLabel,
  useServerProbeAction,
} from "./useServerProbeAction";

const URL_HELP =
  "Use your server’s LAN or Tailscale address. Your phone must be able to reach it.";

const IS_IOS = process.env.EXPO_OS === "ios";

export function AddServerScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ serverUrl?: string; next?: string }>();
  const colors = useBadgeColors();
  const { profiles } = useProfiles();
  const [url, setUrl] = useState(params.serverUrl ?? "");
  const [label, setLabel] = useState("");
  const [urlTouched, setUrlTouched] = useState(false);
  const { submit, resetFailure, submitServer } = useServerProbeAction();
  const labelRef = useRef<TextInput>(null);

  const validation = validateDirectServerUrl(url);
  const showUrlError = urlTouched && !validation.ok && url.trim().length > 0;
  const insecure = validation.ok && validation.warning === "insecure-http";
  const busy = submit.phase === "probing" || submit.phase === "saving";
  const firstRun = profiles.length === 0;

  const onSubmit = async () => {
    setUrlTouched(true);
    await submitServer({ validation, label, next: params.next });
  };

  return (
    <>
      <Stack.Screen
        options={{
          title: firstRun ? "Connect to an Omnyo server" : "Add server",
        }}
      />
      {IS_IOS && !firstRun && router.canGoBack() ? (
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
      <GroupedScreen testID="add-server-screen">
        <SettingsSection footnote="Pair through Omnyo connect from anywhere: scan or type a pairing code from Omnyo Settings → Mobile.">
          <GroupedRow
            title="Connect with Omnyo connect"
            badge={{ icon: "Globe", symbol: "globe", color: colors.blue }}
            trailing="chevron"
            onPress={() => router.push(connectEnrollHref())}
            disabled={busy}
            testID="add-server-connect"
          />
        </SettingsSection>

        <SettingsSection
          title="Server URL"
          footnote={
            showUrlError ? (
              <Text
                variant="footnote"
                tone="destructive"
                testID="server-url-error"
              >
                {validation.message}
              </Text>
            ) : insecure ? (
              <Text
                variant="footnote"
                tone="warning"
                testID="server-url-warning"
              >
                Plain http is unencrypted: anyone on this network can read your
                threads. Prefer https (Tailscale Serve) outside a trusted LAN.
              </Text>
            ) : (
              URL_HELP
            )
          }
        >
          <View className="px-1">
            <Input
              value={url}
              onChangeText={(next) => {
                setUrl(next);
                resetFailure();
              }}
              onBlur={() => setUrlTouched(true)}
              placeholder="https://omnyo.example.ts.net"
              keyboardType="url"
              textContentType="URL"
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => labelRef.current?.focus()}
              invalid={showUrlError}
              mono
              grouped
              editable={!busy}
              testID="server-url-input"
            />
          </View>
          <View className="px-1">
            <Input
              ref={labelRef}
              value={label}
              onChangeText={setLabel}
              placeholder={
                validation.ok
                  ? `Label (${defaultServerLabel(validation.serverUrl)})`
                  : "Label (optional)"
              }
              maxLength={PROFILE_LABEL_MAX_LENGTH}
              autoCapitalize="words"
              returnKeyType="go"
              onSubmitEditing={() => void onSubmit()}
              grouped
              editable={!busy}
              testID="server-label-input"
            />
          </View>
        </SettingsSection>

        <View className="gap-2">
          <Button
            onPress={() => void onSubmit()}
            loading={busy}
            disabled={url.trim().length === 0}
            icon="ArrowRight"
            iconPosition="right"
            testID="add-server-submit"
          >
            {submit.phase === "probing"
              ? "Checking server…"
              : submit.phase === "saving"
                ? "Saving…"
                : "Connect"}
          </Button>
          {submit.phase === "failed" && !showUrlError ? (
            <Text
              variant="footnote"
              tone="destructive"
              className="px-4"
              selectable
              testID="add-server-error"
            >
              {submit.message}
            </Text>
          ) : null}
        </View>
        <SettingsSection>
          <PrivacyPolicyRow />
        </SettingsSection>
      </GroupedScreen>
    </>
  );
}
