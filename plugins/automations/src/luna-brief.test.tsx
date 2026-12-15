// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import Database from "better-sqlite3";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { loadPluginApp, renderSlot } from "@omnyo/plugin-sdk/testing/app";
import { installAutomations } from "./server.js";
import { routingFixture } from "./luna-routing-fixture.js";
import { routingContract } from "./luna-routing-contract.js";
import { productionLuna } from "./luna-production.js";
import { botAccessMigration } from "./bot-access-store.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import { migrations, createAutomation } from "./data.js";
import type { LunaProjection } from "./luna-sources.js";
import {
  createLunaHandlers,
  lunaScopeKey,
  lunaMigration,
  type LunaPlatform,
  type LunaScope,
  type LunaSlice,
} from "./luna.js";
import { LunaView, type LunaClient } from "./luna-brief.js";
import { lunaCards, sourceKey } from "./luna-cards.js";
import {
  lunaContract,
  type LunaEvidence,
  type LunaFact,
  type LunaPolicy,
} from "./luna-contract.js";

const projects = [
  { id: "editor", name: "Editor" },
  { id: "service", name: "Service" },
];

const check = {
  kind: "check",
  repositoryId: "repository",
  pr: 41,
  head: "a7101fb",
  checkId: "browser",
  attempt: 1,
} as const;

const policy: LunaPolicy = {
  state: "active",
  level: "advise",
  projects: [
    {
      projectId: "editor",
      sources: [
        { kind: "jobs" },
        { kind: "work" },
        { kind: "github" },
        { kind: "room", id: "release" },
        { kind: "questions" },
        { kind: "excerpt", id: "chat", sequence: 2 },
      ],
    },
    {
      projectId: "service",
      sources: [{ kind: "canvas", id: "launch" }, { kind: "github" }],
    },
  ],
};

function context(sessionId = "tab1", admin = true): Context {
  return {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_signal: new AbortController().signal,
    experimental_callerUser: { role: "owner", userId: "owner" },
    experimental_humanActionContext: {
      ...{ ownerKey: "workspace" },
      sessionId,
      expiresAt: Date.now() + 60_000,
      ownerInteractive: true,
      ownerAdminInteractive: admin,
    },
  };
}

const facts: Record<string, LunaFact> = {};

function fact(
  id: string,
  title: string,
  kind: LunaFact["kind"],
  extra: Partial<LunaFact> = {},
): LunaFact {
  return {
    id,
    title,
    kind,
    actor: "Owner",
    status: "Blocked",
    revision: "r1",
    observedAt: 100,
    path: "/plugins/work/" + id,
    link: "Browser · a7101fb · attempt 1",
    obligation: check,
    ...extra,
  };
}

facts.github = fact("check", "Browser failed", "blocked", {
  claim: "not-ready",
  actor: "Reviewer",
});

facts.work = fact("task", "Release checklist", "opportunity", {
  status: "Waiting",
});

facts.jobs = fact("worker", "Run 24", "running", {
  actor: "Reviewer",
  status: "Investigating",
});

const resolve = (id: string) =>
  id === "board" || id === "chat"
    ? {
        obligation: check,
        actor: "Reviewer",
        link: "Release · a7101fb · attempt 1",
      }
    : null;

const databases: Database.Database[] = [];

function database(bytes?: Buffer) {
  const db = new Database(bytes ?? ":memory:");
  databases.push(db);

  if (!bytes) db.exec(lunaMigration);

  return db;
}

