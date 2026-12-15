import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import {
  webhookDefinitionDigest,
  webhookKeySpace,
  type WebhookBinding,
} from "./bot-webhook-rules.js";
import Database from "better-sqlite3";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectorSetupMigration } from "./connector-issuers.js";
import type { registerConnectorRuntime } from "./connector-runtime.js";
import { webhookActionMigration } from "./webhook-owners.js";
import { connectorMigration } from "./bot-connector-intake.js";
import { createBotConnectors } from "./bot-connectors.js";
import plugin, { installAutomations } from "./server.js";
import {
  registerBotWebhooks,
  webhookMigration,
  type WebhookAuthority,
} from "./bot-webhooks.js";

const epoch = 1_700_000_000;

const path = "/api/v1/plugins/automations/http/webhooks/release";

const body = '{"releaseId":"web-84","build":7,"failed":true}';

function bytes(version: number) {
  return Buffer.from(Array.from({ length: 32 }, (_, i) => i + version - 1));
}

function request(
  payload = body,
  {
    version = 1,
    seconds = epoch,
    id = "msg_01",
    signed = payload,
    routed = false,
    signature = "v1," +
      createHmac("sha256", bytes(version))
        .update(id + "." + seconds + "." + signed)
        .digest("base64"),
  } = {},
) {
  const headers = new Headers({
    "content-type": "application/json",
    "webhook-id": id,
    "webhook-timestamp": String(seconds),
    "webhook-signature": signature,
  });

  if (routed) headers.set("x-omnyo-gate-auth", "anonymous");

  return { method: "POST", headers, body: payload };
}

