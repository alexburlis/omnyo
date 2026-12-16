const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

const FRAME_DESTINATIONS = new Set([
  "iframe",
  "frame",
  "embed",
  "object",
  "fencedframe",
]);

export type SameOriginViolation =
  | "cross-site-mutation"
  | "foreign-origin"
  | "framed"
  | "foreign-websocket-origin";

export interface SameOriginInput {
  method: string;
  headers: Headers;
  origin: string;
  isWebSocket: boolean;
}

export function sameOriginViolation(
  input: SameOriginInput,
): SameOriginViolation | null {
  const site =
    input.headers.get("sec-fetch-site")?.trim().toLowerCase() ?? null;

  const dest =
    input.headers.get("sec-fetch-dest")?.trim().toLowerCase() ?? null;

  const origin = input.headers.get("origin");

  if (input.isWebSocket) {
    return origin !== null && origin !== input.origin
      ? "foreign-websocket-origin"
      : null;
  }

  if (
    !SAFE_METHODS.has(input.method.toUpperCase()) &&
    (site === "same-site" || site === "cross-site")
  ) {
    return "cross-site-mutation";
  }

  if (origin !== null && origin !== input.origin) return "foreign-origin";

  if (
    site !== null &&
    site !== "same-origin" &&
    site !== "none" &&
    dest !== null &&
    FRAME_DESTINATIONS.has(dest)
  ) {
    return "framed";
  }

  return null;
}

const FRAME_ANCESTORS_SELF = "frame-ancestors 'self'";

export function applyFramingHeaders(headers: Headers): void {
  headers.append("content-security-policy", FRAME_ANCESTORS_SELF);
  const existing = headers.get("x-frame-options")?.trim().toUpperCase();

  if (existing !== "DENY") headers.set("x-frame-options", "SAMEORIGIN");
}

export type AccountSameOriginViolation =
  | "cross-site-mutation"
  | "foreign-origin"
  | "framed"
  | null;

export function accountSameOriginViolation(
  request: Request,
  appOrigin: string,
): AccountSameOriginViolation {
  const violation = sameOriginViolation({
    method: request.method,
    headers: request.headers,
    origin: appOrigin,
    isWebSocket: false,
  });

  return violation === "foreign-websocket-origin" ? null : violation;
}

export function apexSecurityHeaders(
  baseDomain: string,
  options: { googleSignIn?: boolean; allowMobileCallback?: boolean } = {},
): Readonly<Record<string, string>> {
  const google = options.googleSignIn ? " https://accounts.google.com" : "";
  const mobileCallback = options.allowMobileCallback ? " omnyo:" : "";

  return {
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' https://github.com${google} https://*.${baseDomain}${mobileCallback}; frame-ancestors 'self'; base-uri 'none'`,
    "x-frame-options": "SAMEORIGIN",
    "referrer-policy": "strict-origin-when-cross-origin",
    "x-content-type-options": "nosniff",
  };
}

export function withApexSecurityHeaders(
  response: Response,
  securityHeaders: Readonly<Record<string, string>>,
): Response {
  const headers = new Headers(response.headers);

  for (const [name, value] of Object.entries(securityHeaders)) {
    headers.set(name, value);
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
