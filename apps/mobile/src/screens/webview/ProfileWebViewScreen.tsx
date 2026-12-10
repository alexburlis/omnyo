import { buildNativeReadDocument } from "@omnyo/client-core/native-read-document";
import {
  usableNativeReadGrant,
  type NativeReadGrant,
} from "@omnyo/client-core/mobile-bridge";
import {
  MOBILE_BRIDGE_VERSION,
  buildBridgeInjectionScript,
  parseAppPath,
  type NativeShellHandshake,
} from "@omnyo/client-core/mobile-bridge";
import Constants from "expo-constants";
import { nativeApplicationVersion, nativeBuildVersion } from "expo-application";
import CookieManager from "@react-native-cookies/cookies";
import {
  Redirect,
  useFocusEffect,
  useIsFocused,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import {
  AppState,
  BackHandler,
  Platform,
  useWindowDimensions,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebViewKeyboardFrame } from "./WebViewKeyboardFrame";
import { WebView, type WebViewProps } from "react-native-webview";
import { revealApp, useProfiles } from "@/app-shell";
import { describeError } from "@/lib/describe-error";
import { nativeSessionCache } from "@/lib/native";
import {
  buildNativeTabBarScript,
  buildShellUrl,
  clearWebsiteData,
  decideShellNavigation,
  isRedundantLoadingOpen,
  joinInjectedScripts,
  resolveShellLoadPath,
  resolveShellOpen,
  resolveShellScreenState,
  revealsShellFailure,
  runShellCommandOnce,
  SHELL_ORIGIN_WHITELIST,
  shellPathFromUrl,
  shouldReloadForSession,
  subscribeToShellCommands,
  type ShellLoadPhase,
  type ShellPath,
  type ShellTab,
} from "@/lib/shell";
import type { ShellScreenState } from "@/lib/shell/shell-state";
import {
  connectEnrollHref,
  firstParam,
  settingsSectionHref,
} from "@/screens/shell/hrefs";
import { useTheme } from "@/theme";
import { Button, EmptyStatePanel, Spinner, Text, toast } from "@/ui";
import { Linking } from "react-native";
import {
  nativeReadGrantRequest,
  clearNativeReadGrant,
  subscribeNativeReadGrantRevocation,
} from "@/lib/native/read-grant";
import { useShellBridge } from "./useShellBridge";
import { resolveReadReplicaScope } from "@/lib/shell/read-replica-scope";

const APP_VERSION =
  nativeApplicationVersion ?? String(Constants.expoConfig?.version ?? "0.0.0");

const ANDROID_VERSION_CODE = Number(nativeBuildVersion);

const APP_BUILD = nativeBuildVersion?.trim() || null;

const IDLE_SESSION = { status: "idle" } as const;

const APP_ROOT_PATH = "/";

interface ProfileWebViewScreenProps {
  /**
   * The native tab hosting this page, or null when one page is the whole app
   * (Android and iPad, where the web sidebar provides navigation).
   */
  tab: ShellTab | null;
}

export function ProfileWebViewScreen({ tab }: ProfileWebViewScreenProps) {
  const { tokens, setAppearance } = useTheme();

  const qaInspectable =
    Constants.expoConfig?.extra?.omnyoMobileVariant === "private" &&
    Constants.expoConfig.extra.omnyoQaInspectable === true;

  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  const isFocused = useIsFocused();

  /**
   * Native tabs render every tab's content up front. A tab loads its page the
   * first time it is selected, so unvisited tabs cost no WebView.
   */
  const [activated, setActivated] = useState(tab === null || isFocused);

  useEffect(() => {
    if (isFocused) setActivated(true);
  }, [isFocused]);

  const rootPath = tab?.rootPath ?? APP_ROOT_PATH;

  const params = useLocalSearchParams<{
    profileId?: string;
    path?: string;
  }>();

  const {
    status,
    profiles,
    activeProfile,
    connection,
    setActiveProfile,
    renewSession,
    reportShellAuthFailure,
  } = useProfiles();

  const requestedProfileId = firstParam(params.profileId);
  const requestedPath = firstParam(params.path);

  const profile = activeProfile;

  const unavailable = connection?.client === null ? connection.session : null;
  const session = connection?.client ? connection.session : IDLE_SESSION;
  const webViewRef = useRef<WebView>(null);
  const savedWebViewRef = useRef<WebView>(null);
  const [liveReadyScope, setLiveReadyScope] = useState<string | null>(null);

  const [savedGrant, setSavedGrant] = useState<{
    scope: string;
    grant: NativeReadGrant;
  } | null>(null);

  const [savedPath, setSavedPath] = useState<string | null>(null);
  const canGoBack = useRef(false);
  const pageNavigates = useRef(false);
  const keepAwakeActiveRef = useRef(false);
  const pendingSessionReloadRef = useRef(false);
  const [load, setLoad] = useState<ShellLoadPhase>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);

  const [openPath, setOpenPath] = useState<ShellPath | null>(null);

  const [visited, setVisited] = useState<ShellPath | null>(null);

  const loadScope =
    profile === null ? null : `${profile.id}#${profile.serverUrl}`;

  useEffect(() => {
    setLoad({ kind: "loading" });
    setSavedPath(null);
    setLiveReadyScope(null);
  }, [loadScope]);

  useEffect(() => {
    canGoBack.current = false;
    pageNavigates.current = false;
  }, [loadScope, reloadKey]);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return;

      const subscription = BackHandler.addEventListener(
        "hardwareBackPress",
        () => {
          if (!canGoBack.current || webViewRef.current === null) return false;
          webViewRef.current.goBack();

          return true;
        },
      );

      return () => subscription.remove();
    }, []),
  );

  const sourceUrl = useMemo(() => {
    if (profile === null) return null;

    const path = resolveShellLoadPath({
      scope: loadScope,
      openPath,
      visitedPath: visited,
      rootPath,
    });

    return buildShellUrl(profile.serverUrl, path);
  }, [loadScope, openPath, profile, rootPath, visited]);

  const rememberPath = useCallback(
    (path: string) => {
      if (loadScope === null) return;
      setVisited((previous) =>
        previous !== null &&
        previous.scope === loadScope &&
        previous.path === path
          ? previous
          : { scope: loadScope, path },
      );
    },
    [loadScope],
  );

  const openServers = useCallback(() => {
    router.push(settingsSectionHref("device"));
  }, [router]);

  const [storedReadGrantScope, setStoredReadGrantScope] = useState<
    string | null
  >(null);

  const grantBindingRef = useRef({
    profile,
    fetchImpl:
      connection?.profile.id === profile?.id &&
      connection?.profile.serverUrl === profile?.serverUrl
        ? (connection?.client?.fetch ?? null)
        : null,
    authRevoked: session.status === "auth-required",
  });

  grantBindingRef.current = {
    profile,
    fetchImpl:
      connection?.profile.id === profile?.id &&
      connection?.profile.serverUrl === profile?.serverUrl
        ? (connection?.client?.fetch ?? null)
        : null,
    authRevoked: session.status === "auth-required",
  };

  useEffect(() => {
    let cancelled = false;

    if (
      sourceUrl === null ||
      profile?.mode !== "connect" ||
      session.status === "auth-required"
    ) {
      setStoredReadGrantScope(null);
      setSavedGrant(null);

      return;
    }

    void nativeReadGrantRequest(
      "get",
      sourceUrl,
      () => grantBindingRef.current,
    ).then(
      (grant) => {
        if (!cancelled) {
          setStoredReadGrantScope(grant ? loadScope : null);
          setSavedGrant(
            grant && loadScope ? { scope: loadScope, grant } : null,
          );
        }
      },
      () => {
        if (!cancelled) {
          setStoredReadGrantScope(null);
          setSavedGrant(null);
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [loadScope, profile, session, sourceUrl]);

  const bridge = useShellBridge(webViewRef, {
    readReplicaGrant: (operation, pageUrl, onRevoked) =>
      nativeReadGrantRequest(
        operation,
        pageUrl,
        () => grantBindingRef.current,
        () => {
          setSavedGrant(null);
          setStoredReadGrantScope(null);
          onRevoked();
        },
      ),
    serverUrl: profile?.serverUrl ?? null,
    readReplicaScope: async (pageUrl) => {
      const live = resolveReadReplicaScope({
        profile,
        connectionProfile: connection?.client ? connection.profile : null,
        session,
        pageUrl,
        now: Date.now(),
      });

      if (live) return live;

      const grant = await nativeReadGrantRequest(
        "get",
        pageUrl,
        () => grantBindingRef.current,
      );

      return grant
        ? {
            serverOrigin: grant.serverOrigin,
            serverIdentity: grant.serverIdentity,
          }
        : null;
    },
    onChatReadPainted: (path) => {
      const target =
        savedPath ??
        (sourceUrl === null
          ? null
          : shellPathFromUrl(sourceUrl, profile?.serverUrl ?? ""));

      if (path === target) setLiveReadyScope(loadScope);
    },
    onReady: (path) => {
      setLoad({ kind: "ready" });
      setOpenPath((previous) =>
        previous?.scope === loadScope ? null : previous,
      );
      revealApp();
      rememberPath(path);
    },
    onPath: rememberPath,
    onAppearance: setAppearance,
    onCapabilities: (capabilities) => {
      pageNavigates.current = capabilities.includes("navigate");
    },
    onOpenNative: (screen) => {
      if (screen === "device-settings") openServers();
    },
    onRefreshAuth: async () => {
      if (profile?.mode === "connect") {
        await renewSession(profile.id);
      }
    },
    onKeepAwakeChange: (active) => {
      keepAwakeActiveRef.current = active;

      if (!active && pendingSessionReloadRef.current) {
        pendingSessionReloadRef.current = false;
        setReloadKey((value) => value + 1);
        setLoad({ kind: "loading" });
      }
    },
  });

  const savedBridge = useShellBridge(savedWebViewRef, {
    serverUrl: profile?.serverUrl ?? null,
    readReplicaGrant: (operation, pageUrl, onRevoked) =>
      nativeReadGrantRequest(
        operation,
        pageUrl,
        () => grantBindingRef.current,
        () => {
          setSavedGrant(null);
          onRevoked();
        },
      ),
    readReplicaScope: async (pageUrl) => {
      const grant = await nativeReadGrantRequest(
        "get",
        pageUrl,
        () => grantBindingRef.current,
      );

      return grant
        ? {
            serverOrigin: grant.serverOrigin,
            serverIdentity: grant.serverIdentity,
          }
        : null;
    },
    onReady: () => {},
    onPath: () => {},
    onCapabilities: () => {},
    onOpenNative: () => {},
    onSavedRead: (message) => {
      if (message.kind === "navigate" && message.path) {
        setSavedPath(message.path);
        rememberPath(message.path);

        if (pageNavigates.current)
          bridge.send({ type: "navigate", path: message.path });
        else if (loadScope) {
          setOpenPath({ scope: loadScope, path: message.path });
          setReloadKey((value) => value + 1);
        }
      }

      if (message.kind === "closed") setSavedGrant(null);
    },
  });

  useEffect(() => {
    if (!profile) return;

    return subscribeNativeReadGrantRevocation(profile.id, () => {
      setSavedGrant(null);
      setStoredReadGrantScope(null);

      const event = {
        type: "read-replica-scope-changed",
        scope: null,
        revoked: true,
      } as const;

      bridge.send(event);
      savedBridge.send(event);
    });
  }, [profile, bridge, savedBridge]);

  useEffect(() => {
    if (!savedGrant) return;

    const timer = setTimeout(
      () => {
        setSavedGrant(null);
        savedBridge.send({
          type: "read-replica-scope-changed",
          scope: null,
          revoked: true,
        });
      },
      Math.max(0, savedGrant.grant.expiresAt - Date.now()),
    );

    return () => clearTimeout(timer);
  }, [savedGrant, savedBridge]);

  useEffect(() => {
    const scope =
      sourceUrl === null
        ? null
        : resolveReadReplicaScope({
            profile,
            connectionProfile: connection?.client ? connection.profile : null,
            session,
            pageUrl: sourceUrl,
            now: Date.now(),
          });

    if (session.status === "auth-required" && profile)
      void clearNativeReadGrant(profile.id);
    savedBridge.send({
      type: "read-replica-scope-changed",
      scope,
      ...(session.status === "auth-required" ? { revoked: true } : {}),
    });
    bridge.send({
      type: "read-replica-scope-changed",
      scope,
      ...(session.status === "auth-required" ? { revoked: true } : {}),
    });

    if (scope === null || session.status !== "authenticated") return;

    const timer = setTimeout(
      () => {
        bridge.send({ type: "read-replica-scope-changed", scope: null });
      },
      Math.min(2_147_483_647, Math.max(0, session.expiresAt - Date.now())),
    );

    return () => clearTimeout(timer);
  }, [bridge, savedBridge, connection, profile, session, sourceUrl]);

  const openRequest = useEffectEvent(
    (profileId: string | undefined, path: string | undefined) => {
      const target = profiles.find(
        (candidate) => candidate.id === (profileId ?? activeProfile?.id),
      );

      if (target === undefined) return;
      const switchingProfile = target.id !== activeProfile?.id;

      if (switchingProfile) void setActiveProfile(target.id);

      if (path === undefined || path.length === 0) return;
      const appPath = parseAppPath(path);

      if (appPath === null) return;

      const targetScope = `${target.id}#${target.serverUrl}`;

      const currentTargetPath = resolveShellLoadPath({
        scope: targetScope,
        openPath,
        visitedPath: visited,
        rootPath,
      });

      const action = resolveShellOpen({
        switchingProfile,
        load,
        pageNavigates: pageNavigates.current && webViewRef.current !== null,
      });

      if (action === "navigate") {
        bridge.send({ type: "navigate", path: appPath });
        rememberPath(appPath);

        return;
      }

      if (
        isRedundantLoadingOpen({
          switchingProfile,
          load,
          requestedPath: appPath,
          currentPath: currentTargetPath,
        })
      ) {
        return;
      }

      setOpenPath({ scope: targetScope, path: appPath });

      if (switchingProfile) return;
      setLoad({ kind: "loading" });
      setReloadKey((value) => value + 1);
    },
  );

  useEffect(() => {
    if (status !== "ready") return;

    if (requestedProfileId === undefined && requestedPath === undefined) return;
    router.setParams({ profileId: undefined, path: undefined });
    openRequest(requestedProfileId, requestedPath);
  }, [requestedPath, requestedProfileId, router, status]);

  const showTabRoot = useEffectEvent(() => {
    if (
      tab === null ||
      load.kind !== "ready" ||
      !pageNavigates.current ||
      webViewRef.current === null
    ) {
      return;
    }

    bridge.send({ type: "navigate", path: tab.rootPath });
    rememberPath(tab.rootPath);
  });

  const connectProfileId = profile?.mode === "connect" ? profile.id : null;
  useEffect(
    () =>
      subscribeToShellCommands((command) => {
        if (command.kind === "show-tab-root") {
          if (command.tab === tab?.id) showTabRoot();

          return;
        }

        setLoad({ kind: "loading" });

        if (command.kind === "reload") {
          setReloadKey((value) => value + 1);

          return;
        }

        webViewRef.current?.clearCache(true);
        void runShellCommandOnce(command, () =>
          clearWebsiteData(connectProfileId, {
            clearCookies: (useWebKit) => CookieManager.clearAll(useWebKit),
            clearSessionCache: (profileId) =>
              nativeSessionCache.clear(profileId),
            renewSession,
          }).then(
            () => {
              toast.success("Cleared");
            },
            (error: unknown) => {
              toast.error("Could not clear website data", {
                description: describeError(error),
              });
            },
          ),
        ).finally(() => setReloadKey((value) => value + 1));
      }),
    [connectProfileId, renewSession, tab?.id],
  );

  const safeArea = useMemo(
    () => ({
      top: insets.top,
      right: insets.right,
      bottom: insets.bottom,
      left: insets.left,
    }),
    [insets.bottom, insets.left, insets.right, insets.top],
  );

  const hasSentHandshake = useRef(false);
  useEffect(() => {
    if (!hasSentHandshake.current) {
      hasSentHandshake.current = true;

      return;
    }

    bridge.send({ type: "safe-area", safeArea });
  }, [bridge, safeArea]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        bridge.send({ type: "resume" });
      } else if (state === "background" || state === "inactive") {
        bridge.send({ type: "background" });
      }
    });

    return () => subscription.remove();
  }, [bridge]);

  const previousFontScale = useRef(fontScale);
  useEffect(() => {
    if (Platform.OS !== "ios" || previousFontScale.current === fontScale)
      return;

    previousFontScale.current = fontScale;
    bridge.send({ type: "font-scale", scale: fontScale });
  }, [bridge, fontScale]);

  const previousSession = useRef(session);
  useEffect(() => {
    if (
      shouldReloadForSession(previousSession.current, session, Date.now(), load)
    ) {
      if (keepAwakeActiveRef.current) {
        pendingSessionReloadRef.current = true;
      } else {
        setReloadKey((value) => value + 1);
        setLoad({ kind: "loading" });
      }
    }

    previousSession.current = session;
  }, [load, session]);

  const handshake = useMemo<NativeShellHandshake | null>(() => {
    if (profile === null || sourceUrl === null) return null;
    const secureContext = sourceUrl.startsWith("https://");

    return {
      bridgeVersion: MOBILE_BRIDGE_VERSION,
      appVersion: APP_VERSION,
      ...(APP_BUILD === null ? {} : { appBuild: APP_BUILD }),
      ...(Platform.OS === "android" &&
      Number.isSafeInteger(ANDROID_VERSION_CODE) &&
      ANDROID_VERSION_CODE > 0
        ? { androidVersionCode: ANDROID_VERSION_CODE }
        : {}),
      platform: Platform.OS === "android" ? "android" : "ios",
      profileMode: profile.mode,
      secureContext,
      safeArea,
      ...(Platform.OS === "ios" ? { fontScale } : {}),
      capabilities: [
        "haptic",
        "badge",
        "share",
        "open-external",
        "safe-area",
        "open-native",
        "keep-awake",
        "refresh-auth",
        "open-settings",
        "share-file",
        "appearance",
        "read-replica-scope",
        ...(secureContext && profile.mode === "connect"
          ? (["read-replica-grant"] as const)
          : []),
        ...(Platform.OS === "ios"
          ? (["font-scale", "confirm-prompt"] as const)
          : []),
      ],
    };
  }, [fontScale, profile, safeArea, sourceUrl]);

  const injectionScript = useMemo(
    () =>
      handshake === null
        ? undefined
        : joinInjectedScripts([
            buildBridgeInjectionScript(handshake, profile?.serverUrl),
            tab === null ? null : buildNativeTabBarScript(tab.id),
          ]),
    [handshake, profile?.serverUrl, tab],
  );

  const retry = useCallback(() => {
    setLoad({ kind: "loading" });
    setReloadKey((value) => value + 1);
  }, []);

  const resolvedScreen: ShellScreenState =
    unavailable !== null
      ? {
          kind: "error",
          title: "Pair this server again",
          detail: unavailable.detail,
          action: "re-pair",
        }
      : resolveShellScreenState({
          storeReady: status === "ready",
          hasAnyProfile: profiles.length > 0,
          hasProfile: profile !== null && sourceUrl !== null,
          requiresSession: profile?.mode === "connect",
          session,
          load,
        });

  const screen: ShellScreenState =
    storedReadGrantScope !== null &&
    storedReadGrantScope === loadScope &&
    unavailable === null &&
    session.status !== "auth-required" &&
    (resolvedScreen.kind === "loading" ||
      resolvedScreen.kind === "reconnecting" ||
      resolvedScreen.kind === "error")
      ? { kind: "webview", serverErrorStatus: null }
      : resolvedScreen;

  useEffect(() => {
    if (screen.kind !== "reconnecting" || loadScope === null) return;

    const timer = setTimeout(retry, 2_000);

    return () => clearTimeout(timer);
  }, [loadScope, retry, screen.kind]);

  const showsFailure = revealsShellFailure(screen, profile?.mode === "connect");
  useEffect(() => {
    if (showsFailure) revealApp();
  }, [showsFailure]);

  /**
   * Every tab renders this screen, so only the visible one redirects to Add
   * server when the last server is removed.
   */
  const redirectsToAddServer =
    screen.kind === "no-profile" && (tab === null || isFocused);

  if (redirectsToAddServer) {
    return <Redirect href="/settings/servers/add" />;
  }

  if (!activated || screen.kind === "no-profile") {
    return <View className="flex-1 bg-background" />;
  }

  if (screen.kind === "loading" || screen.kind === "reconnecting") {
    return (
      <View
        className="flex-1 items-center justify-center gap-3"
        testID={
          screen.kind === "reconnecting"
            ? "shell-reconnecting"
            : "shell-loading"
        }
      >
        <Spinner />
        <Text className="text-sm text-muted-foreground">{screen.message}</Text>
        {screen.kind === "reconnecting" ? (
          <Button
            variant="ghost"
            testID="shell-device-settings"
            onPress={openServers}
          >
            Servers
          </Button>
        ) : null}
      </View>
    );
  }

  if (screen.kind === "error") {
    return (
      <View
        className="flex-1 justify-center p-6"
        style={{
          paddingLeft: 24 + insets.left,
          paddingRight: 24 + insets.right,
        }}
        testID="shell-error"
      >
        <EmptyStatePanel>
          <View className="items-center gap-3">
            <Text className="text-center text-base font-semibold">
              {screen.title}
            </Text>
            <Text className="text-center text-sm text-muted-foreground">
              {screen.detail}
            </Text>
            {screen.action === "retry" ? (
              <Button testID="shell-retry" onPress={retry}>
                Try again
              </Button>
            ) : null}
            {screen.action === "re-pair" ? (
              <Button
                testID="shell-repair"
                onPress={() =>
                  router.push(
                    profile === null
                      ? settingsSectionHref("device")
                      : connectEnrollHref({ profileId: profile.id }),
                  )
                }
              >
                Pair again
              </Button>
            ) : null}
            <Button
              variant="ghost"
              testID="shell-device-settings"
              onPress={openServers}
            >
              Servers
            </Button>
          </View>
        </EmptyStatePanel>
      </View>
    );
  }

  if (
    profile === null ||
    loadScope === null ||
    sourceUrl === null ||
    handshake === null
  ) {
    return null;
  }

  return (
    <WebViewKeyboardFrame
      style={{ flex: 1, backgroundColor: tokens.background }}
      testID="shell-webview"
    >
      <ShellWebView
        key={`${loadScope}#${reloadKey}`}
        ref={webViewRef}
        initialUrl={sourceUrl}
        decelerationRate="normal"
        style={{ backgroundColor: "transparent" }}
        containerStyle={{ backgroundColor: tokens.background }}
        originWhitelist={SHELL_ORIGIN_WHITELIST}
        sharedCookiesEnabled
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grantIfSameHostElseDeny"
        hideKeyboardAccessoryView
        allowsBackForwardNavigationGestures={tab !== null}
        bounces={false}
        overScrollMode="never"
        setBuiltInZoomControls={false}
        setDisplayZoomControls={false}
        pullToRefreshEnabled={false}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        webviewDebuggingEnabled={__DEV__ || qaInspectable}
        injectedJavaScriptBeforeContentLoaded={injectionScript}
        onMessage={(event) => {
          canGoBack.current = event.nativeEvent.canGoBack;
          bridge.onMessage(event);
        }}
        onShouldStartLoadWithRequest={(request) => {
          const decision = decideShellNavigation(request, profile);

          if (decision === "relay-sign-in") {
            setLoad({ kind: "http-error", status: 401 });
            reportShellAuthFailure(profile.id);
          }

          if (decision === "open-external") {
            void Linking.openURL(request.url).catch(() => undefined);
          }

          return decision === "load";
        }}
        onNavigationStateChange={(state) => {
          canGoBack.current = state.canGoBack;
          const path = shellPathFromUrl(state.url, profile.serverUrl);

          if (path !== null) rememberPath(path);
        }}
        onLoadStart={() => {
          pageNavigates.current = false;
        }}
        onLoadEnd={() =>
          setLoad((previous) =>
            previous.kind === "loading" ? { kind: "ready" } : previous,
          )
        }
        onError={(event) =>
          setLoad({
            kind: "failed",
            detail: event.nativeEvent.description || "Unknown error",
            code: event.nativeEvent.code,
          })
        }
        onHttpError={(event) => {
          const { statusCode } = event.nativeEvent;

          if (statusCode >= 400)
            setLoad({ kind: "http-error", status: statusCode });
        }}
        onContentProcessDidTerminate={retry}
        onRenderProcessGone={retry}
      />
      {savedGrant?.scope === loadScope &&
      liveReadyScope !== loadScope &&
      usableNativeReadGrant(savedGrant.grant) !== null ? (
        <View
          style={{
            position: "absolute",
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            backgroundColor: tokens.background,
          }}
          testID="saved-read-webview"
        >
          <WebView
            ref={savedWebViewRef}
            key={`${loadScope}:${savedPath ?? sourceUrl}`}
            source={{
              html: buildNativeReadDocument(
                savedGrant.grant,
                savedPath ??
                  shellPathFromUrl(sourceUrl, profile.serverUrl) ??
                  "/",
              ),
              baseUrl: profile.serverUrl,
            }}
            injectedJavaScriptBeforeContentLoaded={injectionScript}
            webviewDebuggingEnabled={__DEV__ || qaInspectable}
            javaScriptEnabled
            domStorageEnabled
            sharedCookiesEnabled
            onMessage={savedBridge.onMessage}
            onShouldStartLoadWithRequest={(request) => {
              if (
                request.url === "about:blank" ||
                request.url === profile.serverUrl ||
                request.url === `${profile.serverUrl}/`
              )
                return true;
              const path = shellPathFromUrl(request.url, profile.serverUrl);

              if (path !== null) {
                setSavedPath(path);
                rememberPath(path);
              }

              return false;
            }}
          />
        </View>
      ) : null}
      {screen.serverErrorStatus !== null ? (
        <View
          pointerEvents="box-none"
          className="absolute inset-x-0 bottom-0 items-center"
          style={{ paddingBottom: insets.bottom + 16 }}
          testID="shell-server-error"
        >
          <Button
            variant="outline"
            icon="Settings"
            testID="shell-server-error-device-settings"
            onPress={openServers}
          >
            Servers
          </Button>
        </View>
      ) : null}
    </WebViewKeyboardFrame>
  );
}

type ShellWebViewProps = Omit<WebViewProps, "source"> & {
  initialUrl: string;
  ref: Ref<WebView>;
};

function ShellWebView({ initialUrl, ref, ...props }: ShellWebViewProps) {
  const [source] = useState(() => ({ uri: initialUrl }));

  return <WebView {...props} ref={ref} source={source} />;
}
