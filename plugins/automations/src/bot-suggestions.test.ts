import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import { createDeferred } from "@omnyo/plugin-sdk/testing";
import Database from "better-sqlite3";

import { afterEach, expect, it, vi } from "vitest";
import {
  type Signal,
  type SuggestionReader,
  createSuggestions,
  suggestionMigration,
} from "./bot-suggestions.js";
import {
  type Selection,
  type SuggestionRequest,
  suggestionContract,
} from "./bot-suggestion-contract.js";
import type { Check } from "./bot-suggestion-sources.js";
import type { WorkSlice } from "./bot-suggestion-contract.js";

const start = 1_780_000_000_000;

const day = 86_400_000;

const end = start + 60 * day;

const target = {
  profileId: "review",
  projectId: "proj_a",
  assignmentId: "a",
  generation: 1,
};

const databases: Database.Database[] = [];

afterEach(() => {
  vi.useRealTimers();

  for (const db of databases.splice(0)) if (db.open) db.close();
});

function failure(objectId: string): Check {
  return {
    kind: "check",
    objectId,
    reference: "ref-" + objectId,
    revision: "check-v1",
    observedAt: start,
    changedAt: start,
    title: objectId,
    link: "https://github.com/o/r/pull/42",
    repo: "o/r",
    prNumber: 42,
    head: "a".repeat(40),
    repositoryId: 1,
    watchId: "watch",
    epoch: 1,
    stream: objectId,
    name: "Build",
    attempt: 1,
    latest: true,
    pending: false,
    currentHead: "a".repeat(40),
    dismissed: false,
    conclusion: "failure",
    offer: "investigate",
  };
}

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(start);

  const db = new Database(":memory:");
  databases.push(db);
  db.exec(suggestionMigration);

  const scope = {
    ...target,
    workspaceId: "workspace",
    ownerId: "local-owner",
    roleRevision: 1,
    assignmentRevision: 1,
    audienceId: "owner",
    audienceEpoch: 1,
  };

  const ctx: Context = {
    experimental_caller: { kind: "client" },
    callerSurface: "app",
    experimental_signal: new AbortController().signal,
    experimental_callerUser: { role: "owner", userId: scope.ownerId },
    experimental_humanActionContext: {
      ...{ ownerKey: scope.workspaceId },
      sessionId: "session",
      ownerInteractive: true,
      ownerAdminInteractive: true,
      expiresAt: end,
    },
  };

  const signals: Record<"GitHub" | "Questions" | "Bots", Signal[]> = {
    GitHub: [],
    Questions: [],
    Bots: [],
  };

  const work: WorkSlice = {
    reference: "f".repeat(64),
    expiresAt: end,
    facts: [],
    destinations: [{ id: "work", name: "Team" }],
    problems: [],
  };

  const state = {
    paused: false,
    connected: true,
    grant: 1,
    work: true,
  };

  const platform: SuggestionReader = {
    list: () => [{ ...target, name: "Reviewer", project: "A" }],
    assignment: () => ({
      scope: { ...scope },
      state: state.paused ? "paused" : "active",
      expiresAt: end,
    }),
    read: async (issuer, current) => ({
      scope: current,
      issuer,
      issuerRevision: String(state.grant),
      expiresAt: end,
      current: () =>
        issuer === "GitHub" && !state.connected ? null : signals[issuer],
    }),
    work: () => (state.work ? work : null),
    github: (scope) => ({
      scope,
      issuer: "GitHub",
      issuerRevision: String(state.grant),
      expiresAt: end,
      current: () => (state.connected ? signals.GitHub : null),
    }),
  };

  const service = createSuggestions(db, platform);
  const request: SuggestionRequest = { target, work };

  async function inbox(input: Selection = target) {
    return suggestionContract.botSuggestions.output.parse(
      await service.handlers.botSuggestions({ ...request, target: input }, ctx),
    );
  }

  return {
    state,
    scope,
    request,
    signals,
    work,
    inbox,

    ctx,
    platform,
    db,

    get service() {
      return service;
    },
    async first() {
      const [card] = (await inbox()).suggestions;

      return { ...request, pin: card.pin };
    },
  };
}