function fixture(db = database()) {
  const revoked = new Set<string>();
  let version = 1;
  const changed = vi.fn();

  const platform: LunaPlatform = {
    workspaceId: "workspace",
    review: async () => String(version),
    apply: ({ policy: next }) => ({
      profileId: "reserved",
      assignments: next.projects.map(({ projectId, sources }) => ({
        projectId,
        assignmentId: "a-" + projectId,
        generation: 1,
        assignmentRevision: 1,
        audienceId: "owner",
        audienceEpoch: 1,
        grants: sources.map((source) => ({
          key: sourceKey(source),
          grantId: projectId + sourceKey(source),
          grantRevision: version,
          connectionRevision: "connected",
        })),
      })),
    }),
    onInvalidated: vi.fn(() => vi.fn()),
    current: (scope) =>
      !revoked.has(scope.source.kind) && scope.grant.grantRevision === version,
    async read(scope) {
      const projectId = scope.assignment.projectId;
      const { kind } = scope.source;

      switch (kind) {
        case "work":
          return ready(scope, { kind, facts: [facts.work!] });
        case "github":
          return ready(scope, {
            kind,
            facts: [
              projectId === "service"
                ? fact("other", "Browser failed", "blocked", {
                    path: "/plugins/work/other",
                    obligation: { ...check, repositoryId: "elsewhere" },
                  })
                : facts.github!,
            ],
          });
        case "questions":
          return ready(scope, {
            kind,
            chats: [
              {
                kind: "metadata",
                path: "/threads/chat",
                threadId: "chat",
                updatedAt: 10,
                status: "idle",
                callbacks: [],
                waits: [],
                questions: [{ id: "question", revision: 1, updatedAt: 11 }],
              },
            ],
          });
        case "excerpt":
          return ready(scope, {
            kind,
            chats: [
              {
                kind: "excerpt",
                threadId: "chat",
                sequence: 2,
                text: "Selected excerpt",
                observedAt: 100,
                path: "/threads/chat",
              },
            ],
          });
        case "jobs":
          return ready(scope, {
            kind,
            automations: [],
            otherRuns: [facts.jobs!],
          });
        case "room":
          return ready(scope, {
            kind,
            revision: 22,
            channelId: "release",
            projectId,
            resolve,
            references: [
              { messageId: "link", threadId: "chat", observedAt: 110 },
            ],
          });
        case "canvas":
          return ready(scope, {
            kind,
            revision: 3,
            observedAt: 130,
            projectId,
            sectionId: "launch",
            resolve,
            links: [{ threadId: "board", state: "resolved" }],
          });
      }
    },
  };

  const handlers = createLunaHandlers(db, platform, changed);

  function client(ctx = context()): LunaClient {
    return {
      async open(projectId) {
        return lunaContract.luna_open.output.parse(
          await handlers.luna_open({ projectId }, ctx),
        );
      },
      async review(update) {
        return handlers.luna_review(update, ctx);
      },
      async confirm(update) {
        return handlers.luna_confirm(update, ctx);
      },
    };
  }

  async function save(next = policy, revision = 0) {
    const c = client();
    const update = { policy: next, revision };

    return c.confirm({ ...update, review: await c.review(update) });
  }

  return {
    db,
    client,
    save,
    changed,
    platform,
    revoked,
    rotate: () => {
      version++;
    },
  };
}

function ready(scope: LunaScope, projection: LunaProjection): LunaSlice {
  return {
    state: "ready",
    scopeKey: lunaScopeKey(scope),
    expiresAt: Date.now() + 50_000,
    project: () => projection,
  };
}

afterEach(() => {
  cleanup();

  for (const db of databases.splice(0)) db.close();
});

