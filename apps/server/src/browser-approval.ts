import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import { isLoopbackAddress } from "@omnyo/config/loopback";
import {
  browserApprovalPath,
  browserDigest,
  browserNonce,
  equalBrowserProof,
  signBrowserOperation,
  type BrowserChallenge,
} from "@omnyo/config/local-auth";
import { browserRequestProblem } from "./browser-request-guard.js";
import {
  getTrustedRemoteAddress,
  hasAnyGateHeader,
  readCookieValue,
  verifyLocalSessionCookie,
  browserCookieName,
} from "./request-context.js";

const hex = z.string().regex(/^[0-9a-f]{64}$/u);

const challengeBody = z.strictObject({
  client: hex,
  operation: z.enum(["pending", "decide"]),
  digest: hex,
});

const ownerBody = z.strictObject({
  nonce: hex,
  proof: hex,
  payload: z.string().max(512),
});

const decisionBody = z.strictObject({ id: hex, allow: z.boolean() });

const finishBody = z.strictObject({ id: hex, verifier: hex });

const route = z
  .string()
  .max(400)
  .regex(
    /^\/(?:projects\/[a-zA-Z0-9_-]+(?:\/threads\/thr_[a-zA-Z0-9_-]+)?\/?|threads\/thr_[a-zA-Z0-9_-]+\/?)?$/u,
  );

type Resolution = "approved" | "declined" | "cancelled" | "expired";

type Phase =
  | { kind: "pending" }
  | { kind: "waiting"; resolve: (r: Resolution) => void }
  | { kind: "approved" | "declined" };

interface Approval {
  id: string;
  origin: string;
  label: string;
  digest: string;
  expires: number;
  phase: Phase;
}

interface Visit {
  target: string;
  path: string;
  expires: number;
}

interface Options {
  port: () => number;
  localOnly: boolean;
  token: string;
  session: string;
  cookie: (c: Context, name: string, value: string, age: number) => string;
}

function failure(
  c: Context,
  status: 400 | 403 | 409 | 410 | 429,
  code: string,
) {
  if (status === 429) c.header("Retry-After", "30");

  return c.json({ code }, status);
}

const invalid = (c: Context) => failure(c, 403, "unavailable");

const stale = (c: Context) => failure(c, 410, "expired");

const busy = (c: Context) => failure(c, 429, "rate_limited");

