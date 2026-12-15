import { randomUUID } from "node:crypto";
import {
  experimental_guardRpcHandlers,
  type PluginApi,
  type TeamBotAssignment,
  type TeamBotGrant,
  type TeamBotRequest,
  type TeamBotResult,
} from "@omnyo/plugin-sdk";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { afterEach, expect, it, vi } from "vitest";
import { createTeamBotAccess } from "../../../apps/server/src/services/threads/team-bot-access";
import {
  teamBotGrants,
  teamBotGrantMigration,
} from "../../automations/src/bot-team-grants";
import type { BotView, BotGrant, BotEntry } from "../bot-contract";
import register from "../server";

const owner = "local-owner";

const assignment: TeamBotAssignment = {
  workspaceId: "workspace",
  projectId: "web",
  project: "Web",
  profileId: "r",
  handle: "reviewer",
  assignmentId: "a",
  generation: 1,
  assignmentRevision: 1,
  roleRevision: 1,
  routeRevision: "v1",
  routeLabel: "Isolated fixture",
  usage: "One turn",
};

const target = {
  profileId: "r",
  assignmentId: "a",
  generation: 1,
  assignmentRevision: 1,
  roleRevision: 1,
  routeRevision: "v1",
};

const people = [owner, "mia", "tom", "other"].map((userId) => ({
  userId,
  role: userId === owner ? ("owner" as const) : ("member" as const),
  handle: userId,
  displayName: userId,
  githubLogin: null,
  avatarUrl: null,
  membershipGeneration: 1,
}));

const principal = (userId: string) => ({
  userId,
  role: userId === owner ? ("owner" as const) : ("member" as const),
});

const disposers: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup() {
  let host = createFakePluginHost({ pluginId: "team-chat" });
  const automations = createFakePluginHost({ pluginId: "automations" });
  disposers.push(
    () => host.harness.dispose(),
    () => automations.harness.dispose(),
  );
  host.harness.experimental_setTeamMembers(people);
  const db = automations.api.storage.database();
  db.exec(
    "CREATE TABLE bot_grants (id TEXT PRIMARY KEY,revision INTEGER NOT NULL)",
  );
  db.exec(teamBotGrantMigration);

  const grants = teamBotGrants(db, {
    issue() {
      const id = randomUUID();
      db.prepare("INSERT INTO bot_grants VALUES (?,1)").run(id);

      return { id, revision: 1 };
    },
    current(id, revision) {
      return !!db
        .prepare("SELECT 1 FROM bot_grants WHERE id=? AND revision=?")
        .get(id, revision);
    },
    revoke(id) {
      db.prepare("UPDATE bot_grants SET revision=revision+1 WHERE id=?").run(
        id,
      );
    },
  });

  const calls: TeamBotRequest[] = [];
  const results = new Map<string, TeamBotResult>();

  const stops = vi.fn(
    (_grant: TeamBotGrant): "stopped" | "unknown" => "stopped",
  );

  const mode = {
    admin: true,
    verified: true,
    route: "v1",
    release: true,
    ownerKey: "workspace",
  };

  const { runtime, authorize, dispose } = createTeamBotAccess({
    grants,
    reconciliationFailed: vi.fn(),
    member: (id) =>
      host.api.experimental_team!.listMembers().find((m) => m.userId === id) as
        | (typeof people)[number]
        | undefined,
    assignments: () => [
      assignment,
      {
        ...assignment,
        profileId: "second",
        project: "Mobile",
        assignmentId: "b",
      },
    ],
    route: () => ({
      revision: mode.route,
      isolation: "selected-inputs-only",
      tools: [],
    }),
    async submit(request, scope) {
      calls.push(request);
      results.set(scope.audience + request.operationKey, {
        state: "answered",
        revision: "answer-1",
        text:
          request.grant.memberId + " private notes. Safe excerpt @bot:other",
      });
    },
    read: (scope, key) =>
      results.get(scope.audience + key) ?? { state: "unknown" },
    release: () => mode.release,
    reviewedSlot: (_, slot) => slot === "reviewed",
    suspend: stops,
  });

  disposers.unshift(async () => dispose());

  function install(api: PluginApi) {
    Object.assign(api.experimental_team!, { bots: runtime });
    const registerRpc = api.rpc.register;
    api.rpc.register = (contract, handlers, options) =>
      registerRpc(
        contract,
        experimental_guardRpcHandlers(handlers, (_, ctx) => {
          if (ctx.experimental_callerUser?.role === "owner" && mode.verified)
            Object.defineProperty(ctx, "experimental_humanActionContext", {
              get: () => ({
                ownerAdminInteractive: mode.admin,
                ownerInteractive: true,
                sessionId: "session",
                ownerKey: mode.ownerKey,
                expiresAt: Date.now() + 60000,
              }),
            });
        }),
        options,
      );
    register(api);
  }

  install(host.api);

  const call = <T = unknown>(method: string, input: unknown, user = owner) =>
    host.harness.callRpc(method, input, {
      callerSurface: "app",
      experimental_callerUser: principal(user),
    }) as Promise<T>;

  await call("bootstrap", {});

  const channelId = (
    await call<{ channel: { id: string } }>("channels.create", {
      name: "release",
      kind: "public",
      memberUserIds: ["mia", "tom", "other"],
    })
  ).channel.id;

  const list = (user = owner) =>
    call<BotView>("bots.list", { channelId }, user);

  async function grant(
    memberId = "mia",
    room = true,
    expiresAt = Date.now() + 60000,
  ) {
    const view = await list();
    const m = view.members.find((m) => m.id === memberId)!;

    const input = {
      channelId,
      reviewId: randomUUID(),
      target,
      memberId,
      membershipGeneration: m.generation,
      room: room ? { epoch: m.epoch, generation: view.generation } : null,
      operations: room ? ["ask", "read", "share", "schedule"] : ["ask", "read"],
      context: room ? "selected" : "question",
      expiresAt,
    };

    await call("bots.grant", input);
    await call("bots.grant", input);

    return (await list(memberId)).grants[0]!;
  }

  function key(g: BotGrant) {
    return { channelId, grantId: g.grantId, revision: g.revision };
  }

  function ask(
    g: BotGrant,
    reviewId = randomUUID(),
    body = "@bot:reviewer question",
  ) {
    return call<{ requestId: string }>(
      "bots.ask",
      { ...key(g), reviewId, target, body, excerpt: null },
      g.memberId,
    );
  }

  const history = (g: BotGrant) =>
    call<BotEntry[]>("bots.history", key(g), g.memberId);

  async function release(g: BotGrant) {
    const { requestId } = await ask(g);
    await call(
      "bots.release",
      {
        ...key(g),
        requestId,
        answerRevision: "answer-1",
        excerpt: "Safe excerpt @bot:other",
      },
      g.memberId,
    );

    return (await list()).reviews[0]!;
  }

  const messages = async () =>
    (
      await call<{ messages: { body: string; botHandle?: string }[] }>(
        "messages.list",
        { channelId },
        "other",
      )
    ).messages;

  const reload = async () => {
    host = await host.harness.reload(install);
  };

  return {
    call,
    grant,
    key,
    ask,
    release,
    history,
    list,
    reload,
    mode,
    channelId,
    messages,
    calls,
    stops,
    authorize,
    runtime,
    host: () => host,
  };
}