const cleanup: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "bot-webhook-"));
  const file = join(dir, "intake.db");
  let db = new Database(file);
  db.exec(
    connectorMigration +
      webhookMigration +
      "CREATE TABLE effects(id TEXT PRIMARY KEY, payload TEXT)",
  );
  let now = epoch * 1000;
  let active = true;
  let revoked = false;
  let execution: "read-only" | "unavailable" = "read-only";

  const binding: WebhookBinding = {
    definition: {
      hookId: "release",
      eventType: "release.failed",
      version: 1,
      fields: [
        { field: "releaseId", type: "text", parameter: "release" },
        { field: "build", type: "integer", parameter: "number" },
        { field: "failed", type: "boolean", parameter: "failure" },
      ],
      action: { kind: "automation", id: "review-release", revision: 4 },
    },
    connectionId: "connection",
    status: "ready",
    signing: { version: 1, prior: null },
    route: {
      workspaceId: "workspace",
      projectId: "web",
      profileId: "reviewer",
      assignmentId: "assignment",
      assignmentRevision: 1,
      generation: 1,
      roleRevision: 1,
      principalId: "owner",
      audience: "private",
      actorId: "builder",
      accountId: "account",
      organizationId: "org",
      connectionRevision: "c1",
      bindingRevision: "b1",
      rule: { id: "release-rule", revision: 2 },
      intake: {
        id: "read",
        revision: 1,
        operation: "webhook.events.receive",
        resourceId: "release",
        artifact: "artifact",
        contract: "intake",
        version: "1",
        expiresAt: null,
      },
    },
  };

  const { route } = binding;

  const grant = {
    ...route.intake,
    state: "active",
    duration: "rule" as const,
    principal: "owner",
    issuer: "automations",
    connectionRevision: "c1",
    request: {
      projectId: "web",
      scope: {
        ...route,
        operation: route.intake.operation,
        resourceId: "release",
      },
    },
  };

  const authority: WebhookAuthority = {
    reviewed: (id) =>
      id === binding.definition.hookId
        ? {
            route,
            connectionId: binding.connectionId,
            status: binding.status,
            definitionDigest: webhookDefinitionDigest(binding.definition),
          }
        : null,
    canInspect: () => true,
    stopRequest: () => {
      throw new Error("Unexpected stop");
    },
    liveGrant: (id) => (id === grant.id && !revoked ? grant : undefined),
    resolve: () => [
      {
        route,
        status: binding.status,
        validUntil: now + 60_000,
        installationId: binding.connectionId,
        connectionId: binding.connectionId,
        workspaceId: "workspace",
        actors: ["builder"],
        kinds: ["release.failed"],
        conversation: "release",
        objectRevision: "v1",
        execution,
        destination: null,
      },
    ],
    reserveAction(admission, action) {
      db.prepare("INSERT INTO effects VALUES(?,?)").run(
        admission.requestId,
        JSON.stringify(action),
      );

      return admission.requestId;
    },
  };

  const context: Context = {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_signal: new AbortController().signal,
    experimental_callerUser: { userId: "owner", role: "owner" },
    experimental_humanActionContext: {
      sessionId: "session",
      ownerKey: "workspace",
      ownerInteractive: true,
      ownerAdminInteractive: true,
      expiresAt: now + 3600_000,
    },
  };

  const keys = new Map(
    [1, 2].map((n) => [
      "webhooks/" + webhookKeySpace(binding) + "/" + n,
      "whsec_" + bytes(n).toString("base64"),
    ]),
  );

  const vault = { get: async (name: string) => keys.get(name) };
  const hosts: ReturnType<typeof createFakePluginHost>[] = [];

  function open() {
    const host = createFakePluginHost({ pluginId: "automations" });
    hosts.push(host);

    const receiver = registerBotWebhooks(
      {
        ...host.api,
        experimental_connectorReady: () => active,
        experimental_secrets: {
          ...host.api.experimental_secrets,
          get: (name) => vault.get(name),
        },
      },
      db,
      authority,
      () => now,
    );

    const http = host.harness.registrations.httpRoutes.find(
      (r) => r.path === "/webhooks/:hookId",
    );

    if (!http || http.method !== "POST" || http.auth !== "none")
      throw new Error("Missing signed route");
    const app = new Hono();
    app.post("/api/v1/plugins/automations/http/*", http.handler);

    return { receiver, app, harness: host.harness };
  }

  cleanup.push(async () => {
    db.close();

    for (const host of hosts) await host.harness.dispose();
    rmSync(dir, { recursive: true });
  });

  let server = open();
  server.receiver.configure(binding, context);

  return {
    configure: (ctx = context) => server.receiver.configure(binding, ctx),
    binding,
    vault,
    grant,
    context,
    authority,
    get db() {
      return db;
    },
    post: (init = request(), url = path) => server.app.request(url, init),
    read: (ctx = context) => server.receiver.read({ hookId: "release" }, ctx),
    drain: () => server.harness.runSchedule("webhook-intake"),
    effects: () =>
      db
        .prepare<[], { payload: string }>("SELECT payload FROM effects")
        .all()
        .map((row) => JSON.parse(row.payload)),
    restart() {
      db.close();
      db = new Database(file);
      server = open();
    },
    pause: () => {
      binding.status = "paused";
    },
    revoke: () => {
      revoked = true;
    },
    time: (offset: number) => {
      now = epoch * 1000 + offset;
    },
    readiness: (value: boolean) => {
      active = value;
    },
    execution: (value: typeof execution) => {
      execution = value;
    },
  };
}

