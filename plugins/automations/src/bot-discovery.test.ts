import { discoveryJobs, jobEnrollment } from "./discovery/jobs.js";
import registerAutomations from "./server.js";
import { guardedDiscoveryText } from "./discovery/text.js";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { sweepDueAutomations } from "./sweep.js";
import { createDiscoveryService } from "./discovery/service.js";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { discoveryMigration, migrations, type Db } from "./data.js";
import {
  nextChecks,
  parseAnswer,
  sourceKey,
  type Mandate,
} from "./discovery/policy.js";
import {
  checkpoint,
  discoveryControls,
  getRule,
  type Controls,
} from "./discovery/store.js";
import {
  discoverySubscriptions,
  subscriptionMigration,
  type Page,
} from "./discovery/subscriptions.js";
import {
  deliverDigest,
  activeOwners,
  openDigest,
  runDiscovery,
  type DiscoveryRuntime,
  type Occurrence,
  type Root,
} from "./discovery/runtime.js";

import {
  monday,
  week,
  owner,
  automations,
  github,
  work,
  weekly,
  draft,
  fact,
} from "./discovery/fixtures.test-data.js";
import { previewDiscovery, runDiscoveryOnce } from "./discovery/preview.js";

const idea = {
  references: ["ref-watch"],
  observed: "Tests failed",
  inference: "A regression may explain this",
  uncertainty: "Cause unknown",
  benefit: "May unblock release",
  nextCheck: "Check the change",
};

const answer = { hypothesis: idea, proposals: [] };

const databases: Db[] = [];

function database(bytes?: Buffer) {
  const db = new Database(bytes ?? ":memory:");
  databases.push(db);

  if (!bytes) {
    for (const sql of migrations) db.exec(sql);
    db.exec(discoveryMigration);
  }

  return db;
}

afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
});

async function setup(m: Mandate = draft, enable = true) {
  const db = database();
  const clock = { now: monday - 1000 };

  const controls: Controls = {
    now: () => clock.now,
    mayManage: () => true,
    included: () => true,
    bind: vi.fn(),
    stop: async () => "stopped",
  };

  const editor = discoveryControls(db, controls);
  const save = editor.review(owner, "routine", "save", m);
  await editor.apply(owner, save, save.weeklyKey);

  if (enable) {
    const proposal = editor.review(owner, "routine", "enable", m);
    await editor.apply(owner, proposal, proposal.weeklyKey);
  }

  clock.now = monday;
  const facts = new Map(m.sources.map((s) => [s.id, fact(s)]));

  const read = vi.fn<Root["read"]>(async (s) => ({
    kind: "page",
    upper: "r2",
    next: null,
    references: [fact(s).ref],
  }));

  const complete = vi.fn<Root["complete"]>(async () => ({
    kind: "completed",
    output: answer,
  }));

  const root: Root = {
    chargeRead: async () => true,
    read,
    complete,
    settle: vi.fn(async () => {}),
  };

  const record = vi.fn<DiscoveryRuntime["record"]>((_, input) => {
    const refs = (
      input.kind === "exploration" ? input.evidence : [input.item]
    ).map((o) => o.ref);

    return refs.map((ref) => ({
      key: ref.obligation + input.kind,
      material:
        ref.revision + (input.kind === "observation" ? input.stage : ""),
      refs: [ref],
      blocking: true,
    }));
  });

  const notify = vi.fn<DiscoveryRuntime["notify"]>(async () => "confirmed");

  const runtime: DiscoveryRuntime = {
    now: controls.now,
    current: () => true,
    subscription: () => true,
    claim: (rule) => ({ nextAt: nextChecks(rule.mandate, clock.now)[0] }),
    reserve: async () => root,
    resolve: (_, ref) => facts.get(ref.sourceId) ?? null,
    record,
    project: (_, item) => ({
      ref: item.refs[0],
      ownerRunId: null,
      title: facts.get(item.refs[0].sourceId)?.fact ?? "",
      nextCheck: "Inspect",
    }),
    included: () => true,
    notify,
  };

  const occurrence: Occurrence = {
    id: "routine",
    version: 2,
    receipt: "slot-1",
    at: monday,
    trigger: "timer",
  };

  const run = (change?: Partial<Occurrence>) =>
    runDiscovery(db, runtime, { ...occurrence, ...change });

  const readCursor = () =>
    checkpoint(
      db,
      getRule(db, "routine")!,
      sourceKey(m, github),
      github.cursor,
    );

  return {
    db,
    clock,
    controls,
    editor,
    record,
    facts,
    occurrence,
    runtime,
    root,
    read,
    complete,
    notify,
    run,
    readCursor,
  };
}

