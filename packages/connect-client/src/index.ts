export {
  connectCredentialSchema,
  type ConnectCredential,
} from "./credential.js";

export {
  connectPublicProtocol,
  deriveConnectBaseUrl,
  serverUrlForHandle,
} from "./urls.js";

export { ConnectListError } from "./errors.js";

export {
  accountServersResponseSchema,
  fetchAccountServerHandles,
  listAccountServers,
  type AccountServerWithUrl,
  type ListAccountServersResult,
} from "./list-servers.js";

export type { ConnectRequestAuth } from "./http-json.js";

export { fetchDesktopSession, type DesktopSession } from "./desktop-session.js";

export {
  MOBILE_AUTH_CALLBACK_URI,
  MOBILE_SESSION_HEADER,
  buildMobileSignInUrl,
  exchangeMobileAuthCode,
  fetchDesktopSessionWithAccountSession,
  listAccountServersForSession,
  mobileAccountSessionSchema,
  mobileAccountUserSchema,
  parseMobileSignInCallback,
  signOutMobileAuthSession,
  type MobileAccountSession,
  type MobileAccountUser,
  type MobileSignInCallbackResult,
} from "./mobile-auth.js";

export {
  ConnectMachineRedeemError,
  redeemMachineCredential,
} from "./redeem-machine.js";

export {
  encodeMobilePairingPayload,
  mobilePairingPayload,
  parseMobilePairingPayload,
  type MobilePairingPayload,
} from "./mobile-pairing.js";

export {
  PRIVATE_APP_HOSTNAME,
  migrateLegacyPrivateServerUrl,
  migrateLegacyRelayServerUrl,
} from "./relay-migration.js";

export {
  DEFAULT_BASE_URL,
  isAllowedBaseUrl,
  normalizeOrigin,
  resolveDefaultBaseUrl,
  type BaseUrlAllowed,
} from "./base-url.js";

export {
  moveKvValueToSecret,
  readJsonSecret,
  type KvSecretStorage,
  type SecretValueStore,
} from "./kv-secret.js";
