import {
  encodeHistory,
  HistoryChunks,
  HISTORY_CHUNKS_HEADER,
  HISTORY_CHUNKS,
  HISTORY_CHUNKS_PACKED,
  HISTORY_ENCODING_HEADER,
  packHistory,
  HISTORY_IMAGES,
  HISTORY_IMAGES_PACKED,
  packImageHistory,
  imageOffer,
  historyAck,
  historyEntry,
  HISTORY_HEADER,
  HISTORY_MISS,
  HISTORY_OFFER,
  HISTORY_ROUTE,
  RESPONSES_ROUTE,
} from "./history.js";
import { createHmac, randomBytes } from "node:crypto";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import Database from "better-sqlite3";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import {
  accountSchema,
  canUseAccount,
  accountPoolConfigSchema,
} from "./contracts.js";
import {
  AccountStore,
  HubTokenStore,
  PoolAffinityStore,
  QUOTA_MIGRATIONS,
  QuotaStore,
} from "./store.js";
import { createHub } from "./hub.js";
import { RequestTraces, TRACE_MIGRATION } from "./traces.js";
import {
  HUB_TOKEN_HEADER,
  POOL_ACTOR_HEADER,
  POOL_THREAD_HEADER,
  type ParentPool,
} from "./parent-pool.js";
import { createAccountPoolPlugin } from "./server.js";
import { retryAvailabilityMethod } from "./retry-contract.js";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture() {
  const { api, harness } = createFakePluginHost({ pluginId: "account-pool" });
  const db = new Database(":memory:");

  for (const migration of QUOTA_MIGRATIONS) db.exec(migration);
  const accounts = new AccountStore(api.storage.kv, api.experimental_secrets);
  const tokens = new HubTokenStore(api.experimental_secrets, () => 1000);
  const upstream = vi.fn<typeof fetch>(async () => Response.json({ ok: true }));
  let authorized = true;
  let parent: ParentPool | null = null;

  db.exec(TRACE_MIGRATION);
  const traces = new RequestTraces(db, () => 1000);

  const hub = createHub({
    traces,
    accounts,
    quotas: new QuotaStore(db),
    affinity: new PoolAffinityStore(db),
    hubTokens: tokens,
    getSettings: () => accountPoolConfigSchema.parse({}),
    fetch: upstream,
    now: () => 1000,
    isActorAuthorized: () => authorized,
    getParentRoute: () => parent,
  });

  const stop = new AbortController();
  const running = hub.start(stop.signal);
  cleanups.push(async () => {
    stop.abort();
    await running;
    traces.dispose();
    db.close();
    await harness.lifecycle.dispose();
  });

  const add = (
    ownerUserId: string,
    audience: "personal" | "restricted" | "workspace" = "personal",
    allowedUserIds: string[] = [],
  ) =>
    accounts.add(
      {
        ownerUserId,
        audience,
        allowedUserIds,
        provider: "codex",
        kind: "api-key",
        label: ownerUserId,
        email: null,
        accountUuid: null,
        subscriptionType: null,
        rateLimitTier: null,
        enabled: true,
        priority: 1,
      },
      { kind: "api-key", apiKey: `fixture-${ownerUserId}` },
    );

  const request = async (actorUserId: string, sessionId = "thread-a") => {
    const token = await tokens.forRun({
      actorUserId,
      hostId: "host-test",
      provider: "codex",
      sessionId,
    });

    return new Request("http://localhost/v1/responses", {
      method: "POST",
      headers: {
        [HUB_TOKEN_HEADER]: token,
        session_id: "same-provider-session",
      },
      body: JSON.stringify({ model: "fixture-model", input: [] }),
    });
  };

  return {
    api,
    harness,
    db,
    accounts,
    tokens,
    hub,
    traces,
    upstream,
    add,
    request,
    setParent(token: string) {
      parent = { baseUrl: "https://parent.invalid/pool", token };
    },
    revokeActor() {
      authorized = false;
    },
  };
}

it("keeps other actors out of owner request and review traces", async () => {
  const f = await fixture();
  await f.add("user-a");
  const member = await f.request("user-a");

  const review = new Request("http://localhost/v1/review-trace", {
    method: "POST",
    headers: member.headers,
    body: "{}",
  });

  expect((await f.hub.reviewTrace(review)).status).toBe(403);
  const response = await f.hub.handle(member, "codex", RESPONSES_ROUTE);
  expect(response.status).toBe(200);
  await response.text();
  expect(f.traces.list().traces).toEqual([]);
});

it("migrates legacy account metadata to a personal local owner", () => {
  const account = accountSchema.parse({
    id: "00000000-0000-4000-8000-000000000001",
    provider: "codex",
    kind: "api-key",
    label: "legacy",
    email: null,
    subscriptionType: null,
    rateLimitTier: null,
    enabled: true,
    priority: 1,
    createdAt: 1,
  });

  expect(account).toMatchObject({
    ownerUserId: "local-owner",
    audience: "personal",
    allowedUserIds: [],
  });
  expect(canUseAccount(account, "user-a")).toBe(false);
  expect(
    canUseAccount(
      { ...account, audience: "restricted", allowedUserIds: ["user-a"] },
      "user-a",
    ),
  ).toBe(true);
  expect(canUseAccount({ ...account, audience: "workspace" }, "user-a")).toBe(
    true,
  );
});