describe("discovery subscriptions", () => {
  it("only lets the verified scheduler read the exact subscription and fences a late response", async () => {
    const db = database();
    db.exec(subscriptionMigration);
    const hold = deferredPage();
    const page = vi.fn(() => hold.promise);

    const issuer = discoverySubscriptions(
      db,
      { operation: "github.watch", authorized: () => true, page },
      () => monday,
    );

    expect(() => issuer.subscribe(automations, draft, github)).toThrow();
    issuer.subscribe(owner, draft, github);
    const window = { after: "r1", upper: "r2", page: null };
    await expect(issuer.read(owner, draft, github, window)).rejects.toThrow();

    for (const change of [
      { fields: ["private"] },
      { generation: 2 },
      { filter: "elsewhere" },
      { connectionRevision: "new" },
      { cursor: "other" },
    ]) {
      await expect(
        issuer.read(automations, draft, { ...github, ...change }, window),
      ).rejects.toThrow();
    }

    await expect(
      issuer.read(automations, draft, github, { ...window, after: "earlier" }),
    ).rejects.toThrow("window");
    const result = issuer.read(automations, draft, github, window);
    issuer.revoke(owner, draft, github);
    hold.resolve({
      kind: "page",
      references: [fact().ref],
      upper: "r2",
      next: null,
    });
    await expect(result).rejects.toThrow("withdrawn");
    expect(page).toHaveBeenCalledTimes(1);
  });
});

