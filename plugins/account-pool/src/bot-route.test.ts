import type { ProtectedPoolRoute } from "@omnyo/plugin-sdk";
import { HISTORY_ROUTE } from "./history.js";
import { it, afterEach, expect } from "vitest";
import {
  createPool,
  cleanupPools,
  SOL,
  LUNA,
} from "./fixtures/codex-model-pool.js";

afterEach(cleanupPools);

const accounts = [
  { name: "B", plan: "plus", unsupported: [] },
  { name: "A", plan: "plus", unsupported: [] },
];

function included(
  pool: Awaited<ReturnType<typeof createPool>>,
): ProtectedPoolRoute {
  return {
    kind: "included",
    requestId: "request",
    sessionId: "synthetic-thread",
    actorUserId: "local-owner",
    hostId: "synthetic-host",
    provider: "codex",
    accountId: pool.id("A"),
    accountIdentity: "A",
    accountRevision: 1,
    model: SOL,
    grantRevision: 1,
    allowanceId: "a",
    routeId: "route",
    upstream: pool.upstream,
  };
}

it.each(["http", "event-stream"] as const)(
  "never switches accounts on a %s model rejection",
  async (shape) => {
    let route: ProtectedPoolRoute = { kind: "held", reason: "No allowance" };

    const pool = await createPool(
      shape,
      [
        { name: "A", plan: "free", unsupported: [SOL] },
        { name: "B", plan: "plus", unsupported: [] },
      ],
      undefined,
      () => route,
    );

    route = included(pool);
    const response = await pool.request(SOL);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(pool.attempts).toEqual(["A:" + SOL]);
    expect(await pool.incompatibleModels("B")).toEqual([]);
    await pool.restart();
    expect((await pool.request(SOL)).status).toBeGreaterThanOrEqual(400);
    expect(pool.attempts).toEqual([]);
  },
);

it("pins the included account before selection and never spends another account on retry", async () => {
  let route: ProtectedPoolRoute = { kind: "held", reason: "No allowance" };
  const pool = await createPool("http", accounts, undefined, () => route);
  expect((await pool.request(SOL)).status).toBe(403);
  expect(pool.attempts).toEqual([]);
  route = included(pool);
  expect((await pool.request(SOL, HISTORY_ROUTE)).status).toBe(403);
  expect(pool.attempts).toEqual([]);
  expect((await pool.request(SOL)).status).toBe(200);
  expect(pool.attempts).toEqual(["A:" + SOL]);
  expect((await pool.request(LUNA)).status).toBe(403);
  await pool.disable("A");
  await pool.restart();
  expect((await pool.request(SOL)).status).toBe(403);
  expect(pool.attempts).toEqual([]);
});

it("rechecks the included allowance on an inline retry even with a second subscription and metered route", async () => {
  let route: ProtectedPoolRoute = { kind: "held", reason: "Unavailable" };
  let checks = 0;

  const pool = await createPool(
    "http",
    accounts,
    () => {
      route = { kind: "held", reason: "Allowance exhausted" };

      return new Response(null, {
        status: 429,
        headers: { "retry-after": "0.01" },
      });
    },
    () => {
      checks++;

      return route;
    },
  );

  route = included(pool);

  expect((await pool.request(SOL)).status).toBe(403);
  expect(checks).toBeGreaterThanOrEqual(3);
  expect(pool.attempts).toEqual(["A:" + SOL]);
  expect(await pool.incompatibleModels("B")).toEqual([]);
  await pool.restart();
  expect((await pool.request(SOL)).status).toBe(403);
  expect(pool.attempts).toEqual([]);
});

it.each(["private-ask", "team"])(
  "revalidates %s subscription identity and allowance before sending",
  async (scope) => {
    let route: ProtectedPoolRoute = { kind: "held", reason: "No allowance" };

    const pool = await createPool(
      "http",
      accounts.map((a) => ({ ...a, includedAllowance: true })),
      undefined,
      () => route,
    );

    const account = await pool
      .hub()
      .privateAccount(
        pool.id("A"),
        "local-owner",
        new AbortController().signal,
      );

    const current = included(pool);

    if (current.kind !== "included") throw new Error("Missing route");
    route = {
      ...current,
      routeId: scope + "/turn",
      accountRevision: account.revision,
    };
    expect((await pool.request(SOL)).status).toBe(200);
    expect(pool.attempts).toEqual(["A:" + SOL]);
    pool.setPlan("A", "free");
    expect((await pool.request(SOL)).status).toBe(403);
    expect(pool.attempts).toEqual([]);
  },
);

it("checks grant revision at the sending service", async () => {
  let route: ProtectedPoolRoute = { kind: "held", reason: "Unavailable" };
  let checks = 0;

  const pool = await createPool("http", accounts, undefined, () =>
    ++checks === 1 ? route : { kind: "held", reason: "Revoked" },
  );

  route = included(pool);
  expect((await pool.request(SOL)).status).toBe(403);
  expect(checks).toBeGreaterThan(1);
  expect(pool.attempts).toEqual([]);
});

it("never reuses a signed run for a replacement request or after its resolver disappears", async () => {
  let route: ProtectedPoolRoute | null = null;
  const pool = await createPool("http", accounts, undefined, () => route);
  expect((await pool.request(SOL)).status).toBe(403);
  const approved = included(pool);

  if (approved.kind !== "included") throw new Error("Missing route");
  route = { ...approved, requestId: "replacement" };
  expect((await pool.request(SOL)).status).toBe(403);
  expect(pool.attempts).toEqual([]);
});
