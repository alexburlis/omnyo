import { createHmac } from "node:crypto";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { LinearStore } from "../store.js";
import { LinearAdapter, type Handoff } from "../adapter.js";
import { LinearReader } from "../reader.js";
import { receive } from "../webhook.js";
import type { Installation, Issue, Reader, Reference } from "../model.js";
import plugin from "../server.js";

const start = Date.parse("2026-10-10T01:00:00Z");

const at = (seconds: number) => new Date(start + seconds * 1000).toISOString();

const binding: Installation = {
  installationId: "install",
  connectionId: "connection",
  connectionRevision: "one",
  organizationId: "org",
  appUserId: "app",
  oauthClientId: "oauth",
  credentialKey: "test",
  webhookId: "hook",
  poll: true,
  teamIds: ["team"],
  actorIds: ["user", "other"],
  assigneeId: "mia",
  triggers: { created: false, assigned: false, entered: ["review"], mentioned: true },
  enabledAt: start - 60000,
  expiresAt: start + 3600000,
  assignmentId: "assigned",
  generation: 1,
  audience: "private",
  bindingRevision: "binding",
  projectId: "proj_a",
};

const person = { id: "user", name: "Ana", active: true, app: false };

const initial: Issue = {
  id: "issue",
  identifier: "WEB-42",
  title: "Private subject",
  description: "Private body",
  team: { id: "team", name: "Web" },
  url: "https://linear.app/acme/issue/WEB-42",
  state: { id: "review", name: "Review" },
  assignee: { id: "mia", name: "Mia" },
  creator: person,
  archivedAt: null,
  trashed: false,
  createdAt: at(-10),
  updatedAt: at(-10),
  history: { nodes: [] },
};

function move(seconds: number, from: string, to: string): Issue {
  return {
    ...initial,
    state: { id: to, name: to },
    updatedAt: at(seconds),
    history: {
      nodes: [
        {
          id: "move" + seconds,
          updatedAt: at(seconds),
          createdAt: at(seconds),
          fromState: { id: from, name: from },
          toState: { id: to, name: to },
          actor: person,
          fromAssigneeId: null,
          toAssigneeId: null,
        },
      ],
    },
  };
}

const signing = "local-fixture";

function signed(
  issue: Issue,
  delivery = "delivery",
  actor = "user",
  signature?: string,
  time = start + 6000,
) {
  const raw = JSON.stringify(
    {
      organizationId: "org",
      webhookId: "hook",
      webhookTimestamp: time,
      action: "update",
      type: "Issue",
      actor: { type: "user", id: actor },
      data: {
        id: issue.id,
        updatedAt: issue.updatedAt,
        teamId: issue.team.id,
        stateId: issue.state.id,
      },
    },
    null,
    2,
  );

  return new Request("https://local.invalid/webhook", {
    method: "POST",
    body: raw,
    headers: {
      "Linear-Signature": signature ?? createHmac("sha256", signing).update(raw).digest("hex"),
      "Linear-Delivery": delivery,
    },
  });
}

const databases: Database.Database[] = [];

function open(image?: Buffer) {
  const db = new Database(image ?? ":memory:");
  databases.push(db);

  return new LinearStore(db, (db, statements) => {
    for (const statement of statements) db.exec(statement);
  });
}

afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  vi.restoreAllMocks();
});

