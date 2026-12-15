import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { signedPluginWebhook } from "../../../packages/server-contract/src/signed-plugin-webhooks.js";
import slack from "../../../standalone-plugins/slack-bot/server.js";
import {
  createFakePluginHost,
  signing,
  workspace,
  config,
  channel,
  dm,
  event,
  signed,
  provider,
} from "../../../standalone-plugins/slack-bot/tests/fixture.js";
import { connectorFixture } from "../../../plugins/automations/src/bot-connector-fixture.js";
import {
  connectorIds,
  type ReplyCommand,
  type ReplyView,
} from "../../../plugins/automations/src/bot-connector-contract.js";
import {
  connectorMigration,
  type Admission,
} from "../../../plugins/automations/src/bot-connector-intake.js";
import type { SlackOwners } from "../../../plugins/automations/src/slack-connector.js";
import { registerConnectorRuntime } from "../../../plugins/automations/src/connector-runtime.js";
import {
  claim,
  slackBinding,
} from "../../../plugins/automations/src/slack-contract.js";

type PluginApi = Parameters<typeof slack>[0];

const hosts = new Set<ReturnType<typeof createFakePluginHost>>();

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all([...hosts].map(({ harness }) => harness.dispose()));
  hosts.clear();
});

type Rpc = {
  method: string;
  pluginId: string;
  input: unknown;
  outputSchema: z.ZodType;
};

const from = (pluginId: string) =>
  ({ experimental_caller: { kind: "plugin", pluginId } }) as const;

import { activeConnectorHost } from "../../../plugins/automations/src/connector-owner-fixture.js";
import { replyView } from "../../../plugins/automations/src/bot-connector-contract.js";

it("keeps a DM and a channel private, then sends one separately granted and reviewed reply", async () => {
  const owner = createFakePluginHost({ pluginId: "automations" });
  let plugin = createFakePluginHost({ pluginId: connectorIds.slack });
  hosts.add(owner);
  hosts.add(plugin);
  const { posts, data } = provider();
  const live = await activeConnectorHost(owner, connectorIds.slack);
  slack(live.pair(plugin));

  const grant = (resourceId: string, operation = "slack.events.receive") =>
    live.grant(
      {
        operation,
        resourceId,
        accountId: "UBOT",
        organizationId: "T1",
        connector: {
          installationId: "i1",
          connectionId: "inbox",
          credentialKey: "studio",
          actors: ["U1"],
          events: [resourceId === "D1" ? "dm" : "mention"],
          details: { appId: "A1", transport: "http" },
        },
      },
      (operation === "slack.events.receive" ? "read-" : "reply-") + resourceId,
    );

  const dmRequest = await grant("D1");
  expect((await dmRequest.review()).status).toBe("disconnected");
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
  const key = { ...dmRequest.key, credentialKey: "studio" };
  await plugin.harness.setSettings({
    pendingName: key.credentialKey,
    pendingSigning: signing,
  });
  const bind = () => live.call("bot_connector_bind", key);
  await expect(bind()).rejects.toThrow();
  expect(
    await plugin.api.experimental_secrets.get(
      "slack/" + key.credentialKey + "/signing",
    ),
  ).toBeUndefined();
  await plugin.harness.setSettings({ pendingBot: "fixture" });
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
      "slack/" + key.credentialKey + "/signing",
    ),
  ).toBe(signing);
  await expect(bind()).rejects.toThrow();

  const direct = await dmRequest.enable();
  const mention = await (await grant("C1")).enable();

  async function receive(id: string, source: Parameters<typeof event>[1]) {
    const request = signed(event(id, source), Math.floor(Date.now() / 1000));

    return (
      await plugin.harness.fetchHttp("POST", "/events", {
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      })
    ).status;
  }

  expect(await receive("dm1", dm)).toBe(200);
  expect(await receive("dm1", dm)).toBe(200);
  expect(
    await receive("channel1", { ...channel, thread_ts: data.root.ts }),
  ).toBe(200);
  plugin = await plugin.harness.reload(() => {});
  hosts.add(plugin);
  await expect(direct.inspect()).rejects.toThrow();
  slack(live.pair(plugin));
  await live.run(
    "bot-connector-sweep",
    () =>
      live.db
        .prepare("SELECT count(*) FROM bot_connector_private")
        .pluck()
        .get() === 2,
  );

  const dmState = await direct.inspect();
  const channelState = await mention.inspect();
  expect(dmState.messages).toHaveLength(1);
  expect(channelState.messages).toHaveLength(1);
  expect(dmState.messages[0]!.subject).toBe(dm.text);
  expect(channelState.messages[0]!.subject).toBe(channel.text);
  expect(dmState.messages[0]!.session).not.toBe(
    channelState.messages[0]!.session,
  );
  const replyId = channelState.messages[0]!.replyId!;

  const read = async (id: string) =>
    replyView.parse(await live.call("bot_reply_read", { replyId: id }));

  expect((await read(replyId)).review).toBeNull();
  expect(posts).toHaveLength(0);
  await (await grant("C1", "slack.replies.send")).enable();
  expect((await read(dmState.messages[0]!.replyId!)).review).toBeNull();

  await plugin.api.experimental_secrets.delete("slack/studio/signing");
  expect((await read(replyId)).review).toBeNull();
  await plugin.api.experimental_secrets.set("slack/studio/signing", signing);
  const review = await read(replyId);
  const { workspaceId, accountId, organizationId, intake } = review.route;
  expect(
    await live.call("bot_access_used_by", {
      workspaceId,
      accountId,
      organizationId,
      pluginId: connectorIds.slack,
    }),
  ).toContainEqual(
    expect.objectContaining({
      grant: expect.objectContaining({
        id: intake.id,
        revision: intake.revision,
        state: "active",
      }),
    }),
  );
  expect(review.review?.destination).toMatchObject({
    thread: data.root.ts,
    conversation: "C1",
    recipient: "#releases",
  });

  const act = async (view: ReplyView, action: "approve" | "send") =>
    replyView.parse(
      await live.call("bot_reply_change", {
        action,
        replyId,
        version: view.version,
        digest: view.review!.digest,
      }),
    );

  const approved = await act(review, "approve");
  expect(posts).toHaveLength(0);
  const delivered = await act(approved, "send");
  expect(delivered.delivery.phase).toBe("delivered");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    text: review.body,
    channel: "C1",
    thread_ts: data.root.ts,
  });
  await expect(mention.pause()).rejects.toThrow("Review access again");
  await mention.pauseCurrent();
  await expect(read(replyId)).rejects.toThrow();
  expect((await direct.inspect()).messages).toHaveLength(1);
});

