import { createHmac } from "node:crypto";
import { z } from "zod";
import { linearReview as workLinearReview } from "../../../plugins/tasks/shared/publication.js";
import { afterEach, expect, it, vi } from "vitest";
import linear from "../../../standalone-plugins/linear-bot/server.js";
import { signedPluginWebhook } from "../../../packages/server-contract/src/signed-plugin-webhooks.js";
import {
  connectorFixture,
  createFakePluginHost,
} from "../../../plugins/automations/src/bot-connector-fixture.js";
import { connectorIds } from "../../../plugins/automations/src/bot-connector-contract.js";
import { registerConnectorRuntime } from "../../../plugins/automations/src/connector-runtime.js";
import type { LinearOwners } from "../../../plugins/automations/src/linear-connector.js";
import type { LinearInstallation } from "../../../plugins/automations/src/linear-contract.js";

type Rpc = {
  method: string;
  pluginId: string;
  input: unknown;
  outputSchema: z.ZodType;
};

const hosts: ReturnType<typeof createFakePluginHost>[] = [];

afterEach(async () => {
  for (const host of hosts.splice(0)) await host.harness.dispose();
  vi.unstubAllGlobals();
});

import { activeConnectorHost } from "../../../plugins/automations/src/connector-owner-fixture.js";

function recording(now: number) {
  const user = { id: "mia", name: "Mia", active: true, app: false };
  const updatedAt = new Date(now - 1000).toISOString();

  const issue = {
    id: "issue",
    title: "Private report",
    description: "Never stage this text",
    identifier: "WEB-42",
    team: { id: "web", name: "Web" },
    url: "https://linear.app/example/issue/WEB-42",
    state: { id: "open", name: "Open" },
    assignee: { id: "assignee", name: "Alex" },
    creator: user,
    trashed: false,
    archivedAt: null,
    history: { nodes: [] },
    createdAt: updatedAt,
    updatedAt,
  };

  const queries: string[] = [];

  const request: typeof fetch = async (_url, init) => {
    const { query } = JSON.parse(String(init?.body));
    queries.push(query);

    const identity = {
      viewer: { id: "account", active: true, app: true },
      organization: { id: "team" },
    };

    if (query.startsWith("query BotTeam"))
      return Response.json({ data: { ...identity, team: issue.team } });

    if (query.startsWith("query BotIssue"))
      return Response.json({ data: { ...identity, issue } });

    if (query.startsWith("query BotActor"))
      return Response.json({
        data: {
          ...identity,
          user: { ...user, teams: { nodes: [{ id: "web" }] } },
        },
      });
    throw new Error("Unexpected Linear operation");
  };

  vi.stubGlobal("fetch", request);

  return { updatedAt, issue, queries };
}

function signedHook(
  plugin: ReturnType<typeof createFakePluginHost>,
  now: number,
  updatedAt: string,
  signing: string,
) {
  const post = () => {
    const body = JSON.stringify({
      type: "Issue",
      action: "create",
      organizationId: "team",
      webhookId: "hook",
      webhookTimestamp: now,
      actor: { id: "mia", type: "user" },
      data: { id: "issue", teamId: "web", updatedAt },
    });

    const path = signedPluginWebhook(
      "POST",
      "/api/v1/plugins/omnyo--linear-bot/http/webhook",
    )!;

    expect(path.builtin).toBe("linear-bot");

    return plugin.harness.fetchHttp("POST", path.handler, {
      body,
      headers: {
        "Linear-Delivery": "delivery",
        "Linear-Signature": createHmac("sha256", signing)
          .update(body)
          .digest("hex"),
      },
    });
  };

  return post;
}

