import { timingSafeEqual } from "node:crypto";
import { signedPluginWebhook } from "@omnyo/server-contract/signed-plugin-webhooks";
import { bodyLimit } from "hono/body-limit";
import { getConnInfo } from "@hono/node-server/conninfo";
import {
  APP_SURFACE_API,
  APP_SURFACE_HEADER_NAME,
  parseRequestAppSurface,
  type RequestAppSurface,
} from "@omnyo/config/app-surface";
import { LOCAL_AUTH_COOKIE_NAME } from "@omnyo/config/local-auth";
import {
  INBOX_CALLER_AUTOMATION_HEADER,
  isWorkspaceRole,
  type WorkspaceRole,
  INBOX_CALLER_AUTOMATION_RUN_HEADER,
  INBOX_CALLER_THREAD_HEADER,
} from "@omnyo/domain";
import { TUNNEL_PROOF_HEADER } from "@omnyo/tunnel-client";
import type { Context, MiddlewareHandler } from "hono";
import { ApiError } from "./errors.js";
import {
  assertHostAllowedForScope,
  type CallerHostScope,
  type CallerHostScopeSource,
} from "./services/hosts/caller-host-scope.js";

export const TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY = "omnyoTrustedRemoteAddress";

export const LOCAL_OWNER_USER_ID = "local-owner";

export interface RequestPrincipal {
  readonly userId: string;
  readonly role: WorkspaceRole;
  readonly relayUserId?: string | null;
}

export const OMNYO_CALLER_USER_CONTEXT_KEY = "omnyoCallerUser";

export const OMNYO_AUTH_SOURCE_CONTEXT_KEY = "omnyoAuthSource";

export type RequestAuthSource =
  | "gate-session"
  | "gate-machine"
  | "gate-anonymous"
  | "local-owner"
  | "daemon-machine"
  | "daemon-run";

export const OMNYO_STRIP_THREAD_CALLER_CONTEXT_KEY =
  "omnyoStripThreadCallerHeader";

export const OMNYO_STRIP_AUTOMATION_CALLER_CONTEXT_KEY =
  "omnyoStripAutomationCallerHeader";

const PLUGIN_LAUNCHER_KEY = "omnyoPluginLauncher";

export const OMNYO_CALLER_HOST_SCOPE_CONTEXT_KEY = "omnyoCallerHostScope";

const GATE_AUTH_HEADER_NAME = "x-omnyo-gate-auth";

const GATE_MACHINE_ID_HEADER_NAME = "x-omnyo-gate-machine-id";

const GATE_USER_ID_HEADER_NAME = "x-omnyo-gate-user-id";

const GATE_USER_ROLE_HEADER_NAME = "x-omnyo-gate-user-role";

type GateAuthKind = "anonymous" | "machine" | "session";

const GATE_ANONYMOUS_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD"]);

const GATE_ANONYMOUS_INSTALLER_PATHS: ReadonlySet<string> = new Set([
  "/install.sh",
  "/install.ps1",
  "/install/version",
  "/install/omnyo-app.tgz",
]);

const GATE_ANONYMOUS_SHORT_ENROLLMENT_PATH = /^\/m\/[^/]+$/u;

const GATE_ANONYMOUS_PREVIEW_PATH =
  /^\/preview-content\/[^/]+\/[^/]+(?:\/.*)?$/su;

export interface GateAuthHeaderReader {
  req: { header(name: string): string | undefined };
  get?(key: string): unknown;
}

interface TrustedRemoteAddressReader {
  get(key: typeof TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY): string | undefined;
}

declare module "hono" {
  interface ContextVariableMap {
    [TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY]: string | undefined;
    [OMNYO_CALLER_USER_CONTEXT_KEY]: RequestPrincipal | undefined;
    [OMNYO_AUTH_SOURCE_CONTEXT_KEY]: RequestAuthSource | undefined;
    [OMNYO_STRIP_THREAD_CALLER_CONTEXT_KEY]: boolean | undefined;
    [OMNYO_STRIP_AUTOMATION_CALLER_CONTEXT_KEY]: boolean | undefined;
    [OMNYO_CALLER_HOST_SCOPE_CONTEXT_KEY]: CallerHostScope | undefined;
    [PLUGIN_LAUNCHER_KEY]: string | undefined;
  }
}