async function fixture(direct = false) {
  const f = connectorFixture();
  const { posts, data } = provider();
  const now = { value: 100 };
  const source = direct ? dm : { ...channel, thread_ts: data.root.ts };

  const binding = slackBinding.parse({
    ...config,
    installations: [
      { ...workspace, connectionId: "connection", expiresAt: 90000 },
    ],
  });

  const flags = { ready: true, adapterReady: true, loseResponse: false };
  const acquired: unknown[] = [];
  const starts: (Admission & { text: string })[] = [];
  const claims: unknown[] = [];
  const calls: string[] = [];
  const beforeClaim = vi.fn<() => void>();

  const context = {
    ...f.context,
    experimental_humanActionContext: {
      ...f.context.experimental_humanActionContext!,
      expiresAt: 100000,
    },
  };

  f.route.actorId = "U1";
  f.route.connectionRevision = "r1";
  f.route.intake.resourceId = source.channel;
  f.route.intake.expiresAt = 80000;
  f.target.workspaceId = "T1";
  f.target.conversation = source.channel;
  f.target.visibility = direct ? "direct" : "channel";
  f.target.grant.resourceId = source.channel;
  f.target.grant.expiresAt = 70000;

  const registration = {
    kind: "active",
    pluginId: connectorIds.slack,
    registrationId: "reg1",
    version: "1.0.0",
    artifact: "artifact",
  };

  const owners: SlackOwners = {
    directory: { inspect: () => registration },
    transport: () => binding,
    reserveSlackRequest: (input) => starts.push(input),
    access: {
      ...f.access,
      verifiedInstallation: () => ({
        selection: "unique",
        routes: f.routes.map((row) => row.route),
      }),
      resolve(item, route) {
        return f.access.resolve(item, route).map((r) => ({
          ...r,
          installationId: "i1",
          workspaceId: "T1",
          actors: ["U1"],
          kinds: ["dm", "mention"],
          conversation: source.channel,
          destination:
            r.destination && item.rootId
              ? { ...r.destination, thread: item.rootId }
              : null,
          objectRevision: item.revision,
          validUntil: 100000,
        }));
      },
    },
  };

  let service!: ReturnType<typeof registerConnectorRuntime>;
  let owner = createFakePluginHost({ pluginId: "automations" });
  let adapter = createFakePluginHost({ pluginId: connectorIds.slack });
  hosts.add(owner);
  hosts.add(adapter);

  function activateOwner(api: PluginApi) {
    const db = api.storage.database();
    api.storage.migrate(db, [connectorMigration]);
    service = registerConnectorRuntime(
      { ...api, experimental_connectorReady: () => flags.ready },
      db,
      { access: owners.access, slack: owners },
      () => now.value,
    );
  }

  function activateSlack(api: PluginApi) {
    slack({ ...api, experimental_connectorReady: () => flags.adapterReady });
  }

  function wire() {
    owner.harness.sdk.stub(
      "plugins.callRpc",
      async ({ pluginId, method, input, outputSchema }: Rpc) => {
        if (pluginId !== connectorIds.slack) throw new Error("Wrong adapter");
        calls.push(method);

        const result = await adapter.harness.callRpc(
          method,
          input,
          from("automations"),
        );

        if (method === "slack.deliver" && flags.loseResponse)
          throw new Error("Lost acknowledgement");

        return outputSchema.parse(result);
      },
    );
    adapter.harness.sdk.stub(
      "plugins.callRpc",
      async ({ pluginId, method, input, outputSchema }: Rpc) => {
        if (pluginId !== "automations") throw new Error("Wrong owner");

        if (method === "botConnectors.slack.claim") {
          beforeClaim();
          claims.push(input);

          const changed = {
            ...z.record(z.string(), z.unknown()).parse(input),
            text: "different",
          };

          acquired.push(
            await owner.harness.callRpc(
              method,
              changed,
              from(connectorIds.slack),
            ),
          );
        }

        const result = await owner.harness.callRpc(
          method,
          input,
          from(connectorIds.slack),
        );

        return outputSchema.parse(result);
      },
    );
  }

  async function restart() {
    owner = await owner.harness.reload(activateOwner);
    adapter = await adapter.harness.reload(activateSlack);
    hosts.add(owner);
    hosts.add(adapter);
    wire();
  }

  await adapter.api.experimental_secrets.set("slack/app/signing", signing);
  await adapter.api.experimental_secrets.set("slack/test1/bot", "fixture");
  activateOwner(owner.api);
  activateSlack(adapter.api);
  wire();

  async function enter(
    id = "Ev1",
    message: Parameters<typeof event>[1] = source,
  ) {
    const request = signed(event(id, message), Math.floor(Date.now() / 1000));

    const route = signedPluginWebhook(
      "POST",
      "/api/v1/plugins/omnyo--slack-bot/http/events",
    );

    if (route?.builtin !== "slack-bot") throw new Error("Missing Slack route");

    const reply = await adapter.harness.fetchHttp("POST", route.handler, {
      headers: Object.fromEntries(request.headers),
      body: await request.text(),
    });

    return reply.status;
  }

  const read = (replyId: string) =>
    service.handlers.bot_reply_read({ replyId }, context);

  const change = (input: ReplyCommand) =>
    service.handlers.bot_reply_change(input, context);

  async function draft() {
    expect(await enter()).toBe(200);
    const id = service.pending()[0]!;
    expect(await service.dispatch(id)).toBe("admitted");

    return read(service.draft(id, "Only the reviewed reply."));
  }

  const act = (view: ReplyView, action: "send" | "approve") =>
    change({
      action,
      replyId: view.replyId,
      version: view.version,
      digest: view.review!.digest,
    });

  const check = (view: ReplyView) =>
    change({ action: "check", replyId: view.replyId, version: view.version });

  return {
    enter,
    restart,
    posts,
    data,
    starts,
    claims,
    calls,
    acquired,
    now,
    flags,
    binding,
    f,
    registration,
    beforeClaim,
    read,
    change,
    draft,
    act,
    check,
    get adapter() {
      return adapter.harness;
    },
    get owner() {
      return owner.harness;
    },
    get service() {
      return service;
    },
  };
}