it("upgrades the shared connector store and resumes a pending named action only on the active installation", async () => {
  const f = fixture();
  let host = createFakePluginHost({ pluginId: "automations" });
  cleanup.push(() => host.harness.dispose());

  const legacy = host.api.storage;
  await plugin({
    ...host.api,
    storage: {
      ...legacy,
      migrate(db, statements) {
        const order = [
          connectorMigration,
          connectorSetupMigration,
          webhookMigration,
          webhookActionMigration,
        ];

        expect(statements.filter((step) => order.includes(step))).toEqual(
          order,
        );
        legacy.migrate(
          db,
          statements.slice(0, statements.indexOf(webhookMigration)),
        );
      },
    },
  });
  expect(host.harness.registrations.httpRoutes).toEqual([]);
  const db = host.api.storage.database();
  db.prepare("INSERT INTO bot_connector_events VALUES(?,?,?,?)").run(
    "prior",
    "prior",
    "{}",
    epoch,
  );
  db.exec("CREATE TABLE reservations(id TEXT PRIMARY KEY)");
  const clock = vi.spyOn(Date, "now").mockReturnValue(epoch * 1000);
  cleanup.push(async () => {
    clock.mockRestore();
  });
  let receiver: ReturnType<typeof registerConnectorRuntime>;

  async function activate() {
    host = await host.harness.reload(async (api) => {
      const instance = api.storage.database();
      await installAutomations(
        {
          ...api,
          experimental_connectorReady: () => true,
          experimental_botSources: {
            registerReader() {},
            register() {},
            read: async () => ({ state: "held" }),
            checkScope: () => "allowed",
            activeGrantSession: () => false,
            inspect: () => ({ kind: "missing", publisher: "fixture" }),
          },
          experimental_secrets: {
            ...api.experimental_secrets,
            get: f.vault.get,
          },
        },
        undefined,
        () => ({
          attach(runtime) {
            receiver = runtime;

            return () => {};
          },
          access: {
            ...f.authority,
            verifiedInstallation: () => null,
            canRead: () => false,
            reserveRequest() {
              throw new Error("Unexpected generic reservation");
            },
          },
          webhooks: {
            reviewed: f.authority.reviewed,
            canInspect: f.authority.canInspect,
            reserveAction({ requestId }) {
              instance
                .prepare("INSERT INTO reservations VALUES(?)")
                .run(requestId);

              return requestId;
            },
          },
        }),
      );
    });

    const current = host.harness.registrations.httpRoutes.filter(
      (r) => r.path === "/webhooks/:hookId",
    );

    expect(current).toHaveLength(1);
    const server = new Hono();
    server.post("/api/v1/plugins/automations/http/*", current[0]!.handler);

    return server;
  }

  const original = await activate();
  receiver!.hooks!.configure(f.binding, f.context);
  const response = await original.request(path, request());
  expect(response.status).toBe(202);
  const originalReceipt = await response.text();
  const next = await activate();
  expect((await original.request(path, request())).status).toBe(503);
  expect(await (await next.request(path, request())).text()).toBe(
    originalReceipt,
  );
  const active = host.api.storage.database();
  expect(
    active.prepare("SELECT count(*) AS total FROM bot_connector_events").get(),
  ).toEqual({ total: 2 });

  const id = active
    .prepare<[], { request: string }>(
      "SELECT request FROM bot_connector_requests",
    )
    .get()!.request;

  expect(await receiver!.dispatch(id)).toBe("admitted");
  expect(await receiver!.dispatch(id)).toBe("admitted");
  expect(active.prepare("SELECT * FROM reservations").all()).toEqual([{ id }]);
  expect(active.prepare("SELECT * FROM bot_connector_outbox").all()).toEqual(
    [],
  );
});