function fixture() {
  let issue = initial;
  let now = start;
  let config: Installation | null = binding;
  let actor = person;
  let refs: Reference[] = [];
  const observed: Handoff[] = [];

  const staged = vi.fn(async (item: Handoff) => {
    observed.push(item);

    return "stored" as const;
  });

  let store = open();
  const read = vi.fn(async () => issue);

  const reader: Reader = {
    issue: read,
    actor: async () => actor,
    changes: async () => [
      {
        type: "issue",
        id: issue.id,
        issueId: issue.id,
        updatedAt: issue.updatedAt,
        status: { state: issue.state.id, assignee: issue.assignee?.id ?? null },
      },
      ...refs,
    ],
    mention: async (ref) => ({
      id: ref.id,
      issueId: issue.id,
      user: { id: "app" },
      actor,
      createdAt: ref.updatedAt,
      updatedAt: ref.updatedAt,
      type: "issueCommentMention",
      comment: {
        id: "comment",
        user: actor,
        createdAt: ref.updatedAt,
        updatedAt: ref.updatedAt,
        archivedAt: null,
        body: "Can you help?",
      },
    }),
  };

  const adapter = () =>
    new LinearAdapter(
      store,
      async () => config,
      () => Promise.resolve(reader),
      staged,
      () => now,
    );

  return {
    reader,
    observed,
    read,
    staged,
    adapter,
    restart() {
      const image = databases.at(-1)!.serialize();
      store = open(image);
    },
    update(next: Issue, seconds: number) {
      issue = next;
      now = start + seconds * 1000;
    },
    actor(next: typeof actor) {
      actor = next;
    },
    access(next: Installation | null) {
      config = next;
    },
    comments(next: Reference[]) {
      refs = next;
    },
    pending: () => store.pending(config ?? binding),
    sync: () => adapter().sync(binding.connectionId),
    http: (request: Request) =>
      receive(
        request,
        store,
        async () => config,
        async () => signing,
        () => now,
      ),
  };
}

describe("Linear private intake", () => {
  it("keeps a separate cursor for each OAuth client across restarts", async () => {
    const f = fixture();
    expect((await f.sync()).state).toBe("baseline");
    f.access({ ...binding, oauthClientId: "second-app" });
    expect((await f.sync()).state).toBe("baseline");
    f.restart();
    f.access(binding);
    expect((await f.sync()).state).toBe("unchanged");
    expect(f.observed).toEqual([]);
  });

  it("baselines once, ignores unchanged edits, and reconciles a verified move across both routes after restart", async () => {
    const f = fixture();
    expect((await f.sync()).state).toBe("baseline");
    await f.sync();
    await f.sync();
    f.update({ ...initial, updatedAt: at(1) }, 1);
    expect((await f.sync()).state).toBe("unchanged");
    f.update(move(3, "review", "doing"), 3);
    await f.sync();
    expect(f.observed).toEqual([]);
    const current = move(6, "doing", "review");
    f.update(current, 6);
    f.read.mockClear();
    expect(await f.http(signed(current))).toBe(200);
    expect(f.read).not.toHaveBeenCalled();
    f.restart();
    expect((await f.sync()).state).toBe("staged");
    expect(await f.http(signed(current, "delivery", "user", undefined, start + 7000))).toBe(200);
    const delivery = await signed(current).json();
    const reordered = JSON.stringify(Object.fromEntries(Object.entries(delivery).reverse()));

    const retry = new Request("https://local.invalid/webhook", {
      method: "POST",
      body: reordered,
      headers: {
        "Linear-Delivery": "delivery",
        "Linear-Signature": createHmac("sha256", signing).update(reordered).digest("hex"),
      },
    });

    expect(await f.http(retry)).toBe(200);
    expect(await f.http(signed(current, "delivery", "other"))).toBe(409);
    await f.sync();
    expect(f.observed).toHaveLength(1);
    expect(f.observed[0]?.source).toMatchObject({
      connector: "linear",
      kind: "entered",
      actorId: "user",
      objectId: "issue",
    });
    expect(
      await f.adapter().inspect(binding.connectionId, f.observed[0]!.source.reference),
    ).toMatchObject({ state: "verified", previous: "doing", current: "review", actor: "Ana" });
    f.update({ ...current, assignee: { id: "new", name: "New" }, updatedAt: at(7) }, 7);
    await f.http(signed(current, "delayed"));
    await f.sync();
    expect(f.observed).toHaveLength(1);
    expect(
      (await f.adapter().inspect(binding.connectionId, f.observed[0]!.source.reference)).state,
    ).toBe("frozen");
  });
});

