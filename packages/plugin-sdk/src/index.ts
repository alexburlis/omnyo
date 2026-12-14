/**
 * `@omnyo/plugin-sdk` — the typed facade plugin authors compile against.
 *
 * The root export carries the side-effect-free app and host-contract types
 * plus the backend contract (`PluginApi`, the
 * `server.ts` factory argument — types only, implemented by the Omnyo server).
 * The `./app` subpath adds the runtime bindings that `omnyo plugin build` shims
 * to the host's shared runtime.
 */
export * from "./app-contract.js";

export * from "./backend-contract.js";

export * from "./investigations.js";

export * from "./cli-spec.js";

export * from "./host-contract.js";

export type * from "./json-value.js";

export type * from "./team-bots.js";

export * from "./rpc-contract.js";

export { experimental_THREAD_ACTION_GROUPS } from "./thread-action-groups.js";

export type {
  ExperimentalDesktopBrowsersArea,
  ExperimentalDesktopBrowserScope,
  ExperimentalDesktopBrowserLease,
  ExperimentalDesktopBrowserCreateInput,
  ExperimentalDesktopBrowserAcquireInput,
  ExperimentalDesktopRendererProfileInput,
  ExperimentalDesktopRendererProfile,
} from "@omnyo/sdk";

export type * from "./machine-bootstrap.js";

export {
  inboxClassification as experimental_inboxClassification,
  pluginPackageJsonSchema as experimental_pluginPackageJsonSchemaV1,
} from "@omnyo/domain";

export {
  experimental_ALL_THREAD_EVENT_TYPES,
  experimental_cliJsonOption,
  experimental_cliOutput,
  experimental_displayWidth,
  experimental_errorMessage,
  experimental_getHttpCallerUser,
  experimental_getHttpCallerSurface,
  experimental_guardRpcHandlers,
  experimental_isRecord,
  experimental_requirePluginCaller,
  experimental_truncateToWidth,
  experimental_withCliError,
  OMNYO_HTTP_CALLER_USER_CONTEXT_KEY,
  OMNYO_HTTP_CALLER_SURFACE_CONTEXT_KEY,
} from "./plugin-helpers.js";