it("activates a verified Linear owner and admits one private receipt from the registered services", async () => {
  const owner = createFakePluginHost({ pluginId: "automations" });
  const plugin = createFakePluginHost({ pluginId: connectorIds.linear });
  hosts.push(plugin, owner);
  const now = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);

  try {
    const live = await activeConnectorHost(owner, connectorIds.linear, now);
    linear(live.pair(plugin));
    const { queries, issue, updatedAt } = recording(now + 1005);

    const draft = await live.grant({
      operation: "linear.events.receive",
      resourceId: "web",
      organizationId: "team",
      accountId: "account",
      connector: {
        installationId: "install",
        connectionId: "connection",
        credentialKey: "test",
        actors: ["mia"],
        events: ["created"],
        details: {
          transport: "webhook",
          webhookId: "hook",
          clientId: "oauth",
          assigneeId: "assignee",
        },
      },
    });

    expect((await draft.review()).status).toBe("disconnected");
    const signing = "local-fixture";
    const catalog = live.directory.inspect;
    live.directory.inspect = (id, minimum) =>
      id === "automations"
        ? {
            kind: "active",
            pluginId: "automations",
            registrationId: "reg-auto",
            artifact: "owner",
            version: "0.1.0",
            publisher: "Omnyo",
            adapter: null,
          }
        : catalog(id, minimum);
    const key = { ...draft.key, credentialKey: "test" };
    await plugin.harness.setSettings({
      pendingName: key.credentialKey,
      pendingSigning: signing,
    });
    const bind = () => live.call("bot_connector_bind", key);
    await expect(bind()).rejects.toThrow();
    expect(
      await plugin.api.experimental_secrets.get(
        "linear/" + key.credentialKey + "/signing",
      ),
    ).toBeUndefined();
    await plugin.harness.setSettings({ pendingRead: "fixture" });
    await expect(
      owner.harness.callRpc("bot_connector_bind", key, {
        ...live.ctx,
        experimental_humanActionContext: {
          ...live.ctx.experimental_humanActionContext!,
          ownerAdminInteractive: false,
        },
      }),
    ).rejects.toThrow();
    await expect(
      live.call("bot_connector_bind", { ...key, credentialKey: "unreviewed" }),
    ).rejects.toThrow();
    expect(await bind()).toBe("saved");
    expect(
      await plugin.api.experimental_secrets.get(
        "linear/" + key.credentialKey + "/signing",
      ),
    ).toBe(signing);
    await expect(bind()).rejects.toThrow();

    issue.team.id = "wrong-team";
    expect((await draft.review()).status).toBe("denied");
    issue.team.id = "web";
    const approved = await draft.enable();
    clock.mockReturnValue(now + 10);
    const post = signedHook(plugin, now, updatedAt, signing);
    expect((await post()).status).toBe(200);
    expect((await post()).status).toBe(200);
    expect(queries.every((q) => q.startsWith("query BotTeam"))).toBe(true);
    await live.run(
      "bot-linear-sync",
      () =>
        !!live.db.prepare("SELECT request FROM bot_connector_requests").get(),
    );
    await live.dispatch();
    const { messages } = await approved.inspect();
    expect(messages).toHaveLength(1);
    expect(messages[0]!.subject).toContain(issue.url);
    expect(messages[0]!.subject).not.toContain(issue.description);
    expect(live.db.prepare("SELECT * FROM bot_connector_outbox").all()).toEqual(
      [],
    );
    const inspect = live.directory.inspect;

    const review = (workspaceId = "owner-scope", pluginId = "tasks") =>
      owner.harness.callRpc(
        "botConnectors.linear.review",
        { request: messages[0]!.requestId, workspaceId, principalId: "owner" },
        { experimental_caller: { kind: "plugin", pluginId } },
      );

    expect(await review()).toBeNull();
    live.directory.inspect = (id, minimum) =>
      id === "tasks"
        ? {
            kind: "active",
            pluginId: "tasks",
            registrationId: "tasks-1",
            artifact: "task-artifact",
            version: "0.1.0",
            publisher: "Omnyo",
            adapter: null,
          }
        : inspect(id, minimum);
    await expect(review("owner-scope", "other")).rejects.toThrow();
    expect(await review("other")).toBeNull();
    const reviewed = await review();
    expect(workLinearReview.parse(reviewed)).toEqual(reviewed);
    expect(reviewed).toMatchObject({
      appProjectId: "web",
      issueId: "issue",
      evidence: { identifier: "WEB-42", kind: "created", actor: "Mia" },
    });
    expect(JSON.stringify(reviewed)).not.toContain(issue.title);
    expect(JSON.stringify(reviewed)).not.toContain(issue.description);
    await approved.pause();
    expect(await review()).toBeNull();
    expect((await approved.inspect()).messages).toEqual([]);
    expect((await post()).status).not.toBe(200);
  } finally {
    clock.mockRestore();
  }
});

