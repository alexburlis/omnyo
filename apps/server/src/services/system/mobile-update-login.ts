import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { appSettingsValues, type DbConnection } from "@omnyo/db";
import { ApiError } from "../../errors.js";
import { getRequestCallerSurface } from "../../caller-surface.js";
import {
  type GateAuthHeaderReader,
  getGateMachineId,
  getRequestAuthSource,
  getRequestPrincipal,
  readCookieValue,
  requireOwnerRole,
} from "../../request-context.js";

const COOKIE = "__Secure-mobile-update-session";

const SESSION_SECONDS = 7 * 24 * 60 * 60;

const LOGIN_MS = 10 * 60_000;

export interface MobileUpdateContext extends GateAuthHeaderReader {
  get(key: string): unknown;
}

function sessionKey(context: MobileUpdateContext): string | null {
  const owner = getRequestPrincipal(context);
  const device = getGateMachineId(context);

  if (
    getRequestAuthSource(context) !== "gate-machine" ||
    getRequestCallerSurface(context) !== "cli" ||
    owner.role !== "owner" ||
    !owner.relayUserId ||
    !device
  )
    return null;

  return "mobileUpdateSession:" + JSON.stringify([owner.relayUserId, device]);
}

const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");

export function createMobileUpdateLogin(db: DbConnection) {
  const pending = new Map<
    string,
    { code: string; owner: string; hash: string; expires: number }
  >();

  const signedIn = (context: MobileUpdateContext): boolean => {
    const key = sessionKey(context);
    const token = readCookieValue(context.req.header("cookie"), COOKIE);

    if (key === null || !token || !/^[0-9a-f]{64}$/u.test(token)) return false;

    const session = db
      .select()
      .from(appSettingsValues)
      .where(eq(appSettingsValues.key, key))
      .get();

    return (
      session !== undefined &&
      session.updatedAt + SESSION_SECONDS * 1000 > Date.now() &&
      session.value === digest(token)
    );
  };

  return {
    signedIn,
    start(
      context: MobileUpdateContext & {
        header(name: string, value: string): void;
      },
    ) {
      const owner = requireOwnerRole(context, "sign in to mobile updates");
      const key = sessionKey(context);

      if (key === null || !owner.relayUserId)
        throw new ApiError(
          403,
          "forbidden",
          "Open this sign-in from your paired Omnyo app.",
        );
      const now = Date.now();

      for (const [id, login] of pending)
        if (login.expires <= now) pending.delete(id);
      const token = randomBytes(32).toString("hex");
      const code = randomBytes(6).toString("hex").toUpperCase();
      pending.set(key, {
        owner: owner.relayUserId,
        code,
        hash: digest(token),
        expires: now + LOGIN_MS,
      });
      context.header(
        "Set-Cookie",
        COOKIE +
          "=" +
          token +
          "; Path=/api/v1/system/app-update; Secure; HttpOnly; SameSite=Strict; Max-Age=" +
          String(SESSION_SECONDS),
      );
      context.header("Cache-Control", "no-store");

      return { code };
    },
    confirm(context: MobileUpdateContext, code: string) {
      const owner = requireOwnerRole(context, "sign in to mobile updates");

      if (
        getRequestAuthSource(context) !== "gate-session" ||
        getRequestCallerSurface(context) !== "app" ||
        !owner.relayUserId
      )
        throw new ApiError(
          403,
          "forbidden",
          "Sign in with the account that owns this server.",
        );
      const now = Date.now();

      for (const [key, login] of pending) {
        if (
          login.code !== code ||
          login.owner !== owner.relayUserId ||
          login.expires <= now
        )
          continue;
        db.insert(appSettingsValues)
          .values({ key, value: login.hash, updatedAt: now })
          .onConflictDoUpdate({
            target: appSettingsValues.key,
            set: { value: login.hash, updatedAt: now },
          })
          .run();
        pending.delete(key);

        return { ok: true as const };
      }

      throw new ApiError(
        403,
        "forbidden",
        "That phone sign-in code is invalid or expired.",
      );
    },
  };
}
