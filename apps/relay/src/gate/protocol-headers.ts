import type { HeaderPair } from "@omnyo/tunnel-client/contract";

export const TUNNEL_TARGET_HEADER = "x-omnyo-tunnel-target";

export const MACHINE_CREDENTIAL_HEADER = "x-omnyo-connect-machine";

export const MOBILE_SESSION_HEADER = "x-omnyo-connect-session";

export const GATE_AUTH_HEADER = "x-omnyo-gate-auth";

export const GATE_CALLER_SURFACE_HEADER = "x-omnyo-gate-caller-surface";

export const GATE_APP_BINDING_HEADER = "x-omnyo-gate-app-binding";

export const GATE_MACHINE_ID_HEADER = "x-omnyo-gate-machine-id";

export const GATE_USER_ID_HEADER = "x-omnyo-gate-user-id";

export const GATE_USER_ROLE_HEADER = "x-omnyo-gate-user-role";

export const TUNNEL_PROOF_HEADER = "x-omnyo-tunnel-proof";

export const GATE_OWNER_HEADER = "x-omnyo-gate-owner";

export const GATE_REAUTH_HEADER = "x-omnyo-gate-reauth";

export const TUNNEL_OFFLINE_HEADER = "x-omnyo-tunnel-offline";

export const CLOUD_DEV_HOST_HEADER = "x-omnyo-cloud-dev-host";

const RELAY_HEADER = "x-omnyo-relay";

const RELAY_METHOD_HEADER = "x-omnyo-relay-method";

const RELAY_HAS_BODY_HEADER = "x-omnyo-relay-has-body";

const RELAY_CONTENT_LENGTH_HEADER = "x-omnyo-relay-content-length";

export const GATE_CONTROLLED_HEADERS: readonly string[] = [
  TUNNEL_TARGET_HEADER,
  MACHINE_CREDENTIAL_HEADER,
  MOBILE_SESSION_HEADER,
  GATE_AUTH_HEADER,
  GATE_CALLER_SURFACE_HEADER,
  GATE_MACHINE_ID_HEADER,
  GATE_APP_BINDING_HEADER,
  GATE_USER_ID_HEADER,
  GATE_USER_ROLE_HEADER,
  TUNNEL_PROOF_HEADER,
  GATE_OWNER_HEADER,
  RELAY_HEADER,
  RELAY_METHOD_HEADER,
  RELAY_HAS_BODY_HEADER,
  RELAY_CONTENT_LENGTH_HEADER,
  CLOUD_DEV_HOST_HEADER,
];

export const HOP_HEADERS: ReadonlySet<string> = new Set([
  "connection",
  "keep-alive",
  "transfer-encoding",
  "upgrade",
  "expect",
  "host",
  "proxy-connection",
  "te",
  "trailer",
  "sec-websocket-key",
  "sec-websocket-version",
  "sec-websocket-extensions",
  "sec-websocket-accept",
]);

const TUNNEL_STRIPPED_HEADERS: ReadonlySet<string> = new Set([
  ...HOP_HEADERS,
  TUNNEL_TARGET_HEADER,
  GATE_OWNER_HEADER,
]);

export function withoutHopHeaders(
  headers: readonly HeaderPair[],
): HeaderPair[] {
  return headers.filter(
    ([name]) => !TUNNEL_STRIPPED_HEADERS.has(name.toLowerCase()),
  );
}

const VISITOR_FORWARDING_HEADERS: ReadonlySet<string> = new Set([
  "forwarded",
  "x-real-ip",
  "true-client-ip",
  "cf-connecting-ip",
]);

export function isVisitorForwardingHeader(name: string): boolean {
  return (
    VISITOR_FORWARDING_HEADERS.has(name) || name.startsWith("x-forwarded-")
  );
}