it("rejects altered signatures, stale timestamps, unknown installations and oversized deliveries without a receipt", async () => {
  const f = fixture();
  expect(await f.http(signed(initial, "a", "user", "0".repeat(64)))).toBe(403);
  expect(await f.http(signed(initial, "b", "user", undefined, start - 60001))).toBe(403);
  expect(await f.http(signed(initial, "c", "user", undefined, start + 60001))).toBe(403);
  expect(await f.http(signed({ ...initial, team: { id: "t".repeat(66000), name: "Other" } }))).toBe(
    413,
  );
  f.access({ ...binding, webhookId: "different" });
  expect(await f.http(signed(initial))).toBe(403);
  f.access(binding);
  expect(f.pending()).toHaveLength(0);
});

it.each(["revoked", "replaced", "stale"])(
  "does not acknowledge or persist a %s installation while resolving the signing key",
  async (change) => {
    const store = open();
    let live: Installation | null = binding;
    let now = start;

    const status = await receive(
      signed(initial),
      store,
      async () => live,
      async () => {
        if (change === "revoked") live = null;

        if (change === "replaced") live = { ...binding, bindingRevision: "new" };

        if (change === "stale") now += 67000;

        return signing;
      },
      () => now,
    );

    expect(status).toBe(change === "stale" ? 403 : 503);
    expect(store.pending(binding)).toEqual([]);
  },
);

it("recovers a webhook without polling and holds incomplete history without assuming a transition", async () => {
  const f = fixture();
  f.access({ ...binding, poll: false });
  const current = move(6, "doing", "review");
  f.update({ ...current, history: { nodes: [] } }, 6);
  expect(await f.http(signed(current))).toBe(200);
  f.restart();
  expect((await f.sync()).state).toBe("history");
  expect((await f.sync()).state).toBe("history");
  expect(f.observed).toEqual([]);
  f.update(current, 7);
  expect(await f.sync()).toEqual({ state: "staged", count: 1 });
  f.restart();
  expect((await f.sync()).count).toBe(0);
  expect(f.observed).toHaveLength(1);
});

it("holds an actor mismatch, a removed member, same-status changes and late assignments", async () => {
  const f = fixture();
  f.access({ ...binding, poll: false });
  const current = move(6, "doing", "review");
  f.update(current, 6);
  await f.http(signed(current, "a", "other"));
  expect((await f.sync()).state).toBe("actor");
  await f.http(signed(current, "b"));
  f.actor({ ...person, active: false });
  expect((await f.sync()).state).toBe("actor");
  f.actor(person);
  f.update(move(8, "review", "review"), 8);
  await f.http(signed(move(8, "review", "review"), "c"));
  expect((await f.sync()).state).toBe("unchanged");
  await f.http(signed(current, "d"));
  f.update({ ...current, assignee: null }, 9);
  expect((await f.sync()).state).toBe("frozen");
  expect(f.observed).toEqual([]);
});

it("keeps a single issue conversation for a verified direct mention and isolates the same key across organizations", async () => {
  const f = fixture();
  await f.sync();
  const current = move(6, "doing", "review");
  f.update(current, 6);
  await f.sync();
  f.update(current, 10);
  f.comments([{ type: "mention", id: "notification", issueId: "issue", updatedAt: at(9) }]);
  await f.sync();
  await f.sync();
  expect(f.observed.map((e) => e.source.kind)).toEqual(["entered", "mentioned"]);
  const first = f.observed[0]!.source;
  expect(f.observed[1]?.source).toMatchObject({
    objectId: "comment",
    conversation: first.conversation,
    actorId: "user",
  });
  expect(JSON.stringify(f.observed)).not.toContain("Can you help?");
  expect(JSON.stringify(f.observed)).not.toContain("Private subject");

  const other = {
    ...binding,
    organizationId: "second",
    installationId: "i2",
    connectionRevision: "r2",
    bindingRevision: "b2",
  };

  f.access(other);
  await f.sync();
  f.update(move(12, "doing", "review"), 12);
  await f.sync();
  expect(f.observed[2]?.source).toMatchObject({ workspaceId: "second", objectId: "issue" });
  expect(f.observed[2]?.source.reference).not.toEqual(first.reference);
  expect((await f.adapter().inspect(binding.connectionId, first.reference)).state).toBe("frozen");
  f.access(null);
  expect((await f.sync()).state).toBe("unavailable");
});

