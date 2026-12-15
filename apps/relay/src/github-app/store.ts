import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import {
  gitHubWakePageSchema,
  gitHubWakeSignalSchema,
} from "@omnyo/server-contract/github-app";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { RelayDb } from "../db.js";
import { isUserBlocked } from "../user-blocks.js";
import { GitHubAppError, repositorySchema } from "./client.js";

type Db = Pick<RelayDb, "get" | "all" | "run" | "transaction">;

const SETUP_TTL_MS = 15 * 60_000;

export const repositoriesSchema = z
  .array(repositorySchema)
  .min(1)
  .max(100)
  .transform((values) =>
    [...new Set(values.map((value) => value.toLowerCase()))].sort(),
  );

export const hash = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

export function requireAdministrator(
  db: Db,
  serverId: string,
  userId: string,
): void {
  if (
    isUserBlocked(db, userId) ||
    db.get(
      sql`SELECT 1 FROM server s WHERE s.id = ${serverId} AND s.revoked_at IS NULL AND (s.user_id = ${userId} OR EXISTS (SELECT 1 FROM server_member m WHERE m.server_id = s.id AND m.user_id = ${userId} AND m.role = 'admin' AND m.revoked_at IS NULL))`,
    ) === undefined
  )
    throw new GitHubAppError("forbidden", 403);
}

export function linkedGitHubAccount(db: Db, userId: string) {
  const row = db.get<
    { id: string; account_id: string; access_token: string | null } | undefined
  >(
    sql`SELECT id, account_id, access_token FROM account WHERE user_id = ${userId} AND provider_id = 'github' ORDER BY created_at LIMIT 1`,
  );

  const id = row === undefined ? NaN : Number(row.account_id);

  if (!Number.isSafeInteger(id) || id <= 0 || !row?.access_token)
    throw new GitHubAppError("github-sign-in-required", 403);

  return { rowId: row.id, id, accessToken: row.access_token };
}

export function createSetup(
  db: Db,
  input: {
    serverId: string;
    userId: string;
    githubUserId: number;
    repositories: string[];
    now: number;
  },
) {
  const state = randomBytes(32).toString("base64url");
  const expiresAt = input.now + SETUP_TTL_MS;
  db.transaction((tx) => {
    requireAdministrator(tx, input.serverId, input.userId);
    tx.run(
      sql`UPDATE github_app_setup SET consumed_at = ${input.now} WHERE server_id = ${input.serverId} AND consumed_at IS NULL`,
    );
    tx.run(
      sql`INSERT INTO github_app_setup (state_hash, server_id, user_id, github_user_id, repositories, created_at, expires_at) VALUES (${hash(state)}, ${input.serverId}, ${input.userId}, ${input.githubUserId}, ${JSON.stringify(input.repositories)}, ${input.now}, ${expiresAt})`,
    );
  });

  return { state, expiresAt };
}

export interface Setup {
  state_hash: string;
  server_id: string;
  user_id: string;
  github_user_id: number;
  repositories: string;
  installation_id: number | null;
  created_at: number;
  expires_at: number;
  consumed_at: number | null;
  connected_at: number | null;
}

export function getSetup(
  db: Db,
  state: string,
  userId: string,
  now: number,
): Setup {
  if (!/^[a-zA-Z0-9_-]{43}$/u.test(state))
    throw new GitHubAppError("invalid-installation-state", 400);

  const setup = db.get<Setup | undefined>(
    sql`SELECT * FROM github_app_setup WHERE state_hash = ${hash(state)} AND user_id = ${userId}`,
  );

  if (!setup || setup.expires_at <= now)
    throw new GitHubAppError("expired-installation-state", 400);
  requireAdministrator(db, setup.server_id, userId);

  return setup;
}

