import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, eq, like, lte } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import type { BotOwnerDialog } from "@omnyo/config/bot-owner-dialog";
import { LOCAL_AUTH_TOKEN_HEADER } from "@omnyo/config/local-auth";
import { appSettingsValues, getTeamMember } from "@omnyo/db";
import { INBOX_CALLER_PLUGIN_HEADER } from "@omnyo/domain";
import {
  botAccessCommandSchema,
  type BotAccessEntry,
  type BotAccessState,
} from "@omnyo/server-contract";
import type { ExperimentalHumanActionContext } from "@omnyo/plugin-sdk";
import { browserRequestProblem } from "../../browser-request-guard.js";
import { getRequestCallerSurface } from "../../caller-surface.js";
import { ApiError } from "../../errors.js";
import {
  getGateMachineId,
  getOptionalRequestPrincipal,
  getRequestAuthSource,
  LOCAL_OWNER_USER_ID,
  readCookieValue,
  verifyLocalSessionCookie,
  resolveRequestAppSurface,
} from "../../request-context.js";
import type { ServerAppDeps } from "../../types.js";
import { PLUGIN_RPC_CALLER_HEADER } from "../plugins/plugin-rpc-caller.js";

const COOKIE = "omnyo_bot_access";

const PREFIX = "botAccess:";

const CHALLENGE_MS = 300_000;

const SESSION_MS = 7 * 86_400_000;

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const sessionSchema = z.strictObject({
  id: z.uuid(),
  device: z.string(),
  expiresAt: z.number().int(),
  tier: z.enum(["admin", "review"]),
  account: z.string(),
  binding: z.string(),
  tokenDigest: z.string(),
});

type Session = z.infer<typeof sessionSchema>;

type Client = Pick<Session, "account" | "binding"> &
  Pick<BotAccessState, "adminRoute">;

type Transient =
  | { entry: Session; status: "pending"; dialog?: AbortController }
  | {
      entry: Session;
      status: "expired" | "declined" | "cancelled" | "revoked";
    };

type RecordState = Transient | { entry: Session; status: "confirmed" };

function project({ id, device, tier, expiresAt }: Session): BotAccessEntry {
  return { id, device, tier, expiresAt };
}

function denied(): never {
  throw new ApiError(
    403,
    "bot_access_required",
    "Verify this device with the server owner.",
  );
}

function stale(): never {
  throw new ApiError(
    409,
    "bot_access_changed",
    "This request or session is no longer active.",
  );
}

function cookie(c: Context) {
  const value = readCookieValue(c.req.header("cookie"), COOKIE);

  if (!value || !/^[0-9a-f-]{36}\.[0-9a-f]{64}$/u.test(value)) return null;

  return { id: value.slice(0, 36), tokenDigest: digest(value) };
}

function setCookie(c: Context, value: string) {
  const secure =
    c.req.header("origin")?.startsWith("https://") ||
    c.req.url.startsWith("https:");

  c.header(
    "Set-Cookie",
    COOKIE +
      "=" +
      value +
      "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
      String(value ? (SESSION_MS + CHALLENGE_MS) / 1000 : 0) +
      (secure ? "; Secure" : ""),
    { append: true },
  );
}

type ActionRequest = { get(key: string): unknown };

const actions = new WeakMap<
  ActionRequest,
  () => ExperimentalHumanActionContext | null
>();

export function humanActionContext(c: ActionRequest) {
  return actions.get(c)?.() ?? null;
}

function storedSession(db: ServerAppDeps["db"], id: string) {
  const row = db
    .select()
    .from(appSettingsValues)
    .where(eq(appSettingsValues.key, PREFIX + id))
    .get();

  return row && sessionSchema.parse(JSON.parse(row.value));
}

export function activeBotGrantSession(
  db: ServerAppDeps["db"],
  principalId: string,
  sessionId: string,
) {
  if (principalId !== LOCAL_OWNER_USER_ID) return false;
  const entry = storedSession(db, sessionId);

  return (
    entry?.id === sessionId &&
    entry.tier === "admin" &&
    entry.expiresAt > Date.now() &&
    entry.account ===
      (getTeamMember(db, LOCAL_OWNER_USER_ID)?.relayUserId ??
        LOCAL_OWNER_USER_ID)
  );
}