it("ranks five distinct changes, promotes the next and separates coverage and decisions", async () => {
  const { signals, inbox, work, state } = setup();
  expect((await inbox()).suggestions).toEqual([]);

  const common = {
    observedAt: start,
    changedAt: start,
    title: "Which version?",
    link: "/threads/t",
    revision: "1",
    reference: "q",
  };

  const question = {
    ...common,
    kind: "question",
    objectId: "q",
    threadId: "t",
    questionId: "q",
    open: true,
    decision: false,
  } as const;

  signals.Questions = [
    question,
    { ...question, decision: true, objectId: "d", questionId: "d" },
  ];
  signals.Bots = [question];
  signals.GitHub = [
    failure("build"),
    { ...failure("old"), latest: false },
    {
      ...failure("review"),
      kind: "review",
      open: true,
      complete: true,
      submittedHeads: [],
    },
  ];
  work.problems = ["links"];
  work.facts = [
    {
      kind: "stale",
      title: "Old task",
      observedAt: start,
      changedAt: start - 7 * day,
      taskId: "a",
      taskKey: "WK-1",
      status: "todo",
    },
    {
      kind: "deployment",
      repo: "o/r",
      number: 3,
      head: "b",
      title: "Merged",
      environment: "prod",
      observedAt: start,
      changedAt: start,
    },
  ];
  const five = await inbox();
  expect(five.decisions).toHaveLength(1);
  expect(five.suggestions.map((c) => c.reason)).toEqual([
    "request",
    "failure",
    "unreviewed",
    "stale",
    "deployment",
  ]);
  expect(five.problems).toEqual(["Projects"]);
  signals.GitHub.push(failure("abc"));
  const six = await inbox();
  expect(six.suggestions.map((c) => c.title)).toEqual([
    "Which version?",
    "abc",
    "build",
    "review",
    "Old task",
  ]);
  expect(six.omitted).toBe(1);
  expect(await inbox()).toEqual(six);
  signals.Questions = [];
  signals.Bots = [];
  expect((await inbox()).suggestions.at(-1)?.reason).toBe("deployment");
  state.connected = false;
  expect(await inbox()).toMatchObject({
    problems: ["Projects", "GitHub"],
    omitted: 0,
  });
  expect(JSON.stringify(await inbox())).not.toContain("build");
  state.connected = true;
  expect((await inbox()).suggestions).toHaveLength(5);
  vi.setSystemTime(start + 4 * day);
  signals.Questions = [
    { ...question, decision: true, objectId: "d", questionId: "d" },
  ];
  expect((await inbox()).decisions).toHaveLength(1);
});

it("keeps dismissal scoped and stable across timestamp, archive, undo and incomplete pages", async () => {
  const s = setup();

  const review = {
    ...failure("pr"),
    kind: "review",
    open: true,
    complete: true,
    submittedHeads: [] as string[],
  } as const;

  s.signals.GitHub = [review];
  const pin = await s.first();
  await s.service.handlers.botSuggestionAction(
    { ...pin, command: "dismiss" },
    s.ctx,
  );
  s.signals.GitHub = [{ ...review, complete: false }];
  expect(await s.inbox()).toMatchObject({
    suggestions: [],
    problems: ["GitHub"],
  });
  s.signals.GitHub = [
    { ...review, observedAt: start + 10, changedAt: start + 10, usage: "20" },
  ];
  s.work.facts = [
    {
      kind: "request",
      title: "Review",
      repo: "o/r",
      number: 42,
      head: review.head,
      reviewer: "owner",
      changedAt: start,
      observedAt: start,
    },
  ];
  expect((await s.inbox()).decisions).toHaveLength(1);
  s.work.facts = [];
  expect((await s.inbox()).suggestions).toEqual([]);
  const next = "b".repeat(40);
  s.signals.GitHub = [{ ...review, head: next, currentHead: next }];
  expect((await s.first()).pin.revision).toBe(2);
  s.signals.GitHub = [{ ...review, submittedHeads: [review.head] }];
  expect((await s.inbox()).suggestions).toEqual([]);
  s.signals.GitHub = [review];
  expect((await s.inbox()).suggestions).toEqual([]);
  Object.assign(s.scope, { projectId: "proj_b", assignmentId: "b" });
  expect(
    (await s.inbox({ ...target, projectId: "proj_b", assignmentId: "b" }))
      .suggestions,
  ).toHaveLength(1);
  Object.assign(s.scope, target, { generation: 2 });
  expect(
    (await s.inbox({ ...target, generation: 2 })).suggestions,
  ).toHaveLength(1);
  await expect(
    s.service.handlers.botSuggestionAction(
      { ...pin, command: "review" },
      s.ctx,
    ),
  ).rejects.toThrow();
});

