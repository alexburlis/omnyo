import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  auditLog,
  type ConnectDb,
  sha256HexSync,
} from "../connect-db/index.js";
import type { RelayDb } from "../db.js";
import {
  constantTimeTextEqual,
  randomToken,
  sha256Base64Url,
} from "../gate/signed-token.js";
import { isUserBlocked } from "../user-blocks.js";
import { generateToken } from "./tokens.js";

export const MOBILE_SESSION_TOKEN_PREFIX = "omnyoms_";

export const MOBILE_AUTH_CODE_TTL_MS = 2 * 60 * 1000;

export const MOBILE_SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export const MOBILE_SESSION_RENEW_AFTER_MS = 24 * 60 * 60 * 1000;

export const MAX_MOBILE_SESSIONS_PER_USER = 10;

export const MOBILE_CALLBACK_URI = "omnyo://connect-auth/callback";

export const MOBILE_SIGNED_IN_ACTION = "auth.mobile_signed_in";

const PKCE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

const PKCE_VERIFIER_PATTERN = /^[A-Za-z0-9_-]{43,128}$/u;

const MOBILE_AUTH_STATE_PATTERN = /^[A-Za-z0-9_-]{16,128}$/u;

const CONTROL_CHARS_PATTERN = /[\p{Cc}\p{Bidi_Control}]/gu;

const MAX_DEVICE_NAME_LENGTH = 128;

export interface MobileSessionUser {
  id: string;
  name: string;
  email: string;
  githubLogin: string | null;
}

export interface MobileSessionSummary {
  id: string;
  deviceName: string | null;
  createdAt: number;
  lastUsedAt: number;
  expiresAt: number;
}

export interface ResolvedMobileSession {
  id: string;
  userId: string;
  sessionId: string;
  expiresAt: number;
}

export type ExchangeMobileAuthResult =
  | {
      ok: true;
      sessionId: string;
      sessionToken: string;
      expiresAt: number;
      user: MobileSessionUser;
    }
  | {
      ok: false;
      status: 401;
      error: "invalid_grant";
    };

export function isValidPkceChallenge(value: string): boolean {
  return PKCE_CHALLENGE_PATTERN.test(value);
}

export function isValidPkceVerifier(value: string): boolean {
  return PKCE_VERIFIER_PATTERN.test(value);
}

export function isValidMobileAuthState(value: string): boolean {
  return MOBILE_AUTH_STATE_PATTERN.test(value);
}

export function sanitizeDeviceName(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;

  const cleaned = value
    .replace(CONTROL_CHARS_PATTERN, "")
    .trim()
    .slice(0, MAX_DEVICE_NAME_LENGTH);

  return cleaned.length > 0 ? cleaned : null;
}

/** Issues a short-lived single-use PKCE authorization code for a signed-in owner. */
export function issueMobileAuthCode(
  db: RelayDb,
  input: { userId: string; codeChallenge: string; now: number },
): { code: string; expiresAt: number } {
  const expiresAt = input.now + MOBILE_AUTH_CODE_TTL_MS;
  const staleBefore = input.now - 60_000;
  const code = randomToken(32);
  const codeHash = sha256HexSync(code);

  db.transaction((tx) => {
    tx.run(
      sql`DELETE FROM relay_mobile_auth_code WHERE expires_at <= ${staleBefore}`,
    );
    tx.run(
      sql`INSERT INTO relay_mobile_auth_code (code_hash, user_id, code_challenge, created_at, expires_at, consumed_at)
          VALUES (${codeHash}, ${input.userId}, ${input.codeChallenge}, ${input.now}, ${expiresAt}, NULL)`,
    );
  });

  return { code, expiresAt };
}