it("requires both daemon stamps to match the signed actor and thread before reading accounts", async () => {
  const f = await fixture();
  await f.add("user-a");
  const accounts = vi.spyOn(f.accounts, "list");

  for (const stamps of [
    {
      "x-omnyo-run-principal-id": "user-b",
      "x-omnyo-caller-thread-id": "thread-a",
    },
    {
      "x-omnyo-run-principal-id": "user-a",
      "x-omnyo-caller-thread-id": "thread-b",
    },
    { "x-omnyo-run-principal-id": "user-a" },
    { "x-omnyo-caller-thread-id": "thread-a" },
  ]) {
    const request = await f.request("user-a");

    for (const [name, value] of Object.entries(stamps))
      request.headers.set(name, value);
    expect((await f.hub.handle(request, "codex", "/v1/responses")).status).toBe(
      401,
    );
  }

  expect(accounts).not.toHaveBeenCalled();
  expect(f.upstream).not.toHaveBeenCalled();
});

it("accepts matching daemon stamps and preserves cryptographic owner authentication without stamps", async () => {
  const f = await fixture();
  await f.add("user-a");
  await f.add("local-owner");
  const stamped = await f.request("user-a");
  stamped.headers.set("x-omnyo-run-principal-id", "user-a");
  stamped.headers.set("x-omnyo-caller-thread-id", "thread-a");

  for (const request of [stamped, await f.request("local-owner")]) {
    const response = await f.hub.handle(request, "codex", "/v1/responses");
    expect(response.status).toBe(200);
    await response.text();
  }

  const invalid = await f.request("local-owner");
  invalid.headers.set(
    HUB_TOKEN_HEADER,
    `${invalid.headers.get(HUB_TOKEN_HEADER)}x`,
  );
  expect((await f.hub.handle(invalid, "codex", "/v1/responses")).status).toBe(
    401,
  );
  expect(f.upstream).toHaveBeenCalledTimes(2);
});

it("authenticates before resolving a submitted image and dispatches identical content once", async () => {
  const f = await fixture();
  await f.add("user-a");
  const start = await f.request("user-a");
  const image = Buffer.alloc(80000, 7);
  const ticket = "a".repeat(32);

  const body = Buffer.from(
    JSON.stringify({
      model: "fixture-model",
      input: [
        {
          type: "input_image",
          image_url: "data:image/jpeg;base64," + image.toString("base64"),
        },
      ],
    }),
  );

  const current = historyEntry(body);

  const packed = (await packImageHistory(
    current,
    null,
    [imageOffer(ticket, image)],
    body.length,
  ))!;

  const request = (token = start.headers.get(HUB_TOKEN_HEADER)!) =>
    new Request("http://localhost" + HISTORY_ROUTE, {
      method: "POST",
      body: new Uint8Array(packed.body),
      headers: {
        "content-type": "application/json",
        [HUB_TOKEN_HEADER]: token,
        [HISTORY_HEADER]: packed.compressed
          ? HISTORY_IMAGES_PACKED
          : HISTORY_IMAGES,
      },
    });

  const resolve = vi.fn(async () => image);
  expect(
    (await f.hub.handle(request("invalid"), "codex", HISTORY_ROUTE, resolve))
      .status,
  ).toBe(401);
  expect(resolve).not.toHaveBeenCalled();

  for (const read of [
    undefined,
    async () => null,
    async () => Buffer.alloc(image.length),
  ]) {
    const miss = await f.hub.handle(request(), "codex", HISTORY_ROUTE, read);
    expect(miss.headers.get(HISTORY_HEADER)).toBe(HISTORY_MISS);
  }

  expect(f.upstream).not.toHaveBeenCalled();

  const response = await f.hub.handle(
    request(),
    "codex",
    HISTORY_ROUTE,
    resolve,
  );

  await expect(response.json()).resolves.toEqual({ ok: true });
  expect(response.headers.get(HISTORY_HEADER)).toBe(historyAck(current));
  expect(resolve).toHaveBeenCalledWith(
    expect.objectContaining({
      actorUserId: "user-a",
      hostId: "host-test",
      sessionId: "thread-a",
    }),
    ticket,
    image.toString("base64").length,
  );
  expect(f.upstream).toHaveBeenCalledTimes(1);
  const init = f.upstream.mock.calls[0]![1]!;
  expect(Buffer.from(init.body as ArrayBuffer).equals(body)).toBe(true);
  expect(new Headers(init.headers).get(HISTORY_HEADER)).toBeNull();
});