it("requires opt-in for creation and assignment and rechecks the route immediately before staging", async () => {
  const f = fixture();
  f.access({
    ...binding,
    triggers: { assigned: true, created: true, entered: [], mentioned: false },
  });
  await f.sync();
  f.update({ ...initial, createdAt: at(2), updatedAt: at(2) }, 2);
  await f.sync();
  const next = move(4, "doing", "doing");
  next.history.nodes[0]!.fromAssigneeId = "another";
  next.history.nodes[0]!.toAssigneeId = "mia";
  f.update(next, 4);
  await f.sync();
  expect(f.observed.map((item) => item.source.kind)).toEqual(["created", "assigned"]);
  f.update({ ...initial, createdAt: at(5), updatedAt: at(5) }, 5);
  f.reader.actor = async () => {
    f.access(null);

    return person;
  };

  expect((await f.sync()).state).toBe("unavailable");
  expect(f.observed).toHaveLength(2);
});

it("reuses the authoritative operation key after a lost stage receipt and retains a failed page for retry", async () => {
  const f = fixture();
  await f.sync();
  const changes = vi.spyOn(f.reader, "changes");
  changes.mockRejectedValueOnce(new Error("private provider failure"));
  f.update(move(10, "doing", "review"), 10);
  expect(await f.sync()).toEqual({ state: "unavailable", count: 0 });
  f.staged.mockRejectedValueOnce(new Error("acknowledgment lost"));
  expect((await f.sync()).state).toBe("unavailable");
  f.restart();
  await f.sync();
  expect(f.staged.mock.calls[0]?.[0]).toEqual(f.observed[0]);
  expect(f.observed).toHaveLength(1);
  expect(changes.mock.calls[1]?.[0]).toBe(start - 60000);
});

it("checks the authenticated app and paginates equal timestamps with stable ordering using queries only", async () => {
  const seen: string[] = [];

  const request: typeof fetch = async (url, init) => {
    expect(url).toBe("https://api.linear.app/graphql");
    const { query, variables } = JSON.parse(String(init?.body));
    seen.push(query);
    expect(variables.from).toBe(at(-60));
    expect(variables.teams).toEqual(["team"]);
    const id = variables.after === "page" ? "a" : "b";

    return Response.json({
      data: {
        viewer: { id: "app", active: true, app: true },
        organization: { id: "org" },
        issues: {
          nodes: [{ id, updatedAt: at(0), state: { id: "review" }, assignee: null }],
          pageInfo: { hasNextPage: id === "b", endCursor: "page" },
        },
      },
    });
  };

  const config = { ...binding, triggers: { ...binding.triggers, mentioned: false } };
  const signal = new AbortController().signal;
  const reader = new LinearReader(config, "fixture", signal, request);
  expect((await reader.changes(start - 60000, start)).map((r) => r.id)).toEqual(["a", "b"]);
  expect(seen).toHaveLength(2);
  await expect(
    new LinearReader({ ...config, appUserId: "other" }, "fixture", signal, request).changes(
      start - 60000,
      start,
    ),
  ).rejects.toThrow();
  expect(seen.every((query) => query.startsWith("query "))).toBe(true);
});

it("registers the official hook, refuses client calls and stays closed during activation", async () => {
  const { harness, api } = createFakePluginHost({ pluginId: "omnyo--linear-bot" });

  try {
    let ready = false;
    const now = Date.now();
    const config = { ...binding, enabledAt: now - 60000, expiresAt: now + 60000 };
    const rpc = vi.fn(() => config);
    harness.sdk.stub("plugins.callRpc", rpc);
    await api.experimental_secrets.set("linear/test/signing", signing);
    plugin({ ...api, experimental_connectorReady: () => ready });

    const post = async () => {
      const request = signed(initial, "a", "user", undefined, now);

      return harness.fetchHttp("POST", "/webhook", {
        headers: Object.fromEntries(request.headers),
        body: await request.text(),
      });
    };

    expect((await post()).status).toBe(503);
    expect(rpc).not.toHaveBeenCalled();
    ready = true;
    expect((await post()).status).toBe(200);
    expect(rpc).toHaveBeenCalledTimes(2);
    await expect(harness.callRpc("linear.sync", { connectionId: "connection" })).rejects.toThrow();
    await expect(
      harness.callRpc("linear.inspect", { connectionId: "connection", reference: "a".repeat(64) }),
    ).rejects.toThrow();
    const caller = { experimental_caller: { kind: "plugin", pluginId: "automations" } } as const;
    expect(
      await harness.callRpc("linear.sync", { connectionId: "connection" }, caller),
    ).toMatchObject({ state: "unavailable" });
  } finally {
    await harness.dispose();
  }
});

