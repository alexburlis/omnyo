interface PoolRunClaims {
  actorUserId?: unknown;
  hostId?: unknown;
  provider?: unknown;
  purpose?: unknown;
  sessionId?: unknown;
  botRequestId?: unknown;
  expiresAt?: unknown;
}

export function readUnverifiedPoolRunClaims(
  token: string,
): PoolRunClaims | null {
  const parts = token.split(".");

  if (parts.length !== 3 || parts[0] !== "run1" || !parts[1] || !parts[2]) {
    return null;
  }

  try {
    const claims: unknown = JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    );

    return typeof claims === "object" && claims !== null ? claims : null;
  } catch {
    return null;
  }
}