it("restores acknowledged chunks only in the authenticated scope and checks them before dispatch", async () => {
  const f = await fixture();
  await f.add("user-a");
  const token = (await f.request("user-a")).headers.get(HUB_TOKEN_HEADER)!;

  const other = (await f.request("user-a", "thread-b")).headers.get(
    HUB_TOKEN_HEADER,
  )!;

  const image =
    "data:image/jpeg;base64," + randomBytes(256 * 1024).toString("base64");

  const entry = (turn: string) =>
    historyEntry(
      Buffer.from(
        JSON.stringify({
          model: "fixture-model",
          input: [turn, image, turn, image],
        }),
      ),
    );

  const base = entry("base");
  const current = entry("larger turn");

  const send = (
    route: string,
    bytes: Uint8Array,
    key: string,
    marker: string,
  ) =>
    f.hub.handle(
      new Request("http://localhost" + route, {
        method: "POST",
        body: new Uint8Array(bytes),
        headers: {
          [HUB_TOKEN_HEADER]: key,
          [HISTORY_HEADER]: marker,
          [HISTORY_CHUNKS_HEADER]: HISTORY_CHUNKS,
          [route === HISTORY_ROUTE
            ? HISTORY_ENCODING_HEADER
            : "content-encoding"]: "zstd",
          "content-type": "application/json",
        },
      }),
      "codex",
      route,
    );

  const seed = await send(
    RESPONSES_ROUTE,
    zstdCompressSync(base.bytes),
    token,
    HISTORY_OFFER,
  );

  expect(seed.headers.get(HISTORY_HEADER)).toBe(historyAck(base, true));
  await seed.text();

  const sender = new HistoryChunks("sender");
  onTestFinished(() => sender.clear());
  sender.remember("thread", base);
  const patch = sender.encode("thread", current, current.bytes.length)!;
  const packed = await packHistory(patch);
  const marker = packed.compressed ? HISTORY_CHUNKS_PACKED : HISTORY_CHUNKS;
  const corrupt = Buffer.from(patch);
  corrupt[2] = corrupt[2]! ^ 1;

  for (const response of [
    await send(HISTORY_ROUTE, packed.body, other, marker),
    await send(HISTORY_ROUTE, corrupt, token, HISTORY_CHUNKS),
  ]) {
    expect(response.status).toBe(409);
    expect(response.headers.get(HISTORY_HEADER)).toBe(HISTORY_MISS);
  }

  expect(f.upstream).toHaveBeenCalledTimes(1);

  const result = await send(HISTORY_ROUTE, packed.body, token, marker);
  expect(result.headers.get(HISTORY_HEADER)).toBe(historyAck(current, true));
  await result.text();
  expect(f.upstream).toHaveBeenCalledTimes(2);
  const init = f.upstream.mock.calls[1]![1]!;
  expect(new Headers(init.headers).get(HISTORY_CHUNKS_HEADER)).toBeNull();
  expect(
    zstdDecompressSync(Buffer.from(init.body as ArrayBuffer)).equals(
      current.bytes,
    ),
  ).toBe(true);
});

it("scopes Codex history to the exact authenticated credential and direct unstamped requests", async () => {
  const f = await fixture();
  await f.add("user-a");
  const initial = await f.request("user-a");
  const token = initial.headers.get(HUB_TOKEN_HEADER);

  if (token === null) throw new Error("Missing fixture token.");

  const entry = (tail: string) =>
    historyEntry(
      Buffer.from(
        JSON.stringify({
          model: "fixture-model",
          input: "a".repeat(66_000) + tail,
        }),
      ),
    );

  const base = entry("first");
  const patch = encodeHistory(base, entry("next"));

  if (patch === null) throw new Error("Expected a fixture history patch.");

  const request = (
    route: string,
    bytes: Uint8Array,
    signedToken: string,
    overrides: Record<string, string> = {},
  ) =>
    new Request("http://localhost" + route, {
      method: "POST",
      headers: {
        [HUB_TOKEN_HEADER]: signedToken,
        [HISTORY_HEADER]: HISTORY_OFFER,
        "content-type": "application/json; charset=utf-8",
        session_id: "same-provider-session",
        ...overrides,
      },
      body: new Uint8Array(bytes),
    });

  const seeded = await f.hub.handle(
    request(RESPONSES_ROUTE, base.bytes, token),
    "codex",
    RESPONSES_ROUTE,
  );

  expect(seeded.status).toBe(200);
  expect(seeded.headers.get(HISTORY_HEADER)).toBe(historyAck(base));
  await seeded.text();

  const other = await f.request("user-a", "thread-b");
  const otherToken = other.headers.get(HUB_TOKEN_HEADER);
  await f.tokens.rotate("host-test");
  const rotated = await f.request("user-a");
  const rotatedToken = rotated.headers.get(HUB_TOKEN_HEADER);

  if (otherToken === null || rotatedToken === null || rotatedToken === token)
    throw new Error("Missing a distinct fixture token.");

  const requests = [
    request(HISTORY_ROUTE, patch, otherToken),
    request(HISTORY_ROUTE, patch, rotatedToken),
    request(HISTORY_ROUTE, patch, token, {
      "x-omnyo-run-principal-id": "user-a",
      "x-omnyo-caller-thread-id": "thread-a",
    }),
    request(HISTORY_ROUTE + "?test", patch, token),
  ];

  for (const delta of requests) {
    const response = await f.hub.handle(delta, "codex", HISTORY_ROUTE);
    expect(response.status).toBe(409);
    expect(response.headers.get(HISTORY_HEADER)).toBe(HISTORY_MISS);
  }

  const forged = await f.hub.handle(
    request(HISTORY_ROUTE, patch, "invalid"),
    "codex",
    HISTORY_ROUTE,
  );

  expect(forged.status).toBe(401);
  expect(forged.headers.get(HISTORY_HEADER)).toBeNull();

  f.setParent(rotatedToken);

  const nested = await f.hub.handle(
    request(HISTORY_ROUTE, patch, token),
    "codex",
    HISTORY_ROUTE,
  );

  expect(nested.status).toBe(409);
  expect(nested.headers.get(HISTORY_HEADER)).toBe(HISTORY_MISS);
  expect(f.upstream).toHaveBeenCalledTimes(1);
});

