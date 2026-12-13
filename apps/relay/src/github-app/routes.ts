import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import { z } from "zod";
import { readBoundedRequestBody } from "../net/http-helpers.js";
import { createTokenBucketRateLimiter } from "../rate-limit.js";
import {
  gitHubWakePageSchema,
  gitHubWakeSignalSchema,
  gitHubAppTokenRequestSchema as tokenRequestSchema,
} from "@omnyo/server-contract/github-app";
import type { RelayAuthService } from "../auth/auth-service.js";
import { findServerByCredential } from "../account/api.js";
import { htmlPageResponse } from "../account/html.js";
import { serverCredentialFromHeaders } from "../connect-db/index.js";
import type { RelayDb } from "../db.js";
import { accountSameOriginViolation } from "../gate/same-origin.js";
import {
  gitHubAppErrorPage,
  gitHubConnectedPage,
  gitHubConnectPage,
  gitHubPendingPage,
  gitHubVerifyIdentityPage,
} from "./html.js";
import {
  GitHubAppClient,
  GitHubAppError,
  githubAppConfigFromEnv,
  repositorySchema,
} from "./client.js";
import {
  bindSetup,
  connection,
  createSetup,
  getSetup,
  hash,
  stream,
  ingestWebhook,
  linkedGitHubAccount,
  repositoriesSchema,
  requireAdministrator,
  verifyWebhook,
  type Connection,
  type Setup,
} from "./store.js";

const BASE = "/api/v1/github-app";

export const GITHUB_WEBHOOK_PATH = BASE + "/webhook";

const SCOPE_TTL_MS = 5 * 60_000;

function scopeId(row: Connection) {
  return hash(
    JSON.stringify([
      row.installation_id,
      row.account_id,
      row.account_login,
      row.revision,
      row.installation_revision,
      row.repositories,
      row.repository_ids,
    ]),
  );
}

const setupSchema = z.object({
  serverId: z.string().min(1).max(128),
  repositories: repositoriesSchema,
});

const numericId = z.coerce.number().int().positive().safe();