it.each([false, true])(
  "reopens a single durable Slack request, checks membership and sends the exact approved reply once (DM %s)",
  async (direct) => {
    const h = await fixture(direct);
    expect(await h.enter()).toBe(200);
    expect(await h.enter()).toBe(200);
    expect(await h.enter("Ev2")).toBe(200);
    expect(h.starts).toHaveLength(0);
    expect(h.calls).toEqual([]);
    const [id] = h.service.pending();
    expect(h.service.pending()).toHaveLength(1);
    await h.restart();
    expect(await h.service.dispatch(id!)).toBe("admitted");
    expect(await h.service.dispatch(id!)).toBe("admitted");
    expect(h.starts).toHaveLength(1);
    expect(() => h.service.stage(h.starts[0]!.source)).toThrow(
      "No verified connector route.",
    );
    expect(h.starts[0]?.source.rootId).toBe(direct ? dm.ts : h.data.root.ts);
    expect(JSON.stringify(h.starts[0]?.source)).not.toContain("help");
    expect(h.starts[0]?.text).toBe(direct ? dm.text : channel.text);
    expect(h.calls).toEqual(["slack.status", "slack.inspect"]);
    const replyId = h.service.draft(id!, "Reviewed reply");
    const draft = await h.read(replyId);
    expect(draft.review?.destination).toMatchObject({
      recipient: direct ? "Mia" : "#releases",
      sender: "Review",
      thread: direct ? dm.ts : h.data.root.ts,
      slack: {
        sender: "Mia",
        visibility: direct ? "dm" : "public",
        botUserId: "UBOT",
        workspace: "Studio",
      },
    });
    const approved = await h.act(draft, "approve");
    expect(h.posts).toHaveLength(0);
    h.data.result = () =>
      Response.json({ ok: true, channel: direct ? "D1" : "C1", ts: "199.222" });
    const result = await h.act(approved, "send");
    expect(result.delivery).toMatchObject({
      phase: "delivered",
      receipt: "199.222",
    });
    expect(h.acquired).toMatchObject([{ claimed: false }]);
    expect(
      await h.owner.callRpc(
        "botConnectors.slack.claim",
        h.claims[0],
        from(connectorIds.slack),
      ),
    ).toMatchObject({ claimed: false });
    await expect(h.act(approved, "send")).rejects.toThrow();
    expect(h.posts).toMatchObject([
      {
        channel: direct ? "D1" : "C1",
        thread_ts: direct ? dm.ts : h.data.root.ts,
        text: "Reviewed reply",
      },
    ]);
  },
);