interface CallerUserContextReader {
  get(key: string): unknown;
}

export function setRequestPrincipal(
  context: Context,
  principal: RequestPrincipal,
): void {
  context.set(OMNYO_CALLER_USER_CONTEXT_KEY as never, principal as never);
}

export function setRequestAuthSource(
  context: Context,
  source: RequestAuthSource,
): void {
  context.set(OMNYO_AUTH_SOURCE_CONTEXT_KEY as never, source as never);
}

export function getRequestAuthSource(
  context: CallerUserContextReader,
): RequestAuthSource | undefined {
  const source = context.get(OMNYO_AUTH_SOURCE_CONTEXT_KEY);

  return typeof source === "string" ? (source as RequestAuthSource) : undefined;
}

export function setCallerHostScope(
  context: Context,
  scope: CallerHostScope | undefined,
): void {
  context.set(OMNYO_CALLER_HOST_SCOPE_CONTEXT_KEY as never, scope as never);
}

export function getCallerHostScope(
  context: CallerUserContextReader,
): CallerHostScope | undefined {
  const scope = context.get(OMNYO_CALLER_HOST_SCOPE_CONTEXT_KEY);

  if (
    scope !== null &&
    typeof scope === "object" &&
    "source" in scope &&
    "allowedHostIds" in scope &&
    (scope.source === "machine" || scope.source === "thread") &&
    scope.allowedHostIds instanceof Set
  ) {
    return scope as CallerHostScope;
  }

  return undefined;
}

export function assertHostAllowedForCaller(
  context: CallerUserContextReader,
  targetHostId: string,
  action: string,
  options?: { sources?: readonly CallerHostScopeSource[] },
): void {
  assertHostAllowedForScope(
    getCallerHostScope(context),
    targetHostId,
    action,
    options,
  );
}

export function isRequestPrincipal(value: unknown): value is RequestPrincipal {
  return (
    value !== null &&
    typeof value === "object" &&
    "userId" in value &&
    "role" in value &&
    typeof value.userId === "string" &&
    value.userId.trim().length > 0 &&
    isWorkspaceRole(value.role) &&
    (value.role === "owner" || value.userId !== LOCAL_OWNER_USER_ID) &&
    (!("relayUserId" in value) ||
      value.relayUserId == null ||
      typeof value.relayUserId === "string")
  );
}

export function getOptionalRequestPrincipal(
  context: CallerUserContextReader,
): RequestPrincipal | null {
  const principal = context.get(OMNYO_CALLER_USER_CONTEXT_KEY);

  return isRequestPrincipal(principal) ? principal : null;
}

export function getRequestPrincipal(
  context: CallerUserContextReader,
): RequestPrincipal {
  const principal = getOptionalRequestPrincipal(context);

  if (principal !== null) {
    return principal;
  }

  throw new ApiError(401, "local_auth_required", "Authentication required");
}

