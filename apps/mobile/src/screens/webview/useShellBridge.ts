import {
  buildBridgeEventScript,
  parsePageToShellMessage,
  type BridgeAppearancePayload,
  type BridgeResponse,
  type NativeScreen,
  type PageCapability,
  type PageToShellMessage,
  type ShellToPageEvent,
  type ReadReplicaScope,
  type NativeReadGrant,
  type ReadGrantOperation,
} from "@omnyo/client-core/mobile-bridge";
import { File, Paths } from "expo-file-system";
import { requireOptionalNativeModule } from "expo";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { Alert, AppState, Linking, Platform, Share } from "react-native";
import type { WebView, WebViewMessageEvent } from "react-native-webview";
import { describeError } from "@/lib/describe-error";
import { haptic } from "@/lib/haptics";
import {
  buildBridgeSharePayload,
  isExternallyOpenable,
  isShellNavigation,
} from "@/lib/shell";
import { updateAppBadgeCount } from "@/notifications/AppBadgeSync";

const KEEP_AWAKE_TAG = "omnyo-voice";

interface ExpoKeepAwakeNativeModule {
  activate?(tag: string): Promise<boolean>;
  deactivate?(tag: string): Promise<boolean>;
}

let cachedKeepAwake: ExpoKeepAwakeNativeModule | null | undefined;

function getKeepAwakeModule(): ExpoKeepAwakeNativeModule | null {
  if (cachedKeepAwake === undefined) {
    cachedKeepAwake =
      requireOptionalNativeModule<ExpoKeepAwakeNativeModule>("ExpoKeepAwake") ??
      null;
  }

  return cachedKeepAwake;
}

function setNativeKeepAwake(active: boolean): void {
  const mod = getKeepAwakeModule();

  if (!mod) return;

  try {
    if (active) {
      void mod.activate?.(KEEP_AWAKE_TAG)?.catch(() => undefined);
    } else {
      void mod.deactivate?.(KEEP_AWAKE_TAG)?.catch(() => undefined);
    }
  } catch {}
}

function sanitizeShareFileName(raw: string): string {
  const base = raw.split(/[/\\]/u).pop() ?? "recording.m4a";
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/gu, "_");

  return cleaned.length > 0 ? cleaned : "recording.m4a";
}

export interface ShellBridgeCallbacks {
  serverUrl: string | null;
  readReplicaScope?(
    pageUrl: string,
  ): Promise<ReadReplicaScope | null> | ReadReplicaScope | null;
  readReplicaGrant?(
    operation: ReadGrantOperation,
    pageUrl: string,
    onRevoked: () => void,
  ): Promise<NativeReadGrant | null>;
  onChatReadPainted?(path: string): void;
  onSavedRead?(
    message: Extract<PageToShellMessage, { type: "saved-read" }>,
  ): void;
  onReady(path: string): void;
  onPath(path: string): void;
  onCapabilities(capabilities: readonly PageCapability[]): void;
  onOpenNative(screen: NativeScreen): void;
  onAppearance?: (appearance: BridgeAppearancePayload) => void;
  onRefreshAuth?: () => Promise<void>;
  onKeepAwakeChange?: (active: boolean) => void;
}

export interface ShellBridge {
  onMessage(event: WebViewMessageEvent): void;
  send(event: ShellToPageEvent): void;
}

