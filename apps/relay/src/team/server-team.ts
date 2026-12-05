import type { WorkspaceRole } from "@omnyo/domain";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import {
  isLive,
  SERVER_OFFLINE_AFTER_MS,
  sha256HexSync,
  type ConnectDb,
  type TunnelConnectedLookup,
} from "../connect-db/index.js";
import type { RelayDb } from "../db.js";
import { isUserBlocked } from "../user-blocks.js";
import { normalizeVerifiedEmail } from "../auth/verified-email.js";
import { readCookie } from "../gate/cookies.js";
import {
  derivePurposeKey,
  randomToken,
  signToken,
  verifyToken,
} from "../gate/signed-token.js";

export const INVITE_CODE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const PENDING_INVITE_TTL_MS = 30 * 60 * 1000;

export const PENDING_INVITE_KEY_LABEL = "omnyo-relay pending-invite v1";

export const SECURE_PENDING_INVITE_COOKIE = "__Host-omnyo_pending_invite";

export const LOCAL_PENDING_INVITE_COOKIE = "omnyo_pending_invite";

type RelaySqlDb = Pick<RelayDb, "get" | "all" | "run" | "transaction">;

type TeamMutation =
  | { action: "invite"; role: "member" | "admin" }
  | { action: "revoke-invite"; inviteId: string }
  | { action: "role" | "revoke" | "profile" | "mobile-code"; userId: string };

export function withVerifiedTeamActor<T>(
  db: RelaySqlDb,
  input: {
    serverId: string;
    actorUserId: string;
    credential: string;
  } & TeamMutation,
  mutate: (tx: RelaySqlDb, actor: { userId: string; role: WorkspaceRole }) => T,
): { ok: true; value: T } | { ok: false; error: "forbidden"; status: 403 } {
  return db.transaction((tx) => {
    const srv = tx.get<{ user_id: string } | undefined>(
      sql`SELECT user_id FROM server WHERE id = ${input.serverId}
          AND credential_hash = ${sha256HexSync(input.credential)} AND revoked_at IS NULL`,
    );

    if (srv === undefined || isUserBlocked(tx, input.actorUserId)) {
      return { ok: false, error: "forbidden", status: 403 };
    }

    const role =
      srv.user_id === input.actorUserId
        ? "owner"
        : activeServerMemberRole(tx, input.serverId, input.actorUserId);

    if (role === null) return { ok: false, error: "forbidden", status: 403 };
    let allowed = role === "owner";

    if (input.action === "invite") {
      allowed ||= role === "admin" && input.role === "member";
    } else if (input.action === "revoke-invite") {
      const invite = tx.get<{ role: string } | undefined>(
        sql`SELECT role FROM server_invite WHERE id = ${input.inviteId} AND server_id = ${input.serverId}`,
      );

      allowed ||= role === "admin" && invite?.role === "member";
    } else if (input.action === "profile" || input.action === "mobile-code") {
      allowed = input.userId === input.actorUserId;
    } else if (input.action !== "role") {
      const targetRole =
        input.action === "revoke"
          ? (tx.get<{ role: "admin" | "member" } | undefined>(
              sql`SELECT role FROM server_member WHERE server_id = ${input.serverId} AND user_id = ${input.userId}`,
            )?.role ?? null)
          : activeServerMemberRole(tx, input.serverId, input.userId);

      allowed ||= role === "admin" && targetRole === "member";
    }

    if (!allowed) return { ok: false, error: "forbidden", status: 403 };

    return { ok: true, value: mutate(tx, { userId: input.actorUserId, role }) };
  });
}

export function hasVerifiedInviteEmail(
  db: Pick<RelayDb, "get">,
  userId: string,
  email: string,
): boolean {
  return (
    db.get(
      sql`SELECT 1 FROM verified_email WHERE user_id = ${userId} AND email = ${email.trim().toLowerCase()} LIMIT 1`,
    ) !== undefined
  );
}

function inviteCreatorIsAuthorized(
  db: RelaySqlDb,
  invite: {
    server_id: string;
    created_by_user_id: string;
    created_by_membership_generation: number | null;
    role: "admin" | "member";
  },
): boolean {
  if (isUserBlocked(db, invite.created_by_user_id)) return false;

  const owner = db.get(
    sql`SELECT 1 FROM server WHERE id = ${invite.server_id} AND user_id = ${invite.created_by_user_id} AND revoked_at IS NULL`,
  );

  if (owner !== undefined) return true;

  return (
    invite.role === "member" &&
    db.get(sql`SELECT 1 FROM server_member WHERE server_id = ${invite.server_id}
    AND user_id = ${invite.created_by_user_id} AND role = 'admin' AND revoked_at IS NULL
    AND membership_generation = ${invite.created_by_membership_generation}`) !==
      undefined
  );
}

