import {
  ANALYTICS_CONSENT_HEADER,
  USER_ACTIVITY_HEADER,
  usageRequestEligible,
} from "@omnyo/domain/usage-telemetry";
import { observeRelayLimit } from "./relay-limit";
import { readClientUsageConsent } from "./usage-consent";
import {
  APP_SURFACE_DESKTOP,
  APP_SURFACE_HEADER_NAME,
  APP_SURFACE_WEB,
  BOOT_COMPACT_HEADER_NAME,
  type RequestAppSurface,
} from "@omnyo/config/app-surface";
import {
  isInsideNativeShell,
  nativeShellServerSummary,
} from "@/lib/native-shell";
import { abortable, serveBootRead } from "./boot-reads";
import { reloadForGateReauth } from "./gate-reauth";
import { isLoopbackHostname } from "./loopback-hostname";
import { checkLocalAuthRequired } from "./local-auth-prompt";

declare global {
  interface Window {
    __omnyoTakeRouteRead?: (url: URL) => Promise<Response> | null;
  }
}

const APP_SURFACE_MOBILE: RequestAppSurface = "mobile";

export function getAppSurface(): RequestAppSurface {
  if (typeof window !== "undefined" && window.omnyoDesktop !== undefined) {
    return APP_SURFACE_DESKTOP;
  }

  if (isInsideNativeShell()) {
    return APP_SURFACE_MOBILE;
  }

  return APP_SURFACE_WEB;
}

export function appSurfaceRequestInit(init?: RequestInit): RequestInit {
  const headers = new Headers(init?.headers);
  headers.set(APP_SURFACE_HEADER_NAME, getAppSurface());

  if (!headers.has(BOOT_COMPACT_HEADER_NAME)) {
    headers.set(BOOT_COMPACT_HEADER_NAME, "1");
  }

  return {
    ...init,
    cache: init?.cache ?? "no-store",
    headers,
  };
}

export async function fetchWithAppSurface(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const options = appSurfaceRequestInit(init);

  const pageOrigin =
    typeof window !== "undefined" &&
    typeof window.location?.origin === "string" &&
    window.location.origin !== "null" &&
    window.location.origin.length > 0
      ? window.location.origin
      : null;

  const target =
    pageOrigin === null
      ? null
      : new URL(
          input instanceof Request ? input.url : String(input),
          pageOrigin,
        );

  if (
    target !== null &&
    target.origin === pageOrigin &&
    usageRequestEligible(
      target.pathname,
      init?.method ?? (input instanceof Request ? input.method : "GET"),
    )
  ) {
    const headers = new Headers(options.headers);
    headers.set(USER_ACTIVITY_HEADER, "1");
    const proof = readClientUsageConsent().active;

    if (proof) headers.set(ANALYTICS_CONSENT_HEADER, proof);
    options.headers = headers;
    options.redirect = "error";
  }

  if (
    target !== null &&
    target.origin === pageOrigin &&
    target.pathname.startsWith("/api/v1/system/usage")
  )
    options.redirect = "error";
  const network = () => fetch(input, options);

  const takeRouteRead =
    typeof window === "undefined" ? undefined : window.__omnyoTakeRouteRead;

  const routeRead =
    takeRouteRead !== undefined &&
    target !== null &&
    target.origin === pageOrigin &&
    !(input instanceof Request) &&
    (init?.method ?? "GET") === "GET" &&
    init?.body == null &&
    new Headers(init?.headers).keys().next().done &&
    (init?.credentials === undefined || init.credentials === "same-origin") &&
    (init?.cache === undefined || init.cache === "no-store")
      ? takeRouteRead(target)
      : null;

  const response = await (routeRead
    ? abortable(routeRead, init?.signal ?? null)
    : (serveBootRead(input, init, network) ?? network()));

  if (
    target &&
    target.origin === pageOrigin &&
    target.pathname.startsWith("/api/v1/")
  ) {
    observeRelayLimit(response);
  }

  const surface = getAppSurface();

  if (surface === APP_SURFACE_WEB) {
    if (!reloadForGateReauth(response)) {
      if (response.status === 401) await checkLocalAuthRequired(response);
    }
  } else if (
    response.status === 401 &&
    target !== null &&
    target.origin === pageOrigin &&
    ((surface === APP_SURFACE_DESKTOP && isLoopbackHostname(target.hostname)) ||
      (surface === APP_SURFACE_MOBILE &&
        nativeShellServerSummary()?.mode === "direct"))
  ) {
    await checkLocalAuthRequired(response);
  }

  return response;
}