export function bindSetup(
  db: Db,
  setup: Setup,
  appId: string,
  now: number,
  verified?: {
    githubUserId: number;
    accountId: number;
    accountLogin: string;
    repositories: Array<{ id: number; full_name: string }>;
  },
): boolean {
  if (setup.installation_id === null) return false;
  const installationId = setup.installation_id;

  return db.transaction((tx) => {
    const fresh = tx.get<Setup | undefined>(
      sql`SELECT * FROM github_app_setup WHERE state_hash = ${setup.state_hash} AND user_id = ${setup.user_id}`,
    );

    if (
      !fresh ||
      fresh.expires_at <= now ||
      fresh.server_id !== setup.server_id ||
      fresh.installation_id !== installationId
    )
      throw new GitHubAppError("expired-installation-state", 400);
    setup = fresh;
    requireAdministrator(tx, setup.server_id, setup.user_id);

    if (setup.consumed_at !== null) {
      return (
        setup.connected_at !== null &&
        tx.get(
          sql`SELECT 1 FROM github_app_connection WHERE server_id = ${setup.server_id} AND installation_id = ${installationId}`,
        ) !== undefined
      );
    }

    if (verified) {
      if (verified.githubUserId !== setup.github_user_id)
        throw new GitHubAppError("github-identity-mismatch", 403);

      const prior = tx.get<
        { account_id: number; deleted_at: number | null } | undefined
      >(
        sql`SELECT account_id, deleted_at FROM github_app_installation WHERE installation_id = ${installationId}`,
      );

      if (
        prior &&
        (prior.deleted_at !== null || prior.account_id !== verified.accountId)
      )
        throw new GitHubAppError("github-installation-mismatch", 403);
      tx.run(
        sql`INSERT INTO github_app_installation (installation_id, app_id, account_id, account_login, repositories) VALUES (${installationId}, ${appId}, ${verified.accountId}, ${verified.accountLogin}, ${JSON.stringify(verified.repositories)}) ON CONFLICT(installation_id) DO UPDATE SET account_login = excluded.account_login, disabled_at = NULL, revision = github_app_installation.revision + 1`,
      );
    }

    const proof = verified
      ? {
          account_login: verified.accountLogin,
          repositories: JSON.stringify(verified.repositories),
        }
      : tx.get<{ account_login: string; repositories: string } | undefined>(
          sql`SELECT account_login, repositories FROM github_app_installation WHERE installation_id = ${installationId} AND app_id = ${appId} AND sender_id = ${setup.github_user_id} AND created_event_at >= ${Math.floor(setup.created_at / 1000) * 1000} AND created_event_at < ${setup.expires_at} AND disabled_at IS NULL`,
        );

    if (!proof) return false;

    const repositories = repositoriesSchema.parse(
      JSON.parse(setup.repositories),
    );

    const installed = z
      .array(
        z.object({
          id: z.number().int().positive().safe(),
          full_name: repositorySchema,
        }),
      )
      .parse(JSON.parse(proof.repositories));

    const ids: Record<string, number> = {};

    for (const repository of repositories) {
      const match = installed.find(
        (repo) => repo.full_name.toLowerCase() === repository,
      );

      if (!match) throw new GitHubAppError("github-repository-denied", 403);
      ids[repository] = match.id;
    }

    if (
      repositories.some(
        (name) => name.split("/")[0] !== proof.account_login.toLowerCase(),
      )
    )
      throw new GitHubAppError("github-repository-denied", 403);

    const conflict = tx.get(
      sql`SELECT 1 FROM github_app_connection WHERE installation_id = ${installationId} AND server_id != ${setup.server_id}`,
    );

    if (conflict)
      throw new GitHubAppError("installation-already-connected", 409);
    tx.run(
      sql`INSERT INTO github_app_connection (server_id, installation_id, repositories, repository_ids, configured_by_user_id, updated_at) VALUES (${setup.server_id}, ${installationId}, ${setup.repositories}, ${JSON.stringify(ids)}, ${setup.user_id}, ${now}) ON CONFLICT(server_id) DO UPDATE SET installation_id = excluded.installation_id, repositories = excluded.repositories, repository_ids = excluded.repository_ids, configured_by_user_id = excluded.configured_by_user_id, updated_at = excluded.updated_at, revision = github_app_connection.revision + 1`,
    );
    tx.run(
      sql`UPDATE github_app_setup SET consumed_at = ${now}, connected_at = ${now} WHERE state_hash = ${setup.state_hash} AND consumed_at IS NULL`,
    );

    return true;
  });
}

export interface Connection {
  installation_id: number;
  account_id: number;
  account_login: string;
  repositories: string;
  repository_ids: string;
  disabled_at: number | null;
  deleted_at: number | null;
  revision: number;
  installation_revision: number;
  verified_scope: string | null;
  verified_until: number | null;
}