it("rejects a replaced owner workspace before reading an approved brief", async () => {
  const f = fixture();
  await f.save();
  const c = context();
  const human = { ...c.experimental_humanActionContext!, ownerKey: "foreign" };
  const read = vi.spyOn(f.platform, "read");
  await expect(
    f.client({ ...c, experimental_humanActionContext: human }).open("editor"),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
});

it("resolves only authorized advice and discards a reference revoked during projection", async () => {
  const f = fixture();

  const projects: LunaPolicy["projects"] = [
    { projectId: "editor", sources: [{ kind: "github" }] },
  ];

  const resolve = vi.fn((scope: LunaScope, item: LunaFact) =>
    scope.assignment.projectId === "editor" && item.id === "check"
      ? "pending-review"
      : null,
  );

  f.platform.routingReference = resolve;
  await f.save({ ...policy, level: "observe", projects });
  const read = () => f.client().open("editor");
  expect((await read()).evidence[0]?.routingReference).toBeUndefined();
  expect(resolve).not.toHaveBeenCalled();
  await f.save({ ...policy, level: "advise", projects }, 1);
  expect((await read()).evidence[0]?.routingReference).toBe("pending-review");
  expect(resolve).toHaveBeenCalledTimes(1);
  f.platform.routingReference = () => {
    f.revoked.add("github");

    return "stale";
  };

  expect((await read()).evidence).toEqual([]);
});

describe("Luna private brief", () => {
  it("migrates and registers with the shared platform and rejects a caller without a live interactive session", async () => {
    const host = createFakePluginHost({ pluginId: "automations" });
    const f = fixture();
    const detach = vi.fn();
    const read = vi.spyOn(f.platform, "read");
    f.platform.onInvalidated = () => detach;
    host.harness.sdk.stub("system.config", async () => ({
      primaryHostId: "host_local",
    }));

    try {
      await installAutomations(host.api, undefined, undefined, {
        luna: f.platform,
      });
      expect([...host.harness.registrations.rpcMethods]).toEqual(
        expect.arrayContaining(Object.keys(lunaContract)),
      );
      await expect(
        host.harness.callRpc(
          "luna_open",
          { projectId: null },
          {
            callerSurface: "app",
            experimental_callerUser: { userId: "owner", role: "owner" },
          },
        ),
      ).rejects.toThrow("owner session");
      expect(
        host.api.storage
          .database()
          .prepare("SELECT COUNT(*) FROM luna_coverage")
          .pluck()
          .get(),
      ).toBe(0);
      expect(read).not.toHaveBeenCalled();
    } finally {
      await host.harness.dispose();
    }

    expect(detach).toHaveBeenCalledOnce();
  });

  it("binds the review to the interactive admin, exact choices, issuer revisions and one durable change", async () => {
    const f = fixture();
    const update = { policy, revision: 0 };

    for (const ctx of [
      { ...context(), experimental_humanActionContext: null },
      { ...context(), callerSurface: "agent" as const },
      {
        ...context(),
        experimental_caller: { kind: "plugin" as const, pluginId: "other" },
      },
      {
        ...context(),
        experimental_callerUser: { role: "member" as const, userId: "reader" },
      },
    ]) {
      await expect(f.client(ctx).open(null)).rejects.toThrow("owner session");
    }

    await expect(
      f.client(context("review", false)).review(update),
    ).rejects.toThrow("owner session");
    const client = f.client();
    const reviewed = { ...update, review: await client.review(update) };
    await expect(
      f.client(context("second")).confirm(reviewed),
    ).rejects.toThrow();
    await expect(
      client.confirm({ ...reviewed, policy: { ...policy, level: "observe" } }),
    ).rejects.toThrow();
    f.rotate();
    await expect(client.confirm(reviewed)).rejects.toThrow();
    expect(f.changed).not.toHaveBeenCalled();
    const current = { ...update, review: await client.review(update) };
    await client.confirm(current);
    await expect(client.confirm(current)).rejects.toThrow("Coverage changed");
    expect(f.changed.mock.calls).toEqual([["owner"]]);
    expect(
      f.db.prepare("SELECT count(*) FROM luna_coverage").pluck().get(),
    ).toBe(1);
  });

  it("allows only one concurrent confirmation across two owner sessions", async () => {
    const f = fixture();
    const update = { revision: 0, policy };
    const first = f.client(context("one"));
    const second = f.client(context("two"));
    const a = await first.review(update);
    const b = await second.review(update);

    const results = await Promise.allSettled([
      first.confirm({ ...update, review: a }),
      second.confirm({ ...update, review: b }),
    ]);

    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(f.changed).toHaveBeenCalledOnce();
    expect((await first.open(null)).settings.revision).toBe(1);
  });

  it("links only exact dependencies, preserves the decision and recomputes when a source disappears", async () => {
    const f = fixture();
    await f.save();
    const before = f.db.prepare("SELECT total_changes()").pluck().get();
    const c = f.client();
    const brief = await c.open(null);
    const cards = lunaCards(brief.evidence, "advise");
    expect(cards.map((card) => card.first.id)).toEqual([
      "question",
      "check",
      "other",
      "chat",
    ]);
    expect(cards[1]).toMatchObject({
      conflict: true,
      target: { id: "worker" },
      action: "Follow run",
    });
    expect(cards[1]?.items.map((item) => item.id).sort()).toEqual([
      "board",
      "check",
      "link",
      "task",
      "worker",
    ]);
    expect(await c.open(null).then((result) => result.evidence)).toEqual(
      brief.evidence,
    );
    expect(f.db.prepare("SELECT total_changes()").pluck().get()).toBe(before);
    expect(f.changed).toHaveBeenCalledTimes(1);
    expect(f.db.serialize().toString()).not.toContain("Selected excerpt");
    const restarted = fixture(database(f.db.serialize()));
    restarted.revoked.add("room");
    restarted.revoked.add("excerpt");
    restarted.revoked.add("canvas");
    const after = await restarted.client().open(null);
    expect(JSON.stringify(after.evidence)).not.toMatch(
      /Selected excerpt|Room reference|Canvas chat/u,
    );
    expect(after.evidence.some((item) => item.id === "task")).toBe(true);
    expect(lunaCards(after.evidence, "observe")[1]).toMatchObject({
      conflict: false,
      action: "View source",
    });
    expect(after.problems).toHaveLength(3);
  });

  it("rejects a response bound to a previous assignment and never projects it", async () => {
    const f = fixture();
    await f.save();
    const read = f.platform.read;
    const project = vi.fn(() => null);
    f.platform.read = async (scope, ctx) =>
      scope.source.kind === "work"
        ? {
            state: "ready",
            scopeKey: lunaScopeKey({
              ...scope,
              assignment: { ...scope.assignment, generation: 0 },
            }),
            expiresAt: Date.now() + 10000,
            project,
          }
        : read(scope, ctx);
    const result = await f.client().open("editor");
    expect(project).not.toHaveBeenCalled();
    expect(result.problems).toMatchObject([
      { source: { kind: "work" }, reason: "stale" },
    ]);
    expect(result.evidence.some((item) => item.id === "question")).toBe(true);
    expect(result.evidence.some((item) => item.id === "task")).toBe(false);
  });

  it("drops revoked and expired results, keeps partial coverage and rejects late responses after pause", async () => {
    const f = fixture();
    await f.save();
    let release: () => void = () => {};

    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });

    const read = f.platform.read;
    f.platform.read = async (scope, ctx) => {
      const kind = scope.source.kind;

      if (kind === "jobs") return { state: "held", reason: "offline" };

      if (kind === "canvas") throw new Error("Private title");

      if (kind === "work") return { state: "held", reason: "unavailable" };

      if (kind === "room")
        return {
          state: "ready",
          scopeKey: lunaScopeKey(scope),
          expiresAt: 0,
          project: () => null,
        };

      if (kind === "excerpt") await pending;

      return read(scope, ctx);
    };

    const delayed = f.client().open(null);
    f.revoked.add("excerpt");
    release();
    const result = await delayed;
    expect(result.problems.map((item) => item.reason).sort()).toEqual([
      "offline",
      "stale",
      "stale",
      "unavailable",
      "unavailable",
    ]);
    expect(JSON.stringify(result)).not.toMatch(
      /Selected excerpt|Private title|Private room/u,
    );
    expect(result.evidence.some((item) => item.id === "question")).toBe(true);
    let resume: () => void = () => {};

    const barrier = new Promise<void>((resolve) => {
      resume = resolve;
    });

    f.platform.read = async (scope, ctx) => {
      await barrier;

      return read(scope, ctx);
    };

    const late = f.client().open(null);
    await f.save({ ...policy, state: "paused" }, 1);
    resume();
    await expect(late).rejects.toThrow("Coverage changed");
    expect((await f.client().open(null)).evidence).toEqual([]);
  });

  it("reads only authorized automation status and never starts a run", async () => {
    const f = fixture();

    for (const migration of migrations) f.db.exec(migration);
    createAutomation(f.db, {
      id: "scheduled",
      projectId: "editor",
      name: "Daily summary",
      enabled: true,
      trigger: { triggerType: "schedule", cron: "* * * * *", timezone: "UTC" },
      runMode: "agent",
      execution: {
        mode: "agent",
        prompt: "Private prompt",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        environment: { type: "project-default" },
      },
      origin: "human",
      createdByThreadId: null,
      nextRunAt: 120000,
    });
    await f.save({
      ...policy,
      projects: projects.map(({ id }) => ({
        projectId: id,
        sources: [{ kind: "jobs" }],
      })),
    });
    f.platform.read = async (scope) =>
      ready(scope, {
        kind: "jobs",
        automations: [
          {
            id: "scheduled",
            reference: {
              obligation: {
                kind: "run",
                issuer: "automations",
                runId: "scheduled",
              },
              link: "Scheduled job",
              actor: "Schedule",
            },
          },
        ],
        otherRuns: [],
      });
    const result = await f.client().open(null);
    expect(result.problems).toMatchObject([
      { projectId: "service", reason: "stale" },
    ]);
    expect(result.evidence).toMatchObject([
      {
        projectId: "editor",
        title: "Daily summary",
        status: "Due 1970-01-01T00:02:00.000Z",
      },
    ]);
    expect(JSON.stringify(result)).not.toContain("Private prompt");
    expect(
      f.db.prepare("SELECT COUNT(*) FROM automation_runs").pluck().get(),
    ).toBe(0);
  });

  it("keeps independent attempts, heads and checks apart and caps the result at five", () => {
    const evidence: LunaEvidence[] = Array.from({ length: 7 }, (_, i) => ({
      ...facts.github!,
      projectId: "editor",
      source: { kind: "github" },
      id: String(i),
      obligation: {
        ...check,
        checkId: i < 2 ? "test" : "other",
        head: i === 1 ? "b" : check.head,
        attempt: i < 3 ? 1 : i,
      },
    }));

    expect(lunaCards(evidence, "observe").map((item) => item.first.id)).toEqual(
      ["0", "1", "2", "3", "4"],
    );
  });

  it("uses a local sample, previews exact changes, cancels and then confirms with no read before enable", async () => {
    const f = fixture();
    const reads = vi.spyOn(f.platform, "read");
    render(
      <LunaView
        client={f.client()}
        projects={projects}
        projectId="editor"
        epoch={0}
      />,
    );
    fireEvent.click(await screen.findByText("Try sample"));
    expect(screen.getByText("Sample brief")).toBeTruthy();
    expect(screen.queryByText(/handoff|delegate/i)).toBeNull();
    fireEvent.click(screen.getByText("Close sample"));
    expect(document.activeElement).toBe(screen.getByText("Try sample"));
    fireEvent.click(screen.getByText("Set up Luna"));
    fireEvent.click(screen.getAllByLabelText("GitHub checks")[1]!);
    fireEvent.click(screen.getByText("Review selection"));
    expect(
      await screen.findByText("Add · Service · GitHub checks"),
    ).toBeTruthy();
    fireEvent.keyDown(screen.getByText("Enable Luna"), { key: "Escape" });
    expect(screen.getByText("Choose what Luna can see")).toBeTruthy();
    expect(f.changed).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", {
        name: /Select a room, board or message for Editor/u,
      }),
    );
    fireEvent.change(screen.getByLabelText("Source"), {
      target: { value: "excerpt" },
    });
    fireEvent.change(screen.getByLabelText("Chat ID"), {
      target: { value: "chat" },
    });
    fireEvent.change(screen.getByLabelText("Message sequence"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByText("Add to selection"));
    fireEvent.click(screen.getByText("Review selection"));
    expect(
      await screen.findByText(/Add · Editor · Private message excerpt/u),
    ).toBeTruthy();
    expect(reads).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Enable Luna"));
    expect(await screen.findByText("Coverage saved")).toBeTruthy();
    expect(f.changed).toHaveBeenCalledTimes(1);
    expect(
      reads.mock.calls.every(
        ([scope]) => scope.assignment.projectId === "editor",
      ),
    ).toBe(true);
    expect(
      screen.getAllByRole("link", { name: /Open decision/u }),
    ).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("Coverage saved");
    fireEvent.click(screen.getByText("Review coverage"));
    fireEvent.change(screen.getByLabelText("Luna’s role"), {
      target: { value: "observe" },
    });
    fireEvent.click(screen.getByText("Review selection"));
    fireEvent.click(
      await screen.findByRole("button", { name: "Save coverage" }),
    );
    expect(
      await screen.findByRole("link", {
        name: /View source · Review a pending question/u,
      }),
    ).toBeTruthy();
    expect(screen.queryByText("Open decision")).toBeNull();
    fireEvent.click(screen.getByText("Pause Luna"));
    await screen.findByText("Review these sources");
    fireEvent.click(screen.getByRole("button", { name: "Pause Luna" }));
    await screen.findByText("Luna paused");
    expect(screen.queryByText("Review a pending question")).toBeNull();
    fireEvent.click(screen.getByText("Disable Luna"));
    await screen.findByText("Review these sources");
    fireEvent.click(screen.getByRole("button", { name: "Disable Luna" }));
    await screen.findByText("Luna disabled");
    expect((await f.client().open(null)).settings.policy.projects).toEqual([]);
  });

  it("opens the registered Bots route in scope and clears revoked and disconnected content", async () => {
    const f = fixture();
    await f.save();
    const app = await loadPluginApp(() => import("../app.js"));
    const panel = app.navPanels.find((entry) => entry.id === "automations")!;
    const client = f.client();

    const host = renderSlot(
      panel,
      { subPath: "luna" },
      {
        projectScope: { projectId: "editor" },
        sidebarThreads: { projects: [], threads: [], sections: [] },
        rpc: {
          luna_open: (input) =>
            client.open(lunaContract.luna_open.input.parse(input).projectId),
        },
      },
    );

    expect(await screen.findByText("Selected excerpt")).toBeTruthy();
    expect(host.rpcCalls).toEqual([
      { method: "luna_open", input: { projectId: "editor" } },
    ]);
    expect(screen.queryByText("Sources disagree about readiness.")).toBeNull();
    f.revoked.add("excerpt");
    await host.emitRealtime("luna-changed", null);
    expect(screen.queryByText("Selected excerpt")).toBeNull();
    expect(
      await screen.findByText("Part of your brief is unavailable"),
    ).toBeTruthy();
    await host.setRealtimeConnectionState("reconnecting");
    expect(screen.queryByText("Browser failed")).toBeNull();
    expect(screen.getByText("Reconnect to check Luna’s sources.")).toBeTruthy();
    await host.setRealtimeConnectionState("connected");
    expect(await screen.findByText("Review a pending question")).toBeTruthy();
    expect(screen.queryByText("Selected excerpt")).toBeNull();
    expect(host.rpcCalls.map(({ method }) => method)).toEqual([
      "luna_open",
      "luna_open",
      "luna_open",
    ]);
  });

  it("clears stale cards on invalidation and ignores a late project response", async () => {
    const f = fixture();
    await f.save();
    const client = f.client();
    const props = { projects, client, projectId: null, epoch: 0 };
    const view = render(<LunaView {...props} />);
    expect(
      await screen.findByText("Sources disagree about readiness."),
    ).toBeTruthy();
    f.revoked.add("canvas");
    let finish: () => void = () => {};

    const wait = new Promise<void>((resolve) => {
      finish = resolve;
    });

    const original = f.platform.read;
    f.platform.read = async (scope: LunaScope, ctx) => {
      if (scope.assignment.projectId === "editor") await wait;

      return original(scope, ctx);
    };

    view.rerender(<LunaView {...props} epoch={1} />);
    expect(screen.queryByText("Sources disagree about readiness.")).toBeNull();
    view.rerender(<LunaView {...props} projectId="service" epoch={2} />);
    await waitFor(() =>
      expect(screen.getAllByText("Browser failed")).toHaveLength(1),
    );
    await act(async () => finish());
    expect(screen.queryByText("Review a pending question")).toBeNull();
    expect(screen.queryByText("Selected excerpt")).toBeNull();
    expect(screen.getByText("Part of your brief is unavailable")).toBeTruthy();
  });
});