it("isolates accepted checks and dismissals across projects and reassignment", async () => {
  const s = setup();
  s.signals.GitHub = [{ ...failure("job"), publicRepository: true }];
  const ref = await s.first();

  const review = await s.service.handlers.botSuggestionAction(
    { ...ref, command: "publish" },
    s.ctx,
  );

  if (review.state !== "review") throw new Error("Expected publication review");
  const input = { ...review.check, target, pin: ref.pin };
  const receipt = s.service.verify(input, s.ctx);
  s.platform.accepted = (key) => key === receipt;
  expect((await s.inbox()).suggestions[0]?.shareable).toBeUndefined();
  await s.service.handlers.botSuggestionAction(
    { ...ref, command: "dismiss" },
    s.ctx,
  );
  expect((await s.inbox()).suggestions).toHaveLength(0);

  for (const scope of [
    { ...target, projectId: "proj_b", assignmentId: "b" },
    { ...target, generation: 2 },
  ]) {
    Object.assign(s.scope, scope);
    const [card] = (await s.inbox(scope)).suggestions;
    expect(card.shareable).toBe(true);
    expect(card.pin.key).not.toEqual(ref.pin.key);
    expect(() => s.service.verify(input, s.ctx)).toThrow();
    expect(
      s.service.verify({ ...input, target: scope, pin: card.pin }, s.ctx),
    ).not.toEqual(receipt);
  }
});

it("expires unattended offers without sliding and suppresses a dismissal for 30 days", async () => {
  const s = setup();
  s.signals.GitHub = [failure("a"), failure("b")];
  const ref = await s.first();
  await s.service.handlers.botSuggestionAction(
    { ...ref, command: "dismiss" },
    s.ctx,
  );
  vi.setSystemTime(start + 3 * day - 1);
  expect((await s.inbox()).suggestions.map((c) => c.title)).toEqual(["b"]);
  vi.setSystemTime(start + 3 * day);
  expect((await s.inbox()).suggestions).toEqual([]);
  vi.setSystemTime(start + 30 * day);
  expect((await s.inbox()).suggestions.map((c) => c.title)).toEqual(["a"]);
});

it("opens a private investigation review without Tasks or starting work on cancel", async () => {
  const s = setup();
  s.request.work = null;
  s.signals.GitHub = [failure("build")];
  const ref = await s.first();
  expect((await s.inbox()).problems).toEqual(["Work"]);
  expect(
    await s.service.handlers.botSuggestionAction(
      { ...ref, command: "review" },
      s.ctx,
    ),
  ).toMatchObject({
    state: "review",
    action: "investigate",
    check: { watchId: "watch", revision: "check-v1" },
    destinations: [],
  });
  expect(await s.first()).toEqual(ref);
  await expect(
    s.service.handlers.botSuggestionAction(
      { ...ref, command: "publish" },
      s.ctx,
    ),
  ).rejects.toThrow();
});

it.each([
  "caller",
  "project",
  "paused",
  "audience",
  "source",
  "grant",
  "expired",
  "revoked",
  "proof",
  "dismissed",
])("rejects a changed %s at the publication boundary", async (change) => {
  const s = setup();
  const check = failure("job");
  check.publicRepository = true;
  s.work.destinations = [{ id: "work", name: "Web" }];
  s.signals.GitHub = [check];
  const ref = await s.first();

  const action = await s.service.handlers.botSuggestionAction(
    { ...ref, command: "publish" },
    s.ctx,
  );

  if (action.state !== "review") throw new Error("Missing review");

  const verify = () =>
    s.service.verify(
      { ...action.check, target: ref.target, pin: ref.pin },
      ctx,
    );

  const ctx = { ...s.ctx };
  expect(verify()).toMatch(/^[a-f0-9]{64}$/);

  switch (change) {
    case "caller":
      ctx.experimental_caller = { kind: "plugin", pluginId: "tasks" };
      break;
    case "project":
      ref.target = { ...target, projectId: "proj_b" };
      break;
    case "paused":
      s.state.paused = true;
      break;
    case "audience":
      s.scope.audienceEpoch++;
      break;
    case "source":
      check.revision = "edited";
      break;
    case "grant":
      s.state.grant++;
      break;
    case "expired":
      vi.setSystemTime(end);
      break;
    case "revoked":
      s.state.work = false;
      break;
    case "proof":
      ref.work = { ...s.work, reference: "0".repeat(64) };
      break;
    case "dismissed":
      await s.service.handlers.botSuggestionAction(
        { ...ref, command: "dismiss" },
        s.ctx,
      );
  }

  await expect(
    s.service.handlers.botSuggestionAction({ ...ref, command: "publish" }, ctx),
  ).rejects.toThrow();

  if (change !== "proof" && change !== "revoked") expect(verify).toThrow();
});