describe("named webhook intake", () => {
  it("authenticates original bytes with a fixed Standard Webhooks v1 vector on both paths", async () => {
    const f = fixture();
    const signature = "v1,HMyH/U5np6AmwlHwDInOYz8TDtNbeo76hnDPfrC8N/A=";

    for (const routed of [false, true]) {
      expect(
        (await f.post(request(body + " ", { signature, routed }))).status,
      ).toBe(401);
      const response = await f.post(request(body, { signature, routed }));
      expect(response.status).toBe(202);
      expect(await response.json()).toEqual({
        receipt: expect.stringMatching(/^[a-f0-9-]{36}$/u),
      });
    }

    expect(f.read().receiptCount).toBe(1);
    expect(f.effects()).toEqual([]);
  });

  it("returns one durable receipt after concurrent calls, loss of acknowledgement and restart", async () => {
    const f = fixture();

    const responses = await Promise.all(
      Array.from({ length: 8 }, () => f.post()),
    );

    expect(responses.map((r) => r.status)).toEqual(Array(8).fill(202));
    const receipts = await Promise.all(responses.map((r) => r.text()));
    expect(new Set(receipts).size).toBe(1);
    f.restart();
    f.time(301000);
    const retry = await f.post(request(body, { seconds: epoch + 301 }));
    expect(retry.status).toBe(202);
    expect(await retry.text()).toBe(receipts[0]);
    expect(
      (
        await f.post(
          request(body.replace("84", "85"), { seconds: epoch + 301 }),
        )
      ).status,
    ).toBe(409);
    expect(f.read()).toMatchObject({
      receiptCount: 1,
      last: { outcome: "conflict" },
    });
    expect(f.effects()).toEqual([]);
    await f.drain();
    f.restart();
    await f.drain();
    expect(f.effects()).toEqual([
      {
        target: { kind: "automation", id: "review-release", revision: 4 },
        inputs: { release: "web-84", number: 7, failure: true },
      },
    ]);

    for (const evidence of [
      f.read(),
      f.db.prepare("SELECT * FROM bot_connector_events").all(),
    ]) {
      expect(JSON.stringify(evidence)).not.toMatch(/web-84|msg_01|whsec_/u);
    }

    expect(f.db.prepare("SELECT * FROM bot_connector_outbox").all()).toEqual(
      [],
    );
  });
});