export function createGitHubAppRoutes(input: {
  db: RelayDb;
  auth: Pick<
    RelayAuthService,
    "resolveSession" | "handler" | "getProviderAccessToken"
  >;
  appUrl: string;
  now: () => number;
  authenticateServer: (
    c: Context,
  ) => Promise<{ srv: { id: string } } | { response: Response }>;
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
}) {
  const { db, now } = input;
  const app = new Hono();

  const setupLimit = createTokenBucketRateLimiter(
    { limit: 10, periodMs: 60_000 },
    now,
  );

  let configured: GitHubAppClient | null | undefined;
  let webhookSecret = "";

  function client() {
    if (configured === undefined) {
      const config = githubAppConfigFromEnv(input.env ?? process.env);
      webhookSecret = config?.webhookSecret ?? "";
      configured =
        config === null ? null : new GitHubAppClient(config, now, input.fetch);
    }

    if (configured === null)
      throw new GitHubAppError("github-app-not-configured", 503);

    return configured;
  }

  app.use(`${BASE}/*`, async (c, next) => {
    await next();
    c.header("cache-control", "no-store");
    // INVARIANT: Same-origin form POSTs from /install need a non-null Origin header.
    c.header(
      "referrer-policy",
      c.req.path === `${BASE}/install` ? "same-origin" : "no-referrer",
    );
    c.header("x-robots-tag", "noindex, nofollow");
  });
  app.onError((error, c) => {
    const code =
      error instanceof GitHubAppError ? error.code : "github-app-unavailable";

    const status = error instanceof GitHubAppError ? error.status : 502;

    // INVARIANT: Only browser GETs of the two page routes get HTML; every API caller keeps JSON.
    if (
      c.req.method === "GET" &&
      (c.req.path === `${BASE}/install` || c.req.path === `${BASE}/callback`) &&
      (c.req.header("accept") ?? "").includes("text/html")
    )
      return htmlPageResponse(
        gitHubAppErrorPage(
          code,
          status,
          c.req.path === `${BASE}/install` ? "same-origin" : "no-referrer",
        ),
        status,
      );

    if (error instanceof GitHubAppError && error.retryAt)
      c.header(
        "retry-after",
        String(Math.max(1, Math.ceil((error.retryAt - now()) / 1000))),
      );

    return c.json({ error: code }, status);
  });

  async function human(c: Context) {
    const session = await input.auth.resolveSession(c.req.raw.headers);

    if (session === null) throw new GitHubAppError("unauthorized", 401);

    return session.user.id;
  }

  async function verifiedHuman(c: Context, serverId: string) {
    const userId = await human(c);
    requireAdministrator(db, serverId, userId);

    if (!(await setupLimit.limit({ key: userId })).success)
      throw new GitHubAppError("rate-limited", 429);
    const account = linkedGitHubAccount(db, userId);

    const accessToken = input.auth.getProviderAccessToken
      ? await input.auth.getProviderAccessToken({
          userId,
          accountId: account.rowId,
        })
      : account.accessToken;

    if (!accessToken) throw new GitHubAppError("github-sign-in-required", 403);
    await client().verifyUser(accessToken, account.id);
    requireAdministrator(db, serverId, userId);

    return {
      userId,
      githubUserId: account.id,
      accessToken,
    };
  }

  async function current(serverId: string, requested?: string) {
    try {
      return await verifyScope(serverId, requested);
    } catch (error) {
      db.run(
        sql`UPDATE github_app_connection SET verified_until = NULL WHERE server_id = ${serverId}`,
      );
      throw error;
    }
  }

  async function verifyScope(
    serverId: string,
    requested?: string,
  ): Promise<{ row: Connection; repositories: string[] } | null> {
    const api = client();
    const row = connection(db, serverId, api.config.appId);

    if (!row) return null;

    if (row.deleted_at !== null)
      throw new GitHubAppError("github-installation-deleted", 403);
    let installation;

    try {
      installation = await api.installation(row.installation_id);
    } catch (error) {
      if (
        error instanceof GitHubAppError &&
        (error.code === "github-not-found" ||
          error.code === "github-installation-suspended")
      )
        db.run(
          sql`UPDATE github_app_installation SET disabled_at = ${now()}, revision = revision + 1 WHERE installation_id = ${row.installation_id}`,
        );
      throw error;
    }

    if (
      installation.account.id !== row.account_id ||
      installation.account.login.toLowerCase() !==
        row.account_login.toLowerCase()
    )
      throw new GitHubAppError("github-installation-mismatch", 403);

    const repositories = z
      .array(repositorySchema)
      .parse(JSON.parse(row.repositories));

    const checkRepositories =
      requested === undefined
        ? repositories
        : repositories.filter((repository) => repository === requested);

    const repositoryIds = z
      .record(z.string(), z.number().int().positive().safe())
      .parse(JSON.parse(row.repository_ids));

    const allowed: string[] = [];

    for (let index = 0; index < checkRepositories.length; index += 5) {
      const results = await Promise.all(
        checkRepositories.slice(index, index + 5).map(async (repository) => {
          try {
            await api.repository(row.installation_id, repository);

            return (await api.identifyRepository(
              row.installation_id,
              repository,
            )) === repositoryIds[repository]
              ? repository
              : null;
          } catch (error) {
            if (
              error instanceof GitHubAppError &&
              (error.code === "github-not-found" ||
                error.code === "github-repository-denied")
            )
              return null;
            throw error;
          }
        }),
      );

      allowed.push(...results.filter((value) => value !== null));
    }

    if (requested !== undefined)
      allowed.push(
        ...repositories.filter((repository) => repository !== requested),
      );
    const fresh = connection(db, serverId, api.config.appId);

    if (!fresh || scopeId(fresh) !== scopeId(row))
      throw new GitHubAppError("github-connection-changed", 409);

    if (allowed.length !== repositories.length || row.disabled_at !== null) {
      db.transaction((tx) => {
        tx.run(
          sql`UPDATE github_app_connection SET repositories = ${JSON.stringify(allowed)}, revision = revision + 1, updated_at = ${now()} WHERE server_id = ${serverId} AND revision = ${row.revision}`,
        );
        tx.run(
          sql`UPDATE github_app_installation SET disabled_at = NULL, revision = revision + 1 WHERE installation_id = ${row.installation_id} AND revision = ${row.installation_revision}`,
        );
      });
    }

    const updated = connection(db, serverId, api.config.appId);

    if (!updated) throw new GitHubAppError("github-connection-changed", 409);

    return { row: updated, repositories: allowed };
  }

  function status(serverId: string) {
    let api: GitHubAppClient;

    try {
      api = client();
    } catch (error) {
      if (
        error instanceof GitHubAppError &&
        error.code === "github-app-not-configured"
      )
        return { connected: false, repositories: [], appSlug: null };
      throw error;
    }

    const row = connection(db, serverId, api.config.appId);

    const connected =
      row !== undefined && row.disabled_at === null && row.deleted_at === null;

    return {
      connected,
      repositories: connected
        ? z.array(repositorySchema).parse(JSON.parse(row.repositories))
        : [],
      appSlug: api.config.appSlug,
    };
  }

  app.get(`${BASE}/status`, async (c) => {
    const auth = await input.authenticateServer(c);

    if ("response" in auth) return auth.response;

    return c.json(status(auth.srv.id));
  });
  app.post(`${BASE}/reconcile`, async (c) => {
    const auth = await input.authenticateServer(c);

    if ("response" in auth) return auth.response;

    try {
      await current(auth.srv.id);
    } catch (error) {
      if (
        !(error instanceof GitHubAppError) ||
        ![
          "github-not-found",
          "github-installation-suspended",
          "github-installation-deleted",
        ].includes(error.code)
      )
        throw error;
    }

    return c.json(status(auth.srv.id));
  });

  app.post(`${BASE}/token`, async (c) => {
    const auth = await input.authenticateServer(c);

    if ("response" in auth) return auth.response;

    const parsed = tokenRequestSchema.safeParse(
      await c.req.json().catch(() => null),
    );

    if (!parsed.success) throw new GitHubAppError("invalid-request", 400);
    const api = client();
    const requested = parsed.data.repository.toLowerCase();
    const active = await current(auth.srv.id, requested);

    if (!active || !active.repositories.includes(requested))
      throw new GitHubAppError("github-repository-denied", 403);

    const repositoryId = z
      .record(z.string(), z.number().int().positive().safe())
      .parse(JSON.parse(active.row.repository_ids))[requested];

    if (repositoryId === undefined)
      throw new GitHubAppError("github-repository-denied", 403);

    const result = await api.issue(
      active.row.installation_id,
      requested,
      parsed.data.operation,
      repositoryId,
    );

    const credential = await findServerByCredential(
      db,
      serverCredentialFromHeaders(c.req.raw.headers),
    );

    const fresh = connection(db, auth.srv.id, api.config.appId);

    if (
      credential?.id !== auth.srv.id ||
      !fresh ||
      fresh.disabled_at !== null ||
      fresh.revision !== active.row.revision ||
      fresh.installation_revision !== active.row.installation_revision
    )
      throw new GitHubAppError("github-connection-changed", 409);
    db.run(
      sql`INSERT INTO github_app_token_issuance (id, server_id, installation_id, repository, operation, run_id, issued_at, expires_at) VALUES (${randomUUID()}, ${auth.srv.id}, ${active.row.installation_id}, ${requested}, ${parsed.data.operation}, ${parsed.data.runId}, ${now()}, ${Date.parse(result.expiresAt)})`,
    );

    return c.json(result);
  });

  app.get(`${BASE}/install`, async (c) => {
    const parsed = setupSchema.safeParse({
      serverId: c.req.query("serverId"),
      repositories: c.req.query("repositories")?.split(","),
    });

    if (!parsed.success) throw new GitHubAppError("invalid-request", 400);
    const session = await input.auth.resolveSession(c.req.raw.headers);

    if (!session)
      return c.redirect(
        `/sign-in?next=${encodeURIComponent(c.req.path + new URL(c.req.url).search)}`,
        303,
      );
    requireAdministrator(db, parsed.data.serverId, session.user.id);
    client();
    let hasGitHubIdentity = true;

    try {
      linkedGitHubAccount(db, session.user.id);
    } catch (error) {
      if (!(error instanceof GitHubAppError)) throw error;
      hasGitHubIdentity = false;
    }

    if (!hasGitHubIdentity)
      return htmlPageResponse(
        gitHubVerifyIdentityPage(
          parsed.data.serverId,
          parsed.data.repositories,
        ),
      );

    return htmlPageResponse(
      gitHubConnectPage(parsed.data.serverId, parsed.data.repositories),
    );
  });

  app.post(`${BASE}/identity/start`, async (c) => {
    if (
      accountSameOriginViolation(c.req.raw, new URL(input.appUrl).origin) !==
      null
    )
      throw new GitHubAppError("forbidden", 403);
    const userId = await human(c);
    const fields = await c.req.parseBody();

    const parsed = setupSchema.safeParse({
      serverId: fields.serverId,
      repositories:
        typeof fields.repositories === "string"
          ? fields.repositories.split(",")
          : null,
    });

    if (!parsed.success) throw new GitHubAppError("invalid-request", 400);
    requireAdministrator(db, parsed.data.serverId, userId);

    if (!(await setupLimit.limit({ key: userId })).success)
      throw new GitHubAppError("rate-limited", 429);
    const callbackURL = `${BASE}/install?${new URLSearchParams({ serverId: parsed.data.serverId, repositories: parsed.data.repositories.join(",") })}`;
    const headers = new Headers(c.req.raw.headers);
    headers.set("content-type", "application/json");
    headers.set("origin", new URL(input.appUrl).origin);

    const response = await input.auth.handler(
      new Request(new URL("/api/auth/link-social", input.appUrl), {
        method: "POST",
        headers,
        body: JSON.stringify({ provider: "github", callbackURL }),
      }),
    );

    if (!response.ok)
      throw new GitHubAppError("github-identity-link-failed", 403);
    const result = z.object({ url: z.url() }).safeParse(await response.json());

    if (
      !result.success ||
      new URL(result.data.url).origin !== "https://github.com"
    )
      throw new GitHubAppError("github-identity-link-failed", 502);
    const outgoing = new Headers({ location: result.data.url });

    for (const cookie of response.headers.getSetCookie())
      outgoing.append("set-cookie", cookie);

    return new Response(null, { status: 303, headers: outgoing });
  });

  app.post(`${BASE}/install/start`, async (c) => {
    if (
      accountSameOriginViolation(c.req.raw, new URL(input.appUrl).origin) !==
      null
    )
      throw new GitHubAppError("forbidden", 403);

    const isForm =
      c.req
        .header("content-type")
        ?.startsWith("application/x-www-form-urlencoded") === true;

    const body = isForm
      ? await c.req.parseBody()
      : await c.req.json().catch(() => null);

    const parsed = setupSchema.safeParse(
      isForm &&
        body &&
        typeof body === "object" &&
        "repositories" in body &&
        typeof body.repositories === "string"
        ? { ...body, repositories: body.repositories.split(",") }
        : body,
    );

    if (!parsed.success) throw new GitHubAppError("invalid-request", 400);
    const actor = await verifiedHuman(c, parsed.data.serverId);
    const setup = createSetup(db, { ...parsed.data, ...actor, now: now() });

    const url = new URL(
      `https://github.com/apps/${client().config.appSlug}/installations/new`,
    );

    url.searchParams.set("state", setup.state);

    return isForm
      ? c.redirect(url.toString(), 303)
      : c.json({ ...setup, url: url.toString() });
  });

  app.get(`${BASE}/callback`, async (c) => {
    const userId = await human(c);
    const state = c.req.query("state") ?? "";
    const setup = getSetup(db, state, userId, now());
    const installationId = numericId.safeParse(c.req.query("installation_id"));

    if (!installationId.success)
      throw new GitHubAppError("invalid-request", 400);
    const actor = await verifiedHuman(c, setup.server_id);

    if (
      actor.githubUserId !== setup.github_user_id ||
      (setup.installation_id !== null &&
        setup.installation_id !== installationId.data)
    )
      throw new GitHubAppError("github-identity-mismatch", 403);

    if (setup.consumed_at === null)
      db.run(
        sql`UPDATE github_app_setup SET installation_id = ${installationId.data} WHERE state_hash = ${setup.state_hash} AND consumed_at IS NULL AND expires_at > ${now()}`,
      );

    let connected = false;

    try {
      connected = bindSetup(
        db,
        { ...setup, installation_id: installationId.data },
        client().config.appId,
        now(),
      );
    } catch (error) {
      if (
        !(error instanceof GitHubAppError) ||
        error.code !== "github-repository-denied"
      )
        throw error;
    }

    if (!connected) {
      const api = client();
      const installation = await api.installation(installationId.data);
      await api.verifyInstallationAdministrator(
        installation,
        actor.accessToken,
        actor.githubUserId,
      );

      const repositories = repositoriesSchema.parse(
        JSON.parse(setup.repositories),
      );

      const verifiedRepositories: Array<{ id: number; full_name: string }> = [];

      for (let index = 0; index < repositories.length; index += 5) {
        verifiedRepositories.push(
          ...(await Promise.all(
            repositories.slice(index, index + 5).map(async (repository) => {
              await api.repository(installation.id, repository);

              return {
                full_name: repository,
                id: await api.identifyRepository(installation.id, repository),
              };
            }),
          )),
        );
      }

      connected = bindSetup(
        db,
        { ...setup, installation_id: installation.id },
        api.config.appId,
        now(),
        {
          githubUserId: actor.githubUserId,
          accountId: installation.account.id,
          accountLogin: installation.account.login,
          repositories: verifiedRepositories,
        },
      );
    }

    const self = new URL(c.req.url);

    return htmlPageResponse(
      connected
        ? gitHubConnectedPage()
        : gitHubPendingPage(self.pathname + self.search),
    );
  });

  app.post(GITHUB_WEBHOOK_PATH, async (c) => {
    const read = await readBoundedRequestBody(c.req.raw, 512 * 1024);

    if (!read.ok) throw new GitHubAppError("payload-too-large", 413);
    const api = client();
    const body = read.bytes;
    verifyWebhook(
      body,
      c.req.header("x-hub-signature-256") ?? null,
      webhookSecret,
    );

    if (c.req.header("x-github-event") === "ping")
      return c.json({ accepted: true }, 202);

    const result = ingestWebhook(db, {
      body,
      deliveryId: c.req.header("x-github-delivery") ?? "",
      event: c.req.header("x-github-event") ?? "",
      appId: api.config.appId,
      now: now(),
    });

    for (const setup of db.all<Setup>(
      sql`SELECT * FROM github_app_setup WHERE installation_id = ${result.installationId} AND consumed_at IS NULL AND expires_at > ${now()} LIMIT 100`,
    )) {
      try {
        bindSetup(db, setup, api.config.appId, now());
      } catch (error) {
        if (!(error instanceof GitHubAppError)) throw error;
      }
    }

    return c.json({ accepted: true, duplicate: result.duplicate }, 202);
  });

  app.get(`${BASE}/events`, async (c) => {
    const auth = await input.authenticateServer(c);

    if ("response" in auth) return auth.response;

    const cursor = z.coerce
      .number()
      .int()
      .nonnegative()
      .safe()
      .safeParse(c.req.query("after") ?? "0");

    if (!cursor.success) throw new GitHubAppError("invalid-cursor", 400);

    const water = z.coerce
      .number()
      .int()
      .nonnegative()
      .safe()
      .safeParse(c.req.query("highWater") ?? cursor.data);

    if (!water.success) throw new GitHubAppError("invalid-cursor", 400);
    const appId = client().config.appId;
    const serverId = auth.srv.id;
    let row = connection(db, serverId, appId);

    if (!row || row.deleted_at !== null || row.disabled_at !== null)
      throw new GitHubAppError("github-installation-unavailable", 403);

    const verify =
      row.verified_scope !== scopeId(row) ||
      !row.verified_until ||
      row.verified_until <= now();

    if (verify) {
      const active = await current(serverId);

      if (!active || active.repositories.length === 0)
        throw new GitHubAppError("github-repository-denied", 403);

      const credential = await findServerByCredential(
        db,
        serverCredentialFromHeaders(c.req.raw.headers),
      );

      row = connection(db, serverId, appId);

      if (
        credential?.id !== serverId ||
        !row ||
        row.disabled_at !== null ||
        row.deleted_at !== null ||
        scopeId(row) !== scopeId(active.row)
      )
        throw new GitHubAppError("github-connection-changed", 409);
      row.verified_scope = scopeId(row);
      row.verified_until = now() + SCOPE_TTL_MS;
      db.run(
        sql`UPDATE github_app_connection SET verified_scope = ${row.verified_scope}, verified_until = ${row.verified_until} WHERE server_id = ${serverId}`,
      );
    }

    return c.json(
      wakePage(db, appId, row, {
        streamId: c.req.query("streamId"),
        scopeId: c.req.query("scopeId"),
        highWater: water.data,
        after: cursor.data,
        needsReconcile:
          verify ||
          c.req.query("after") === undefined ||
          c.req.query("highWater") === undefined,
      }),
    );
  });

  return app;
}