export function registerBrowserApproval(app: Hono, options: Options) {
  const approvals = new Map<string, Approval>();
  const challenges = new Map<string, BrowserChallenge>();
  const visits = new Map<string, Visit>();
  const limits = new Map<string, { count: number; expires: number }>();

  function limited(key: string, limit: number) {
    const now = Date.now();
    let bucket = limits.get(key);

    if (!bucket || bucket.expires <= now) {
      bucket = { count: 0, expires: now + 30000 };
      limits.set(key, bucket);
    }

    return ++bucket.count > limit;
  }

  function remove(row: Approval, reason: "expired" | "cancelled") {
    if (approvals.delete(row.id) && row.phase.kind === "waiting")
      row.phase.resolve(reason);
  }

  function prune() {
    const now = Date.now();

    for (const entry of approvals.values())
      if (entry.expires <= now) remove(entry, "expired");

    for (const [id, challenge] of challenges)
      if (challenge.expires <= now) challenges.delete(id);

    for (const [id, visit] of visits)
      if (visit.expires <= now) visits.delete(id);
  }

  const originFor = (host: string) =>
    "http://" + host + (options.port() === 80 ? "" : ":" + options.port());

  const authorized = (c: Context) =>
    verifyLocalSessionCookie(
      c.req.header("cookie"),
      options.session,
      options.port(),
    );

  const signedOut = (c: Context) =>
    readCookieValue(
      c.req.header("cookie"),
      browserCookieName(options.port()) + "_out",
    ) === "1";

  const prefix = browserApprovalPath;
  app.use(prefix + "*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Frame-Options", "DENY");
    const remote = getTrustedRemoteAddress(c);
    const origin = new URL(c.req.url).origin;

    if (
      !options.localOnly ||
      !remote ||
      !isLoopbackAddress(remote) ||
      hasAnyGateHeader(c) ||
      ![originFor("127.0.0.1"), originFor("localhost")].includes(origin) ||
      "http://" + c.req.header("host") !== origin ||
      [...c.req.raw.headers.keys()].some((k) =>
        /^(?:forwarded$|via$|x-forwarded-|x-real-ip$|authorization$|proxy-authorization$|x-omnyo-|x-bb-|cf-connecting-ip$)/i.test(
          k,
        ),
      )
    )
      return invalid(c);
    prune();
    await next();
  });
  app.get(prefix + "session", (c) => {
    if (
      c.req.header("sec-fetch-site") &&
      c.req.header("sec-fetch-site") !== "same-origin"
    )
      return invalid(c);

    return c.json({
      version: 1,
      authorized: authorized(c),
      signedOut: signedOut(c),
    });
  });
  app.get(prefix + "visit", (c) => {
    const id = c.req.query("id") ?? "";
    const visit = visits.get(id);

    if (!visit || visit.target !== new URL(c.req.url).origin)
      return c.text(
        "This local link expired. Return to your original bookmark and try again.",
        410,
      );
    visits.delete(id);

    if (authorized(c)) return c.redirect(visit.path, 303);

    return c.redirect(
      (signedOut(c) ? "" : originFor("127.0.0.1")) +
        visit.path +
        "#omnyo-checked",
      303,
    );
  });
  app.post(prefix + ":operation", bodyLimit({ maxSize: 2048 }), async (c) => {
    const op = c.req.param("operation");
    const origin = new URL(c.req.url).origin;

    if (
      browserRequestProblem(
        c,
        { config: { serverPort: options.port() } },
        { requireJsonForMutation: true },
      ) !== null
    )
      return invalid(c);
    const native = op === "challenge" || op === "pending" || op === "decide";
    const site = c.req.header("sec-fetch-site");

    if (
      native
        ? c.req.header("origin") !== undefined ||
          site !== undefined ||
          origin !== originFor("127.0.0.1")
        : c.req.header("origin") !== origin ||
          (site !== undefined && site !== "same-origin")
    )
      return invalid(c);
    const body: unknown = await c.req.json().catch(() => null);
    prune();

    if (op === "challenge") {
      const input = challengeBody.safeParse(body);

      if (!input.success) return invalid(c);

      if (challenges.size >= 32 || limited("challenge", 60)) return busy(c);

      const data = {
        ...input.data,
        origin,
        nonce: browserNonce(),
        expires: Date.now() + 10000,
      };

      challenges.set(data.nonce, data);

      return c.json({
        nonce: data.nonce,
        expires: data.expires,
        proof: signBrowserOperation(options.token, "challenge", data),
      });
    }

    if (op === "pending" || op === "decide") {
      const input = ownerBody.safeParse(body);

      if (!input.success) return invalid(c);
      const { nonce, payload, proof } = input.data;
      const data = challenges.get(nonce);
      challenges.delete(nonce);

      if (
        !data ||
        data.origin !== origin ||
        op !== data.operation ||
        browserDigest(payload) !== data.digest ||
        !equalBrowserProof(
          proof,
          signBrowserOperation(options.token, "request", data),
        )
      )
        return invalid(c);

      const respond = (value: unknown) => {
        const result = JSON.stringify(value);

        return c.json({
          result,
          proof: signBrowserOperation(options.token, "response", data, result),
        });
      };

      if (op === "pending") {
        if (payload !== "{}") return invalid(c);

        return respond(
          [...approvals.values()]
            .filter((r) => r.phase.kind === "waiting")
            .map(({ id, label, origin, expires }) => ({
              id,
              label,
              origin,
              expires,
            })),
        );
      }

      let parsed: unknown;

      try {
        parsed = JSON.parse(payload);
      } catch {
        return invalid(c);
      }

      const decision = decisionBody.safeParse(parsed);

      if (!decision.success) return invalid(c);
      const row = approvals.get(decision.data.id);

      if (!row || row.phase.kind !== "waiting") return respond("expired");
      const complete = row.phase.resolve;
      row.phase = { kind: decision.data.allow ? "approved" : "declined" };
      complete(row.phase.kind);

      return respond("recorded");
    }

    if (op === "choose") {
      const input = z.strictObject({ path: route }).safeParse(body);

      if (!input.success || authorized(c) || signedOut(c)) return invalid(c);

      if (visits.size >= 32 || limited("choose", 32)) return busy(c);
      const id = browserNonce();

      const target = originFor(
        new URL(origin).hostname === "localhost" ? "127.0.0.1" : "localhost",
      );

      visits.set(id, {
        target,
        expires: Date.now() + 15000,
        path: input.data.path,
      });

      return c.json({ id });
    }

    if (op === "start") {
      const input = z.strictObject({ digest: hex }).safeParse(body);

      if (!input.success || authorized(c)) return invalid(c);

      if (approvals.size >= 32 || limited("start", 16)) return busy(c);

      const id = browserNonce(),
        expires = Date.now() + 120000;

      const label = browserNonce().slice(0, 8).toUpperCase();

      if ([...approvals.values()].some((entry) => entry.label === label))
        return busy(c);
      approvals.set(id, {
        id,
        label,
        origin,
        expires,
        digest: input.data.digest,
        phase: { kind: "pending" },
      });

      return c.json({ id, label, expires });
    }

    if (op !== "finish" && op !== "cancel") return c.notFound();

    if (op === "finish" && limited("finish", 48)) return busy(c);
    const input = finishBody.safeParse(body);

    if (!input.success) return invalid(c);
    const row = approvals.get(input.data.id);

    if (!row) return stale(c);

    if (
      row.origin !== origin ||
      !equalBrowserProof(row.digest, browserDigest(input.data.verifier))
    )
      return invalid(c);

    if (op === "cancel") {
      remove(row, "cancelled");

      return c.json({ ok: true });
    }

    if (row.phase.kind !== "pending") return failure(c, 409, "already_waiting");
    const signal = c.req.raw.signal;
    const abort = () => remove(row, "cancelled");

    const timer = setTimeout(
      () => remove(row, "expired"),
      Math.max(0, row.expires - Date.now()),
    );

    try {
      const result = await new Promise<Resolution>((resolve) => {
        row.phase = { kind: "waiting", resolve };
        signal.addEventListener("abort", abort, { once: true });

        if (signal.aborted) abort();
      });

      if (
        !approvals.delete(row.id) ||
        signal.aborted ||
        Date.now() >= row.expires
      )
        return stale(c);

      if (result !== "approved") return failure(c, 403, "declined");
      const name = browserCookieName(options.port());
      c.header(
        "Set-Cookie",
        options.cookie(c, name, options.session, 31536000),
        { append: true },
      );
      c.header("Set-Cookie", options.cookie(c, name + "_out", "", 0), {
        append: true,
      });

      return c.json({ ok: true });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
    }
  });

  return (origin: string) => {
    for (const row of approvals.values())
      if (row.origin === origin) remove(row, "cancelled");
  };
}
