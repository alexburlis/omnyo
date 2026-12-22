export {
  MOBILE_BRIDGE_VERSION,
  NATIVE_BRIDGE_GLOBAL,
  compareBridgeVersions,
  isBridgeUsable,
} from "./version.js";

export {
  parseNativeShellHandshake,
  nativeFontScaleSchema,
  safeAreaInsetsSchema,
  type NativeCapability,
  type NativeShellHandshake,
  type SafeAreaInsets,
} from "./handshake.js";

export {
  type NativeScreen,
  type PageCapability,
  parsePageToShellMessage,
  bridgeAppearancePayloadSchema,
  bridgeConfirmPayloadSchema,
  bridgeConfirmResultSchema,
  bridgeConnectSignInResultSchema,
  bridgePromptPayloadSchema,
  bridgePromptResultSchema,
  type BridgeAppearancePayload,
  type BridgeConfirmPayload,
  type BridgePromptPayload,
  type BridgeSharePayload,
  type PageToShellMessage,
} from "./messages.js";

export {
  nativeKeyboardPhaseSchema,
  parseAppPath,
  parseShellToPageEvent,
  type BridgeResponse,
  type NativeKeyboardPhase,
  type ShellToPageEvent,
} from "./events.js";

export {
  buildBridgeEventScript,
  buildBridgeInjectionScript,
  type NativeShellApi,
} from "./inject.js";