function wakePage(
  db: RelayDb,
  appId: string,
  row: Connection,
  cursor: {
    streamId?: string;
    scopeId?: string;
    highWater: number;
    after: number;
    needsReconcile: boolean;
  },
) {
  const repositories = repositoriesSchema.parse(JSON.parse(row.repositories));

  const ids = z
    .record(z.string(), numericId)
    .parse(JSON.parse(row.repository_ids));

  return db.transaction((tx) => {
    const state = stream(tx, appId, row.installation_id);
    const streamId = `${appId}:${row.installation_id}:${state.generation}`;

    const reset =
      (cursor.streamId !== undefined && cursor.streamId !== streamId) ||
      cursor.highWater > state.high_water ||
      cursor.after > cursor.highWater;

    const after = reset ? 0 : cursor.after;

    const rows = tx.all<{
      sequence: number;
      event: string;
      action: string;
      repository: string | null;
      signal: string;
    }>(
      sql`SELECT scope_sequence AS sequence, event, action, repository, signal FROM github_app_delivery WHERE app_id = ${appId} AND installation_id = ${row.installation_id} AND scope_sequence > ${after} ORDER BY scope_sequence LIMIT 100`,
    );

    const events = rows.flatMap(({ signal, ...event }) => {
      const hints = gitHubWakeSignalSchema.parse(JSON.parse(signal));

      const allowed =
        event.repository === null
          ? event.event === "installation" ||
            event.event === "installation_repositories"
          : repositories.includes(event.repository) &&
            (hints.repositoryId === undefined ||
              ids[event.repository] === hints.repositoryId);

      return allowed ? [{ ...event, ...hints }] : [];
    });

    return gitHubWakePageSchema.parse({
      events,
      nextCursor: rows.at(-1)?.sequence ?? state.high_water,
      streamId,
      scopeId: row.verified_scope,
      verifiedUntil: row.verified_until,
      highWater: state.high_water,
      reconcileRequired:
        reset ||
        cursor.needsReconcile ||
        !cursor.streamId ||
        cursor.scopeId !== row.verified_scope ||
        after < state.discarded,
    });
  });
}