describe("reviewed discovery", () => {
  it("saves disabled, pins dates through DST and leaves the active schedule until confirmation", async () => {
    const { db, editor, clock, run, controls } = await setup(draft, false);
    expect(await run()).toBe("stale");
    const proposal = editor.review(owner, "routine", "enable", draft);
    expect(proposal.dates[0]).toBe(monday + 86400000);
    await editor.apply(owner, proposal);
    await expect(editor.apply(owner, proposal)).rejects.toThrow();
    const before = getRule(db, "routine")!;

    const after = editor.review(owner, "routine", "replace", {
      ...draft,
      cron: "0 9,12 * * 1-5",
      weekly,
    });

    expect(getRule(db, "routine")).toEqual(before);
    await expect(editor.apply(owner, after)).rejects.toThrow();
    controls.included = () => false;
    await expect(editor.apply(owner, after, after.weeklyKey)).rejects.toThrow(
      "included",
    );
    controls.included = () => true;
    await editor.apply(owner, after, after.weeklyKey);
    expect(getRule(db, "routine")).toMatchObject({
      revision: 2,
      state: "active",
      nextAt: monday + 3 * 3600000,
    });
    clock.now += 4 * 86400000;
    expect(nextChecks(draft, clock.now)[0]).toBe(monday + week - 3600000);
    expect(controls.bind).toHaveBeenLastCalledWith(
      expect.objectContaining({ state: "active" }),
      "skip",
    );
  });

  it("holds an unacknowledged stop and resumes without catch-up", async () => {
    const { editor, controls, clock, db, run, read } = await setup();
    controls.stop = async () => "unknown";
    await editor.apply(owner, editor.review(owner, "routine", "pause", draft));
    expect(getRule(db, "routine")?.state).toBe("stopping");
    expect(() => editor.review(owner, "routine", "enable", draft)).toThrow();
    expect(await run()).toBe("stale");
    controls.stop = async () => "stopped";
    await editor.settle("routine", 3);
    clock.now += week;
    await editor.apply(owner, editor.review(owner, "routine", "enable", draft));
    expect(getRule(db, "routine")!.nextAt).toBeGreaterThan(clock.now);
    expect(read).not.toHaveBeenCalled();
  });

  it("coalesces overlapping, restarted and invalidated checks without trusting a sidebar or badge", async () => {
    const { db, read, run, record, notify, complete, occurrence, runtime } =
      await setup();

    const page = deferredPage();
    read.mockReturnValueOnce(page.promise);
    const active = run();
    expect(await run({ trigger: "manual", receipt: "manual" })).toBe("busy");
    page.resolve({
      kind: "page",
      upper: "r2",
      references: [fact().ref],
      next: null,
    });
    expect(await active).toBe("complete");
    const reopened = database(db.serialize());
    db.close();
    expect(await runDiscovery(reopened, runtime, occurrence)).toBe("skipped");

    for (const trigger of [
      "event",
      "work:changed",
      "tasks:changed",
      "projects:changed",
      "luna",
    ] as const) {
      await runDiscovery(reopened, runtime, {
        ...occurrence,
        trigger,
        receipt: trigger,
      });
    }

    expect(record).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    expect(notify.mock.calls[0][0]).toEqual({
      ownerId: "owner",
      mandateId: "routine",
      batch: expect.any(String),
    });
  });

  it("pins a partial window across restart and never advances on stale or revoked input", async () => {
    const m = { ...draft, sources: [{ ...github, maxReads: 1 }] };

    const { db, run, runtime, read, record, occurrence, notify } =
      await setup(m);

    read.mockResolvedValueOnce({
      kind: "page",
      upper: "r5",
      references: [fact().ref],
      next: "p2",
    });
    expect(await run()).toBe("partial");
    const reopened = database(db.serialize());

    const cursor = () =>
      checkpoint(
        reopened,
        getRule(reopened, "routine")!,
        sourceKey(m, m.sources[0]),
        "r1",
      );

    expect(cursor()).toMatchObject({
      after: "r1",
      pending: { upper: "r5", page: "p2" },
    });
    expect(record).not.toHaveBeenCalled();
    read.mockResolvedValueOnce({
      kind: "page",
      upper: "r6",
      references: [],
      next: null,
    });
    await runDiscovery(reopened, runtime, {
      ...occurrence,
      trigger: "manual",
      receipt: "second",
    });
    expect(read.mock.calls[1][1]).toEqual({
      after: "r1",
      upper: "r5",
      page: "p2",
    });
    expect(cursor().after).toBe("r1");
    read.mockResolvedValueOnce({
      kind: "page",
      upper: "r5",
      references: [],
      next: null,
    });
    await runDiscovery(reopened, runtime, {
      ...occurrence,
      trigger: "manual",
      receipt: "third",
    });
    expect(cursor()).toMatchObject({ after: "r5", pending: null });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("holds nonurgent notifications and projects only current evidence across two projects", async () => {
    const { db, run, runtime, clock, notify, complete } = await setup({
      ...draft,
      mode: "luna",
      sources: [github, work],
      quiet: { start: 9, end: 10 },
    });

    runtime.onObservation = vi.fn(async (rule, occurrence, observation) => {
      expect(observation.ref.sourceId).toBe(github.id);
      expect(
        db
          .prepare(
            "SELECT status FROM bot_discovery_runs WHERE mandate=? AND receipt=?",
          )
          .get(rule.id, occurrence.receipt),
      ).toMatchObject({ status: "running" });
      expect(
        checkpoint(db, rule, sourceKey(rule.mandate, github), github.cursor)
          .coveredAt,
      ).toBe(clock.now);
    });
    expect(await run()).toBe("complete");
    expect(runtime.onObservation).toHaveBeenCalledOnce();
    expect(notify).not.toHaveBeenCalled();
    clock.now += 3600000;
    const rule = getRule(db, "routine")!;
    expect(await deliverDigest(db, runtime, rule)).toBe("confirmed");
    const { batch } = notify.mock.calls[0][0];
    const open = () => openDigest(db, runtime, "routine", batch, owner);
    expect(open()).toHaveLength(2);
    runtime.subscription = (_, s) => s.id !== "watch";
    expect(open().map((item) => item.title)).toEqual(["Tests failed for two"]);
    expect(() =>
      openDigest(db, runtime, "routine", batch, automations),
    ).toThrow();
    expect(await deliverDigest(db, runtime, rule)).toBe("empty");
    expect(notify).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
  });

  it("never resends an ambiguous notification", async () => {
    const { run, notify, db, runtime } = await setup();
    notify.mockResolvedValue("unknown");
    expect(await run()).toBe("held");
    const reopened = database(db.serialize());
    expect(
      await deliverDigest(reopened, runtime, getRule(reopened, "routine")!),
    ).toBe("empty");
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it("suppresses dismissed, stale, owned or empty evidence", async () => {
    const { run, facts, read, notify, record, readCursor } = await setup();
    facts.set(github.id, { ...fact(), checkedAt: monday - 100 * 60000 });
    expect(await run()).toBe("partial");
    expect(readCursor().after).toBe("r1");

    for (const status of [
      "owned",
      "resolved",
      "dismissed",
      "unknown",
    ] as const) {
      facts.set(github.id, { ...fact(), status });
      await run({ trigger: "manual", receipt: status });
    }

    read.mockResolvedValueOnce({
      kind: "page",
      upper: "r4",
      next: null,
      references: [],
    });
    await run({ trigger: "event", receipt: "empty" });
    expect(readCursor().after).toBe("r4");
    expect(record).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });

  it("admits a single weekly cited hypothesis, and no new call for an unchanged question", async () => {
    const { db, complete, record, run, clock, runtime, facts, notify } =
      await setup({ ...draft, weekly, cron: "0 9 * * 1" });

    expect(await run()).toBe("complete");
    expect(complete.mock.calls[0][0]).toMatchObject({
      reviewed: weekly,
      tools: [],
      evidence: [fact()],
    });
    expect(record).toHaveBeenLastCalledWith(expect.anything(), {
      kind: "exploration",
      answer,
      evidence: [fact()],
    });
    clock.now += week - 3600000;
    facts.set(github.id, { ...fact(), checkedAt: clock.now });
    const reopened = database(db.serialize());
    await runDiscovery(reopened, runtime, {
      id: "routine",
      trigger: "timer",
      receipt: "next",
      at: clock.now,
      version: 2,
    });
    expect(complete).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(
      reopened
        .prepare("SELECT disposition FROM bot_discovery_exploration")
        .all(),
    ).toEqual([{ disposition: "proposed" }]);
  });

  it.each(["budget", "access", "included", "backoff", "late revoke"] as const)(
    "makes no calls for %s",
    async (reason) => {
      const { runtime, read, complete, run, notify } = await setup({
        ...draft,
        weekly,
      });

      if (reason === "budget") runtime.reserve = async () => null;

      if (reason === "access") runtime.subscription = () => false;

      if (reason === "included") runtime.included = () => false;

      if (reason === "backoff")
        read.mockResolvedValueOnce({
          kind: "unavailable",
          retryAt: monday + 60000,
        });

      if (reason === "late revoke")
        read.mockImplementationOnce(async () => {
          runtime.subscription = () => false;

          return {
            kind: "page",
            upper: "r2",
            next: null,
            references: [fact().ref],
          };
        });
      await run();
      expect(complete).not.toHaveBeenCalled();

      if (reason !== "included") expect(notify).not.toHaveBeenCalled();
    },
  );

  it("rejects tool calls, excessive proposals and invented references and permits abstention", () => {
    for (const output of [
      { ...answer, tool: "browse" },
      { ...answer, proposals: Array(4).fill(idea) },
      { ...answer, hypothesis: { ...idea, references: ["other"] } },
    ])
      expect(parseAnswer(output, [fact()])).toBeNull();
    expect(parseAnswer({ hypothesis: null, proposals: [] }, [])).toEqual({
      hypothesis: null,
      proposals: [],
    });
  });
});

function deferredPage() {
  let resolve!: (page: Page) => void;

  const promise = new Promise<Page>((done) => {
    resolve = done;
  });

  return { resolve, promise };
}

it("keeps examples offline and a one-time check out of the scheduler and production cursors", async () => {
  const { db, root, read, complete, notify, readCursor } = await setup(
    draft,
    false,
  );

  const bytes = db.serialize();

  const result = previewDiscovery(
    draft,
    { observations: [fact()], reads: 1, omitted: ["Work"] },
    monday,
  );

  expect(result).toMatchObject({
    reads: 1,
    delivery: "private",
    starts: 0,
    omissions: ["Work"],
  });
  expect(read).not.toHaveBeenCalled();

  const once = await runDiscoveryOnce(owner, draft, "one-off", {
    now: () => monday,
    authorize: () => true,
    reserve: async () => root,
    resolve: () => fact(),
  });

  expect(once.reasons).toEqual(result.reasons);
  expect(read).toHaveBeenCalledTimes(1);
  expect(complete).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
  expect(readCursor().after).toBe("r1");
  expect(db.serialize().equals(bytes)).toBe(true);
});

it("withdraws a late answer after revocation and holds an uncertain model handoff", async () => {
  for (const kind of ["withdrawn", "unknown"] as const) {
    const { db, complete, run, record, runtime, notify } = await setup({
      ...draft,
      weekly,
    });

    complete.mockImplementationOnce(async () => {
      if (kind === "unknown") return { kind: "unknown" };
      runtime.subscription = () => false;

      return { kind: "completed", output: answer };
    });
    expect(await run()).toBe(kind === "unknown" ? "held" : "stale");
    expect(
      db.prepare("SELECT disposition FROM bot_discovery_exploration").get(),
    ).toEqual({ disposition: kind });
    expect(record.mock.calls.map(([, input]) => input.kind)).toEqual([
      "observation",
    ]);

    if (kind === "withdrawn") expect(notify).not.toHaveBeenCalled();
    await run();
    expect(complete).toHaveBeenCalledTimes(1);
  }
});

it("runs through the Automations sweep and re-evaluates Work invalidations against live links", async () => {
  const {
    db,
    runtime,
    controls,
    root,
    occurrence,
    notify,
    record,
    facts,
    complete,
  } = await setup({ ...draft, sources: [work] });

  const host = createFakePluginHost({ pluginId: "automations" });

  const service = createDiscoveryService(db, {
    runtime,
    controls,
    due: () => [occurrence],
    invalidate: (signal) => [
      { ...occurrence, trigger: signal, receipt: signal },
    ],
    once: {
      now: runtime.now,
      authorize: () => false,
      reserve: async () => root,
      resolve: () => null,
    },
    usage: () => ({ remaining: 2, reset: monday + 86400000 }),
    reconcile: async () => null,
  });

  try {
    await sweepDueAutomations(host.api, db, {
      pluginDataDir: ":memory:",
      env: { values: () => undefined },
      serverHostId: null,
      now: monday,
      discovery: service.sweep,
    });
    expect(service.detail(owner, "routine").activity).toMatchObject({
      reads: 1,
      starts: 0,
      evidence: ["Tests failed for two"],
    });
    facts.set(work.id, { ...fact(work), status: "dismissed" });
    await service.invalidate("work:changed");
    expect(service.detail(owner, "routine").activity.evidence).toEqual([]);
    facts.set(work.id, fact(work));
    await service.invalidate("tasks:changed");
    expect(service.detail(owner, "routine").activity.evidence).toHaveLength(1);
    runtime.subscription = () => false;
    await service.invalidate("projects:changed");
    expect(service.detail(owner, "routine").activity).toMatchObject({
      evidence: [],
      coverage: ["two · work.summary"],
    });
    expect(record).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
  } finally {
    await host.harness.dispose();
  }
});

it("limits background requests, rechecks deadlines and exposes no effects when a recording fails", async () => {
  const { db, run, read, readCursor, runtime, record, clock, facts, notify } =
    await setup();

  const dueAt = monday + 3600000;
  facts.set(github.id, { ...fact(), signal: "deadline", dueAt });
  runtime.record = () => {
    throw new Error("storage failed");
  };

  await expect(run()).rejects.toThrow("storage failed");
  expect(readCursor().after).toBe("r1");
  expect(notify).not.toHaveBeenCalled();
  runtime.record = record;
  await run({ trigger: "manual", receipt: "approaching" });
  clock.now = dueAt;
  read.mockResolvedValue({
    kind: "page",
    upper: "r2",
    next: null,
    references: [],
  });
  await run({ trigger: "event", receipt: "deadline", at: dueAt });
  await run({ trigger: "event", receipt: "duplicate", at: dueAt });
  expect(
    record.mock.calls.map(
      ([, input]) => input.kind === "observation" && input.stage,
    ),
  ).toEqual(["approaching", "overdue"]);
  expect(read).toHaveBeenCalledTimes(4);
  expect(
    db.prepare("SELECT COUNT(*) AS count FROM bot_discovery_findings").get(),
  ).toEqual({ count: 2 });
});

it("follows a current owner without creating work or reading a covered window again", async () => {
  const { db, facts, record, notify, read, run, runtime } = await setup();
  facts.set(github.id, { ...fact(), status: "owned", ownerRunId: "existing" });
  await run();
  await run({
    trigger: "event",
    receipt: "watch-2",
    covered: { sourceId: github.id, revision: "r2" },
  });
  expect(read).toHaveBeenCalledTimes(1);
  const rule = getRule(db, "routine")!;
  expect(activeOwners(db, rule, runtime)).toEqual(["existing"]);
  runtime.subscription = () => false;
  expect(activeOwners(db, rule, runtime)).toEqual([]);
  expect(record).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it("respects the narrowest parent limit across projects and never exposes a missing source as empty", async () => {
  const { run, read, complete, notify, db } = await setup({
    ...draft,
    mode: "luna",
    sources: [github, work],
    caps: { ...draft.caps, reads: 1 },
  });

  expect(await run()).toBe("partial");
  expect(read).toHaveBeenCalledTimes(1);
  expect(notify).toHaveBeenCalledTimes(1);
  expect(complete).not.toHaveBeenCalled();
  expect(db.prepare("SELECT missing FROM bot_discovery_runs").get()).toEqual({
    missing: JSON.stringify([work.id]),
  });
});

it("keeps an unavailable issuer independent and observes its backoff", async () => {
  const { run, read, notify, readCursor } = await setup({
    ...draft,
    mode: "luna",
    sources: [github, work],
  });

  read.mockRejectedValueOnce(new Error("offline"));
  expect(await run()).toBe("partial");
  expect(readCursor().after).toBe("r1");
  expect(await run({ trigger: "manual", receipt: "refresh" })).toBe("partial");
  expect(read.mock.calls.map(([source]) => source.id)).toEqual([
    "watch",
    "summary",
    "summary",
  ]);
  expect(notify).toHaveBeenCalledTimes(1);
});

it("pins the read window and confirmed administrator across a successful multi-page subscription", async () => {
  const db = database();
  db.exec(subscriptionMigration);

  const page = vi.fn(
    async (
      _subject: unknown,
      _source: unknown,
      w: { page: string | null },
    ): Promise<Page> => ({
      kind: "page",
      upper: "r3",
      next: w.page === null ? "p2" : null,
      references: [fact().ref],
    }),
  );

  const issuer = discoverySubscriptions(
    db,
    { operation: "github.watch", authorized: () => true, page },
    () => monday,
  );

  const limited = {
    ...owner,
    experimental_humanActionContext: {
      ...owner.experimental_humanActionContext!,
      ownerAdminInteractive: false,
    },
  };

  expect(() => issuer.subscribe(limited, draft, github)).toThrow();
  issuer.subscribe(owner, draft, github);
  const window = { after: github.cursor, upper: "r3", page: null };
  await issuer.read(automations, draft, github, window);
  await expect(
    issuer.read(automations, draft, github, {
      ...window,
      upper: "r9",
      page: "p2",
    }),
  ).rejects.toThrow();
  await issuer.read(automations, draft, github, { ...window, page: "p2" });
  await issuer.read(automations, draft, github, { ...window, after: "r3" });
  expect(page).toHaveBeenCalledTimes(3);
});

it("does not reserve a second call after the upstream answer is lost", async () => {
  const { db, complete, run, clock, runtime, facts } = await setup({
    ...draft,
    weekly,
    cron: "0 9 * * 1",
  });

  complete.mockRejectedValueOnce(new Error("response lost"));
  await expect(run()).rejects.toThrow("response lost");
  clock.now += week - 3600000;
  facts.set(github.id, { ...fact(), checkedAt: clock.now });
  const reopened = database(db.serialize());
  await runDiscovery(reopened, runtime, {
    id: "routine",
    version: 2,
    receipt: "next",
    at: clock.now,
    trigger: "timer",
  });
  expect(complete).toHaveBeenCalledTimes(1);
  expect(
    reopened.prepare("SELECT disposition FROM bot_discovery_exploration").get(),
  ).toEqual({ disposition: "unknown" });
});

it.each(["allowed", "denied", "unknown"] as const)(
  "binds the guarded text handoff to one project and one included account (%s)",
  async (outcome) => {
    const { root, run, clock, record, db } = await setup({ ...draft, weekly });
    const sent: string[] = [];
    root.complete = guardedDiscoveryText(
      {
        async complete(input, check) {
          expect(input.maintenance).toMatchObject({
            ...weekly.account,
            purpose: "exploration",
            attemptId: input.attemptId,
          });
          expect(input.prompt).toContain(idea.references[0]);
          expect(input.prompt).not.toContain(weekly.account.accountId);
          expect(input.prompt.length).toBeLessThanOrEqual(8000);

          if (!(await check("prepare")) || !(await check("handoff")))
            throw new Error("blocked");
          sent.push(input.attemptId);

          if (outcome === "unknown") throw new Error("lost acknowledgement");
          expect(await check("result")).toBe(true);

          return {
            ok: true,
            attemptId: input.attemptId,
            text: JSON.stringify(answer),
          };
        },
      },
      {
        now: () => clock.now,
        signal: new AbortController().signal,
        check: async (_, phase) => outcome !== "denied" || phase !== "handoff",
      },
    );
    const result = await run();
    expect(result).toBe(
      outcome === "allowed"
        ? "complete"
        : outcome === "denied"
          ? "denied"
          : "held",
    );
    expect(sent).toHaveLength(outcome === "denied" ? 0 : 1);
    expect(
      record.mock.calls.filter(([, idea]) => idea.kind === "exploration"),
    ).toHaveLength(outcome === "allowed" ? 1 : 0);
    expect(db.prepare("SELECT calls FROM bot_discovery_runs").get()).toEqual({
      calls: sent.length,
    });
  },
);

it("checks revocation again after the Core read reservation", async () => {
  const { runtime, root, run, read, complete } = await setup({
    ...draft,
    weekly,
  });

  root.chargeRead = async () => {
    runtime.subscription = () => false;

    return true;
  };

  expect(await run()).toBe("partial");
  expect(read).not.toHaveBeenCalled();
  expect(complete).not.toHaveBeenCalled();
});

it("Luna boundary accepts owner epoch zero but rejects a member carrying stale owner evidence", async () => {
  const s = await setup({
    ...draft,
    mode: "luna",
    sources: [{ ...github, audienceEpoch: 0 }],
  });

  expect(await s.run()).toBe("complete");
  const batch = s.notify.mock.calls[0][0].batch;
  expect(openDigest(s.db, s.runtime, "routine", batch, owner)).toHaveLength(1);
  expect(() =>
    openDigest(s.db, s.runtime, "routine", batch, {
      ...owner,
      experimental_callerUser: { userId: "owner", role: "member" },
    }),
  ).toThrow();
});

it("Luna boundary hides substituted or withdrawn digest projections", async () => {
  const s = await setup();
  await s.run();
  const batch = s.notify.mock.calls[0][0].batch;
  const project = s.runtime.project;
  const open = () => openDigest(s.db, s.runtime, "routine", batch, owner);
  s.runtime.project = (rule, item) => ({
    ...project(rule, item)!,
    ref: fact(work).ref,
    title: "foreign",
  });
  expect(open()).toEqual([]);
  s.runtime.project = (rule, item) => {
    item.refs[0]!.objectId = "unapproved";

    return project(rule, item);
  };

  expect(open()).toEqual([]);
  s.runtime.project = (rule, item) => {
    s.runtime.subscription = () => false;

    return project(rule, item);
  };

  expect(open()).toEqual([]);
});

it("rejects a replaced owner workspace before approving, reserving or reading", async () => {
  const { root, editor, read } = await setup();

  const foreign = {
    ...owner,
    experimental_humanActionContext: {
      ...owner.experimental_humanActionContext!,
      ownerKey: "other",
    },
  };

  const reserve = vi.fn(async () => root);
  await expect(
    runDiscoveryOnce(foreign, draft, "one-off", {
      now: () => monday,
      authorize: () => true,
      reserve,
      resolve: () => null,
    }),
  ).rejects.toThrow("signed-in owner");
  expect(reserve).not.toHaveBeenCalled();
  expect(read).not.toHaveBeenCalled();
  expect(() => editor.review(foreign, "routine", "pause", draft)).toThrow(
    "signed-in owner",
  );
});

it("keeps observations local when text preparation is denied", async () => {
  const { root, run, clock, db } = await setup({ ...draft, weekly });

  const send = vi.fn(async () => {
    throw new Error("unexpected handoff");
  });

  root.complete = guardedDiscoveryText(
    { complete: send },
    {
      now: () => clock.now,
      signal: new AbortController().signal,
      check: async () => false,
    },
  );
  expect(await run()).toBe("denied");
  expect(send).not.toHaveBeenCalled();
  expect(db.prepare("SELECT calls FROM bot_discovery_runs").get()).toEqual({
    calls: 0,
  });
});

it.each(["ok", "failed"])(
  "recovers discovery before the shared automation sweep (%s)",
  async (outcome) => {
    const host = createFakePluginHost({
      pluginId: "automations",
      sdk: { system: { config: async () => ({ primaryHostId: "host" }) } },
    });

    const db = host.api.storage.database();

    try {
      db.exec(discoveryMigration);
      db.exec(
        "INSERT INTO bot_discovery_runs(mandate,version,receipt,started,status,reads,calls) VALUES('one',1,'a',1,'running',1,0),('two',1,'b',2,'running',2,1)",
      );

      if (outcome === "failed")
        db.exec(
          "CREATE TRIGGER blocked BEFORE UPDATE ON bot_discovery_runs BEGIN SELECT RAISE(ABORT,'Unreconciled receipt'); END",
        );
      const startup = registerAutomations(host.api);

      if (outcome === "failed")
        await expect(startup).rejects.toThrow("Unreconciled receipt");
      else await startup;
      expect(
        [...host.harness.registrations.rpcMethods].includes("botDiscovery"),
      ).toBe(outcome === "ok");
      expect(
        db
          .prepare(
            "SELECT status,reads,calls FROM bot_discovery_runs ORDER BY started",
          )
          .all(),
      ).toEqual([
        {
          status: outcome === "ok" ? "partial" : "running",
          reads: 1,
          calls: 0,
        },
        { status: outcome === "ok" ? "held" : "running", reads: 2, calls: 1 },
      ]);

      if (outcome === "failed") return;
      const initialCalls = host.harness.sdk.callsTo("system.config").length;
      const runner = host.harness.runService("automation-sweep");

      try {
        await vi.waitFor(() =>
          expect(host.harness.sdk.callsTo("system.config")).toHaveLength(
            initialCalls + 1,
          ),
        );
      } finally {
        runner.controller.abort();
        await runner.done;
      }
    } finally {
      await host.harness.dispose();
    }
  },
);

it("discloses only covered, confirmed, current Discovery findings in Luna’s own jobs view", async () => {
  const jobs = {
    workspaceId: "workspace",
    ownerId: "owner",
    sessionId: "session",
    profileId: "luna",
    source: { kind: "jobs" as const },
    assignment: {
      projectId: github.projectId,
      assignmentId: "luna-assignment",
      assignmentRevision: 1,
      generation: 1,
      audienceId: "private",
      audienceEpoch: 1,
    },
    grant: {
      key: "jobs",
      grantId: "grant-1",
      grantRevision: 1,
      connectionRevision: "c1",
    },
  };

  const s = await setup({
    ...draft,
    mode: "luna",
    lunaBinding: jobEnrollment(jobs),
  });

  const read = (scope = jobs) => discoveryJobs(s.db, s.runtime, scope, owner);
  expect(read()).toEqual([]);
  await s.run();
  expect(read()).toMatchObject([{ actor: "Discovery", kind: "blocked" }]);
  expect(read({ ...jobs, sessionId: "another" })).toEqual([]);
  expect(
    read({
      ...jobs,
      assignment: { ...jobs.assignment, projectId: "unrelated" },
    }),
  ).toEqual([]);
  expect(read({ ...jobs, grant: { ...jobs.grant, grantRevision: 2 } })).toEqual(
    [],
  );
  s.runtime.subscription = () => false;
  expect(read()).toEqual([]);
});