describe("webhook authorization and recovery", () => {
  it("only records verified rejections, refuses arbitrary fields and never reflects the failed input", async () => {
    const f = fixture();
    expect(
      (await f.post(request(body, { signature: "v1,invalid" }))).status,
    ).toBe(401);
    expect(f.read()).toMatchObject({ receiptCount: 0, last: null });

    for (const invalid of [
      "{",
      "[]",
      "{}",
      body.replace('"build":7', '"build":4,"b\\u0075ild":7'),
      body.replace("7", '"7"'),
      body.replace("true", "null"),
      body.replace("web-84", "a".repeat(1025)),
      ...[
        "host",
        "executable",
        "command",
        "taskOwner",
        "replyTo",
        "__proto__",
      ].map((field) => body.slice(0, -1) + ',"' + field + '":"private-value"}'),
    ]) {
      const response = await f.post(request(invalid));
      expect(response.status).toBe(400);
      expect(await response.text()).toBe("");
    }

    expect(f.read()).toMatchObject({
      receiptCount: 0,
      last: { outcome: "rejected", at: epoch * 1000 },
    });
    await f.drain();
    expect(f.effects()).toEqual([]);
  });

  it("rejects noncanonical paths and bad metadata and enforces the byte limit without content length", async () => {
    const f = fixture();

    for (const url of [
      path + "?x=1",
      path + "/",
      path + "/extra",
      path + "%20",
      path + "x",
      path.replace("release", "%72elease"),
    ])
      expect((await f.post(request(), url)).status).toBe(404);

    const other = request();
    other.headers.set("content-type", "text/plain");
    expect((await f.post(other)).status).toBe(415);

    for (const seconds of [epoch - 301, epoch + 301, epoch * 1000, epoch + 0.1])
      expect((await f.post(request(body, { seconds }))).status).toBe(401);

    for (const id of ["bad.id", "x".repeat(257), ""])
      expect((await f.post(request(body, { id }))).status).toBe(401);

    const full = body.padEnd(65536);
    expect((await f.post(request(full + " "))).status).toBe(413);
    expect((await f.post(request(full, { seconds: epoch - 300 }))).status).toBe(
      202,
    );
    expect((await f.post(request(body, { seconds: epoch + 300 }))).status).toBe(
      202,
    );
    expect(f.read().receiptCount).toBe(1);
  });

  it("checks the overlap at acceptance and revokes both versions together", async () => {
    const f = fixture();
    f.binding.signing = {
      version: 2,
      prior: { version: 1, until: epoch * 1000 + 1000 },
    };
    f.configure();
    f.restart();
    f.time(999);
    expect((await f.post()).status).toBe(202);
    f.time(1000);
    expect((await f.post()).status).toBe(401);
    const fresh = request(body, { version: 2 });
    fresh.headers.set(
      "webhook-signature",
      request().headers.get("webhook-signature") +
        " " +
        fresh.headers.get("webhook-signature"),
    );
    expect((await f.post(fresh)).status).toBe(202);
    f.revoke();

    for (const version of [1, 2])
      expect(
        (await f.post(request(body, { version, id: "new" }))).status,
      ).not.toBe(202);
    await f.drain();
    expect(f.read().receiptCount).toBe(1);
    expect(f.effects()).toEqual([]);
  });

  it("rolls back a failed intake and recovers a failed reservation without duplicate effects", async () => {
    const f = fixture();
    f.db.exec(`CREATE TEMP TRIGGER fail BEFORE INSERT ON bot_webhook_inputs
      BEGIN SELECT RAISE(ABORT,'private storage detail'); END;`);
    const failure = await f.post();
    expect(failure.status).toBe(503);
    expect(failure.headers.has("retry-after")).toBe(true);
    expect(await failure.text()).toBe("");
    expect(f.db.prepare("SELECT * FROM bot_connector_events").all()).toEqual(
      [],
    );
    f.restart();
    expect((await f.post()).status).toBe(202);
    const reserve = f.authority.reserveAction;
    f.authority.reserveAction = (admission, action) => {
      reserve(admission, action);
      throw new Error("interrupted");
    };

    await f.drain();
    expect(f.effects()).toEqual([]);
    f.restart();
    f.authority.reserveAction = reserve;
    await f.drain();
    await f.drain();
    expect(f.effects()).toHaveLength(1);
    expect(f.db.prepare("SELECT inputs FROM bot_webhook_inputs").get()).toEqual(
      { inputs: null },
    );
  });

  it("blocks admission during replacement or pause and rechecks the reviewed action before dispatch", async () => {
    const f = fixture();
    f.readiness(false);
    expect((await f.post()).status).toBe(503);
    f.readiness(true);
    expect((await f.post()).status).toBe(202);
    f.pause();
    expect((await f.post(request(body, { id: "new" }))).status).toBe(404);
    await f.drain();
    f.binding.status = "ready";
    f.execution("unavailable");
    await f.drain();
    f.execution("read-only");
    f.binding.definition.action.revision++;
    await f.drain();
    expect(f.effects()).toEqual([]);
    f.binding.definition.action.revision--;
    await f.drain();
    expect(f.effects()).toHaveLength(1);
  });

  it("erases pending inputs on shared withdrawal and keeps only the replay receipt", async () => {
    const f = fixture();
    const response = await f.post();
    expect(response.status).toBe(202);
    const receipt = await response.text();

    const connectors = createBotConnectors(
      f.db,
      {
        ...f.authority,
        verifiedInstallation: () => null,
        canRead: () => false,
        reserveRequest() {
          throw new Error("Unexpected generic reservation");
        },
      },
      () => true,
    );

    expect(connectors.pending()).toHaveLength(1);
    connectors.withdraw(f.grant.id);
    expect(connectors.pending()).toEqual([]);
    f.restart();
    expect(f.db.prepare("SELECT inputs FROM bot_webhook_inputs").all()).toEqual(
      [{ inputs: null }],
    );
    expect(await (await f.post()).text()).toEqual(receipt);
    await f.drain();
    expect(f.effects()).toEqual([]);
    expect(f.read().receiptCount).toBe(1);
  });

  it("fences an old assignment, key namespace and live history after reassignment", async () => {
    const f = fixture();
    expect((await f.post()).status).toBe(202);
    f.binding.route.generation++;
    f.restart();
    await f.drain();
    expect(f.effects()).toEqual([]);
    expect((await f.post()).status).toBe(404);
    expect(() => f.read()).toThrow();
    f.configure();
    expect((await f.post()).status).toBe(503);
    expect(f.read()).toMatchObject({ receiptCount: 0, last: null });
    f.authority.canInspect = () => false;
    expect(() => f.read()).toThrow();
  });
});