it("pins the reviewed Work destination across navigation and refuses a relink, moved task or stale issue", async () => {
  const { linearChoices, reviewLinearWork } =
    await import("../../../plugins/tasks/views/work/linear-review.js");

  const source = {
    appProjectId: "proj_a",
    assignmentId: "a",
    generation: 1,
    audience: "user",
    bindingRevision: "one",
    organizationId: "org",
    identifier: "WEB-42",
    issueId: "issue",
    reference: "fdc592d8-25aa-4456-8009-c779040966f1",
    fingerprint: "a".repeat(64),
  };

  const project = {
    id: "work",
    name: "Site",
    prefix: "WEB",
    nextTaskNumber: 43,
    color: "blue",
    folderId: null,
    linkedAppProjectId: "proj_a",
    createdAt: at(0),
  };

  const task = {
    id: "task",
    projectId: "work",
    key: "WEB-42",
    number: 42,
    title: "Keep me",
    description: "",
    status: "todo",
    priority: "none",
    dueDate: null,
    parentTaskId: null,
    milestone: null,
    position: 0,
    createdAt: at(0),
    updatedAt: at(0),
    labelIds: [],
    ownerUserId: "mia",
    creatorUserId: "creator",
    statusSource: "manual",
    statusChangedAt: null,
  } as const;

  const item = { ...task, labelIds: [] };
  const directory = { projects: [project], tasks: [item] };

  const call = vi.fn().mockResolvedValue({
    request: "review",
    key: "WEB-42",
    fields: [{ label: "Reference", before: null, after: "Linear · WEB-42 · org/issue" }],
    hold: null,
  });

  const live = { ...source };
  const client = { verify: async () => live, directory: async () => directory, call };
  const chosen = { projectId: "work", taskId: "task" };
  const preview = await reviewLinearWork(client, source, chosen);
  expect(preview?.kind).toBe("link");
  expect(linearChoices(directory, "proj_b").tasks).toEqual([]);
  project.linkedAppProjectId = "proj_b";
  expect(await preview!.accept()).toBeNull();
  project.linkedAppProjectId = "proj_a";
  directory.tasks = [];
  expect(await preview!.accept()).toBeNull();
  directory.tasks = [item];
  live.fingerprint = "b".repeat(64);
  expect(await preview!.accept()).toBeNull();
  expect(call).toHaveBeenCalledTimes(1);
  live.fingerprint = source.fingerprint;
  const fresh = await reviewLinearWork(client, source, chosen);
  call.mockResolvedValueOnce({ action: "link", taskId: "task", key: "WEB-42" });
  await fresh!.accept();
  expect(call.mock.calls.map((args) => args[0])).toEqual([
    "workReview",
    "workReview",
    "workAccept",
  ]);
  expect(call.mock.calls[0]?.[1].action).toEqual({
    kind: "link",
    taskId: "task",
    source: {
      kind: "linear",
      reference: "Linear · WEB-42 · org/issue",
      request: source.reference,
      fingerprint: source.fingerprint,
    },
  });
  expect(item.ownerUserId).toBe("mia");
});

