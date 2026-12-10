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
  bridgePromptPayloadSchema,
  bridgePromptResultSchema,
  type BridgeAppearancePayload,
  type BridgeConfirmPayload,
  type BridgePromptPayload,
  type BridgeSharePayload,
  type PageToShellMessage,
} from "./messages.js";

export {
  parseAppPath,
  parseShellToPageEvent,
  type BridgeResponse,
  type ShellToPageEvent,
} from "./events.js";

export {
  buildBridgeEventScript,
  buildBridgeInjectionScript,
  type NativeShellApi,
} from "./inject.js";

export {
  nativeReadGrantSchema,
  readGrantOperationSchema,
  nativeReadGrantNarrowsAccess,
  usableNativeReadGrant,
  type NativeReadGrant,
  type ReadGrantOperation,
} from "@omnyo/domain/native-read-grant";

export {
  fetchNativeReadGrant,
  type NativeReadGrantResult,
} from "@omnyo/server-contract/native-read-grant";

export {
  parseReadReplicaScope,
  type ReadReplicaScope,
} from "./read-replica-scope.js";