async function fixture() {
  const f = connectorFixture();
  const owner = createFakePluginHost({ pluginId: "automations" });
  const plugin = createFakePluginHost({ pluginId: connectorIds.linear });
  hosts.push(plugin, owner);
  const now = Date.now();

  const config: LinearInstallation = {
    installationId: "install",
    connectionId: "connection",
    connectionRevision: "c1",
    organizationId: "team",
    appUserId: "account",
    oauthClientId: "oauth",
    credentialKey: "test",
    webhookId: "hook",
    poll: false,
    teamIds: ["web"],
    actorIds: ["mia"],
    assigneeId: "assignee",
    triggers: { created: true, assigned: false, entered: [], mentioned: false },
    enabledAt: now - 60_000,
    expiresAt: now + 60_000,
    assignmentId: "assignment",
    generation: 1,
    audience: "private",
    bindingRevision: "b1",
    projectId: "web",
  };

  const registration = {
    kind: "active",
    pluginId: connectorIds.linear,
    registrationId: "first",
    artifact: "artifact",
    version: "1.0.0",
  };

  const { updatedAt, issue, queries } = recording(now);
  const db = owner.api.storage.database();
  owner.api.storage.migrate(db, [f.connectorMigration]);
  f.event.connector = "linear";
  f.route.organizationId = config.organizationId;
  Object.assign(f.route.intake, {
    operation: "linear.events.receive",
    resourceId: "web",
    expiresAt: config.expiresAt,
  });
  Object.assign(f.current, {
    kinds: ["created"],
    conversation: "issue",
    objectRevision: updatedAt,
    validUntil: config.expiresAt,
  });
  const starts: Parameters<LinearOwners["reserveLinearRequest"]>[0][] = [];

  const active = {
    ready: true,
    installed: [config],
    lost: false,
    afterInspection: () => {},
  };

  const owners: LinearOwners = {
    access: f.access,
    directory: { inspect: () => registration },
    installations: () => active.installed,
    reserveLinearRequest: (input) => starts.push(input),
  };

  const service = registerConnectorRuntime(
    { ...owner.api, experimental_connectorReady: () => active.ready },
    db,
    { access: owners.access, linear: owners },
  );

  const pluginCaller = {
    experimental_caller: { kind: "plugin", pluginId: connectorIds.linear },
  } as const;

  const ownerCaller = {
    experimental_caller: { kind: "plugin", pluginId: "automations" },
  } as const;

  let observed: unknown;
  plugin.harness.sdk.stub(
    "plugins.callRpc",
    async ({ pluginId, method, input, outputSchema }: Rpc) => {
      expect(pluginId).toBe("automations");
      const result = await owner.harness.callRpc(method, input, pluginCaller);

      if (method === "botConnectors.linear.stage") {
        observed = input;

        if (active.lost) throw new Error("lost acknowledgement");
      }

      return outputSchema.parse(result);
    },
  );
  owner.harness.sdk.stub(
    "plugins.callRpc",
    async ({ pluginId, method, input, outputSchema }: Rpc) => {
      expect(pluginId).toBe(connectorIds.linear);
      const result = await plugin.harness.callRpc(method, input, ownerCaller);

      if (method === "linear.inspect") await active.afterInspection();

      return outputSchema.parse(result);
    },
  );
  const signing = "local-fixture";
  await plugin.api.experimental_secrets.set("linear/test/signing", signing);
  await plugin.api.experimental_secrets.set("linear/test/read", "fixture");
  linear({ ...plugin.api, experimental_connectorReady: () => true });
  const post = signedHook(plugin, now, updatedAt, signing);

  return {
    ...f,
    active,
    config,
    registration,
    owner,
    issue,
    db,
    service,
    starts,
    queries,
    post,
    sync: () =>
      service.issues!.sync(config.connectionId, new AbortController().signal),
    replay: (item: unknown) =>
      owner.harness.callRpc("botConnectors.linear.stage", item, pluginCaller),
    envelope: () => observed,
    pending: () =>
      db
        .prepare<[], { request: string }>(
          "SELECT request FROM bot_connector_requests WHERE phase='staged'",
        )
        .all(),
  };
}