it("Luna boundary removes earlier sources revoked during a later projection", async () => {
  const f = fixture();
  await f.save();
  const read = f.platform.read;
  f.platform.read = async (scope, ctx) => {
    const slice = await read(scope, ctx);

    if (scope.source.kind !== "excerpt" || slice.state !== "ready")
      return slice;

    return {
      ...slice,
      project: () => {
        f.revoked.add("github");

        return slice.project();
      },
    };
  };

  const after = await f.client().open("editor");
  expect(after.evidence.some((item) => item.id === "check")).toBe(false);
  expect(after.evidence.some((item) => item.id === "task")).toBe(true);
  expect(after.problems).toContainEqual({
    projectId: "editor",
    source: { kind: "github" },
    reason: "revoked",
  });
});

it("keeps both job readers under one cap and rechecks the signed caller between reads", async () => {
  const db = database();

  for (const migration of migrations) db.exec(migration);
  db.exec(botAccessMigration);
  const ctx = context();
  let active = true;

  const host = {
    projectName: "Editor",
    connectionRevision: "r1",
    project: () => ({}),
    link: () => null,
  };

  const jobs = productionLuna(db, {
    inspect: () => ({
      kind: "active",
      publisher: "Omnyo",
      pluginId: "automations",
      version: "0.1.0",
      artifact: "builtin",
      registrationId: "automation",
      adapter: null,
    }),
    activeGrantSession: () => active,
    luna: {
      workspace: () => "workspace",
      inspect: (_project, _source, caller) =>
        caller === ctx && active ? host : null,
    },
  });

  const handlers = createLunaHandlers(db, jobs.platform, () => {});

  const update = {
    revision: 0,
    policy: {
      state: "active",
      level: "advise",
      projects: [{ projectId: "editor", sources: [{ kind: "jobs" }] }],
    } satisfies LunaPolicy,
  };

  const review = await handlers.luna_review(update, ctx);
  await handlers.luna_confirm({ ...update, review }, ctx);
  const scope = jobs.jobScope("owner", "editor")!;
  expect(scope).toBeTruthy();
  let revoke = false;

  const read = (offset: number) =>
    vi.fn((live: LunaScope, actor: Context) => {
      expect(live).toEqual(scope);
      expect(actor).toBe(ctx);

      if (revoke) active = false;

      return Array.from({ length: 40 }, (_, i) => {
        const observedAt = 2 * i + offset;

        return fact("run-" + observedAt, "Run " + observedAt, "running", {
          observedAt,
        });
      });
    });

  const first = read(0);
  const second = read(1);
  jobs.registerJobs(first);
  jobs.registerJobs(second);
  const projected = jobs.project(scope, host, ctx);

  if (projected?.kind !== "jobs") throw new Error("Missing jobs");
  expect(projected.otherRuns.map((job) => job.observedAt)).toEqual(
    Array.from({ length: 50 }, (_, i) => 79 - i),
  );
  expect(jobs.project(scope, host, context())).toBeNull();
  expect(jobs.project(scope, host, context("other"))).toBeNull();
  expect(first).toHaveBeenCalledTimes(1);
  expect(second).toHaveBeenCalledTimes(1);
  revoke = true;
  expect(jobs.project(scope, host, ctx)).toBeNull();
  expect(first).toHaveBeenCalledTimes(2);
  expect(second).toHaveBeenCalledTimes(1);
});