export function connection(db: Db, serverId: string, appId: string) {
  return db.get<Connection | undefined>(
    sql`SELECT c.installation_id, i.account_id, i.account_login, c.repositories, c.repository_ids, c.verified_scope, c.verified_until, i.disabled_at, i.deleted_at, c.revision, i.revision AS installation_revision FROM github_app_connection c JOIN github_app_installation i ON i.installation_id = c.installation_id WHERE c.server_id = ${serverId} AND i.app_id = ${appId}`,
  );
}

const id = z.number().int().positive().safe();

const webhookSchema = z.object({
  action: z
    .string()
    .max(100)
    .regex(/^[a-z0-9_]+$/u)
    .optional(),
  installation: z.object({
    id,
    app_id: id.optional(),
    created_at: z.iso.datetime({ offset: true }).optional(),
    account: z.object({ id, login: z.string().min(1).max(100) }).optional(),
  }),
  sender: z.object({ id }).optional(),
  repository: z
    .object({ id: id.optional(), full_name: repositorySchema })
    .optional(),
  issue: z.object({ number: id }).optional(),
  comment: z.object({ id, pull_request_review_id: id.optional() }).optional(),
  review: z.object({ id }).optional(),
  workflow_run: z.object({ id, run_attempt: id.optional() }).optional(),
  number: id.optional(),
  pull_request: z
    .object({
      number: id,
      head: z.object({ sha: z.string().regex(/^[a-f0-9]{40,64}$/u) }),
    })
    .optional(),
  deployment: z.object({ id }).optional(),
  repositories_removed: z
    .array(z.object({ full_name: repositorySchema }))
    .max(1000)
    .optional(),
  repositories: z
    .array(z.object({ id, full_name: repositorySchema }))
    .max(1000)
    .optional(),
});

const EVENTS = gitHubWakePageSchema.shape.events.element.shape.event;

interface Stream {
  generation: string;
  high_water: number;
  discarded: number;
}

export function stream(db: Db, appId: string, installation: number) {
  function load() {
    return db.get<Stream | undefined>(
      sql`SELECT * FROM github_app_stream WHERE app_id = ${appId} AND installation_id = ${installation}`,
    );
  }

  const existing = load();

  if (existing) return existing;

  db.run(sql`INSERT OR IGNORE INTO github_app_stream (app_id, installation_id, high_water)
    SELECT ${appId}, ${installation}, coalesce(max(scope_sequence), 0)
    FROM github_app_delivery WHERE app_id = ${appId} AND installation_id = ${installation}`);
  const created = load();

  if (!created) throw new GitHubAppError("github-stream-unavailable", 503);

  return created;
}

const INSTALLATION_ACTIONS = new Set([
  "created",
  "deleted",
  "suspend",
  "unsuspend",
  "new_permissions_accepted",
]);

export function verifyWebhook(
  body: Uint8Array,
  signature: string | null,
  secret: string,
): void {
  if (signature === null || !/^sha256=[a-f0-9]{64}$/u.test(signature))
    throw new GitHubAppError("invalid-webhook-signature", 401);
  const expected = createHmac("sha256", secret).update(body).digest();

  if (!timingSafeEqual(expected, Buffer.from(signature.slice(7), "hex")))
    throw new GitHubAppError("invalid-webhook-signature", 401);
}