it("refuses a stale or untrusted transport, ambiguous binding, and unavailable read-only admission", async () => {
  const h = await fixture();

  for (const caller of [undefined, from("slack-bot")])
    await expect(
      h.owner.callRpc("botConnectors.slack.transport", null, caller),
    ).rejects.toThrow();
  h.registration.kind = "untrusted";
  expect(await h.enter()).toBe(503);
  h.registration.kind = "active";
  h.binding.httpStatus = "unavailable";
  expect(await h.enter()).toBe(503);
  h.binding.httpStatus = "ready";
  h.flags.adapterReady = false;
  expect(await h.enter()).toBe(503);
  h.flags.adapterReady = true;
  h.flags.ready = false;
  expect(await h.enter()).toBe(503);
  h.flags.ready = true;
  h.f.routes.push(h.f.current);
  expect(await h.enter()).toBe(503);
  h.f.routes.pop();
  expect(await h.enter()).toBe(200);
  const id = h.service.pending()[0]!;
  h.f.current.execution = "unavailable";
  expect(await h.service.dispatch(id)).toBe("held");
  expect(h.calls).toEqual([]);
  h.f.current.execution = "read-only";
  h.binding.installations[0]!.connectionRevision = "replacement";
  expect(await h.service.dispatch(id)).toBe("held");
  h.binding.installations[0]!.connectionRevision = "r1";
  h.registration.artifact = "replaced";
  expect(await h.service.dispatch(id)).toBe("held");
  h.registration.artifact = "artifact";
  h.f.revoked.add("read");
  expect(await h.service.dispatch(id)).toBe("held");
  expect(h.starts).toHaveLength(0);
});

it("invalidates approved replies on source edits and staged requests on deleted roots", async () => {
  const h = await fixture();
  const approved = await h.act(await h.draft(), "approve");
  expect(
    await h.enter("edit", {
      type: "message",
      subtype: "message_changed",
      channel: "C1",
      message: { ts: channel.ts, edited: { ts: "201.1" }, text: "changed" },
    }),
  ).toBe(200);
  expect((await h.read(approved.replyId)).delivery.phase).toBe("cancelled");
  expect(h.f.stops).toHaveLength(1);
  await expect(h.act(approved, "send")).rejects.toThrow();
  expect(h.posts).toEqual([]);
  const other = await fixture();
  expect(await other.enter()).toBe(200);
  const id = other.service.pending()[0]!;
  expect(
    await other.enter("delete", {
      type: "message",
      subtype: "message_deleted",
      channel: "C1",
      deleted_ts: other.data.root.ts,
    }),
  ).toBe(200);
  expect(await other.service.dispatch(id)).toBe("stopped");
  expect(other.starts).toEqual([]);
});