it("opens only the reviewed project reference and removes the routing panel when that source is withdrawn", async () => {
  const f = fixture();
  const route = routingFixture("coordinate", Date.now(), "editor");
  const { frame } = route;
  route.scope.reference = frame.reference = "reviewed-editor-check";
  frame.obligation =
    frame.selection.obligation =
    route.check.obligation =
      JSON.stringify([
        check.kind,
        check.repositoryId,
        check.pr,
        check.head,
        check.checkId,
        check.attempt,
      ]);
  frame.assignmentId =
    frame.selection.assignmentId =
    route.check.assignmentId =
      "a-editor";
  frame.audienceId =
    frame.selection.audienceId =
    route.check.audienceId =
    frame.rule!.audience =
    route.peer.audienceId =
      "owner";
  frame.audienceEpoch =
    frame.selection.audienceEpoch =
    route.check.audienceEpoch =
    route.peer.audienceEpoch =
      1;
  frame.grantId = "editor" + sourceKey({ kind: "github" });
  frame.profileId = "reserved";
  frame.selection.revision = route.check.revision = "r1";
  frame.selection.text = "Browser failed on the reviewed head";

  try {
    f.platform.routingReference = (scope, item) =>
      scope.assignment.projectId === "editor" && item.id === "check"
        ? route.scope.reference
        : null;
    await f.save({
      state: "active",
      level: "advise",
      projects: [{ projectId: "editor", sources: [{ kind: "github" }] }],
    });
    const app = await loadPluginApp(() => import("../app.js"));
    const panel = app.navPanels.find((entry) => entry.id === "automations")!;
    const client = f.client();

    const host = renderSlot(
      panel,
      { subPath: "luna" },
      {
        projectScope: { projectId: "editor" },
        sidebarThreads: { projects: [], threads: [], sections: [] },
        rpc: {
          luna_open: (input) =>
            client.open(lunaContract.luna_open.input.parse(input).projectId),
          luna_route: (input) =>
            route.router.route(
              routingContract.luna_route.input.parse(input),
              route.caller,
            ),
        },
      },
    );

    const button = await screen.findByText("Review next step");
    expect(host.rpcCalls.map(({ method }) => method)).toEqual(["luna_open"]);
    fireEvent.click(button);
    expect(await screen.findByText("Ask Triage once")).toBeTruthy();
    expect(screen.getByText(frame.selection.text)).toBeTruthy();
    expect(host.rpcCalls[1]).toEqual({
      method: "luna_route",
      input: { scope: route.scope, command: { kind: "open" } },
    });
    expect(route.sent).toEqual([]);
    f.revoked.add("github");
    await host.emitRealtime("luna-changed", null);
    await screen.findByText("Part of your brief is unavailable");
    expect(screen.queryByText(frame.selection.text)).toBeNull();
    expect(screen.queryByText("Review next step")).toBeNull();
    expect(route.charges.size).toBe(0);
  } finally {
    route.close();
  }
});