export function pendingInviteCookieName(appUrl: string): string {
  return new URL(appUrl).protocol === "https:"
    ? SECURE_PENDING_INVITE_COOKIE
    : LOCAL_PENDING_INVITE_COOKIE;
}

const pendingInvitePayloadSchema = z.object({
  typ: z.literal("pending-invite"),
  codeHash: z.string().regex(/^[0-9a-f]{64}$/u),
  exp: z.number().int(),
});

export function createPendingInviteCookie(
  secret: string,
  code: string,
  appUrl: string,
  now: number,
): string {
  const key = derivePurposeKey(secret, PENDING_INVITE_KEY_LABEL);
  const name = pendingInviteCookieName(appUrl);
  const secure = new URL(appUrl).protocol === "https:";
  const expiresAt = now + PENDING_INVITE_TTL_MS;

  const token = signToken(key, {
    typ: "pending-invite",
    codeHash: sha256HexSync(code.trim()),
    exp: expiresAt,
  });

  return [
    `${name}=${token}`,
    "Path=/",
    `Expires=${new Date(expiresAt).toUTCString()}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function expiredPendingInviteCookie(appUrl: string): string {
  const name = pendingInviteCookieName(appUrl);
  const secure = new URL(appUrl).protocol === "https:";

  return [
    `${name}=`,
    "Path=/",
    "Max-Age=0",
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
}

export function hasValidPendingInviteCookie(
  headers: Headers | null | undefined,
  db: RelaySqlDb,
  secret: string,
  appUrl: string,
  now: number,
  githubLogin?: string | null,
): boolean {
  if (headers == null) return false;
  const cookieHeader = headers.get("cookie");
  const token = readCookie(cookieHeader, pendingInviteCookieName(appUrl));

  if (token === null) return false;
  const key = derivePurposeKey(secret, PENDING_INVITE_KEY_LABEL);
  const payload = verifyToken(key, token, pendingInvitePayloadSchema);

  if (payload === null || payload.exp <= now) return false;

  const row = db.get<
    | {
        id: string;
        expected_github_login: string | null;
        server_id: string;
        created_by_user_id: string;
        created_by_membership_generation: number | null;
        role: "member" | "admin";
      }
    | undefined
  >(
    sql`SELECT id, expected_github_login, server_id, created_by_user_id, created_by_membership_generation, role FROM server_invite WHERE code_hash = ${payload.codeHash} AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > ${now} LIMIT 1`,
  );

  if (row === undefined || !inviteCreatorIsAuthorized(db, row)) return false;

  if (
    githubLogin !== undefined &&
    row.expected_github_login !== null &&
    row.expected_github_login.toLowerCase() !==
      (githubLogin ?? "").trim().toLowerCase()
  ) {
    return false;
  }

  return true;
}

export function activeServerMemberRole(
  db: Pick<RelayDb, "get">,
  serverId: string,
  userId: string,
): "member" | "admin" | null {
  const row = db.get<{ role: string } | undefined>(
    sql`SELECT role FROM server_member WHERE server_id = ${serverId} AND user_id = ${userId} AND revoked_at IS NULL`,
  );

  return row?.role === "admin" || row?.role === "member" ? row.role : null;
}

export function isActiveServerMember(
  db: Pick<RelayDb, "get">,
  serverId: string,
  userId: string,
): boolean {
  return activeServerMemberRole(db, serverId, userId) !== null;
}

export function hasAnyActiveServerMembership(
  db: Pick<RelayDb, "get">,
  userId: string,
): boolean {
  return (
    db.get<{ present: number } | undefined>(
      sql`SELECT 1 AS present FROM server_member sm INNER JOIN server s ON s.id = sm.server_id WHERE sm.user_id = ${userId} AND sm.revoked_at IS NULL AND s.revoked_at IS NULL LIMIT 1`,
    ) !== undefined
  );
}

export function isActiveMemberByGitHubId(
  db: Pick<RelayDb, "get">,
  githubId: string,
): boolean {
  return (
    db.get<{ present: number } | undefined>(
      sql`SELECT 1 AS present FROM account a INNER JOIN server_member sm ON sm.user_id = a.user_id INNER JOIN server s ON s.id = sm.server_id WHERE a.provider_id = 'github' AND a.account_id = ${githubId} AND sm.revoked_at IS NULL AND s.revoked_at IS NULL LIMIT 1`,
    ) !== undefined
  );
}

export interface MemberServerListing {
  handle: string;
  name: string;
  live: boolean;
  role?: "admin" | "member";
}

export async function listActiveMemberServers(
  db: ConnectDb,
  userId: string,
  now: number,
  tunnelConnected: TunnelConnectedLookup | null,
  boundServerId: string | null = null,
): Promise<MemberServerListing[]> {
  const rows = await db.all<{
    id: string;
    subdomain: string;
    name: string;
    lastSeenAt: number | null;
    role: "admin" | "member";
    credentialHash: string | null;
    revokedAt: number | null;
  }>(
    sql`SELECT sm.role, s.id, s.subdomain, s.name, s.last_seen_at AS lastSeenAt, s.credential_hash AS credentialHash, s.revoked_at AS revokedAt
        FROM server_member sm
        INNER JOIN server s ON s.id = sm.server_id
        WHERE sm.user_id = ${userId} AND sm.revoked_at IS NULL AND s.revoked_at IS NULL`,
  );

  const filtered =
    boundServerId === null
      ? rows
      : rows.filter((row) => row.id === boundServerId);

  return Promise.all(
    filtered.map(async (row) => {
      const handle = row.subdomain;
      const trimmed = row.name.trim();
      const connected = row.credentialHash != null && row.revokedAt == null;

      const live =
        connected &&
        isLive({
          lastSeenMs: row.lastSeenAt,
          now,
          offlineAfterMs: SERVER_OFFLINE_AFTER_MS,
          tunnelConnected:
            tunnelConnected === null ? null : await tunnelConnected(handle),
        });

      return {
        handle,
        name: trimmed.length > 0 ? trimmed : handle,
        live,
        role: row.role,
      };
    }),
  );
}

export interface ServerTeamMemberSummary {
  userId: string;
  role: WorkspaceRole;
  githubLogin: string | null;
  displayName: string;
  handle: string;
  avatarUrl: string | null;
  joinedAt: number;
  membershipGeneration: number;
}

export interface ServerInviteSummary {
  id: string;
  expectedGithubLogin: string | null;
  expectedEmail: string | null;
  role: "member" | "admin";
  deliveryStatus: "not-requested" | "pending" | "sent" | "failed";
  note: string | null;
  createdAt: number;
  expiresAt: number;
  acceptedByUserId: string | null;
  acceptedAt: number | null;
  revokedAt: number | null;
}

export interface ServerTeamSnapshot {
  serverId: string;
  subdomain: string;
  members: ServerTeamMemberSummary[];
  invites: ServerInviteSummary[];
}

export function getServerTeamSnapshot(
  db: RelaySqlDb,
  serverId: string,
): ServerTeamSnapshot | null {
  const srv = db.get<
    | {
        id: string;
        subdomain: string;
        user_id: string;
        created_at: number;
        owner_name: string;
        owner_login: string | null;
        owner_image: string | null;
        owner_handle: string | null;
      }
    | undefined
  >(
    sql`SELECT s.id, s.subdomain, s.user_id, s.created_at, u.name AS owner_name, u.github_login AS owner_login, u.image AS owner_image, p.handle AS owner_handle
        FROM server s
        INNER JOIN user u ON u.id = s.user_id
        LEFT JOIN profile p ON p.user_id = s.user_id
        WHERE s.id = ${serverId} AND s.revoked_at IS NULL
        LIMIT 1`,
  );

  if (srv === undefined) return null;

  const ownerHandle =
    srv.owner_login ?? srv.owner_handle ?? srv.subdomain ?? "owner";

  const ownerDisplayName = srv.owner_name.trim() || ownerHandle;

  const memberRows = db.all<{
    user_id: string;
    display_name: string | null;
    handle: string | null;
    joined_at: number;
    github_login: string | null;
    role: "admin" | "member";
    membership_generation: number;
    user_name: string;
    user_image: string | null;
  }>(
    sql`SELECT sm.role, sm.membership_generation, sm.user_id, sm.display_name, sm.handle, sm.joined_at, u.github_login, u.name AS user_name, u.image AS user_image
        FROM server_member sm
        INNER JOIN user u ON u.id = sm.user_id
        WHERE sm.server_id = ${serverId} AND sm.revoked_at IS NULL
        ORDER BY sm.joined_at ASC, sm.user_id ASC`,
  );

  const inviteRows = db.all<{
    id: string;
    expected_github_login: string | null;
    expected_email: string | null;
    role: "member" | "admin";
    delivery_status: ServerInviteSummary["deliveryStatus"];
    note: string | null;
    created_at: number;
    expires_at: number;
    accepted_by_user_id: string | null;
    accepted_at: number | null;
    revoked_at: number | null;
  }>(
    sql`SELECT id, expected_github_login, expected_email, role, delivery_status, note, created_at, expires_at, accepted_by_user_id, accepted_at, revoked_at
        FROM server_invite
        WHERE server_id = ${serverId}
        ORDER BY created_at DESC, id ASC`,
  );

  return {
    serverId: srv.id,
    subdomain: srv.subdomain,
    members: [
      {
        userId: srv.user_id,
        role: "owner",
        githubLogin: srv.owner_login,
        displayName: ownerDisplayName,
        handle: ownerHandle,
        avatarUrl: srv.owner_image,
        joinedAt: srv.created_at,
        membershipGeneration: 0,
      },
      ...memberRows.map((row) => {
        const handle = normalizeMemberHandle(
          row.handle ?? row.github_login,
          row.user_id,
        );

        return {
          userId: row.user_id,
          role: row.role,
          githubLogin: row.github_login,
          displayName:
            row.display_name?.trim() || row.user_name.trim() || handle,
          handle,
          avatarUrl: row.user_image,
          joinedAt: row.joined_at,
          membershipGeneration: row.membership_generation,
        };
      }),
    ],
    invites: inviteRows.map((row) => ({
      id: row.id,
      expectedGithubLogin: row.expected_github_login,
      expectedEmail: row.expected_email,
      role: row.role,
      deliveryStatus: row.delivery_status,
      note: row.note,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      acceptedByUserId: row.accepted_by_user_id,
      acceptedAt: row.accepted_at,
      revokedAt: row.revoked_at,
    })),
  };
}

export function normalizeMemberHandle(
  raw: string | null | undefined,
  fallbackId: string,
): string {
  const cleaned = (raw ?? "")
    .trim()
    .replace(/^@+/u, "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);

  if (cleaned.length > 0 && /^[a-z0-9]/u.test(cleaned)) return cleaned;

  return `member-${fallbackId.slice(0, 6).toLowerCase()}`;
}

export function validateMemberHandle(
  raw: string,
): { ok: true; handle: string } | { ok: false; error: "invalid-handle" } {
  const cleaned = raw.trim().replace(/^@+/u, "").toLowerCase();

  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/u.test(cleaned)) {
    return { ok: false, error: "invalid-handle" };
  }

  return { ok: true, handle: cleaned };
}

function isHandleTakenOnServer(
  db: Pick<RelaySqlDb, "get">,
  serverId: string,
  handle: string,
  excludeUserId: string,
): boolean {
  const ownerRow = db.get<
    | {
        user_id: string;
        subdomain: string;
        owner_login: string | null;
        owner_handle: string | null;
      }
    | undefined
  >(
    sql`SELECT s.user_id, s.subdomain, u.github_login AS owner_login, p.handle AS owner_handle
        FROM server s
        INNER JOIN user u ON u.id = s.user_id
        LEFT JOIN profile p ON p.user_id = s.user_id
        WHERE s.id = ${serverId}
        LIMIT 1`,
  );

  if (ownerRow !== undefined && ownerRow.user_id !== excludeUserId) {
    const ownerHandle = normalizeMemberHandle(
      ownerRow.owner_login ?? ownerRow.owner_handle ?? ownerRow.subdomain,
      ownerRow.user_id,
    );

    if (ownerHandle.toLowerCase() === handle.toLowerCase()) return true;
  }

  const existingMember = db.get<{ user_id: string } | undefined>(
    sql`SELECT user_id
        FROM server_member
        WHERE server_id = ${serverId}
          AND revoked_at IS NULL
          AND LOWER(handle) = ${handle.toLowerCase()}
          AND user_id <> ${excludeUserId}
        LIMIT 1`,
  );

  return existingMember !== undefined;
}

function normalizeOptionalLogin(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value.trim().replace(/^@+/u, "");

  return cleaned.length > 0 ? cleaned : null;
}

function normalizeOptionalNote(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().slice(0, 200);

  return trimmed.length > 0 ? trimmed : null;
}

export interface CreatedServerInvite {
  id: string;
  code: string;
  inviteUrl: string;
  expiresAt: number;
  expectedGithubLogin: string | null;
  expectedEmail: string | null;
  role: "member" | "admin";
  deliveryStatus: ServerInviteSummary["deliveryStatus"];
  note: string | null;
}

export function createServerInvite(
  db: RelaySqlDb,
  input: {
    serverId: string;
    createdByUserId: string;
    expectedGithubLogin?: string | null;
    expectedEmail?: string | null;
    role?: "member" | "admin";
    note?: string | null;
    appUrl: string;
    now: number;
    ttlMs?: number;
  },
): CreatedServerInvite {
  const id = randomUUID();
  const code = randomToken(24);
  const codeHash = sha256HexSync(code);
  const expectedGithubLogin = normalizeOptionalLogin(input.expectedGithubLogin);

  const expectedEmail =
    input.expectedEmail == null
      ? null
      : normalizeVerifiedEmail(input.expectedEmail);

  if (input.expectedEmail != null && expectedEmail === null)
    throw new Error("A real invitation email address is required");

  const role = input.role ?? "member";

  const generation =
    db.get<{ membership_generation: number } | undefined>(
      sql`SELECT membership_generation FROM server_member WHERE server_id = ${input.serverId} AND user_id = ${input.createdByUserId} AND revoked_at IS NULL`,
    )?.membership_generation ?? null;

  if (
    !inviteCreatorIsAuthorized(db, {
      server_id: input.serverId,
      created_by_user_id: input.createdByUserId,
      created_by_membership_generation: generation,
      role,
    })
  ) {
    throw new Error("Invite creator is not authorized");
  }

  const note = normalizeOptionalNote(input.note);
  const ttl = input.ttlMs ?? INVITE_CODE_TTL_MS;
  const expiresAt = input.now + ttl;
  const appOrigin = new URL(input.appUrl).origin;

  db.run(
    sql`INSERT INTO server_invite (id, server_id, code_hash, expected_github_login, expected_email, role, created_by_membership_generation, delivery_status, note, created_by_user_id, created_at, expires_at, accepted_by_user_id, accepted_at, revoked_at)
        VALUES (${id}, ${input.serverId}, ${codeHash}, ${expectedGithubLogin}, ${expectedEmail}, ${role}, ${generation}, ${expectedEmail === null ? "not-requested" : "pending"}, ${note}, ${input.createdByUserId}, ${input.now}, ${expiresAt}, ${null}, ${null}, ${null})`,
  );

  return {
    id,
    code,
    inviteUrl: `${appOrigin}/join/${code}`,
    expiresAt,
    expectedGithubLogin,
    expectedEmail,
    role,
    deliveryStatus: expectedEmail === null ? "not-requested" : "pending",
    note,
  };
}

export interface PendingInviteView {
  inviteId: string;
  serverId: string;
  serverName: string;
  subdomain: string;
  ownerUserId: string;
  ownerName: string;
  ownerGithubLogin: string | null;
  inviterName: string;
  inviterGithubLogin: string | null;
  expectedGithubLogin: string | null;
  expectedEmail: string | null;
  role: "member" | "admin";
  note: string | null;
  expiresAt: number;
}

export type PendingInviteLookupResult =
  | { kind: "valid"; invite: PendingInviteView }
  | { kind: "invalid" | "expired" | "used" | "revoked" };

export function lookupPendingInviteByCode(
  db: RelaySqlDb,
  code: string,
  now: number,
): PendingInviteLookupResult {
  const trimmed = code.trim();

  if (trimmed === "") return { kind: "invalid" };
  const codeHash = sha256HexSync(trimmed);

  const row = db.get<
    | {
        id: string;
        server_id: string;
        expected_github_login: string | null;
        expected_email: string | null;
        role: "member" | "admin";
        created_by_user_id: string;
        created_by_membership_generation: number | null;
        note: string | null;
        expires_at: number;
        accepted_at: number | null;
        revoked_at: number | null;
        server_name: string;
        subdomain: string;
        owner_user_id: string;
        owner_name: string;
        owner_login: string | null;
        inviter_name: string;
        inviter_login: string | null;
        server_revoked_at: number | null;
      }
    | undefined
  >(
    sql`SELECT si.id, si.server_id, si.expected_github_login, si.expected_email, si.role, si.created_by_user_id, si.created_by_membership_generation, si.note, si.expires_at, si.accepted_at, si.revoked_at,
               s.name AS server_name, s.subdomain, s.user_id AS owner_user_id, s.revoked_at AS server_revoked_at,
               u.name AS owner_name, u.github_login AS owner_login,
               inviter.name AS inviter_name, inviter.github_login AS inviter_login
        FROM server_invite si
        INNER JOIN server s ON s.id = si.server_id
        INNER JOIN user u ON u.id = s.user_id
        INNER JOIN user inviter ON inviter.id = si.created_by_user_id
        WHERE si.code_hash = ${codeHash}
        LIMIT 1`,
  );

  if (row === undefined || row.server_revoked_at !== null) {
    return { kind: "invalid" };
  }

  if (row.revoked_at !== null) return { kind: "revoked" };

  if (!inviteCreatorIsAuthorized(db, row)) return { kind: "revoked" };

  if (row.accepted_at !== null) return { kind: "used" };

  if (row.expires_at <= now) return { kind: "expired" };

  const serverLabel =
    row.server_name.trim() !== "" && row.server_name.trim() !== "default"
      ? row.server_name.trim()
      : row.subdomain;

  return {
    kind: "valid",
    invite: {
      inviteId: row.id,
      serverId: row.server_id,
      serverName: serverLabel,
      subdomain: row.subdomain,
      ownerUserId: row.owner_user_id,
      ownerName: row.owner_name,
      ownerGithubLogin: row.owner_login,
      inviterName: row.inviter_name,
      inviterGithubLogin: row.inviter_login,
      expectedGithubLogin: row.expected_github_login,
      expectedEmail: row.expected_email,
      role: row.role,
      note: row.note,
      expiresAt: row.expires_at,
    },
  };
}

export type AcceptInviteResult =
  | {
      ok: true;
      serverId: string;
      subdomain: string;
      membershipGeneration: number;
    }
  | {
      ok: false;
      error:
        | "invalid-invite"
        | "revoked"
        | "expired"
        | "already-used"
        | "wrong-github-account"
        | "email-verification-required"
        | "stale-invite"
        | "already-owner"
        | "already-member"
        | "invalid-handle"
        | "handle-taken";
      serverName?: string;
      expectedGithubLogin?: string | null;
      expectedEmail?: string;
      subdomain?: string;
    };

export function acceptServerInviteAtomic(
  db: RelaySqlDb,
  input: {
    code: string;
    userId: string;
    githubLogin: string | null;
    displayName: string;
    handle: string;
    now: number;
  },
): AcceptInviteResult {
  const trimmed = input.code.trim();

  if (trimmed === "") return { ok: false, error: "invalid-invite" };
  const codeHash = sha256HexSync(trimmed);

  return db.transaction((tx): AcceptInviteResult => {
    const existing = tx.get<
      | {
          id: string;
          server_id: string;
          expected_github_login: string | null;
          expected_email: string | null;
          role: "member" | "admin";
          created_at: number;
          created_by_user_id: string;
          created_by_membership_generation: number | null;
          expires_at: number;
          accepted_at: number | null;
          revoked_at: number | null;
          server_name: string;
          subdomain: string;
          owner_user_id: string;
          server_revoked_at: number | null;
        }
      | undefined
    >(
      sql`SELECT si.id, si.server_id, si.expected_github_login, si.expected_email, si.role, si.created_at, si.created_by_user_id, si.created_by_membership_generation, si.expires_at, si.accepted_at, si.revoked_at,
                 s.name AS server_name, s.subdomain, s.user_id AS owner_user_id, s.revoked_at AS server_revoked_at
          FROM server_invite si
          INNER JOIN server s ON s.id = si.server_id
          WHERE si.code_hash = ${codeHash}
          LIMIT 1`,
    );

    if (existing === undefined || existing.server_revoked_at !== null) {
      return { ok: false, error: "invalid-invite" };
    }

    if (existing.revoked_at !== null) {
      return { ok: false, error: "revoked" };
    }

    if (
      isUserBlocked(tx, input.userId) ||
      !inviteCreatorIsAuthorized(tx, existing)
    ) {
      return { ok: false, error: "revoked" };
    }

    if (existing.owner_user_id === input.userId) {
      return {
        ok: false,
        error: "already-owner",
        subdomain: existing.subdomain,
      };
    }

    if (existing.accepted_at !== null) {
      return { ok: false, error: "already-used" };
    }

    if (existing.expires_at <= input.now) {
      return { ok: false, error: "expired" };
    }

    const priorMembership = tx.get<
      { revoked_at: number | null; membership_generation: number } | undefined
    >(
      sql`SELECT revoked_at, membership_generation FROM server_member WHERE server_id = ${existing.server_id} AND user_id = ${input.userId}`,
    );

    if (
      priorMembership?.revoked_at != null &&
      existing.created_at <= priorMembership.revoked_at
    ) {
      return { ok: false, error: "stale-invite" };
    }

    if (isActiveServerMember(tx, existing.server_id, input.userId)) {
      return {
        ok: false,
        error: "already-member",
        subdomain: existing.subdomain,
      };
    }

    const serverLabel =
      existing.server_name.trim() !== "" &&
      existing.server_name.trim() !== "default"
        ? existing.server_name.trim()
        : existing.subdomain;

    if (
      existing.expected_email !== null &&
      !hasVerifiedInviteEmail(tx, input.userId, existing.expected_email)
    ) {
      return {
        ok: false,
        error: "email-verification-required",
        expectedEmail: existing.expected_email,
        serverName: serverLabel,
      };
    }

    if (
      existing.expected_github_login !== null &&
      existing.expected_github_login.toLowerCase() !==
        (input.githubLogin ?? "").trim().toLowerCase()
    ) {
      return {
        ok: false,
        error: "wrong-github-account",
        serverName: serverLabel,
        expectedGithubLogin: existing.expected_github_login,
      };
    }

    const handleCheck = validateMemberHandle(input.handle);

    if (!handleCheck.ok) {
      return {
        ok: false,
        error: "invalid-handle",
        serverName: serverLabel,
        subdomain: existing.subdomain,
      };
    }

    if (
      isHandleTakenOnServer(
        tx,
        existing.server_id,
        handleCheck.handle,
        input.userId,
      )
    ) {
      return {
        ok: false,
        error: "handle-taken",
        serverName: serverLabel,
        subdomain: existing.subdomain,
      };
    }

    const updated = tx.get<
      { server_id: string; created_by_user_id: string } | undefined
    >(
      sql`UPDATE server_invite
          SET accepted_by_user_id = ${input.userId}, accepted_at = ${input.now}
          WHERE code_hash = ${codeHash}
            AND accepted_at IS NULL
            AND revoked_at IS NULL
            AND expires_at > ${input.now}
          RETURNING server_id, created_by_user_id`,
    );

    if (updated === undefined) {
      return { ok: false, error: "already-used" };
    }

    const cleanDisplayName =
      input.displayName.trim().slice(0, 80) ||
      input.githubLogin ||
      handleCheck.handle;

    const membershipGeneration = Math.max(
      input.now,
      (priorMembership?.membership_generation ?? 0) + 1,
    );

    tx.run(
      sql`INSERT INTO server_member (server_id, user_id, role, invited_by_user_id, display_name, handle, joined_at, revoked_at, membership_generation)
          VALUES (${updated.server_id}, ${input.userId}, ${existing.role}, ${updated.created_by_user_id}, ${cleanDisplayName}, ${handleCheck.handle}, ${input.now}, NULL, ${membershipGeneration})
          ON CONFLICT(server_id, user_id) DO UPDATE SET
            revoked_at = NULL,
            role = excluded.role,
            invited_by_user_id = excluded.invited_by_user_id,
            display_name = excluded.display_name,
            handle = excluded.handle,
            joined_at = excluded.joined_at,
            membership_generation = excluded.membership_generation`,
    );

    return {
      ok: true,
      serverId: updated.server_id,
      subdomain: existing.subdomain,
      membershipGeneration,
    };
  });
}

export function revokeServerInvite(
  db: RelaySqlDb,
  serverId: string,
  inviteId: string,
  now: number,
): boolean {
  const changes = db.run(
    sql`UPDATE server_invite
        SET revoked_at = ${now}
        WHERE id = ${inviteId}
          AND server_id = ${serverId}
          AND revoked_at IS NULL
          AND accepted_at IS NULL`,
  ).changes;

  return changes > 0;
}

export interface RevokedMemberResult {
  revoked: boolean;
  revokedMachineIds: string[];
  membershipGeneration?: number;
  error?: "membership-changed";
}

export function updateServerMemberRole(
  db: RelaySqlDb,
  serverId: string,
  userId: string,
  role: "member" | "admin",
  expectedMembershipGeneration: number,
  now: number,
):
  | { ok: true; membershipGeneration: number }
  | { ok: false; error: "not-found" | "membership-changed" } {
  const member = db.get<
    { membership_generation: number; role: string } | undefined
  >(
    sql`SELECT membership_generation, role FROM server_member WHERE server_id = ${serverId} AND user_id = ${userId} AND revoked_at IS NULL`,
  );

  if (member === undefined) return { ok: false, error: "not-found" };

  if (member.membership_generation !== expectedMembershipGeneration)
    return { ok: false, error: "membership-changed" };
  db.run(
    sql`UPDATE server_member SET role = ${role} WHERE server_id = ${serverId} AND user_id = ${userId} AND revoked_at IS NULL`,
  );

  if (member.role !== role)
    db.run(
      sql`UPDATE server_invite SET revoked_at = ${now} WHERE server_id = ${serverId} AND created_by_user_id = ${userId} AND accepted_at IS NULL AND revoked_at IS NULL`,
    );

  return { ok: true, membershipGeneration: member.membership_generation };
}

export function revokeServerMember(
  db: RelaySqlDb,
  serverId: string,
  userId: string,
  now: number,
  expectedMembershipGeneration: number,
): RevokedMemberResult {
  return db.transaction((tx) => {
    const member = tx.get<
      { membership_generation: number; revoked_at: number | null } | undefined
    >(
      sql`SELECT membership_generation, revoked_at FROM server_member WHERE server_id = ${serverId} AND user_id = ${userId}`,
    );

    if (member === undefined) return { revoked: false, revokedMachineIds: [] };

    if (member.membership_generation !== expectedMembershipGeneration)
      return {
        revoked: false,
        revokedMachineIds: [],
        error: "membership-changed",
      };

    const memberChanges = tx.run(
      sql`UPDATE server_member
          SET revoked_at = ${now}
          WHERE server_id = ${serverId}
            AND user_id = ${userId}
            AND revoked_at IS NULL`,
    ).changes;

    if (memberChanges === 0) {
      const revokedMachines = tx.all<{
        id: string;
      }>(sql`SELECT m.id FROM machine m
        INNER JOIN relay_machine_server rms ON rms.machine_id = m.id
        WHERE rms.server_id = ${serverId} AND m.user_id = ${userId}
          AND m.revoked_at = ${member.revoked_at}`);

      return {
        revoked: true,
        revokedMachineIds: revokedMachines.map((machine) => machine.id),
        membershipGeneration: member.membership_generation,
      };
    }

    tx.run(sql`UPDATE server_invite SET revoked_at = ${now}
      WHERE server_id = ${serverId} AND accepted_at IS NULL AND revoked_at IS NULL
      AND (created_by_user_id = ${userId}
        OR LOWER(expected_github_login) IN (SELECT LOWER(github_login) FROM user WHERE id = ${userId})
        OR expected_email IN (SELECT email FROM verified_email WHERE user_id = ${userId}))`);
    tx.run(
      sql`DELETE FROM connect_code WHERE server_id = ${serverId} AND user_id = ${userId} AND purpose = 'machine-pair' AND consumed_at IS NULL`,
    );

    const machines = tx.all<{ id: string }>(
      sql`SELECT m.id
          FROM machine m
          INNER JOIN relay_machine_server rms ON rms.machine_id = m.id
          WHERE rms.server_id = ${serverId}
            AND m.user_id = ${userId}
            AND m.revoked_at IS NULL`,
    );

    const revokedMachineIds: string[] = [];

    for (const row of machines) {
      const updated = tx.run(
        sql`UPDATE machine SET revoked_at = ${now} WHERE id = ${row.id} AND revoked_at IS NULL`,
      ).changes;

      if (updated > 0) revokedMachineIds.push(row.id);
    }

    return {
      revoked: true,
      revokedMachineIds,
      membershipGeneration: member.membership_generation,
    };
  });
}

export function updateMemberProfile(
  db: RelaySqlDb,
  serverId: string,
  userId: string,
  input: { displayName?: string | null; handle?: string | null },
):
  | { ok: true; displayName: string; handle: string }
  | { ok: false; error: "not-a-member" | "invalid-handle" | "handle-taken" } {
  const row = db.get<
    { display_name: string | null; handle: string | null } | undefined
  >(
    sql`SELECT display_name, handle FROM server_member WHERE server_id = ${serverId} AND user_id = ${userId} AND revoked_at IS NULL LIMIT 1`,
  );

  if (row === undefined) return { ok: false, error: "not-a-member" };

  let nextHandle: string;

  if (input.handle !== undefined && input.handle !== null) {
    const validated = validateMemberHandle(input.handle);

    if (!validated.ok) return { ok: false, error: "invalid-handle" };

    if (isHandleTakenOnServer(db, serverId, validated.handle, userId)) {
      return { ok: false, error: "handle-taken" };
    }

    nextHandle = validated.handle;
  } else {
    nextHandle = normalizeMemberHandle(row.handle, userId);
  }

  const nextDisplayName =
    input.displayName !== undefined && input.displayName !== null
      ? input.displayName.trim().slice(0, 80) || row.display_name || nextHandle
      : row.display_name || nextHandle;

  db.run(
    sql`UPDATE server_member
        SET display_name = ${nextDisplayName}, handle = ${nextHandle}
        WHERE server_id = ${serverId} AND user_id = ${userId} AND revoked_at IS NULL`,
  );

  return { ok: true, displayName: nextDisplayName, handle: nextHandle };
}