it("rejects access revoked while an independent read is in flight", async () => {
  const s = setup();
  const gate = createDeferred<void>();
  const read = s.platform.read;
  s.platform.read = async (...args) => {
    const slice = await read(...args);
    await gate.promise;

    return slice;
  };

  s.signals.GitHub = [failure("build")];
  const pending = s.inbox();
  s.scope.audienceEpoch++;
  gate.resolve();
  await expect(pending).rejects.toThrow();
  expect(
    s.db.prepare("SELECT count(*) AS n FROM bot_suggestions").get(),
  ).toEqual({ n: 0 });
});

it("drops suggestions if the assignment changes during projection", async () => {
  const s = setup();
  s.signals.GitHub = [failure("build")];
  const read = s.platform.read;
  s.platform.read = async (...args) => {
    const slice = await read(...args);

    if (!slice || slice.issuer !== "Bots") return slice;

    return {
      ...slice,
      current: () => {
        s.scope.audienceEpoch++;

        return [];
      },
    };
  };

  await expect(s.inbox()).rejects.toThrow("access changed");
  expect(
    s.db.prepare("SELECT count(*) AS n FROM bot_suggestions").get(),
  ).toEqual({ n: 0 });
});

it("keeps check attempts and changed heads distinct across issuers", async () => {
  const f = setup();
  const head = "b".repeat(40);
  const check = failure("build");
  f.signals.GitHub = [check];
  f.signals.Bots = [
    check,
    { ...failure("retry"), stream: check.stream, attempt: 2 },
    { ...failure("next"), stream: check.stream, head, currentHead: head },
  ];
  expect((await f.inbox()).suggestions).toHaveLength(3);
});

it("rejects a replaced owner workspace before reading any suggestion sources", async () => {
  const s = setup();

  const foreign = {
    ...s.ctx.experimental_humanActionContext!,
    ownerKey: "other",
  };

  const ctx = { ...s.ctx, experimental_humanActionContext: foreign };
  const read = vi.spyOn(s.platform, "read");
  await expect(
    s.service.handlers.botSuggestions(s.request, ctx),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  expect(
    await s.service.handlers.botSuggestionTargets(
      { projectId: target.projectId },
      ctx,
    ),
  ).toEqual([]);
});

it("authorizes a ranking snapshot before source reads and fences it on later permission changes", async () => {
  const s = setup();
  const read = vi.spyOn(s.platform, "read");
  s.signals.GitHub = [failure("a"), failure("b")];
  const denied = await s.service.ranking(s.request, s.ctx);
  expect(denied()).toBeNull();
  expect(read).not.toHaveBeenCalled();
  let epoch = 0;
  s.platform.rankingEpoch = () => epoch;

  const ranking = await s.service.ranking(s.request, s.ctx);
  const snapshot = ranking();
  expect(snapshot?.binding).toMatchObject({
    workspaceId: "workspace",
    membershipEpoch: 1,
    permissionEpoch: 0,
  });
  expect(snapshot?.suggestions).toHaveLength(2);
  epoch++;
  expect(ranking()).toBeNull();
});

it("uses the previously reviewed ranking only for an exact current permutation", async () => {
  const s = setup();
  s.signals.GitHub = [failure("a"), failure("b")];
  let epoch = 1;
  s.platform.rankingEpoch = () => epoch;
  const before = await s.inbox();
  const reversed = before.suggestions.map((c) => ({ id: c.pin.key })).reverse();
  const order = vi.fn(() => ({ method: "model" as const, items: reversed }));
  const service = createSuggestions(s.db, s.platform, { order });
  const read = () => service.handlers.botSuggestions(s.request, s.ctx);
  expect(await read()).toMatchObject({
    ordering: "model",
    suggestions: before.suggestions.slice().reverse(),
  });
  order.mockReturnValueOnce({
    method: "model",
    items: [reversed[0], reversed[0]],
  });
  await expect(read()).rejects.toThrow();
  order.mockImplementationOnce(() => {
    epoch++;

    return { method: "model", items: reversed };
  });
  await expect(read()).rejects.toThrow();
});