export function ingestWebhook(
  db: Db,
  input: {
    body: Uint8Array;
    deliveryId: string;
    event: string;
    appId: string;
    now: number;
  },
) {
  if (
    !/^[a-zA-Z0-9-]{1,100}$/u.test(input.deliveryId) ||
    !EVENTS.safeParse(input.event).success
  )
    throw new GitHubAppError("unsupported-webhook", 400);
  let raw: unknown;

  try {
    raw = JSON.parse(Buffer.from(input.body).toString("utf8"));
  } catch {
    throw new GitHubAppError("invalid-webhook", 400);
  }

  const parsed = webhookSchema.safeParse(raw);

  if (!parsed.success) throw new GitHubAppError("invalid-webhook", 400);
  const data = parsed.data;
  const action = data.action ?? input.event;

  if (
    (data.installation.app_id !== undefined &&
      String(data.installation.app_id) !== input.appId) ||
    (input.event === "workflow_run" && (!data.workflow_run || !data.repository))
  ) {
    throw new GitHubAppError("invalid-webhook", 400);
  }

  if (
    input.event === "installation" &&
    (!INSTALLATION_ACTIONS.has(action) ||
      String(data.installation.app_id) !== input.appId ||
      !data.installation.account ||
      !data.sender ||
      (action === "created" &&
        (!data.installation.created_at ||
          Date.parse(data.installation.created_at) > input.now + 60_000)))
  )
    throw new GitHubAppError("invalid-installation-webhook", 400);

  const signal = JSON.stringify(
    gitHubWakeSignalSchema.parse({
      repositoryId: data.repository?.id,
      number: data.pull_request?.number ?? data.issue?.number ?? data.number,
      headSha: data.pull_request?.head.sha,
      deploymentId: data.deployment?.id,
      commentId: data.comment?.id,
      reviewId: data.review?.id ?? data.comment?.pull_request_review_id,
      workflowRunId: data.workflow_run?.id,
      runAttempt: data.workflow_run?.run_attempt,
    }),
  );

  return db.transaction((tx) => {
    const existing = tx.get<{ body_hash: string; event: string } | undefined>(
      sql`SELECT body_hash, event FROM github_app_delivery WHERE delivery_id = ${input.deliveryId}`,
    );

    if (existing) {
      if (
        existing.body_hash !== hash(input.body) ||
        existing.event !== input.event
      )
        throw new GitHubAppError("webhook-delivery-conflict", 409);

      return { duplicate: true, installationId: data.installation.id };
    }

    stream(tx, input.appId, data.installation.id);

    const counter = tx.get<{
      high_water: number;
    }>(sql`UPDATE github_app_stream SET high_water = high_water + 1
      WHERE app_id = ${input.appId} AND installation_id = ${data.installation.id} RETURNING high_water`);

    const sequence = id.parse(counter?.high_water);

    tx.run(
      sql`INSERT INTO github_app_delivery (app_id, scope_sequence, delivery_id, body_hash, installation_id, event, action, repository, signal, received_at) VALUES (${input.appId}, ${sequence}, ${input.deliveryId}, ${hash(input.body)}, ${data.installation.id}, ${input.event}, ${action}, ${data.repository?.full_name.toLowerCase() ?? null}, ${signal}, ${input.now})`,
    );
    const account = data.installation.account;
    const sender = data.sender;

    if (input.event === "installation" && account && sender) {
      const disabled = action === "deleted" || action === "suspend";
      tx.run(
        sql`INSERT INTO github_app_installation (installation_id, app_id, account_id, account_login, sender_id, created_event_at, repositories, disabled_at, deleted_at) VALUES (${data.installation.id}, ${input.appId}, ${account.id}, ${account.login}, ${action === "created" ? sender.id : null}, ${action === "created" ? Date.parse(data.installation.created_at ?? "") : null}, ${JSON.stringify(data.repositories ?? [])}, ${disabled ? input.now : null}, ${action === "deleted" ? input.now : null}) ON CONFLICT(installation_id) DO UPDATE SET revision = github_app_installation.revision + 1, disabled_at = CASE WHEN ${disabled ? 1 : 0} THEN ${input.now} WHEN ${action} = 'unsuspend' THEN NULL ELSE github_app_installation.disabled_at END, deleted_at = COALESCE(github_app_installation.deleted_at, excluded.deleted_at), repositories = CASE WHEN github_app_installation.sender_id IS NULL THEN excluded.repositories ELSE github_app_installation.repositories END, sender_id = COALESCE(github_app_installation.sender_id, excluded.sender_id), created_event_at = COALESCE(github_app_installation.created_event_at, excluded.created_event_at)`,
      );
    } else if (
      input.event === "installation_repositories" ||
      input.event === "repository"
    ) {
      tx.run(
        sql`UPDATE github_app_installation SET revision = revision + 1 WHERE installation_id = ${data.installation.id}`,
      );
    }

    if (data.repositories_removed?.length) {
      for (const row of tx.all<{ server_id: string; repositories: string }>(
        sql`SELECT server_id, repositories FROM github_app_connection WHERE installation_id = ${data.installation.id}`,
      )) {
        const removed = new Set(
          data.repositories_removed.map((repo) => repo.full_name.toLowerCase()),
        );

        const remaining = z
          .array(repositorySchema)
          .parse(JSON.parse(row.repositories))
          .filter((repo) => !removed.has(repo));

        tx.run(
          sql`UPDATE github_app_connection SET repositories = ${JSON.stringify(remaining)}, revision = revision + 1, updated_at = ${input.now} WHERE server_id = ${row.server_id}`,
        );
      }
    }

    return { duplicate: false, installationId: data.installation.id };
  });
}