function constantTimeStringEqual(
  presented: string | undefined,
  expected: string,
): boolean {
  if (presented === undefined || presented.length === 0) {
    return false;
  }

  const presentedBytes = Buffer.from(presented, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");

  return (
    presentedBytes.length === expectedBytes.length &&
    timingSafeEqual(presentedBytes, expectedBytes)
  );
}

export function verifyLocalAuthToken(
  presented: string | undefined,
  expected: string,
): boolean {
  return constantTimeStringEqual(presented, expected);
}

export function readCookieValue(
  cookieHeader: string | undefined,
  name: string,
): string | null {
  if (cookieHeader === undefined || cookieHeader.length === 0) {
    return null;
  }

  let found: string | null = null;

  for (const part of cookieHeader.split(";")) {
    const separator = part.indexOf("=");

    if (separator === -1) continue;

    if (part.slice(0, separator).trim() !== name) continue;

    if (found !== null) return null;

    found = part.slice(separator + 1).trim();
  }

  return found;
}

export function browserCookieName(port: number) {
  return LOCAL_AUTH_COOKIE_NAME + "_" + port;
}

export function verifyLocalSessionCookie(
  cookieHeader: string | undefined,
  expectedCookieValue: string,
  port?: number,
): boolean {
  const name = port === undefined ? undefined : browserCookieName(port);

  const qualified =
    name !== undefined &&
    cookieHeader
      ?.split(";")
      .some((part) => part.split("=", 1)[0]?.trim() === name);

  const presented = readCookieValue(
    cookieHeader,
    qualified && name !== undefined ? name : LOCAL_AUTH_COOKIE_NAME,
  );

  return constantTimeStringEqual(presented ?? undefined, expectedCookieValue);
}

export function hasAnyGateHeader(context: Context): boolean {
  for (const name of context.req.raw.headers.keys()) {
    if (name.toLowerCase().startsWith("x-omnyo-gate-")) {
      return true;
    }
  }

  return false;
}

export function verifyTunnelProof(
  presented: string | undefined,
  expected: string,
): boolean {
  if (presented === undefined || presented.length === 0) {
    return false;
  }

  const presentedBytes = Buffer.from(presented, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");

  return (
    presentedBytes.length === expectedBytes.length &&
    timingSafeEqual(presentedBytes, expectedBytes)
  );
}

export function getTunnelProofHeader(
  context: GateAuthHeaderReader,
): string | undefined {
  return context.req.header(TUNNEL_PROOF_HEADER);
}

export function getGateUserId(context: GateAuthHeaderReader): string | null {
  const value = context.req.header(GATE_USER_ID_HEADER_NAME)?.trim();

  return value ? value : null;
}

export function gatePrincipal(context: GateAuthHeaderReader): RequestPrincipal {
  const role = getGateUserRole(context);
  const relayUserId = getGateUserId(context);

  if (role === null)
    throw new ApiError(403, "forbidden", "Invalid gate user role");

  if (role === "owner") {
    return {
      userId: LOCAL_OWNER_USER_ID,
      role,
      ...(relayUserId === null ? {} : { relayUserId }),
    };
  }

  if (relayUserId === null || relayUserId === LOCAL_OWNER_USER_ID) {
    throw new ApiError(
      403,
      "forbidden",
      "Missing or invalid gate user identity",
    );
  }

  return { userId: relayUserId, role, relayUserId };
}

export function getGateUserRole(
  context: GateAuthHeaderReader,
): WorkspaceRole | null {
  const value = context.req.header(GATE_USER_ROLE_HEADER_NAME)?.trim();

  return isWorkspaceRole(value) ? value : null;
}

export function markStrippedCallerHeaders(
  context: Context,
  options: { stripThread: boolean; stripAutomation: boolean },
): void {
  context.set(
    OMNYO_STRIP_THREAD_CALLER_CONTEXT_KEY as never,
    options.stripThread as never,
  );
  context.set(
    OMNYO_STRIP_AUTOMATION_CALLER_CONTEXT_KEY as never,
    options.stripAutomation as never,
  );

  if (options.stripAutomation) {
    try {
      context.req.raw.headers.delete(INBOX_CALLER_AUTOMATION_HEADER);
      context.req.raw.headers.delete(INBOX_CALLER_AUTOMATION_RUN_HEADER);
    } catch {}
  }

  if (options.stripThread) {
    try {
      context.req.raw.headers.delete(INBOX_CALLER_THREAD_HEADER);
    } catch {}
  }
}

export function isThreadCallerHeaderStripped(
  context: CallerUserContextReader,
): boolean {
  return context.get(OMNYO_STRIP_THREAD_CALLER_CONTEXT_KEY) === true;
}

export function isAutomationCallerHeaderStripped(
  context: CallerUserContextReader,
): boolean {
  return context.get(OMNYO_STRIP_AUTOMATION_CALLER_CONTEXT_KEY) === true;
}

export function getVerifiedCallerThreadId(
  context: CallerUserContextReader & GateAuthHeaderReader,
): string | undefined {
  if (isThreadCallerHeaderStripped(context)) {
    return undefined;
  }

  return context.req.header(INBOX_CALLER_THREAD_HEADER);
}

export function setPluginLauncher(context: Context, threadId: string): void {
  context.set(PLUGIN_LAUNCHER_KEY, threadId);
}

export function getLaunchingThreadId(
  context: Pick<Context<{}>, "get" | "req">,
): string | null {
  return (
    context.get(PLUGIN_LAUNCHER_KEY) ??
    (getVerifiedCallerThreadId(context)?.trim() || null)
  );
}

const MEMBER_UI_PREF_PATH = /^\/api\/v1\/preferences\/ui(?:\/[^/]+)?$/u;

const MEMBER_THEME_PATH = /^\/api\/v1\/settings\/themes(?:\/[^/]+)?$/u;

const MEMBER_PLUGIN_WIRE_PATH =
  /^\/api\/v1\/plugins\/([^/]+)\/(?:rpc\/[^/]+|http(?:\/.*)?|ws(?:\/.*)?|assets\/(?:icons\/[^/]+|icon|logo|logo-dark))$/u;

const MEMBER_PLUGIN_SETTINGS_PATH = /^\/api\/v1\/plugins\/([^/]+)\/settings$/u;

const MEMBER_PLUGIN_ASSET_PATH =
  /^\/api\/v1\/plugin-app-assets\/[a-f0-9]{16}\/(?:app\.js|app\.css)$/u;

const MEMBER_SAFE_SYSTEM_GET_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/boot",
  "/api/v1/system/config",
  "/api/v1/system/version",
  "/api/v1/system/app-update",
  "/api/v1/system/web-assets",
  "/api/v1/system/attention",
  "/api/v1/system/environment-providers",
  "/api/v1/system/machine-providers",
  "/api/v1/system/providers",
  "/api/v1/system/providers/state",
  "/api/v1/system/usage-limits",
  "/api/v1/system/execution-options",
]);