it("cannot bypass stamped binding or reuse another thread's parent capability", async () => {
  const f = await fixture();
  f.setParent(
    await f.tokens.forRun({
      actorUserId: "user-a",
      hostId: "host-test",
      provider: "codex",
      sessionId: "parent-thread",
    }),
  );
  const request = await f.request("user-a");
  request.headers.set("x-omnyo-run-principal-id", "user-a");
  request.headers.set("x-omnyo-caller-thread-id", "thread-a");
  expect((await f.hub.handle(request, "codex", "/v1/responses")).status).toBe(
    403,
  );
  expect(f.upstream).not.toHaveBeenCalled();
  f.setParent(
    await f.tokens.forRun({
      actorUserId: "user-a",
      hostId: "host-test",
      provider: "codex",
      sessionId: "thread-a",
    }),
  );
  const matching = await f.request("user-a");
  matching.headers.set("x-omnyo-run-principal-id", "user-a");
  matching.headers.set("x-omnyo-caller-thread-id", "thread-a");
  const response = await f.hub.handle(matching, "codex", "/v1/responses");
  expect(response.status).toBe(200);
  await response.text();
  expect(f.upstream).toHaveBeenCalledTimes(1);
  const forwarded = new Headers(f.upstream.mock.calls[0]?.[1]?.headers);
  expect(forwarded.get(POOL_ACTOR_HEADER)).toBe("user-a");
  expect(forwarded.get(POOL_THREAD_HEADER)).toBe("thread-a");
  expect(forwarded.get("x-omnyo-run-principal-id")).toBeNull();
  expect(forwarded.get("x-omnyo-caller-thread-id")).toBeNull();
});

it("verifies independently signed parent capabilities on every hop without forwarding daemon credentials", async () => {
  const child = await fixture();
  const middle = await fixture();
  const parent = await fixture();
  await parent.add("user-a");

  const mint = (pool: typeof child) =>
    pool.tokens.forRun({
      actorUserId: "user-a",
      hostId: "host-test",
      provider: "codex",
      sessionId: "thread-a",
    });

  const middleToken = await mint(middle);
  const parentToken = await mint(parent);
  child.setParent(middleToken);
  middle.setParent(parentToken);

  for (const [source, target, expectedToken] of [
    [child, middle, middleToken],
    [middle, parent, parentToken],
  ] as const) {
    source.upstream.mockImplementation(async (url, init) => {
      const headers = new Headers(init?.headers);

      if (
        [...headers.keys()].some(
          (name) =>
            name.startsWith("x-omnyo-run-") ||
            name === "x-omnyo-caller-thread-id",
        )
      )
        return new Response(null, { status: 401 });

      if (source.upstream.mock.calls.length === 1)
        expect(headers.get(HUB_TOKEN_HEADER)).toBe(expectedToken);
      expect(headers.get(POOL_ACTOR_HEADER)).toBe("user-a");
      expect(headers.get(POOL_THREAD_HEADER)).toBe("thread-a");

      for (const name of [
        "authorization",
        "cookie",
        "proxy-authorization",
        "x-api-key",
        "x-client-secret",
        "x-omnyo-workflow-token",
      ])
        expect(headers.has(name)).toBe(false);

      return target.hub.handle(
        new Request(String(url), init),
        "codex",
        "/v1/responses",
      );
    });
  }

  const request = await child.request("user-a");
  request.headers.set("x-omnyo-run-id", "fixture-run");
  request.headers.set("x-omnyo-run-principal-id", "user-a");
  request.headers.set("x-omnyo-caller-thread-id", "thread-a");
  request.headers.set("x-omnyo-run-token", "fixture-local-run-token");
  request.headers.set("authorization", "Bearer fixture-daemon-credential");
  request.headers.set("cookie", "fixture=session");
  request.headers.set("proxy-authorization", "Basic fixture-proxy");
  request.headers.set("x-api-key", "fixture-provider-key");
  request.headers.set("x-client-secret", "fixture-client-secret");
  const response = await child.hub.handle(request, "codex", "/v1/responses");
  expect(response.status).toBe(200);
  await response.text();
  expect(child.upstream).toHaveBeenCalledTimes(1);
  expect(middle.upstream).toHaveBeenCalledTimes(1);
  expect(parent.upstream).toHaveBeenCalledTimes(1);

  child.setParent(`${middleToken}x`);

  const forged = await child.hub.handle(
    await child.request("user-a"),
    "codex",
    "/v1/responses",
  );

  expect(forged.status).toBe(401);
  await forged.text();
  expect(parent.upstream).toHaveBeenCalledTimes(1);
});

it("rejects partial, conflicting or forged parent attribution before quota and workflow access", async () => {
  const f = await fixture();
  const accounts = vi.spyOn(f.accounts, "list");

  for (const stamps of [
    { [POOL_ACTOR_HEADER]: "user-a" },
    { [POOL_THREAD_HEADER]: "thread-a" },
    { [POOL_ACTOR_HEADER]: "user-b", [POOL_THREAD_HEADER]: "thread-a" },
    { [POOL_ACTOR_HEADER]: "user-a", [POOL_THREAD_HEADER]: "thread-b" },
    {
      [POOL_ACTOR_HEADER]: "user-a",
      [POOL_THREAD_HEADER]: "thread-a",
      "x-omnyo-run-principal-id": "user-b",
      "x-omnyo-caller-thread-id": "thread-a",
    },
    { "x-omnyo-run-id": "fixture-run" },
  ]) {
    for (const workflow of [false, true]) {
      const request = await f.request("user-a");

      for (const [name, value] of Object.entries(stamps))
        request.headers.set(name, value);

      if (workflow)
        request.headers.set("x-omnyo-workflow-token", "fixture-workflow");
      expect(
        (await f.hub.handle(request, "codex", "/v1/responses")).status,
      ).toBe(401);
    }
  }

  const workflow = await f.request("user-a");
  workflow.headers.set(POOL_ACTOR_HEADER, "user-a");
  workflow.headers.set(POOL_THREAD_HEADER, "thread-a");
  workflow.headers.set("x-omnyo-workflow-token", "fixture-workflow");
  expect((await f.hub.handle(workflow, "codex", "/v1/responses")).status).toBe(
    403,
  );
  expect(accounts).not.toHaveBeenCalled();
  expect(f.upstream).not.toHaveBeenCalled();
});