describe("reviewed rules", () => {
  it("pins the review to its workspace and all fields of the current rule grant", () => {
    const f = fixture();

    const other = {
      ...f.context,
      experimental_humanActionContext: {
        ...f.context.experimental_humanActionContext!,
        ownerKey: "other",
      },
    };

    expect(() => f.read(other)).toThrow();
    expect(() => f.configure(other)).toThrow();
    f.grant.request.scope.accountId = "other";
    expect(f.read().status).toBe("reauthorize");
  });
  it("requires the verified owner admin and a current review before changing signing versions", async () => {
    const f = fixture();
    f.binding.signing = { version: 2, prior: null };
    f.authority.canInspect = () => false;
    expect(() => f.configure()).toThrow();
    f.authority.canInspect = () => true;
    expect(() =>
      f.configure({ ...f.context, callerSurface: "agent" }),
    ).toThrow();
    expect(() =>
      f.configure({ ...f.context, experimental_humanActionContext: null }),
    ).toThrow();
    expect((await f.post(request(body, { version: 2 }))).status).toBe(401);
    f.configure();
    f.configure();
    f.restart();
    f.binding.signing = { version: 1, prior: null };
    expect(() => f.configure()).toThrow();
    expect((await f.post()).status).toBe(401);
    expect((await f.post(request(body, { version: 2 }))).status).toBe(202);
  });

  it("rejects routing fields and refuses a different review, actor or ambiguous target", async () => {
    const f = fixture();
    const definition = f.binding.definition;
    const field = definition.fields[0]!;

    for (const parameter of [
      "command",
      "reply_to",
      "taskOwner",
      "hostId",
      "executable",
      "constructor",
      "number",
    ]) {
      field.parameter = parameter;
      expect(() => f.configure()).toThrow();
    }

    field.parameter = "release";
    const reviewed = f.authority.reviewed;
    const link = reviewed("release")!;
    f.authority.reviewed = () => ({
      ...link,
      definitionDigest: "0".repeat(64),
    });
    expect(() => f.configure()).toThrow();
    expect((await f.post()).status).toBe(404);

    f.authority.reviewed = reviewed;
    const resolve = f.authority.resolve;
    f.authority.resolve = (...args) => [
      ...resolve(...args),
      ...resolve(...args),
    ];
    expect((await f.post()).status).toBe(404);
    f.authority.resolve = resolve;
    f.binding.route.actorId = "other";
    expect((await f.post()).status).toBe(404);
    await f.drain();
    expect(f.effects()).toEqual([]);
  });

  it("rechecks the connection after an asynchronous key lookup", async () => {
    const f = fixture();
    let release!: () => void;
    let entered!: () => void;

    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });

    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });

    const read = f.vault.get;
    f.vault.get = async (name) => {
      entered();
      await barrier;

      return read(name);
    };

    const pending = f.post();
    await waiting;
    f.revoke();
    release();
    expect((await pending).status).toBe(404);
    expect(f.read().receiptCount).toBe(0);
    await f.drain();
    expect(f.effects()).toEqual([]);
  });

  it("admits a State Machine with the exact revision and keeps signed text in the data fields", async () => {
    const f = fixture();
    f.binding.definition.action = {
      kind: "state-machine",
      id: "triage",
      revision: 6,
    };
    f.configure();
    const data = body.replace("web-84", "run another job");
    expect((await f.post(request(data))).status).toBe(202);
    await f.drain();
    expect(f.effects()).toEqual([
      {
        target: { kind: "state-machine", id: "triage", revision: 6 },
        inputs: { release: "run another job", number: 7, failure: true },
      },
    ]);
  });
});