const MEMBER_SAFE_SYSTEM_POST_PATHS: ReadonlySet<string> = new Set([
  "/api/v1/system/telemetry/events",
  "/api/v1/system/attachment-diagnostic",
  "/api/v1/system/voice-diagnostic",
  "/api/v1/system/bug-reports",
  "/api/v1/system/web-errors",
]);

const MEMBER_PROVIDER_LOGO_PATH =
  /^\/api\/v1\/system\/providers\/[^/]+\/logo$/u;

const MEMBER_HOST_OWNER_ONLY_PATH =
  /^\/api\/v1\/hosts\/[^/]+\/(?:direct-access|old-server-copy)$/u;

const MEMBER_SCOPED_RESOURCE_PATH =
  /^\/api\/v1\/(?:hosts|projects|environments|threads|thread-sections|thread-groups|previews|terminals|files|file-previews)(?:\/.*)?$/u;

export function isMemberMilestoneAPermittedPath(
  method: string,
  path: string,
  plugins: { isMultiUser(id: string): boolean },
): boolean {
  const upperMethod = method.toUpperCase();

  if (
    (upperMethod === "GET" || upperMethod === "PUT") &&
    path === "/api/v1/team/me"
  ) {
    return true;
  }

  if (upperMethod === "GET" && path === "/api/v1/team/members") {
    return true;
  }

  if (upperMethod === "POST" && path === "/api/v1/team/mobile-code") {
    return true;
  }

  if (
    (upperMethod === "GET" ||
      upperMethod === "PUT" ||
      upperMethod === "DELETE") &&
    MEMBER_UI_PREF_PATH.test(path)
  ) {
    return true;
  }

  if (
    upperMethod === "GET" &&
    (path === "/api/v1/boot" ||
      path === "/api/v1/system/config" ||
      path === "/api/v1/system/version" ||
      path === "/api/v1/system/web-assets" ||
      MEMBER_THEME_PATH.test(path) ||
      path === "/api/v1/plugins" ||
      path === "/api/v1/plugins/contributions" ||
      MEMBER_PLUGIN_ASSET_PATH.test(path))
  ) {
    return true;
  }

  const pluginMatch = MEMBER_PLUGIN_WIRE_PATH.exec(path);

  if (pluginMatch !== null) {
    const pluginId = pluginMatch[1];

    return pluginId !== undefined && plugins.isMultiUser(pluginId);
  }

  if (upperMethod === "GET") {
    const settingsMatch = MEMBER_PLUGIN_SETTINGS_PATH.exec(path);

    if (settingsMatch !== null) {
      const pluginId = settingsMatch[1];

      return pluginId !== undefined && plugins.isMultiUser(pluginId);
    }
  }

  return false;
}