it("does not let workflow capabilities bypass a daemon-scoped shared request", async () => {
  const f = await fixture();
  const accounts = vi.spyOn(f.accounts, "list");
  const request = await f.request("user-a");
  request.headers.set("x-omnyo-run-principal-id", "user-b");
  request.headers.set("x-omnyo-caller-thread-id", "thread-a");
  request.headers.set("x-omnyo-workflow-token", "fixture-workflow");
  expect((await f.hub.handle(request, "codex", "/v1/responses")).status).toBe(
    401,
  );
  request.headers.set("x-omnyo-run-principal-id", "user-a");
  expect((await f.hub.handle(request, "codex", "/v1/responses")).status).toBe(
    403,
  );
  expect(accounts).not.toHaveBeenCalled();
  expect(f.upstream).not.toHaveBeenCalled();
});

it("filters account authority before quota selection and never follows another actor's affinity", async () => {
  const f = await fixture();
  const first = await f.add("user-a");
  const second = await f.add("user-b");

  const firstResponse = await f.hub.handle(
    await f.request("user-a"),
    "codex",
    "/v1/responses",
  );

  expect(firstResponse.status).toBe(200);
  await firstResponse.text();

  const secondResponse = await f.hub.handle(
    await f.request("user-b"),
    "codex",
    "/v1/responses",
  );

  expect(secondResponse.status).toBe(200);
  await secondResponse.text();
  const used = await f.accounts.list();
  expect(used.find((account) => account.id === first.id)?.lastUsedAt).toBe(
    1000,
  );
  expect(used.find((account) => account.id === second.id)?.lastUsedAt).toBe(
    1000,
  );

  const headers = f.upstream.mock.calls.map(([, init]) =>
    new Headers(init?.headers).get("authorization"),
  );

  expect(headers).toEqual(["Bearer fixture-user-a", "Bearer fixture-user-b"]);
  const rows = f.db.prepare("SELECT affinity_key FROM pool_affinity").all();
  expect(JSON.stringify(rows)).toContain("user-a");
  expect(JSON.stringify(rows)).toContain("user-b");
  expect(
    (await f.hub.handle(await f.request("user-c"), "codex", "/v1/responses"))
      .status,
  ).not.toBe(200);
  expect(f.upstream).toHaveBeenCalledTimes(2);
});

it("rechecks restricted access and actor revocation before using a credential", async () => {
  const f = await fixture();
  const account = await f.add("local-owner", "restricted", ["user-a"]);
  const request = await f.request("user-a");
  await f.accounts.setAccess(account.id, {
    audience: "personal",
    allowedUserIds: [],
  });
  expect(
    (await f.hub.handle(request, "codex", "/v1/responses")).status,
  ).not.toBe(200);
  await f.accounts.setAccess(account.id, {
    audience: "workspace",
    allowedUserIds: [],
  });
  f.revokeActor();
  expect(
    (await f.hub.handle(await f.request("user-a"), "codex", "/v1/responses"))
      .status,
  ).toBe(401);
  expect(f.upstream).not.toHaveBeenCalled();
});

it("does not let a machine bearer mint actor authority or cross providers", async () => {
  const f = await fixture();

  const token = await f.tokens.forRun({
    actorUserId: "user-a",
    hostId: "host-test",
    provider: "codex",
    sessionId: "thread-a",
  });

  const [, body] = token.split(".");

  if (!body) throw new Error("Missing signed body");
  const hostBearer = await f.tokens.forHost("host-test");
  const forged = `run1.${body}.${createHmac("sha256", hostBearer).update(body).digest("base64url")}`;
  expect(await f.tokens.authenticateRun(forged)).toBeNull();
  expect(await f.tokens.authenticateRun(`${token}x`)).toBeNull();
  expect(
    (await f.hub.handle(await f.request("user-a"), "claude", "/v1/messages"))
      .status,
  ).toBe(403);
  expect(f.upstream).not.toHaveBeenCalled();
});

it("enforces actor revocation and rejects stamped runs on actor-codex-pool tokens", async () => {
  const f = await fixture();
  await f.add("user-a");

  const pooledToken = await f.tokens.forRun({
    actorUserId: "user-a",
    hostId: "host-test",
    provider: "codex",
    purpose: "actor-codex-pool",
    sessionId: null,
  });

  const makePooledRequest = (extraHeaders: Record<string, string> = {}) =>
    new Request("http://localhost/v1/responses", {
      method: "POST",
      headers: {
        [HUB_TOKEN_HEADER]: pooledToken,
        "thread-id": "native-thread-1",
        ...extraHeaders,
      },
      body: JSON.stringify({ model: "fixture-model", input: [] }),
    });

  const ok = await f.hub.handle(makePooledRequest(), "codex", "/v1/responses");
  expect(ok.status).toBe(200);
  await ok.text();

  const stamped = await f.hub.handle(
    makePooledRequest({ [POOL_ACTOR_HEADER]: "user-a" }),
    "codex",
    "/v1/responses",
  );

  expect(stamped.status).not.toBe(200);
  await stamped.text();

  f.revokeActor();

  const revoked = await f.hub.handle(
    makePooledRequest(),
    "codex",
    "/v1/responses",
  );

  expect(revoked.status).toBe(401);
  await revoked.text();
});

