import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { CLIENT_IP_HEADER } from "../contracts.js";
import type { RelayDb } from "../db.js";
import { createTokenBucketRateLimiter } from "../rate-limit.js";
import type { RelayEmailSender } from "./mailwerk.js";

export function normalizeVerifiedEmail(value: string): string | null {
  const parsed = z.email().safeParse(value.trim().toLowerCase());

  return parsed.success &&
    !parsed.data.endsWith("@users.noreply.github.com") &&
    !parsed.data.endsWith("@unverified.google.invalid")
    ? parsed.data
    : null;
}

export function isAuthoritativeGoogleEmail(profile: {
  email?: string;
  email_verified?: boolean;
  hd?: string;
}): boolean {
  if (!profile.email || profile.email_verified !== true) return false;
  const email = normalizeVerifiedEmail(profile.email);

  if (!email) return false;
  const domain = email.split("@")[1];

  return (
    domain === "gmail.com" ||
    domain === "googlemail.com" ||
    (typeof profile.hd === "string" &&
      profile.hd.length > 0 &&
      domain === profile.hd.toLowerCase())
  );
}

export function recordVerifiedEmail(
  db: RelayDb,
  userId: string,
  value: string,
  source: "email-otp" | "google",
): void {
  const email = normalizeVerifiedEmail(value);

  if (!email) throw new Error("A real email address is required");

  const owner = db.get<{ userId: string }>(
    sql`SELECT user_id AS userId FROM verified_email WHERE email = ${email}`,
  );

  if (owner && owner.userId !== userId)
    throw new Error(
      "Email belongs to another account; accounts must not be merged",
    );
  db.run(
    sql`INSERT INTO verified_email (user_id, email, verified_at, source) VALUES (${userId}, ${email}, ${Date.now()}, ${source}) ON CONFLICT(user_id, email) DO UPDATE SET verified_at = excluded.verified_at, source = excluded.source`,
  );
}

/** Shared across login OTP and authenticated invite challenges within one relay. */
export function createOtpRateLimiter(now: () => number = Date.now) {
  const ip = createTokenBucketRateLimiter(
    { limit: 10, periodMs: 600_000 },
    now,
  );

  const email = createTokenBucketRateLimiter(
    { limit: 3, periodMs: 600_000 },
    now,
  );

  const global = createTokenBucketRateLimiter(
    { limit: 100, periodMs: 600_000 },
    now,
  );

  return async (headers: Headers, address: string): Promise<boolean> => {
    const results = await Promise.all([
      ip.limit({ key: headers.get(CLIENT_IP_HEADER) ?? "unknown" }),
      email.limit({ key: address }),
      global.limit({ key: "otp" }),
    ]);

    return results.every((result) => result.success);
  };
}

export type OtpRateLimiter = ReturnType<typeof createOtpRateLimiter>;

export class EmailChallengeError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "EmailChallengeError";
  }
}

export function createAuthenticatedEmailChallenge(options: {
  db: RelayDb;
  sender: RelayEmailSender;
  secret: string;
  rateLimit?: OtpRateLimiter;
  now?: () => number;
}) {
  const { db, sender } = options;
  const now = options.now ?? Date.now;
  const limit = options.rateLimit ?? createOtpRateLimiter(now);

  function address(value: string): string {
    const email = normalizeVerifiedEmail(value);

    if (!email)
      throw new EmailChallengeError(400, "A real email address is required");

    return email;
  }

  function hash(userId: string, email: string, code: string): string {
    return createHmac("sha256", options.secret)
      .update(JSON.stringify(["invite-email", userId, email, code]))
      .digest("hex");
  }

  return {
    async start(input: {
      userId: string;
      email: string;
      headers: Headers;
    }): Promise<void> {
      const email = address(input.email);

      if (!(await limit(input.headers, email)))
        throw new EmailChallengeError(429, "Too many email code requests");
      const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
      db.run(
        sql`INSERT INTO relay_email_challenge (user_id, email, code_hash, expires_at, attempts) VALUES (${input.userId}, ${email}, ${hash(input.userId, email, code)}, ${now() + 300_000}, 0) ON CONFLICT(user_id, email) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0`,
      );
      await sender.sendSignInCode({ email, code });
    },
    async verify(input: {
      userId: string;
      email: string;
      code: string;
      headers: Headers;
    }): Promise<void> {
      const email = address(input.email);

      const result = db.transaction((tx) => {
        const challenge = tx.get<{
          hash: string;
          expires: number;
          attempts: number;
        }>(
          sql`SELECT code_hash AS hash, expires_at AS expires, attempts FROM relay_email_challenge WHERE user_id = ${input.userId} AND email = ${email}`,
        );

        if (!challenge || challenge.expires <= now() || challenge.attempts >= 3)
          return "invalid";
        tx.run(
          sql`UPDATE relay_email_challenge SET attempts = attempts + 1 WHERE user_id = ${input.userId} AND email = ${email}`,
        );

        const actual = Buffer.from(
          hash(input.userId, email, input.code),
          "hex",
        );

        const expected = Buffer.from(challenge.hash, "hex");

        if (
          expected.length !== actual.length ||
          !timingSafeEqual(actual, expected)
        )
          return "invalid";

        const other = tx.get(
          sql`SELECT id FROM user WHERE lower(email) = ${email} AND id <> ${input.userId} UNION ALL SELECT user_id AS id FROM verified_email WHERE email = ${email} AND user_id <> ${input.userId} LIMIT 1`,
        );

        if (other) return "conflict";
        recordVerifiedEmail(tx, input.userId, email, "email-otp");
        tx.run(
          sql`UPDATE user SET email = ${email}, email_verified = 1, updated_at = ${now()} WHERE id = ${input.userId}`,
        );
        tx.run(
          sql`DELETE FROM relay_email_challenge WHERE user_id = ${input.userId} AND email = ${email}`,
        );

        return "verified";
      });

      if (result !== "verified")
        throw new EmailChallengeError(
          result === "conflict" ? 409 : 400,
          result === "conflict"
            ? "Email belongs to another account"
            : "Invalid or expired email code",
        );
    },
  };
}