it("isolates grants, exact addressed inputs and histories even for matching handles", async () => {
  const h = await setup();

  const mia = await h.grant(),
    tom = await h.grant("tom"),
    personal = await h.grant("mia", false);

  expect((await h.list()).grants).toHaveLength(3);
  expect((await h.list("other")).profiles).toEqual([]);
  expect((await h.list("other")).grants).toEqual([]);
  const id = randomUUID();
  await Promise.all([
    h.ask(mia, id),
    h.ask(mia, id),
    h.ask(tom),
    h.ask(personal),
  ]);
  expect(h.calls.map((c) => [c.text, c.excerpt])).toEqual(
    Array(3).fill(["question", null]),
  );
  expect(
    new Set(h.calls.map((c) => h.authorize(c, "read")?.memory.scope.audience))
      .size,
  ).toBe(3);
  expect(await h.messages()).toHaveLength(2);
  expect(await h.history(mia)).toMatchObject([
    { result: { text: "mia private notes. Safe excerpt @bot:other" } },
  ]);
  await expect(h.call("bots.history", h.key(mia), "tom")).rejects.toThrow();
  await expect(h.call("bots.history", h.key(mia))).rejects.toThrow();
  await expect(
    h.call("bots.withdraw", { ...h.key(mia), reason: "revoked" }, "mia"),
  ).rejects.toThrow();
  await expect(
    h.call(
      "bots.ask",
      {
        ...h.key(mia),
        reviewId: randomUUID(),
        body: "@bot:reviewer question",
        target: { ...target, profileId: "second" },
        excerpt: null,
      },
      "mia",
    ),
  ).rejects.toThrow();

  for (const body of [
    "> @bot:reviewer question",
    "`@bot:reviewer question`",
    "@bot:reviewer @bot:second ask",
  ])
    await expect(h.ask(mia, randomUUID(), body)).rejects.toThrow();
  await h.call(
    "messages.send",
    { channelId: h.channelId, body: "@bot:reviewer no pick" },
    "mia",
  );
  await h.call(
    "messages.edit",
    { messageId: h.calls[0]!.messageId, body: "edited @bot:reviewer" },
    "mia",
  );
  expect(h.calls).toHaveLength(3);
  expect(h.authorize(h.calls[0]!, "ask")).toBeNull();
});