it("isolates account management by authenticated owner without admin privilege escalation", async () => {
  const { api, harness } = createFakePluginHost({
    pluginId: "account-pool",
    sdk: { hosts: { list: async () => [] } },
  });

  cleanups.push(() => harness.lifecycle.dispose());
  await createAccountPoolPlugin({ env: {} })(api);
  await expect(harness.callRpc("status.get", null)).rejects.toThrow("owner");

  const member = {
    experimental_callerUser: { userId: "user-a", role: "member" as const },
  };

  const admin = {
    experimental_callerUser: { userId: "admin-a", role: "admin" as const },
  };

  const input = {
    provider: "codex",
    apiKey: "fixture-key",
    priority: 1,
    label: "fixture",
  };

  const added = accountSchema.parse(
    await harness.callRpc("account.add", input, member),
  );

  expect(added).toMatchObject({ ownerUserId: "user-a", audience: "personal" });
  expect(await harness.callRpc("account.list", null, admin)).toEqual([]);
  await expect(
    harness.callRpc(
      "account.add",
      { ...input, ownerUserId: "admin-a" },
      member,
    ),
  ).rejects.toThrow();
  await harness.callRpc(
    "account.setAccess",
    {
      accountId: added.id,
      audience: "restricted",
      allowedUserIds: ["admin-a"],
    },
    member,
  );
  expect(await harness.callRpc("account.list", null, admin)).toMatchObject([
    { id: added.id },
  ]);

  const other = accountSchema.parse(
    await harness.callRpc("account.add", { ...input, label: "second" }, admin),
  );

  await expect(
    harness.callRpc(
      "account.reorder",
      { provider: "codex", accountIds: [added.id, other.id] },
      admin,
    ),
  ).rejects.toThrow("owner");
  await expect(
    harness.callRpc("account.disable", { id: added.id }, admin),
  ).rejects.toThrow("owner");
  await expect(
    harness.callRpc(
      "account.remove",
      { id: added.id },
      { experimental_callerUser: { userId: "local-owner", role: "owner" } },
    ),
  ).rejects.toThrow("owner");
  await expect(
    harness.callRpc("token.rotate", { machine: "host-test" }, member),
  ).rejects.toThrow("owner");
  await expect(
    harness.callRpc(
      "bypass.set",
      { threadId: "someone-elses-thread", bypassed: true },
      member,
    ),
  ).rejects.toThrow("owner");
  expect(
    await harness.callRpc("account.disable", { id: added.id }, member),
  ).toMatchObject({ account: { enabled: false } });
});