export function isMemberPermittedPath(
  method: string,
  path: string,
  plugins: { isMultiUser(id: string): boolean },
): boolean {
  const upperMethod = method.toUpperCase();

  if (isMemberMilestoneAPermittedPath(upperMethod, path, plugins)) {
    return true;
  }

  if (
    upperMethod === "GET" &&
    (MEMBER_SAFE_SYSTEM_GET_PATHS.has(path) ||
      MEMBER_PROVIDER_LOGO_PATH.test(path) ||
      path === "/api/v1/sidebar-bootstrap" ||
      path === "/api/v1/thread-attention" ||
      path === "/api/v1/inbox" ||
      path === "/api/v1/queued-messages" ||
      path === "/api/v1/prompt-history" ||
      path === "/api/v1/submissions/contract")
  ) {
    return true;
  }

  if (
    upperMethod === "POST" &&
    (MEMBER_SAFE_SYSTEM_POST_PATHS.has(path) ||
      path === "/api/v1/inbox/act" ||
      path === "/api/v1/inbox/undo" ||
      path === "/api/v1/submissions")
  ) {
    return true;
  }

  if (MEMBER_HOST_OWNER_ONLY_PATH.test(path)) {
    return false;
  }

  return MEMBER_SCOPED_RESOURCE_PATH.test(path);
}

type WorkspaceActor = Pick<RequestPrincipal, "role">;

export function isWorkspaceOwner(principal: WorkspaceActor): boolean {
  return principal.role === "owner";
}

export function isPrivilegedWorkspaceRole(principal: WorkspaceActor): boolean {
  return isWorkspaceOwner(principal) || principal.role === "admin";
}

export const canManageMembers = isPrivilegedWorkspaceRole;

export function canRemoveTeamMember(
  principal: WorkspaceActor,
  target: WorkspaceActor | undefined,
): boolean {
  return (
    target !== undefined &&
    !isWorkspaceOwner(target) &&
    (isWorkspaceOwner(principal) ||
      (canManageMembers(principal) && target.role === "member"))
  );
}

export const canManageMachines = isPrivilegedWorkspaceRole;

export const canManageIntegrations = isPrivilegedWorkspaceRole;

export function requireWorkspaceManager(
  context: CallerUserContextReader & GateAuthHeaderReader,
  action: string,
): RequestPrincipal {
  const principal = getRequestPrincipal(context);
  assertNotMachineGate(context, action);

  if (!isPrivilegedWorkspaceRole(principal)) {
    throw new ApiError(
      403,
      "forbidden",
      `Only a workspace owner or admin can ${action}`,
    );
  }

  return principal;
}

export function isPermittedWorkspacePath(
  principal: RequestPrincipal,
  method: string,
  path: string,
  plugins: { isMultiUser(id: string): boolean },
): boolean {
  if (isWorkspaceOwner(principal)) return true;

  if (
    canManageIntegrations(principal) &&
    ((method === "GET" && path === "/api/v1/github-app/status") ||
      (method === "POST" &&
        (path === "/api/v1/github-app/install" ||
          path === "/api/v1/github-app/reconcile")))
  )
    return true;

  if (
    canManageMembers(principal) &&
    method === "POST" &&
    (path === "/api/v1/team/invites" ||
      path === "/api/v1/team/invites/revoke" ||
      path === "/api/v1/team/members/revoke")
  )
    return true;

  if (
    canManageIntegrations(principal) &&
    ((method === "GET" &&
      (path === "/api/v1/system/providers/catalog" ||
        path === "/api/v1/system/ai-services")) ||
      (method === "PUT" &&
        (path === "/api/v1/system/ai-services/selection" ||
          /^\/api\/v1\/system\/providers\/[^/]+\/enabled$/u.test(path))) ||
      (method === "POST" && path === "/api/v1/system/ai-services/test"))
  )
    return true;

  return isMemberPermittedPath(method, path, plugins);
}

