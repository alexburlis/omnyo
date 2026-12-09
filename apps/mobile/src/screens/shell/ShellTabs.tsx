import { Slot } from "expo-router";
import { NativeTabs } from "expo-router/unstable-native-tabs";
import { useQuery } from "@tanstack/react-query";
import { Platform, View } from "react-native";
import { useProfiles } from "@/app-shell";
import { systemConfigQueryKey } from "@/lib/query/query-keys";
import {
  SHELL_TABS,
  sendShellCommand,
  shellTab,
  usesNativeShellTabs,
  type ShellTab,
  type ShellTabId,
} from "@/lib/shell";
import { useTheme } from "@/theme";
import { createContext, useContext } from "react";

const ShellTabsContext = createContext(false);

const NATIVE_SHELL_TABS = usesNativeShellTabs({
  os: Platform.OS,
  isPad: Platform.OS === "ios" && Platform.isPad,
});

/**
 * The tab a /webview route renders as, or null on Android and iPad, where the
 * page keeps its own sidebar and the index route hosts the whole app.
 */
export function useNativeShellTab(id: ShellTabId): ShellTab | null {
  return useContext(ShellTabsContext) ? shellTab(id) : null;
}

export function ShellTabsLayout() {
  const { tokens } = useTheme();

  const { activeProfile, connection } = useProfiles();

  const client =
    activeProfile !== null && connection?.client?.profileId === activeProfile.id
      ? connection.client
      : null;

  const canQuery =
    NATIVE_SHELL_TABS &&
    client !== null &&
    (activeProfile?.mode === "direct" ||
      connection?.session.status === "authenticated");

  const config = useQuery({
    queryKey: systemConfigQueryKey(),
    queryFn: ({ signal }) => {
      if (client === null) throw new Error("The paired server is unavailable");

      return client.sdk.system.config({ signal });
    },
    enabled: canQuery,
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  const waitingForProfile =
    NATIVE_SHELL_TABS &&
    activeProfile !== null &&
    (connection?.profile.id !== activeProfile.id ||
      (activeProfile.mode === "connect" &&
        (connection.session.status === "idle" ||
          connection.session.status === "authenticating")));

  if (waitingForProfile || (canQuery && config.isPending)) {
    return <View className="flex-1 bg-background" />;
  }

  if (!canQuery || config.data?.nativeTabPages !== true) return <Slot />;

  return (
    <ShellTabsContext.Provider value>
      <NativeTabs tintColor={tokens.primary} minimizeBehavior="onScrollDown">
        {SHELL_TABS.map((tab) => (
          <NativeTabs.Trigger
            key={tab.id}
            name={tab.routeName}
            role={tab.role ?? undefined}
            testID={`shell-tab-${tab.id}`}
            /**
             * The page lays itself out against the safe area; automatic insets
             * would shift the WebView's own scroll view a second time.
             */
            disableAutomaticContentInsets
            listeners={({ navigation }) => ({
              tabPress: () => {
                if (navigation.isFocused()) {
                  sendShellCommand({ kind: "show-tab-root", tab: tab.id });
                }
              },
            })}
          >
            <NativeTabs.Trigger.Icon sf={tab.sfSymbol} />
            <NativeTabs.Trigger.Label>{tab.title}</NativeTabs.Trigger.Label>
          </NativeTabs.Trigger>
        ))}
      </NativeTabs>
    </ShellTabsContext.Provider>
  );
}
