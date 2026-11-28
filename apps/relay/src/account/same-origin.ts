import { sameOriginViolation as gateSameOriginViolation } from "../gate/same-origin.js";

export type SameOriginViolation =
  | "cross-site-mutation"
  | "foreign-origin"
  | "framed"
  | null;

export function sameOriginViolation(
  request: Request,
  appOrigin: string,
): SameOriginViolation {
  const violation = gateSameOriginViolation({
    method: request.method,
    headers: request.headers,
    origin: appOrigin,
    isWebSocket: false,
  });

  return violation === "foreign-websocket-origin" ? null : violation;
}

export function apexSecurityHeaders(
  baseDomain: string,
): Readonly<Record<string, string>> {
  return {
    "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; form-action 'self' https://github.com https://*.${baseDomain}; frame-ancestors 'self'; base-uri 'none'`,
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