export function requireOwnerRole(
  context: CallerUserContextReader,
  action: string,
): RequestPrincipal {
  const principal = getRequestPrincipal(context);

  if (!isWorkspaceOwner(principal)) {
    throw new ApiError(
      403,
      "forbidden",
      `Only the workspace owner can ${action}`,
    );
  }

  return principal;
}

export function captureTrustedRemoteAddress(context: Context): void {
  try {
    context.set(
      TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY,
      getConnInfo(context).remote.address,
    );
  } catch {
    context.set(TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY, undefined);
  }
}

export function getTrustedRemoteAddress(
  context: TrustedRemoteAddressReader,
): string | undefined {
  return context.get(TRUSTED_REMOTE_ADDRESS_CONTEXT_KEY);
}

export function getGateAuthKind(
  context: GateAuthHeaderReader,
): GateAuthKind | null {
  const value = context.req.header(GATE_AUTH_HEADER_NAME);

  if (value === undefined) return null;

  return value === "machine" || value === "session" ? value : "anonymous";
}

function gateAnonymousRequestPermitted(method: string, path: string): boolean {
  return (
    GATE_ANONYMOUS_METHODS.has(method) &&
    (GATE_ANONYMOUS_INSTALLER_PATHS.has(path) ||
      GATE_ANONYMOUS_SHORT_ENROLLMENT_PATH.test(path) ||
      GATE_ANONYMOUS_PREVIEW_PATH.test(path))
  );
}

export const guardAnonymousGateRequests: MiddlewareHandler = async (
  context,
  next,
) => {
  const { method, path } = context.req;
  const webhook = signedPluginWebhook(method, path);

  if (webhook) {
    if (new URL(context.req.url).pathname !== path)
      throw new ApiError(404, "not_found", "Not found");

    return bodyLimit({ maxSize: webhook.maxBytes })(context, next);
  }

  if (
    getGateAuthKind(context) === "anonymous" &&
    !gateAnonymousRequestPermitted(method, path)
  )
    throw new ApiError(404, "not_found", "Not found");

  await next();
};

export function getGateMachineId(context: GateAuthHeaderReader): string | null {
  const value = context.req.header(GATE_MACHINE_ID_HEADER_NAME)?.trim();

  return value ? value : null;
}

export function isMachineCredentialRequest(
  context: GateAuthHeaderReader,
  options?: { forbidAuthorization?: boolean },
): boolean {
  return (
    getGateAuthKind(context) === "machine" ||
    context.get?.(OMNYO_AUTH_SOURCE_CONTEXT_KEY) === "daemon-machine" ||
    (options?.forbidAuthorization === true &&
      context.req.header("authorization") !== undefined)
  );
}

export function assertNotMachineGate(
  context: GateAuthHeaderReader,
  action: string,
  options?: {
    code?: "machine_host_management_forbidden" | "forbidden";
    forbidAuthorization?: boolean;
    message?: string;
  },
): void {
  if (isMachineCredentialRequest(context, options)) {
    throw new ApiError(
      403,
      options?.code ?? "machine_host_management_forbidden",
      options?.message ?? `Machine credentials cannot ${action}`,
    );
  }
}

export function assertNotThreadCaller(
  context: GateAuthHeaderReader,
  action: string,
): void {
  const threadId = context.req.header(INBOX_CALLER_THREAD_HEADER)?.trim();

  if (threadId || context.get?.(PLUGIN_LAUNCHER_KEY)) {
    throw new ApiError(403, "forbidden", `Thread callers cannot ${action}`);
  }
}

export function assertNotMachineOrAnonymousGate(
  context: GateAuthHeaderReader,
  message: string,
  options?: { code?: "machine_host_management_forbidden" | "forbidden" },
): void {
  const kind = getGateAuthKind(context);

  if (kind === "machine" || kind === "anonymous") {
    throw new ApiError(403, options?.code ?? "forbidden", message);
  }
}

export function resolveRequestAppSurface(context: Context): RequestAppSurface {
  return (
    parseRequestAppSurface(context.req.header(APP_SURFACE_HEADER_NAME)) ??
    APP_SURFACE_API
  );
}