it("releases only the selected text and posts it once through the native store after reload", async () => {
  const h = await setup();
  const g = await h.grant();
  const review = await h.release(g);
  expect(JSON.stringify(await h.list())).not.toContain("private notes");
  expect((await h.list("other")).reviews).toEqual([]);
  expect(await h.messages()).toHaveLength(1);
  const decision = { ...review, decision: "post" };
  await expect(h.call("bots.decide", decision, "other")).rejects.toThrow();
  await expect(
    h.call("bots.decide", { ...decision, excerpt: "different" }),
  ).rejects.toThrow();
  h.mode.verified = false;
  await expect(h.call("bots.decide", decision)).rejects.toThrow();
  h.mode.verified = true;
  h.mode.admin = false;
  h.mode.release = false;
  await expect(h.call("bots.decide", decision)).rejects.toThrow();
  h.mode.release = true;
  await h.call("bots.decide", decision);
  await h.reload();
  await h.call("bots.decide", decision);
  expect(await h.messages()).toMatchObject([
    { body: "@bot:reviewer question" },
    { botHandle: "reviewer", body: "Safe excerpt @bot:other" },
  ]);
  expect(h.calls).toHaveLength(1);
  expect(await h.history(g)).toMatchObject([{ reply: "posted" }]);
});

it("fences an old epoch across a failed local leave, plugin reload and rejoin", async () => {
  const h = await setup();

  const room = await h.grant(),
    personal = await h.grant("mia", false);

  const review = await h.release(room);
  const request = h.calls[0]!;
  expect(h.authorize(request, "schedule", "reviewed")).toBeTruthy();
  expect(h.authorize(request, "schedule", "unreviewed")).toBeNull();
  h.stops.mockReturnValue("unknown");
  const fence = vi.spyOn(h.runtime, "fence");
  const db = h.host().api.storage.database();
  db.exec(
    "CREATE TRIGGER interrupt_leave BEFORE DELETE ON channel_members BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  await expect(
    h.call("channels.leave", { channelId: h.channelId }, "mia"),
  ).rejects.toThrow("interrupted");
  db.exec("DROP TRIGGER interrupt_leave");
  expect(h.authorize(request, "ask")).toBeNull();
  await h.reload();
  expect(fence.mock.calls[0]![0]).toBe(fence.mock.calls[1]![0]);
  await h.call("channels.join", { channelId: h.channelId }, "mia");
  expect(h.authorize(request, "schedule", "reviewed")).toBeNull();
  await expect(h.history(room)).rejects.toThrow();
  await expect(
    h.call("bots.decide", { ...review, decision: "post" }),
  ).rejects.toThrow();
  expect(
    (await h.list()).grants.find((g) => g.grantId === room.grantId)?.state,
  ).toBe("unknown");
  await h.ask(personal);
  await h.ask(await h.grant());
  expect(await h.messages()).toHaveLength(2);
});

it("archives all room grants and leaves a distinct personal conversation usable", async () => {
  const h = await setup();

  const a = await h.grant(),
    b = await h.grant("tom"),
    personal = await h.grant("tom", false);

  const review = await h.release(a);
  await h.ask(b);
  h.stops.mockImplementation((g) =>
    g.id === b.grantId ? "unknown" : "stopped",
  );
  await h.call("channels.archive", { channelId: h.channelId });
  expect(h.calls.map((c) => h.authorize(c, "read"))).toEqual([null, null]);
  await h.call("channels.unarchive", { channelId: h.channelId });
  await h.reload();
  await expect(
    h.call("bots.decide", { ...review, decision: "post" }),
  ).rejects.toThrow();
  expect(
    Object.fromEntries(
      (await h.list()).grants.map((g) => [g.grantId, g.state]),
    ),
  ).toEqual({
    [personal.grantId]: "active",
    [a.grantId]: "stopped",
    [b.grantId]: "unknown",
  });
  await h.ask(personal);
  await h.ask(await h.grant());
});