/** Exchanges a PKCE authorization code for a durable mobile session bearer token. */
export function exchangeMobileAuthCode(
  db: RelayDb,
  input: {
    code: string;
    codeVerifier: string;
    deviceName?: string | null;
    clientIp: string | null;
    now: number;
  },
): ExchangeMobileAuthResult {
  const code = input.code.trim();

  if (code.length === 0 || !isValidPkceVerifier(input.codeVerifier)) {
    return { ok: false, status: 401, error: "invalid_grant" };
  }

  const codeHash = sha256HexSync(code);
  const derivedChallenge = sha256Base64Url(input.codeVerifier);
  const deviceName = sanitizeDeviceName(input.deviceName);

  return db.transaction((tx): ExchangeMobileAuthResult => {
    const authRow = tx.get<{
      user_id: string;
      code_challenge: string;
      expires_at: number;
      consumed_at: number | null;
    }>(
      sql`SELECT user_id, code_challenge, expires_at, consumed_at FROM relay_mobile_auth_code WHERE code_hash = ${codeHash}`,
    );

    if (
      authRow === undefined ||
      authRow.consumed_at !== null ||
      authRow.expires_at <= input.now ||
      !constantTimeTextEqual(authRow.code_challenge, derivedChallenge)
    ) {
      return { ok: false, status: 401, error: "invalid_grant" };
    }

    const updated = tx.run(
      sql`UPDATE relay_mobile_auth_code SET consumed_at = ${input.now} WHERE code_hash = ${codeHash} AND consumed_at IS NULL`,
    );

    if (updated.changes !== 1) {
      return { ok: false, status: 401, error: "invalid_grant" };
    }

    if (isUserBlocked(tx, authRow.user_id)) {
      return { ok: false, status: 401, error: "invalid_grant" };
    }

    const userRow = tx.get<{
      id: string;
      name: string;
      email: string;
      github_login: string | null;
    }>(
      sql`SELECT id, name, email, github_login FROM user WHERE id = ${authRow.user_id}`,
    );

    if (userRow === undefined) {
      return { ok: false, status: 401, error: "invalid_grant" };
    }

    const expiresAt = input.now + MOBILE_SESSION_TTL_MS;
    const sessionId = randomUUID();
    const internalSessionToken = randomToken(32);

    tx.run(
      sql`INSERT INTO session (id, token, expires_at, ip_address, user_agent, user_id, created_at, updated_at)
          VALUES (${sessionId}, ${internalSessionToken}, ${expiresAt}, ${input.clientIp}, ${"omnyo-mobile"}, ${authRow.user_id}, ${input.now}, ${input.now})`,
    );

    const mobileSessionId = randomUUID();
    const sessionToken = generateToken(MOBILE_SESSION_TOKEN_PREFIX);
    const tokenHash = sha256HexSync(sessionToken);

    tx.run(
      sql`INSERT INTO relay_mobile_session (id, user_id, session_id, token_hash, device_name, created_at, last_used_at, expires_at, revoked_at)
          VALUES (${mobileSessionId}, ${authRow.user_id}, ${sessionId}, ${tokenHash}, ${deviceName}, ${input.now}, ${input.now}, ${expiresAt}, NULL)`,
    );

    tx.run(
      sql`DELETE FROM session
          WHERE id IN (
            SELECT session_id FROM relay_mobile_session
            WHERE user_id = ${authRow.user_id}
              AND revoked_at IS NULL
              AND id NOT IN (
                SELECT id FROM relay_mobile_session
                WHERE user_id = ${authRow.user_id} AND revoked_at IS NULL
                ORDER BY created_at DESC, rowid DESC
                LIMIT ${MAX_MOBILE_SESSIONS_PER_USER}
              )
          )`,
    );

    tx.insert(auditLog)
      .values({
        id: randomUUID(),
        userId: authRow.user_id,
        action: MOBILE_SIGNED_IN_ACTION,
        detail: JSON.stringify({ mobileSessionId, deviceName }),
        ipAddress: input.clientIp,
        createdAt: new Date(input.now),
      })
      .run();

    return {
      ok: true,
      sessionId: mobileSessionId,
      sessionToken,
      expiresAt,
      user: {
        id: userRow.id,
        name: userRow.name,
        email: userRow.email,
        githubLogin: userRow.github_login,
      },
    };
  });
}

