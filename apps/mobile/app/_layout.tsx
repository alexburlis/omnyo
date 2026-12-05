import "../global.css";
import "../src/lib/polyfills";

import { StatusBar } from "expo-status-bar";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import {
  holdLaunchSplash,
  LaunchSplash,
  PaletteProvider,
  ProfilesProvider,
  ServerPaletteSync,
  QuickActionsHandler,
  ShareIntentHandler,
  ThreadOpenSignalHandler,
  useAppBoot,
} from "@/app-shell";
import { PushNotificationsHost } from "@/notifications";
import { RootNavigator, RouteErrorBoundary } from "@/screens";
import { ThemeProvider, useTheme } from "@/theme";
import { SheetProvider, Toaster } from "@/ui";

holdLaunchSplash();

export const unstable_settings = { anchor: "index" };

export { RouteErrorBoundary as ErrorBoundary };

function ShellStatusBar() {
  const { mode } = useTheme();

  return <StatusBar style={mode === "dark" ? "light" : "dark"} />;
}

export default function RootLayout() {
  const boot = useAppBoot();

  if (!boot.ready) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <PaletteProvider>
            {(palette) => (
              <ThemeProvider palette={palette}>
                <ShellStatusBar />
                <ProfilesProvider>
                  <ServerPaletteSync />
                  <SheetProvider>
                    <RootNavigator />
                    <ThreadOpenSignalHandler />
                    <ShareIntentHandler />
                    <QuickActionsHandler />
                    <PushNotificationsHost />
                    <Toaster />
                    <LaunchSplash />
                  </SheetProvider>
                </ProfilesProvider>
              </ThemeProvider>
            )}
          </PaletteProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