it("denies stale providers, declines, revocations and expiry at delivery", async () => {
  const h = await setup();
  const g = await h.grant();
  const review = await h.release(g);
  h.mode.route = "replacement";
  expect(h.authorize(h.calls[0]!, "ask")).toBeNull();
  await expect(h.history(g)).rejects.toThrow();
  h.mode.route = "v1";
  await h.call("bots.withdraw", { ...h.key(g), reason: "declined" }, "mia");
  await expect(
    h.call("bots.decide", { ...review, decision: "post" }),
  ).rejects.toThrow();
  const g2 = await h.grant();
  await h.call("bots.withdraw", { ...h.key(g2), reason: "revoked" });
  await expect(h.ask(g2)).rejects.toThrow();
  const deadline = Date.now() + 5000;
  const expiring = await h.grant("mia", true, deadline);
  const pending = await h.release(expiring);
  vi.spyOn(Date, "now").mockReturnValue(deadline);
  await expect(
    h.call("bots.decide", { ...pending, decision: "post" }),
  ).rejects.toThrow();
  expect((await h.list("mia")).grants).toEqual([]);
  expect(await h.messages()).toHaveLength(2);
});

it("requests a stop at expiry without another client call", async () => {
  const h = await setup();
  vi.useFakeTimers();
  const g = await h.grant("mia", true, Date.now() + 5000);
  await h.ask(g);
  await vi.advanceTimersByTimeAsync(4999);
  expect(h.stops).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(h.stops).toHaveBeenCalledTimes(1);
  expect(h.authorize(h.calls[0]!, "ask")).toBeNull();
});

it("binds a selected source to the reviewed text and withdraws access when it changes", async () => {
  const h = await setup();
  const g = await h.grant();

  const { message } = await h.call<{ message: { id: string } }>(
    "messages.send",
    { channelId: h.channelId, body: "approved line. unrelated notes." },
  );

  const input = {
    ...h.key(g),
    reviewId: randomUUID(),
    target,
    body: "@bot:reviewer context?",
    excerpt: { messageId: message.id, text: "approved line." },
  };

  await h.call("bots.ask", input, "mia");
  const request = h.calls[0]!;
  expect(request.excerpt).toEqual(input.excerpt);
  expect(
    h.authorize(
      {
        ...request,
        excerpt: { messageId: message.id, text: "unrelated notes." },
      },
      "ask",
    ),
  ).toBeNull();
  expect(h.authorize({ ...request, excerpt: null }, "ask")).toBeNull();
  await h.call("messages.edit", { messageId: message.id, body: "new version" });
  expect(h.authorize(request, "ask")).toBeNull();
  expect(await h.history(g)).toEqual([]);
});

it("never treats imported Slack messages as selected bot inputs or triggers", async () => {
  const h = await setup();
  const g = await h.grant();

  const { message } = await h.call<{ message: { id: string } }>(
    "messages.send",
    { channelId: h.channelId, body: "@bot:reviewer imported" },
  );

  h.host()
    .api.storage.database()
    .prepare("INSERT INTO slack_message_map VALUES (?,?,?,?)")
    .run("workspace", "release", "1.1", message.id);
  await expect(
    h.call(
      "bots.ask",
      {
        ...h.key(g),
        reviewId: randomUUID(),
        target,
        body: "@bot:reviewer context?",
        excerpt: { messageId: message.id, text: "imported" },
      },
      "mia",
    ),
  ).rejects.toThrow();
  expect(h.calls).toEqual([]);
  expect(await h.messages()).toHaveLength(1);
});

it("limits issuance to a verified administrator and rejects stale member and channel generations", async () => {
  const h = await setup();
  const view = await h.list();
  expect(view.reviewExpiresAt).toBeGreaterThan(Date.now());
  expect((await h.list("mia")).reviewExpiresAt).toBeUndefined();
  const member = view.members.find((m) => m.id === "mia")!;

  const input = {
    channelId: h.channelId,
    reviewId: randomUUID(),
    target,
    memberId: "mia",
    membershipGeneration: member.generation,
    room: { epoch: member.epoch, generation: view.generation },
    operations: ["ask", "read"],
    context: "question",
    expiresAt: Date.now() + 60000,
  };

  await expect(h.call("bots.grant", input, "mia")).rejects.toThrow();
  h.mode.admin = false;
  await expect(h.call("bots.grant", input)).rejects.toThrow();
  h.mode.admin = true;
  h.mode.ownerKey = "other-workspace";
  await expect(h.call("bots.grant", input)).rejects.toThrow();
  expect((await h.list("mia")).grants).toEqual([]);
  h.mode.ownerKey = "workspace";
  await expect(
    h.call("bots.grant", { ...input, membershipGeneration: 42 }),
  ).rejects.toThrow();
  await h.call("channels.leave", { channelId: h.channelId }, "mia");
  await h.call("channels.join", { channelId: h.channelId }, "mia");
  await expect(h.call("bots.grant", input)).rejects.toThrow();
  expect((await h.list("mia")).grants).toEqual([]);
});