it("binds signed app notifications to the reviewed client and verifies the addressed comment", async () => {
  const f = fixture();
  f.access({ ...binding, poll: false });
  f.update(initial, 9);

  const notification = (app: string) => {
    const raw = JSON.stringify({
      type: "AppUserNotification",
      action: "issueCommentMention",
      appUserId: "app",
      oauthClientId: app,
      organizationId: "org",
      webhookTimestamp: start + 9000,
      webhookId: "hook",
      notification: {
        id: "note",
        issueId: "issue",
        updatedAt: at(9),
        actorId: "user",
        userId: "app",
        type: "issueCommentMention",
      },
    });

    return new Request("https://local.invalid/webhook", {
      method: "POST",
      body: raw,
      headers: {
        "Linear-Signature": createHmac("sha256", signing).update(raw).digest("hex"),
        "Linear-Delivery": "note",
      },
    });
  };

  expect(await f.http(notification("other"))).toBe(403);
  expect(f.pending()).toEqual([]);
  expect(await f.http(notification("oauth"))).toBe(200);
  expect(await f.sync()).toEqual({ state: "staged", count: 1 });
  expect(f.observed[0]?.source).toMatchObject({
    kind: "mentioned",
    objectId: "comment",
    actorId: "user",
  });
});

it("reconciles an accepted HTTP delivery through the registered sync and inspect methods, then freezes a removed issue", async () => {
  const { harness, api } = createFakePluginHost({ pluginId: "omnyo--linear-bot" });
  const caller = { experimental_caller: { kind: "plugin", pluginId: "automations" } } as const;
  const rows: Handoff[] = [];
  const now = Date.now();
  const current = move(6, "doing", "review");
  const config = { ...binding, poll: false, expiresAt: now + 60000 };
  const calls: string[] = [];

  const transport: typeof fetch = async (url, init) => {
    expect(url).toBe("https://api.linear.app/graphql");
    const { query } = JSON.parse(String(init?.body));
    calls.push(query);
    const viewer = { id: "app", app: true, active: true };
    const organization = { id: "org" };

    if (query.startsWith("query BotIssue"))
      return Response.json({ data: { organization, viewer, issue: current } });

    if (query.startsWith("query BotActor"))
      return Response.json({
        data: { organization, viewer, user: { ...person, teams: { nodes: [{ id: "team" }] } } },
      });
    throw new Error("Unexpected request");
  };

  vi.stubGlobal("fetch", transport);

  try {
    harness.sdk.stub("plugins.callRpc", ({ method, input }: { method: string; input: Handoff }) => {
      if (method === "botConnectors.linear.transport") return config;

      if (method === "botConnectors.linear.stage") {
        rows.push(input);

        return "stored";
      }

      throw new Error("Unexpected method");
    });
    await api.experimental_secrets.set("linear/test/signing", signing);
    await api.experimental_secrets.set("linear/test/read", "fixture");
    plugin({ ...api, experimental_connectorReady: () => true });
    const request = signed(current, "move", "user", undefined, now);
    const raw = await request.text();

    const response = await harness.fetchHttp("POST", "/webhook", {
      headers: Object.fromEntries(request.headers),
      body: raw,
    });

    expect(response.status).toBe(200);
    expect(calls).toEqual([]);
    const connection = { connectionId: config.connectionId };
    expect(await harness.callRpc("linear.sync", connection, caller)).toEqual({
      state: "staged",
      count: 1,
    });
    const input = { ...connection, reference: rows[0]!.source.reference };
    expect(await harness.callRpc("linear.inspect", input, caller)).toMatchObject({
      state: "verified",
      actorId: "user",
      current: "review",
    });
    const removal = raw.replace('"update"', '"remove"');
    expect(
      (
        await harness.fetchHttp("POST", "/webhook", {
          headers: {
            "Linear-Delivery": "remove",
            "Linear-Signature": createHmac("sha256", signing).update(removal).digest("hex"),
          },
          body: removal,
        })
      ).status,
    ).toBe(200);
    expect(await harness.callRpc("linear.inspect", input, caller)).toEqual({ state: "frozen" });
    expect(rows).toHaveLength(1);
    expect(calls).toHaveLength(4);
    expect(calls.every((query) => query.startsWith("query "))).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    await harness.dispose();
  }
});