it("blocks a changed audience and rechecks the grant inside the final claim", async () => {
  const h = await fixture();
  const approved = await h.act(await h.draft(), "approve");
  h.f.target.revision = "replacement";
  await expect(h.act(approved, "send")).rejects.toThrow();
  h.f.target.revision = "1";
  h.data.members.push("U2");
  await expect(h.act(approved, "send")).rejects.toThrow();
  expect(h.claims).toEqual([]);
  h.data.members.pop();
  h.beforeClaim.mockImplementationOnce(() => h.f.revoked.add("send"));
  expect((await h.act(approved, "send")).delivery.phase).toBe("uncertain");
  expect(h.posts).toEqual([]);
});

it("reconciles an exact durable provider receipt after an RPC timeout and restart, without posting again", async () => {
  const h = await fixture();
  h.flags.loseResponse = true;
  const sending = await h.act(await h.draft(), "approve");
  const lost = await h.act(sending, "send");
  expect(lost.delivery.phase).toBe("uncertain");
  await h.restart();

  const { attemptId, replyId, intentDigest, sourceKey } = claim.parse(
    h.claims[0],
  );

  for (const changed of [
    { attemptId: "another" },
    { replyId: "another" },
    { sourceKey: "c".repeat(64) },
    { intentDigest: "d".repeat(64) },
  ]) {
    expect(
      await h.adapter.callRpc(
        "slack.reconcile",
        { attemptId, replyId, sourceKey, intentDigest, ...changed },
        from("automations"),
      ),
    ).toMatchObject({ result: { state: "uncertain" } });
  }

  const edited = await h.change({
    action: "save",
    body: "Other body",
    replyId: lost.replyId,
    version: lost.version,
  });

  expect(edited.maySend).toBe(false);
  const confirmed = await h.check(edited);
  expect(confirmed.delivery).toMatchObject({
    phase: "delivered",
    receipt: "199.222",
  });
  expect(h.posts).toHaveLength(1);
});

it("blocks stale adapter handles mid-send even when the artifact and version still match", async () => {
  const h = await fixture();
  const approved = await h.act(await h.draft(), "approve");
  h.beforeClaim.mockImplementationOnce(() => {
    h.registration.registrationId = "reg2";
  });
  expect((await h.act(approved, "send")).delivery.phase).toBe("uncertain");
  expect(h.posts).toHaveLength(0);
});

it("keeps oversized private text unapproved and out of adapter handoffs", async () => {
  const h = await fixture();
  const draft = await h.draft();

  const large = await h.change({
    action: "save",
    replyId: draft.replyId,
    version: draft.version,
    body: "x".repeat(4001),
  });

  await expect(h.act(large, "approve")).rejects.toThrow();
  expect(h.claims).toEqual([]);
  expect(h.posts).toEqual([]);
});

it("holds an ambiguous provider timeout after restart and never turns it into a retry", async () => {
  const h = await fixture();
  h.data.result = () => {
    throw new Error("timeout");
  };

  const lost = await h.act(await h.act(await h.draft(), "approve"), "send");
  await h.restart();
  const checked = await h.check(lost);
  expect(checked.delivery.phase).toBe("uncertain");
  expect(checked.maySend).toBe(false);
  expect(h.posts).toHaveLength(1);
});

it("respects a known rate limit before permitting an exact retry with a new attempt", async () => {
  const h = await fixture();
  const success = h.data.result;
  h.data.result = () =>
    new Response(null, { status: 429, headers: { "retry-after": "37" } });
  const rejected = await h.act(await h.act(await h.draft(), "approve"), "send");
  expect(rejected.delivery).toMatchObject({
    phase: "known-failure",
    receipt: "rate-limit",
    retryAt: 37100,
  });
  expect(rejected.maySend).toBe(false);
  await expect(h.act(rejected, "send")).rejects.toThrow();
  h.now.value = 37100;
  h.data.result = success;
  const result = await h.act(await h.read(rejected.replyId), "send");
  expect(result.delivery.phase).toBe("delivered");
  expect(h.posts).toHaveLength(2);
  expect(h.posts[0]).toEqual(h.posts[1]);
  expect(h.claims[0]).not.toEqual(h.claims[1]);
});