it("issues route-restricted model-list tokens and actor-scoped health and notices", async () => {
  const seen: Array<{ url: string; auth: string | null }> = [];
  let now = 10_000;
  let failOwnerCodex = false;

  const { api, harness } = createFakePluginHost({
    pluginId: "account-pool",
    sdk: {
      hosts: {
        list: async () => [{ id: "host-test", name: "Test" }],
      },
      plugins: {
        list: async () => ({
          plugins: [{ id: "account-pool", enabled: true }],
        }),
      },
    },
  });

  harness.behavior.experimental_setTeamMembers([
    {
      userId: "user-a",
      role: "member",
      displayName: "User A",
      handle: "user-a",
      avatarUrl: null,
      githubLogin: null,
      membershipGeneration: 1,
    },
  ]);

  await createAccountPoolPlugin({
    env: {},
    now: () => now,
    fetch: async (input, init) => {
      const headers = new Headers(init?.headers);
      const url = String(input);
      seen.push({
        url,
        auth: headers.get("authorization") ?? headers.get("x-api-key"),
      });

      if (url.includes("/models") && url.includes("anthropic")) {
        return Response.json({ data: [], has_more: false, last_id: null });
      }

      if (url.includes("/models")) {
        if (
          failOwnerCodex &&
          headers.get("authorization") === "Bearer sk-owner-personal"
        ) {
          return new Response("unauthorized", { status: 401 });
        }

        return Response.json({ data: [] });
      }

      return Response.json({ ok: true });
    },
  })(api);

  const service = harness.behavior.runService("hub");
  cleanups.push(async () => {
    service.controller.abort();
    await service.done;
    await harness.lifecycle.dispose();
  });

  const ownerCaller = {
    experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  };

  const memberCaller = {
    experimental_callerUser: { userId: "user-a", role: "member" as const },
  };

  await harness.callRpc(
    "account.add",
    {
      provider: "codex",
      apiKey: "sk-owner-personal",
      priority: 1,
      label: "owner-codex",
    },
    ownerCaller,
  );
  await harness.callRpc(
    "account.add",
    {
      provider: "claude",
      apiKey: "sk-owner-claude",
      priority: 1,
      label: "owner-claude",
    },
    ownerCaller,
  );

  await expect(
    harness.behavior.resolveProviderEnv("codex", {
      purpose: "model-list",
      hostId: "host-test",
    }),
  ).rejects.toThrow("could not prepare");
  await expect(
    harness.behavior.resolveProviderEnv("codex", {
      purpose: "model-list",
      hostId: "host-test",
      actorUserId: "user-stranger",
    }),
  ).rejects.toThrow("could not prepare");

  await expect(
    harness.behavior.resolveProviderEnv("codex", {
      purpose: "model-list",
      hostId: "host-test",
      actorUserId: "user-a",
    }),
  ).rejects.toThrow("could not prepare");

  await expect(
    harness.behavior.resolveProviderEnvHealth("codex", {
      hostId: "host-test",
    }),
  ).resolves.toBeNull();
  await expect(
    harness.behavior.resolveProviderEnvHealth("codex", {
      hostId: "host-test",
      actorUserId: "user-a",
    }),
  ).resolves.toBeNull();
  await expect(
    harness.behavior.resolveProviderModelNotice("codex", {
      hostId: "host-test",
    }),
  ).resolves.toBeNull();

  const ownerCodexEnv = await harness.behavior.resolveProviderEnv("codex", {
    purpose: "model-list",
    hostId: "host-test",
    actorUserId: "local-owner",
  });

  expect(ownerCodexEnv.map((entry) => entry.name)).toEqual([
    "CODEX_OPENAI_BASE_URL",
    "CODEX_POOL_AUTH_TOKEN",
  ]);

  const ownerCodexToken = String(
    ownerCodexEnv.find((entry) => entry.name === "CODEX_POOL_AUTH_TOKEN")
      ?.value,
  );

  const codexModelsRes = await harness.behavior.fetchHttp("GET", "/v1/models", {
    headers: { "x-omnyo-account-pool-token": ownerCodexToken },
  });

  expect(codexModelsRes.status).toBe(200);
  await codexModelsRes.text();
  expect(seen.at(-1)?.auth).toBe("Bearer sk-owner-personal");

  for (const [method, path] of [
    ["POST", "/v1/responses"],
    ["GET", "/availability"],
    ["GET", "/retry-availability?provider=codex&family=other"],
  ] as const) {
    const blocked = await harness.behavior.fetchHttp(method, path, {
      headers: { "x-omnyo-account-pool-token": ownerCodexToken },
      ...(method === "POST" ? { body: "{}" } : {}),
    });

    expect(blocked.status).toBe(403);
    await blocked.text();
  }

  const stampedCodex = await harness.behavior.fetchHttp("GET", "/v1/models", {
    headers: {
      "x-omnyo-account-pool-token": ownerCodexToken,
      "x-omnyo-run-principal-id": "local-owner",
      "x-omnyo-caller-thread-id": "model-list",
    },
  });

  expect(stampedCodex.status).toBe(401);
  await stampedCodex.text();

  const ownerClaudeEnv = await harness.behavior.resolveProviderEnv(
    "claude-code",
    {
      purpose: "model-list",
      hostId: "host-test",
      actorUserId: "local-owner",
    },
  );

  const ownerClaudeToken = String(
    ownerClaudeEnv.find((entry) => entry.name === "ANTHROPIC_AUTH_TOKEN")
      ?.value,
  );

  expect(
    ownerClaudeEnv.some((entry) =>
      entry.name.startsWith("OMNYO_ACCOUNT_POOL_PARENT_"),
    ),
  ).toBe(false);

  const claudeModelsRes = await harness.behavior.fetchHttp(
    "GET",
    "/claude/v1/models",
    {
      headers: { authorization: `Bearer ${ownerClaudeToken}` },
    },
  );

  expect(claudeModelsRes.status).toBe(200);
  await claudeModelsRes.text();
  expect(seen.at(-1)?.auth).toBe("sk-owner-claude");

  const blockedClaudeInference = await harness.behavior.fetchHttp(
    "POST",
    "/v1/messages",
    {
      headers: { authorization: `Bearer ${ownerClaudeToken}` },
      body: "{}",
    },
  );

  expect(blockedClaudeInference.status).toBe(403);
  await blockedClaudeInference.text();

  await harness.callRpc(
    "account.add",
    {
      provider: "codex",
      apiKey: "sk-member-a",
      priority: 1,
      label: "member-codex",
    },
    memberCaller,
  );

  const memberCodexEnv = await harness.behavior.resolveProviderEnv("codex", {
    purpose: "model-list",
    hostId: "host-test",
    actorUserId: "user-a",
  });

  const memberCodexToken = String(
    memberCodexEnv.find((entry) => entry.name === "CODEX_POOL_AUTH_TOKEN")
      ?.value,
  );

  const memberModelsRes = await harness.behavior.fetchHttp(
    "GET",
    "/v1/models",
    {
      headers: { "x-omnyo-account-pool-token": memberCodexToken },
    },
  );

  expect(memberModelsRes.status).toBe(200);
  await memberModelsRes.text();
  expect(seen.at(-1)?.auth).toBe("Bearer sk-member-a");

  await expect(
    harness.behavior.resolveProviderEnvHealth("codex", {
      hostId: "host-test",
      actorUserId: "user-a",
    }),
  ).resolves.toEqual({
    label: "Proxied",
    statusMessage: "Credentials are provided by the Account Pooler hub.",
  });

  const memberAccountId = (
    (await harness.callRpc("account.list", null, memberCaller)) as Array<{
      id: string;
    }>
  )[0]!.id;

  await harness.callRpc(
    "account.disable",
    { id: memberAccountId },
    memberCaller,
  );

  await expect(
    harness.behavior.resolveProviderModelNotice("codex", {
      hostId: "host-test",
      actorUserId: "user-a",
    }),
  ).resolves.toBeNull();
  await expect(
    harness.behavior.resolveProviderEnvHealth("codex", {
      hostId: "host-test",
      actorUserId: "user-a",
    }),
  ).resolves.toBeNull();

  await harness.callRpc(
    "account.enable",
    { id: memberAccountId },
    memberCaller,
  );
  harness.behavior.experimental_setTeamMembers([]);
  await expect(
    harness.behavior.resolveProviderEnv("codex", {
      purpose: "model-list",
      hostId: "host-test",
      actorUserId: "user-a",
    }),
  ).rejects.toThrow("could not prepare");

  const revokedRes = await harness.behavior.fetchHttp("GET", "/v1/models", {
    headers: { "x-omnyo-account-pool-token": memberCodexToken },
  });

  expect([401, 403]).toContain(revokedRes.status);
  await revokedRes.text();

  failOwnerCodex = true;

  const erroredRes = await harness.behavior.fetchHttp("GET", "/v1/models", {
    headers: { "x-omnyo-account-pool-token": ownerCodexToken },
  });

  expect(erroredRes.status).toBe(401);
  await erroredRes.text();

  await expect(
    harness.behavior.resolveProviderModelNotice("codex", {
      hostId: "host-test",
      actorUserId: "local-owner",
    }),
  ).resolves.toEqual({
    message: "OpenAI accounts unavailable",
    detail: null,
    until: null,
  });
  await expect(
    harness.behavior.resolveProviderModelNotice("codex", {
      hostId: "host-test",
    }),
  ).resolves.toBeNull();
});