it("holds an interrupted issue claim when Automations is disposed during inspection", async () => {
  const f = await fixture();
  expect((await f.post()).status).toBe(200);
  expect((await f.sync()).count).toBe(1);
  const id = f.pending()[0]!.request;
  f.active.afterInspection = () => f.owner.harness.dispose();
  expect(await f.service.dispatch(id)).toBe("held");
  expect(f.starts).toEqual([]);
  expect(f.calls).toEqual([]);
});

it("reconciles an accepted delivery once after lost handoff without staging issue text or posting", async () => {
  const f = await fixture();
  expect((await f.post()).status).toBe(200);
  expect(f.queries).toEqual([]);
  f.active.lost = true;
  expect((await f.sync()).state).toBe("unavailable");
  expect(f.pending()).toHaveLength(1);
  f.active.lost = false;
  expect(await f.sync()).toEqual({ state: "staged", count: 1 });
  expect((await f.post()).status).toBe(200);
  expect((await f.sync()).count).toBe(0);
  expect(f.pending()).toHaveLength(1);
  const id = f.pending()[0]!.request;

  const source = JSON.stringify(
    f.db.prepare("SELECT * FROM bot_connector_events").all(),
  );

  expect(source).not.toContain(f.issue.description);
  expect(source).not.toContain(f.issue.title);
  expect(f.starts).toHaveLength(0);
  expect(
    await Promise.all([f.service.dispatch(id), f.service.dispatch(id)]),
  ).toEqual(["admitted", "admitted"]);
  expect(f.starts).toHaveLength(1);
  expect(f.starts[0]?.issue.untrusted.title).toBe(f.issue.title);
  expect(f.db.prepare("SELECT * FROM bot_connector_outbox").all()).toEqual([]);
  expect(f.calls).toEqual([]);
  expect(f.queries.every((query) => query.startsWith("query "))).toBe(true);
});

it("accepts only the active Linear installation and the reviewed actor, team and assignment", async () => {
  const f = await fixture();
  const method = "botConnectors.linear.transport";
  await expect(
    f.owner.harness.callRpc(method, { connectionId: "connection" }),
  ).rejects.toThrow();
  await expect(
    f.owner.harness.callRpc(
      method,
      { connectionId: "connection" },
      { experimental_caller: { kind: "plugin", pluginId: connectorIds.slack } },
    ),
  ).rejects.toThrow();
  f.registration.kind = "disabled";
  expect((await f.post()).status).toBe(503);
  f.registration.kind = "active";
  f.active.installed.push({ ...f.config });
  expect((await f.post()).status).toBe(403);
  f.active.installed.pop();
  expect((await f.post()).status).toBe(200);
  expect((await f.sync()).count).toBe(1);
  const input = f.envelope() as { source: object };

  for (const change of [
    { assignmentId: "another" },
    { generation: 2 },
    { teamId: "other" },
    { appUserId: "other" },
    { source: { ...input.source, actorId: "other" } },
  ]) {
    expect(await f.replay({ ...input, ...change })).toBe("unavailable");
  }

  expect(
    await f.replay({
      ...input,
      source: { ...input.source, digest: "f".repeat(64) },
    }),
  ).toBe("conflict");
  expect(f.pending()).toHaveLength(1);
  expect(f.starts).toEqual([]);
});

it.each(["revoked", "replaced", "reassigned", "disabled", "changed", "held"])(
  "holds %s Linear work at dispatch",
  async (change) => {
    const f = await fixture();
    expect((await f.post()).status).toBe(200);
    expect((await f.sync()).count).toBe(1);
    const id = f.pending()[0]!.request;

    if (change === "changed") f.issue.title = "Updated after review";

    if (change === "held") f.current.execution = "unavailable";
    f.active.afterInspection = () => {
      if (change === "revoked") f.revoked.add(f.route.intake.id);

      if (change === "replaced") f.registration.registrationId = "second";

      if (change === "reassigned") f.route.generation++;

      if (change === "disabled") f.active.ready = false;
    };

    expect(await f.service.dispatch(id)).toBe("held");
    expect(f.starts).toEqual([]);
    expect(f.pending()).toHaveLength(1);
    expect(f.calls).toEqual([]);
  },
);
