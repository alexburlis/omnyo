import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readUnverifiedPoolRunClaims } from "./pool-token.js";

const MAX_RECENT_REVIEWS = 128;

const MAX_PENDING_POSTS = 8;

const POST_TIMEOUT_MS = 2_000;

const reviewSchema = z.object({
  threadId: z.string().min(1).max(256),
  turnId: z.string().min(1).max(256),
  reviewId: z.string().min(1).max(256),
  startedAtMs: z.int().positive(),
});

const notificationSchema = z.discriminatedUnion("method", [
  z.object({
    method: z.literal("item/autoApprovalReview/started"),
    params: reviewSchema.extend({
      review: z.object({ status: z.literal("inProgress") }),
      completedAtMs: z.never().optional(),
    }),
  }),
  z.object({
    method: z.literal("item/autoApprovalReview/completed"),
    params: reviewSchema.extend({
      review: z.object({
        status: z.enum(["approved", "denied", "timedOut", "aborted"]),
      }),
      completedAtMs: z.int().positive(),
    }),
  }),
]);

interface ReviewSession {
  codexThreadId: string | null;
  openCodexTurnIds: ReadonlySet<string>;
  codexThreadIdsByTurnId: ReadonlyMap<string, string>;
}

function localPoolRoute(
  env: Readonly<Record<string, string>> | undefined,
  appThreadId: string,
) {
  if (!env || appThreadId.startsWith("team:")) return null;

  const server = env.OMNYO_SERVER_URL;
  const token = env.CODEX_POOL_AUTH_TOKEN;
  const hub = `${server}/api/v1/plugins/account-pool/http`;

  if (
    !server ||
    !/^https?:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):[1-9]\d{0,4}$/u.test(
      server,
    ) ||
    !URL.canParse(server) ||
    env.OMNYO_ACCOUNT_POOL_PARENT_URL !== hub ||
    env.CODEX_OPENAI_BASE_URL !== `${hub}/v1` ||
    !token ||
    env.OMNYO_ACCOUNT_POOL_PARENT_TOKEN !== token
  )
    return null;

  const claims = readUnverifiedPoolRunClaims(token);

  if (
    claims?.provider !== "codex" ||
    claims.actorUserId !== "local-owner" ||
    !claims.hostId ||
    typeof claims.hostId !== "string" ||
    claims.botRequestId !== undefined ||
    typeof claims.expiresAt !== "number" ||
    !Number.isSafeInteger(claims.expiresAt) ||
    claims.expiresAt <= Date.now()
  )
    return null;

  const allowed =
    claims.purpose === "actor-codex-pool"
      ? claims.sessionId === null
      : (claims.purpose === undefined || claims.purpose === "thread") &&
        claims.sessionId === appThreadId;

  if (!allowed) return null;

  return { url: `${hub}/v1/review-trace`, token, expiresAt: claims.expiresAt };
}

export function createPoolReviewTrace(
  env: Readonly<Record<string, string>> | undefined,
  appThreadId: string,
) {
  const route = localPoolRoute(env, appThreadId);

  if (!route) return null;

  const recent = new Map<
    string,
    { reviewKey: string; phase: "started" | "completed" }
  >();

  let pending = 0;
  let deliveryWarning = false;

  function warnOnce() {
    if (deliveryWarning) return;
    deliveryWarning = true;
    process.stderr.write(
      "Account Pooler could not receive some approval trace events.\n",
    );
  }

  return (method: string, params: unknown, session: ReviewSession): void => {
    if (pending >= MAX_PENDING_POSTS || route.expiresAt <= Date.now())
      return warnOnce();

    const parsed = notificationSchema.safeParse({ method, params });

    if (!parsed.success) return;

    const { threadId, turnId, reviewId, startedAtMs, completedAtMs, review } =
      parsed.data.params;

    if (
      threadId !== session.codexThreadId ||
      !session.openCodexTurnIds.has(turnId) ||
      session.codexThreadIdsByTurnId.get(turnId) !== threadId ||
      (completedAtMs !== undefined && completedAtMs < startedAtMs)
    )
      return;

    const identity = JSON.stringify([threadId, turnId, reviewId, startedAtMs]);
    const previous = recent.get(identity);
    const phase = completedAtMs === undefined ? "started" : "completed";

    if (previous && (previous.phase === "completed" || phase === "started"))
      return;

    const reviewKey = previous?.reviewKey ?? randomUUID();
    recent.set(identity, { reviewKey, phase });

    if (recent.size > MAX_RECENT_REVIEWS) {
      const oldest = recent.keys().next();

      if (!oldest.done) recent.delete(oldest.value);
    }

    pending++;
    void fetch(route.url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-omnyo-account-pool-token": route.token,
      },
      redirect: "error",
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
      body: JSON.stringify({
        reviewKey,
        phase,
        startedAtMs,
        completedAtMs,
        status: review.status,
      }),
    })
      .then((response) => {
        if (!response.ok) warnOnce();

        return response.body?.cancel();
      })
      .catch(warnOnce)
      .finally(() => {
        pending--;
      });
  };
}