export function createBotAccess(
  deps: ServerAppDeps,
  dialog: BotOwnerDialog | null,
  localSession: string,
) {
  const { db } = deps;

  const installationKey = digest(
    JSON.stringify(["bot-access", deps.config.dataDir, localSession]),
  );

  function ownerKey() {
    const account =
      getTeamMember(db, LOCAL_OWNER_USER_ID)?.relayUserId ??
      LOCAL_OWNER_USER_ID;

    return digest(JSON.stringify(["profile", installationKey, account]));
  }

  const installation =
    (deps.config.appUrl ?? "Local Omnyo") + " · " + installationKey.slice(0, 8);

  const transient = new Map<string, Transient>();

  function client(c: Context): Client | null {
    const owner = getOptionalRequestPrincipal(c);
    const origin = c.req.header("origin");
    const surface = resolveRequestAppSurface(c);
    const caller = getRequestCallerSurface(c);

    if (
      !origin ||
      !owner ||
      owner.role !== "owner" ||
      owner.userId !== LOCAL_OWNER_USER_ID ||
      surface === "api" ||
      browserRequestProblem(c, deps) ||
      [
        PLUGIN_RPC_CALLER_HEADER,
        INBOX_CALLER_PLUGIN_HEADER,
        LOCAL_AUTH_TOKEN_HEADER,
        "authorization",
      ].some((name) => c.req.header(name) !== undefined)
    )
      return null;
    const source = getRequestAuthSource(c);
    const relayOwner = getTeamMember(db, LOCAL_OWNER_USER_ID)?.relayUserId;
    const account = relayOwner ?? LOCAL_OWNER_USER_ID;
    let adminRoute: Client["adminRoute"] = null;
    let identity: string;

    if (source === "local-owner" && caller === "app") {
      if (
        !verifyLocalSessionCookie(
          c.req.header("cookie"),
          localSession,
          deps.config.serverPort,
        )
      )
        return null;
      identity = LOCAL_OWNER_USER_ID;

      if (dialog && surface !== "mobile") adminRoute = "desktop";
    } else {
      const login = c.req.header("x-omnyo-gate-app-binding");

      if (
        !login ||
        !/^[a-f0-9]{64}$/u.test(login) ||
        !owner.relayUserId ||
        owner.relayUserId !== relayOwner
      )
        return null;
      const machine = getGateMachineId(c);

      if (source === "gate-session" && caller === "app" && machine === null) {
        if (surface !== "mobile") adminRoute = "relay";
      } else if (
        source !== "gate-machine" ||
        caller !== "cli" ||
        surface !== "mobile" ||
        !machine
      )
        return null;
      identity = JSON.stringify([login, machine]);
    }

    return {
      account,
      adminRoute,
      binding: digest(
        JSON.stringify([
          installationKey,
          source,
          account,
          origin,
          surface,
          identity,
        ]),
      ),
    };
  }

  function finish(
    entry: Session,
    status: "declined" | "cancelled" | "revoked",
  ) {
    const previous = transient.get(entry.id);

    if (previous?.status === "pending") previous.dialog?.abort();

    if (status === "revoked")
      db.delete(appSettingsValues)
        .where(eq(appSettingsValues.key, PREFIX + entry.id))
        .run();
    transient.set(entry.id, { entry, status });
  }

  function lookup(id: string): RecordState | undefined {
    const pending = transient.get(id);
    const entry = pending?.entry ?? storedSession(db, id);

    if (!entry) return undefined;

    if (entry.expiresAt <= Date.now()) return { entry, status: "expired" };

    return pending ?? { entry, status: "confirmed" };
  }

  function current(who: Client, key: ReturnType<typeof cookie>) {
    const state = key && lookup(key.id);

    if (
      !state ||
      state.entry.binding !== who.binding ||
      state.entry.account !== who.account ||
      state.entry.tokenDigest !== key?.tokenDigest ||
      (state.entry.tier === "admin" && who.adminRoute === null)
    )
      return null;

    return state;
  }

  function confirm(entry: Session) {
    if (lookup(entry.id)?.status !== "pending") stale();
    const now = Date.now();

    if (now >= entry.expiresAt) stale();
    const session = { ...entry, expiresAt: now + SESSION_MS };
    db.delete(appSettingsValues)
      .where(
        and(
          like(appSettingsValues.key, PREFIX + "%"),
          lte(appSettingsValues.updatedAt, now - SESSION_MS),
        ),
      )
      .run();
    db.insert(appSettingsValues)
      .values({
        key: PREFIX + entry.id,
        value: JSON.stringify(session),
        updatedAt: now,
      })
      .run();
    transient.delete(entry.id);

    return session;
  }

  function sessions(account: string) {
    return db
      .select()
      .from(appSettingsValues)
      .where(like(appSettingsValues.key, PREFIX + "%"))
      .all()
      .map((row) => sessionSchema.parse(JSON.parse(row.value)))
      .filter((s) => s.account === account && s.expiresAt > Date.now())
      .map(project);
  }

  function logout(c: Context) {
    const key = cookie(c);

    if (!key) return;
    const state = lookup(key.id);

    if (
      state &&
      state.entry.tokenDigest === key.tokenDigest &&
      (state.status === "confirmed" || state.status === "pending")
    )
      finish(
        state.entry,
        state.status === "confirmed" ? "revoked" : "cancelled",
      );
    setCookie(c, "");
  }

  const plugins: MiddlewareHandler = async (c, next) => {
    const key = cookie(c);
    const who = key && client(c);

    if (who) {
      actions.set(c, () => {
        if (c.req.raw.signal.aborted) return null;
        const state = current(who, key);

        if (
          state?.status !== "confirmed" ||
          (getTeamMember(db, LOCAL_OWNER_USER_ID)?.relayUserId ??
            LOCAL_OWNER_USER_ID) !== who.account
        )
          return null;
        const { id, expiresAt, tier } = state.entry;

        return {
          sessionId: id,
          expiresAt,
          ownerKey: ownerKey(),
          ownerInteractive: true,
          ownerAdminInteractive: tier === "admin",
        };
      });
    }

    const header = c.req.header("cookie");

    if (header?.includes(COOKIE + "=")) {
      const retained = header
        .split(";")
        .filter((part) => part.split("=")[0]?.trim() !== COOKIE)
        .join(";")
        .trim();

      if (retained) c.req.raw.headers.set("cookie", retained);
      else c.req.raw.headers.delete("cookie");
    }

    try {
      await next();
    } finally {
      actions.delete(c);
    }
  };

  const scriptApproval: MiddlewareHandler = async (c, next) => {
    const method = c.req.param("method");

    if (
      c.req.method !== "POST" ||
      (method !== "automation_approvals" &&
        method !== "automation_approval_detail" &&
        method !== "automation_approval_decide")
    )
      return next();

    const who = client(c);

    if (
      !who ||
      getRequestCallerSurface(c) !== "app" ||
      browserRequestProblem(c, deps, { requireJsonForMutation: true })
    )
      denied();

    const local = who.adminRoute === "desktop";

    if (!local && getRequestAuthSource(c) !== "gate-session") denied();

    if (humanActionContext(c)?.ownerAdminInteractive) return next();

    const expiresAt = Date.now() + CHALLENGE_MS;

    if (local && method === "automation_approval_decide") {
      const decision = z
        .object({
          review: z.string().regex(/^[a-f0-9]{64}$/u),
          action: z.enum(["approve", "decline", "revoke"]),
        })
        .safeParse(await c.req.json().catch(() => null));

      if (!decision.success || !dialog) denied();

      const allowed = await dialog(
        {
          id: decision.data.review.slice(0, 8),
          installationId: installation,
          account: who.account,
          device: "Local app",
          scriptAction: decision.data.action,
          expiresAt,
        },
        c.req.raw.signal,
      );

      if (!allowed) denied();
    }

    const sessionId = digest(JSON.stringify(["script-approval", who.binding]));
    actions.set(c, () => {
      if (
        c.req.raw.signal.aborted ||
        Date.now() >= expiresAt ||
        (getTeamMember(db, LOCAL_OWNER_USER_ID)?.relayUserId ??
          LOCAL_OWNER_USER_ID) !== who.account
      )
        return null;

      return {
        sessionId,
        expiresAt,
        ownerKey: ownerKey(),
        ownerInteractive: true,
        ownerAdminInteractive: false,
        scriptApprovalInteractive: local ? "desktop" : "session",
      };
    });
    await next();
  };

  async function handle(c: Context) {
    c.header("Cache-Control", "no-store");

    if (browserRequestProblem(c, deps, { requireJsonForMutation: true }))
      denied();

    const parsed = botAccessCommandSchema.safeParse(
      await c.req.json().catch(() => null),
    );

    if (!parsed.success)
      throw new ApiError(400, "invalid_request", "Invalid bot access command.");
    const cmd = parsed.data;
    const who = client(c);

    if (!who) denied();
    let state = current(who, cookie(c));
    const { account, adminRoute } = who;
    const now = Date.now();

    switch (cmd.action) {
      case "request": {
        if (cmd.tier === "admin" && !adminRoute) denied();

        if (state?.status === "confirmed" || state?.status === "pending")
          stale();

        for (const [id, item] of transient)
          if (
            item.entry.expiresAt <= now ||
            (item.status !== "pending" && transient.size >= 256)
          )
            transient.delete(id);

        if (transient.size >= 256)
          throw new ApiError(
            429,
            "too_many_requests",
            "Try again after the pending requests expire.",
          );
        const id = randomUUID();
        const value = id + "." + randomBytes(32).toString("hex");

        const entry = {
          id,
          device: cmd.device,
          account,
          tier: cmd.tier,
          expiresAt: now + CHALLENGE_MS,
          binding: who.binding,
          tokenDigest: digest(value),
        };

        state = { entry, status: "pending" };
        transient.set(id, state);

        if (cmd.tier === "admin") {
          if (adminRoute === "relay")
            state = { entry: confirm(entry), status: "confirmed" };
          else if (dialog) {
            const control = new AbortController();
            state.dialog = control;
            void dialog(
              {
                id,
                installationId: installation,
                account,
                device: cmd.device,
                expiresAt: entry.expiresAt,
              },
              control.signal,
            )
              .then((allowed) => {
                if (lookup(id)?.status !== "pending") return;

                if (
                  allowed &&
                  (getTeamMember(db, LOCAL_OWNER_USER_ID)?.relayUserId ??
                    LOCAL_OWNER_USER_ID) === account
                )
                  confirm(entry);
                else finish(entry, "declined");
              })
              .catch(() => {
                if (transient.get(id)?.status === "pending")
                  finish(entry, "declined");
                deps.logger.warn({}, "Bot device confirmation failed");
              });
          }
        }

        setCookie(c, value);
        break;
      }

      case "confirm":
      case "decline":
      case "revoke": {
        if (state?.status !== "confirmed" || state.entry.tier !== "admin")
          denied();
        const target = lookup(cmd.id);

        if (!target || target.entry.account !== account) stale();

        if (cmd.action === "revoke") {
          if (target.status !== "confirmed") stale();
          finish(target.entry, "revoked");

          if (cmd.id === state.entry.id)
            state = { entry: target.entry, status: "revoked" };
        } else {
          if (
            target.status !== "pending" ||
            target.entry.tier !== "review" ||
            target.entry.id === state.entry.id
          )
            stale();

          if (cmd.action === "confirm") confirm(target.entry);
          else finish(target.entry, "declined");
        }

        break;
      }

      case "cancel":
        if (state?.status !== "pending") stale();
        finish(state.entry, "cancelled");
        state = { entry: state.entry, status: "cancelled" };
        break;
      case "logout":
        logout(c);
        state = null;
        break;
      case "status":
        break;
    }

    const admin = state?.status === "confirmed" && state.entry.tier === "admin";

    return c.json({
      account,
      installation,
      adminRoute,
      status: state?.status ?? "idle",
      current: state ? project(state.entry) : null,
      requests: admin
        ? [...transient.values()]
            .filter(
              (item) =>
                item.status === "pending" &&
                item.entry.account === account &&
                item.entry.tier === "review" &&
                item.entry.expiresAt > now,
            )
            .map((item) => project(item.entry))
        : [],
      sessions: admin ? sessions(account) : [],
    } satisfies BotAccessState);
  }

  return { handle, plugins, scriptApproval, logout, ownerKey };
}