it("allows unattended provider-retry plugin lookups scoped to each thread owner without crossing actors", async () => {
  const { api, harness } = createFakePluginHost({
    pluginId: "account-pool",
    sdk: {
      hosts: { list: async () => [{ id: "host-test", name: "Test" }] },
      threads: {
        events: {
          list: async () => [
            {
              data: {
                requestId: "creq_retry_1",
                execution: { model: "gpt-6.2-sol" },
              },
            },
          ],
        },
      },
    },
  });

  harness.behavior.experimental_setTeamMembers([
    {
      userId: "user-a",
      role: "member",
      displayName: "User A",
      handle: "user-a",
      avatarUrl: null,
      githubLogin: null,
      membershipGeneration: 1,
    },
  ]);

  await createAccountPoolPlugin({ env: {} })(api);
  cleanups.push(() => harness.lifecycle.dispose());

  const ownerCaller = {
    experimental_callerUser: { userId: "local-owner", role: "owner" as const },
  };

  const memberCaller = {
    experimental_callerUser: { userId: "user-a", role: "member" as const },
  };

  await harness.callRpc(
    "account.add",
    {
      provider: "codex",
      apiKey: "sk-owner",
      priority: 1,
      label: "owner-codex",
    },
    ownerCaller,
  );

  const memberAccount = accountSchema.parse(
    await harness.callRpc(
      "account.add",
      {
        provider: "codex",
        apiKey: "sk-member",
        priority: 1,
        label: "member-codex",
      },
      memberCaller,
    ),
  );

  harness.experimental_setThreadOwner("thr_owner", "local-owner");
  harness.experimental_setThreadOwner("thr_member", "user-a");

  await harness.behavior.resolveProviderEnv("codex", {
    threadId: "thr_owner",
    projectId: "proj-1",
    hostId: "host-test",
    actorUserId: "local-owner",
  });
  await harness.behavior.resolveProviderEnv("codex", {
    threadId: "thr_member",
    projectId: "proj-1",
    hostId: "host-test",
    actorUserId: "user-a",
  });

  const providerRetryCaller = {
    experimental_caller: {
      kind: "plugin" as const,
      pluginId: "provider-retry",
    },
    experimental_callerUser: null,
  };

  await expect(
    harness.callRpc(
      retryAvailabilityMethod,
      { threadId: "thr_owner", requestId: "creq_retry_1" },
      providerRetryCaller,
    ),
  ).resolves.toEqual({ kind: "ready" });

  await expect(
    harness.callRpc(
      retryAvailabilityMethod,
      { threadId: "thr_member", requestId: "creq_retry_1" },
      providerRetryCaller,
    ),
  ).resolves.toEqual({ kind: "ready" });

  await harness.callRpc(
    "account.disable",
    { id: memberAccount.id },
    memberCaller,
  );

  await expect(
    harness.callRpc(
      retryAvailabilityMethod,
      { threadId: "thr_member", requestId: "creq_retry_1" },
      providerRetryCaller,
    ),
  ).resolves.toEqual({ kind: "unavailable", reason: "no-enabled-account" });

  await expect(
    harness.callRpc(
      retryAvailabilityMethod,
      { threadId: "thr_owner", requestId: "creq_retry_1" },
      providerRetryCaller,
    ),
  ).resolves.toEqual({ kind: "ready" });

  await expect(
    harness.callRpc(
      retryAvailabilityMethod,
      { threadId: "thr_unknown", requestId: "creq_retry_1" },
      providerRetryCaller,
    ),
  ).resolves.toEqual({ kind: "not-routed" });

  await expect(
    harness.callRpc(
      retryAvailabilityMethod,
      { threadId: "thr_owner", requestId: "creq_retry_1" },
      {
        experimental_caller: {
          kind: "plugin" as const,
          pluginId: "other-plugin",
        },
        experimental_callerUser: null,
      },
    ),
  ).rejects.toThrow("owner");
});