export function useShellBridge(
  webViewRef: React.RefObject<WebView | null>,
  callbacks: ShellBridgeCallbacks,
): ShellBridge {
  const callbacksRef = useRef(callbacks);
  callbacksRef.current = callbacks;
  const keepAwakeRef = useRef(false);
  const alertOpenRef = useRef(false);
  const sharedFileRef = useRef<File | null>(null);

  const releaseSharedFile = useCallback(() => {
    const file = sharedFileRef.current;
    sharedFileRef.current = null;

    if (!file) return;

    try {
      if (file.exists) file.delete();
    } catch {}
  }, []);

  const setKeepAwake = useCallback((active: boolean) => {
    if (keepAwakeRef.current === active) return;
    keepAwakeRef.current = active;
    setNativeKeepAwake(active);
    callbacksRef.current.onKeepAwakeChange?.(active);
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active" && keepAwakeRef.current) {
        setKeepAwake(false);
      }
    });

    return () => {
      subscription.remove();

      if (keepAwakeRef.current) {
        keepAwakeRef.current = false;
        setNativeKeepAwake(false);
        callbacksRef.current.onKeepAwakeChange?.(false);
      }

      releaseSharedFile();
    };
  }, [releaseSharedFile, setKeepAwake]);

  const send = useCallback(
    (event: ShellToPageEvent) => {
      webViewRef.current?.injectJavaScript(buildBridgeEventScript(event));
    },
    [webViewRef],
  );

  const respond = useCallback(
    (id: string, response: BridgeResponse) => {
      send({ type: "response", id, response });
    },
    [send],
  );

  const handle = useCallback(
    async (message: PageToShellMessage, pageUrl: string): Promise<void> => {
      switch (message.type) {
        case "chat-read-painted":
          callbacksRef.current.onChatReadPainted?.(message.path);

          return;
        case "saved-read":
          callbacksRef.current.onSavedRead?.(message);

          return;
        case "ready":
          callbacksRef.current.onReady(message.path);

          return;
        case "title":
          callbacksRef.current.onPath(message.path);

          return;
        case "capabilities":
          callbacksRef.current.onCapabilities(message.capabilities);

          return;
        case "haptic":
          haptic(message.kind);

          return;
        case "badge":
          updateAppBadgeCount(message.count);

          return;
        case "open-native":
          callbacksRef.current.onOpenNative(message.screen);

          return;
        case "open-external": {
          if (!isExternallyOpenable(message.url)) return;
          await Linking.openURL(message.url).catch(() => undefined);

          return;
        }

        case "keep-awake":
          setKeepAwake(message.active);

          return;

        case "open-settings":
          await Linking.openSettings().catch(() => undefined);

          return;

        case "appearance": {
          const { preference, scheme, canvas } = message;
          callbacksRef.current.onAppearance?.({ preference, scheme, canvas });

          return;
        }

        case "request": {
          const request = message.request;

          if (request.kind === "read-replica-grant") {
            try {
              respond(message.id, {
                ok: true,
                result: {
                  grant:
                    (await callbacksRef.current.readReplicaGrant?.(
                      request.payload.operation,
                      pageUrl,
                      () =>
                        send({
                          type: "read-replica-scope-changed",
                          scope: null,
                          revoked: true,
                        }),
                    )) ?? null,
                },
              });
            } catch {
              respond(message.id, { ok: true, result: { grant: null } });
            }

            return;
          }

          if (request.kind === "read-replica-scope") {
            respond(message.id, {
              ok: true,
              result:
                (await callbacksRef.current.readReplicaScope?.(pageUrl)) ??
                null,
            });

            return;
          }

          if (request.kind === "confirm" || request.kind === "prompt") {
            if (Platform.OS !== "ios" || alertOpenRef.current) {
              respond(message.id, {
                ok: false,
                error:
                  Platform.OS !== "ios"
                    ? "Native confirmation is unavailable"
                    : "A native confirmation is already open",
              });

              return;
            }

            const finish = (result: BridgeResponse) => {
              alertOpenRef.current = false;
              respond(message.id, result);
            };

            alertOpenRef.current = true;

            try {
              if (request.kind === "prompt") {
                const {
                  title,
                  message: description,
                  defaultValue,
                  actionLabel,
                } = request.payload;

                Alert.prompt(
                  title,
                  description,
                  [
                    {
                      text: "Cancel",
                      style: "cancel",
                      onPress: () =>
                        finish({ ok: true, result: { cancelled: true } }),
                    },
                    {
                      text: actionLabel,
                      onPress: (value?: string) =>
                        finish({ ok: true, result: { value: value ?? "" } }),
                    },
                  ],
                  "plain-text",
                  defaultValue,
                );
              } else {
                const {
                  title,
                  message: description,
                  actions,
                } = request.payload;

                Alert.alert(
                  title,
                  description,
                  actions.map(({ id, label, style }) => ({
                    text: label,
                    style,
                    onPress: () =>
                      finish({
                        ok: true,
                        result: {
                          actionId: style === "cancel" ? "cancel" : id,
                        },
                      }),
                  })),
                );
              }
            } catch (error) {
              finish({ ok: false, error: describeError(error) });
            }

            return;
          }

          if (message.request.kind === "share") {
            const payload = buildBridgeSharePayload(
              Platform.OS,
              message.request.payload,
            );

            try {
              const result = await Share.share(
                payload.content,
                payload.options,
              );

              respond(message.id, {
                ok: true,
                result: { shared: result.action !== Share.dismissedAction },
              });
            } catch (error) {
              respond(message.id, {
                ok: false,
                error: describeError(error),
              });
            }

            return;
          }

          if (message.request.kind === "refresh-auth") {
            try {
              await callbacksRef.current.onRefreshAuth?.();
              respond(message.id, {
                ok: true,
                result: { refreshed: true },
              });
            } catch (error) {
              respond(message.id, {
                ok: false,
                error: describeError(error),
              });
            }

            return;
          }

          if (message.request.kind === "share-file") {
            try {
              releaseSharedFile();

              const fileName = `${Date.now()}-${sanitizeShareFileName(message.request.payload.name)}`;

              const file = new File(Paths.cache, fileName);
              file.create({ overwrite: true });
              file.write(message.request.payload.base64, {
                encoding: "base64",
              });
              sharedFileRef.current = file;

              const result = await Share.share(
                Platform.OS === "ios"
                  ? { url: file.uri, title: message.request.payload.name }
                  : { message: file.uri, title: message.request.payload.name },
                { dialogTitle: message.request.payload.name },
              );

              respond(message.id, {
                ok: true,
                result: { shared: result.action !== Share.dismissedAction },
              });
            } catch (error) {
              respond(message.id, {
                ok: false,
                error: describeError(error),
              });
            }
          }

          return;
        }
      }
    },
    [releaseSharedFile, respond, send, setKeepAwake],
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      const serverUrl = callbacksRef.current.serverUrl;

      if (
        serverUrl === null ||
        !isShellNavigation(event.nativeEvent.url, serverUrl)
      ) {
        if (__DEV__)
          console.warn(
            "shell bridge dropped a message from an untrusted URL",
            event.nativeEvent.url,
          );

        return;
      }

      const parsed = parsePageToShellMessage(event.nativeEvent.data);

      if (!parsed.ok) {
        if (__DEV__)
          console.warn("shell bridge dropped a message", parsed.reason);

        return;
      }

      if (__DEV__) console.log("shell bridge", JSON.stringify(parsed.message));
      void handle(parsed.message, event.nativeEvent.url);
    },
    [handle],
  );

  return useMemo(() => ({ onMessage, send }), [onMessage, send]);
}