/** Validates a mobile bearer token and slides expiry once past the daily renewal interval. */
export function resolveMobileSession(
  db: RelayDb,
  rawToken: string,
  now: number,
): ResolvedMobileSession | null {
  const token = rawToken.trim();

  if (!token.startsWith(MOBILE_SESSION_TOKEN_PREFIX)) return null;

  const tokenHash = sha256HexSync(token);

  const row = db.get<{
    id: string;
    user_id: string;
    session_id: string;
    last_used_at: number;
    expires_at: number;
  }>(
    sql`SELECT ms.id, ms.user_id, ms.session_id, ms.last_used_at, ms.expires_at
        FROM relay_mobile_session ms
        INNER JOIN session s ON s.id = ms.session_id
        WHERE ms.token_hash = ${tokenHash}
          AND ms.revoked_at IS NULL
          AND ms.expires_at > ${now}
          AND s.expires_at > ${now}`,
  );

  if (row === undefined || isUserBlocked(db, row.user_id)) return null;

  if (now - row.last_used_at >= MOBILE_SESSION_RENEW_AFTER_MS) {
    const nextExpiresAt = now + MOBILE_SESSION_TTL_MS;

    db.transaction((tx) => {
      tx.run(
        sql`UPDATE relay_mobile_session
            SET last_used_at = ${now}, expires_at = ${nextExpiresAt}
            WHERE id = ${row.id} AND revoked_at IS NULL`,
      );
      tx.run(
        sql`UPDATE session
            SET expires_at = ${nextExpiresAt}, updated_at = ${now}
            WHERE id = ${row.session_id} AND expires_at > ${now}`,
      );
    });

    return {
      id: row.id,
      userId: row.user_id,
      sessionId: row.session_id,
      expiresAt: nextExpiresAt,
    };
  }

  return {
    id: row.id,
    userId: row.user_id,
    sessionId: row.session_id,
    expiresAt: row.expires_at,
  };
}

function revokeMobileSessionRow(
  db: RelayDb,
  row: { id: string; session_id: string } | undefined,
  now: number,
): boolean {
  if (row === undefined) return false;

  return db.transaction((tx) => {
    tx.run(
      sql`UPDATE relay_mobile_session SET revoked_at = ${now} WHERE id = ${row.id} AND revoked_at IS NULL`,
    );

    return (
      tx.run(sql`DELETE FROM session WHERE id = ${row.session_id}`).changes > 0
    );
  });
}

/** Revokes the live mobile session matching the presented bearer token. */
export function revokeMobileSessionByToken(
  db: RelayDb,
  rawToken: string,
  now: number,
): boolean {
  const token = rawToken.trim();

  if (!token.startsWith(MOBILE_SESSION_TOKEN_PREFIX)) return false;

  const tokenHash = sha256HexSync(token);

  const row = db.get<{ id: string; session_id: string }>(
    sql`SELECT ms.id, ms.session_id
        FROM relay_mobile_session ms
        INNER JOIN session s ON s.id = ms.session_id
        WHERE ms.token_hash = ${tokenHash}
          AND ms.revoked_at IS NULL
          AND ms.expires_at > ${now}
          AND s.expires_at > ${now}`,
  );

  return revokeMobileSessionRow(db, row, now);
}

/** Revokes a user-owned mobile session by ID from the dashboard. */
export function revokeMobileSessionById(
  db: RelayDb,
  userId: string,
  mobileSessionId: string,
  now: number,
): boolean {
  const row = db.get<{ id: string; session_id: string }>(
    sql`SELECT id, session_id
        FROM relay_mobile_session
        WHERE id = ${mobileSessionId} AND user_id = ${userId} AND revoked_at IS NULL`,
  );

  return revokeMobileSessionRow(db, row, now);
}

/** Lists active signed-in mobile app sessions for the account dashboard. */
export async function listActiveMobileSessions(
  db: Pick<ConnectDb, "all">,
  userId: string,
  now: number,
): Promise<MobileSessionSummary[]> {
  return await db.all<MobileSessionSummary>(
    sql`SELECT ms.id, ms.device_name AS deviceName, ms.created_at AS createdAt, ms.last_used_at AS lastUsedAt, ms.expires_at AS expiresAt
        FROM relay_mobile_session ms
        INNER JOIN session s ON s.id = ms.session_id
        WHERE ms.user_id = ${userId}
          AND ms.revoked_at IS NULL
          AND ms.expires_at > ${now}
          AND s.expires_at > ${now}
        ORDER BY ms.last_used_at DESC, ms.created_at DESC`,
  );
}
