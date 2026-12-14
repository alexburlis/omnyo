import Database from "better-sqlite3";
import { sweepDueAutomations } from "./sweep.js";
import { afterEach, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { experimental_workflowModelV1 as workflow } from "@omnyo/plugin-sdk/workflow-model";
import {
  BotMaintenance,
  maintenanceMigration,
  registerBotMaintenance,
  type Action,
  type MaintenanceOwners,
  type Review,
  type Scope,
  type Slot,
} from "./bot-maintenance.js";
import {
  candidates,
  selectPage,
  type Fact,
  type Changes,
  type Proposal,
} from "./bot-maintenance-proposals.js";
import {
  claimAutomationScheduledRun,
  createAutomation,
  migrations,
  closeAutomationRun,
} from "./data.js";

const scope: Scope = {
  workspaceId: "ws",
  botId: "reviewer",
  assignmentId: "a",
  generation: 1,
  projectId: "web",
  audience: "private",
  membershipEpoch: 2,
  permissionEpoch: 3,
};

const now = Date.UTC(2026, 11, 7, 9);

const account = {
  route: "pool",
  accountId: crypto.randomUUID(),
  accountRevision: "a".repeat(64),
} as const;

const source = { issuer: "test", object: "build", revision: "v4" };

function fact(id: string): Fact {
  return {
    id,
    version: 3,
    deletionGeneration: 1,
    key: id,
    value: "old " + id,
    conditions: "when testing",
    fix: "exact pattern",
    sources: [{ ...source, value: "new " + id }],
    dependencies: [],
    pinned: false,
    superseded: false,
    expiresAt: null,
  };
}

function correction(id: string): Proposal {
  return {
    operation: "correct",
    members: [{ id, version: 3, deletionGeneration: 1, before: "old " + id }],
    citations: [source],
    after: ["new " + id],
    reason: "The observed value changed.",
  };
}

const group = (sequence: number, id = String(sequence)) => ({
  sequence,
  changed: [id],
  facts: [fact(id)],
});

const cleanup: Changes = {
  action: "cleanup",
  groups: [group(1), group(2), group(3)],
};

const suggestions = ["1", "2"].map((id) => ({
  id,
  version: 1,
  summary: id,
  sources: [source],
}));

const ranking: Changes = { action: "ranking", suggestions };

const dispose: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const close of dispose.splice(0)) await close();
});

function fixture(action: Action = "cleanup", available = true) {
  let db = new Database(":memory:");

  for (const sql of [...migrations, maintenanceMigration]) db.exec(sql);

  const review: Review = {
    action,
    automationId: "auto",
    revision: "r1",
    account,
    hostId: "host",
    model: "model",
    weekday: 1,
    time: "09:00",
    timezone: "UTC",
  };

  createAutomation(db, {
    id: "auto",
    projectId: "web",
    name: "Review",
    enabled: true,
    trigger: { triggerType: "schedule", cron: "0 9 * * 1", timezone: "UTC" },
    runMode: "agent",
    execution: {
      mode: "agent",
      prompt: "Review",
      providerId: "codex",
      model: "model",
      reasoningLevel: "medium",
      permissionMode: "accept-edits",
      environment: { type: "project-default" },
    },
    origin: "human",
    createdByThreadId: null,
    nextRunAt: now,
  });

  let next = now;

  function claim(): Slot {
    const due = next;
    next += 7 * 86400000;

    const claim = claimAutomationScheduledRun(db, {
      automationId: "auto",
      expectedNextRunAt: due,
      newNextRunAt: next,
      now: due,
    });

    if (!claim.advanced) throw new Error("Missing claim");

    return {
      action,
      revision: "r1",
      slotId: String(due),
      runId: claim.run.id,
      scope,
    };
  }

  let slot = claim();
  const calls: string[] = [];
  const requests: string[] = [];

  const controls = {
    changes: action === "cleanup" ? cleanup : ranking,
    reply: JSON.stringify(
      action === "cleanup"
        ? { changes: ["1", "2", "3"].map(correction) }
        : { order: ["2", "1"] },
    ),
    lost: false,
    quota: true,
    revokedAt: "",
    busy: false,
  };

  const stage = vi.fn<MaintenanceOwners["stage"]>(async () => "staged");
  const settle = vi.fn<MaintenanceOwners["settle"]>(async () => {});

  const owners: MaintenanceOwners = {
    read: async () => (controls.busy ? "manual" : controls.changes),
    check: async (_, phase) => phase !== controls.revokedAt,
    stage,
    settle,
  };

  const host = createFakePluginHost({
    pluginId: "automations",
    sdk: {
      plugins: {
        async callRpc(request): Promise<unknown> {
          expect(request.pluginId).toBe("state-machines");
          expect(request.method).toBe("bot_text_maintenance");
          const input = workflow.maintenanceInput.parse(request.input);
          const { attemptId, maintenance, hostId, model } = input;
          requests.push(attemptId);

          const failure = {
            ok: false,
            attemptId,
            code: "allowance_unavailable",
            message: "Unknown allowance",
          };

          if (!controls.quota) return failure;

          for (const phase of ["prepare", "handoff", "result"]) {
            const decision = await host.harness.callRpc(
              "bot_maintenance_check",
              { maintenance, hostId, model, phase },
              {
                experimental_caller: {
                  kind: "plugin",
                  pluginId: "account-pool",
                },
              },
            );

            if (!workflow.maintenanceDecision.parse(decision).allowed)
              return failure;

            if (phase === "handoff") {
              calls.push(attemptId);

              if (controls.lost) throw new Error("Lost reply");
            }
          }

          return { ok: true, attemptId, text: controls.reply };
        },
      },
    },
  });

  let service = registerBotMaintenance(host.api, db, () =>
    available ? { scope, owners } : null,
  );

  dispose.push(async () => {
    db.close();
    await host.harness.dispose();
  });

  return {
    calls,
    requests,
    async sweep() {
      closeAutomationRun(db, {
        runId: slot.runId,
        status: "succeeded",
        now: next - 1,
      });
      host.harness.sdk.stub("hosts.list", async () => [
        { status: "connected" },
      ]);
      await sweepDueAutomations(host.api, db, {
        now: next,
        env: { values: () => undefined },
        pluginDataDir: "/unused",
        serverHostId: "host",
        maintenance: { service, signal: new AbortController().signal },
      });

      return db
        .prepare(
          "SELECT status,skip_reason AS reason FROM automation_runs WHERE scheduled_for=?",
        )
        .get(next);
    },
    controls,
    owners,
    stage,
    settle,
    host,
    enable: () => service.configure(scope, action, null, "r1", review),
    stop: () => service.configure(scope, action, "r1", "r2", null),
    run: (change: Partial<Slot> = {}) =>
      service.run(
        { ...slot, ...change },
        owners,
        now,
        new AbortController().signal,
      ),
    order: serviceOrder,
    database: () => db,
    findings: (live: Fact[]) =>
      service.findings(
        scope,
        String(
          db.prepare("SELECT attempt FROM bot_maintenance_slots").pluck().get(),
        ),
        live,
      ),
    reopen() {
      const bytes = db.serialize();
      db.close();
      db = new Database(bytes);
      service = new BotMaintenance(db, service.text);
      service.recoverInterrupted();
    },
    advance() {
      closeAutomationRun(db, {
        runId: slot.runId,
        status: "succeeded",
        now: next - 1,
      });
      slot = claim();
    },
  };

  function serviceOrder(items = suggestions, owner = scope) {
    return service.order(owner, items);
  }
}

it("joins one scheduled occurrence, stages independent apply IDs and persists progress", async () => {
  const f = fixture();
  f.enable();
  await Promise.all([f.run(), f.run()]);
  expect(f.calls).toHaveLength(1);
  expect(f.stage).toHaveBeenCalledOnce();
  const [snapshot, proposals] = f.stage.mock.calls[0];
  expect(snapshot.review.account).toEqual(account);
  expect(new Set(proposals.map((p) => p.applyId)).size).toBe(3);
  expect(f.settle).toHaveBeenCalledWith(f.calls[0], "consumed");
  f.reopen();
  expect(await f.run()).toMatchObject({ status: "staged", consumed: 1 });
  f.advance();
  expect(await f.run()).toMatchObject({ status: "unchanged", consumed: 0 });
  expect(f.calls).toHaveLength(1);
});

it.each(["disabled", "manual", "quota", "paused", "unavailable"] as const)(
  "skips %s with zero upstream calls",
  async (reason) => {
    const f = fixture();

    if (reason !== "disabled") f.enable();

    if (reason === "manual") f.controls.busy = true;

    if (reason === "quota") f.controls.quota = false;

    if (reason === "paused") f.stop();

    if (reason === "unavailable")
      f.owners.read = async () => {
        throw new Error("Missing issuer");
      };

    expect(await f.run()).toMatchObject({
      status: reason === "paused" ? "disabled" : reason,
      consumed: 0,
    });
    expect(f.calls).toHaveLength(0);
    expect(f.stage).not.toHaveBeenCalled();
  },
);

it("consumes a lost reply once, never installs it or advances the cursor", async () => {
  const f = fixture();
  f.enable();
  f.controls.lost = true;
  expect(await f.run()).toMatchObject({ status: "unresolved", consumed: 1 });
  f.reopen();
  expect(await f.run()).toMatchObject({ status: "unresolved", consumed: 1 });
  expect(f.calls).toHaveLength(1);
  expect(f.stage).not.toHaveBeenCalled();
  expect(f.settle).toHaveBeenCalledWith(f.calls[0], "unresolved");
});

it.each(["cleanup", "ranking"] as const)(
  "keeps %s evidence local when authorization was revoked before the text request",
  async (action) => {
    const f = fixture(action);
    f.enable();
    f.controls.revokedAt = "prepare";
    expect(await f.run()).toMatchObject({ status: "revoked", consumed: 0 });
    expect(f.requests).toEqual([]);
    expect(f.calls).toEqual([]);
    expect(f.stage).not.toHaveBeenCalled();
    expect(f.settle).toHaveBeenCalledWith(expect.any(String), "unused");
  },
);

it("rechecks authority at account admission after preparing the prompt", async () => {
  const f = fixture();
  f.enable();
  let approvals = 0;
  f.owners.check = async (_, phase) => phase !== "prepare" || ++approvals === 1;
  expect(await f.run()).toMatchObject({ status: "revoked", consumed: 0 });
  expect(f.requests).toHaveLength(1);
  expect(f.calls).toEqual([]);
  expect(f.stage).not.toHaveBeenCalled();
  expect(f.settle).toHaveBeenCalledWith(f.requests[0], "unused");
});

it.each(["handoff", "retain"])("checks source changes at %s", async (phase) => {
  const f = fixture();
  f.enable();
  f.controls.revokedAt = phase;
  const row = await f.run();
  expect(row.consumed).toBe(phase === "handoff" ? 0 : 1);
  expect(f.calls).toHaveLength(row.consumed);

  if (phase === "retain") expect(row.status).toBe("withdrawn");
  expect(f.stage).not.toHaveBeenCalled();
});

it("reconciles an interrupted send without replay and retains no source payload", async () => {
  const f = fixture();
  f.enable();
  f.controls.lost = true;
  await f.run();
  f.database()
    .prepare("UPDATE bot_maintenance_slots SET status='sent' WHERE attempt=?")
    .run(f.calls[0]);
  f.reopen();
  expect(await f.run()).toMatchObject({ status: "unresolved", consumed: 1 });
  expect(f.calls).toHaveLength(1);

  const receipts = f
    .database()
    .prepare("SELECT * FROM bot_maintenance_slots")
    .all();

  expect(JSON.stringify(receipts)).not.toContain("when testing");
});

it("never spends a slot against an edited schedule", async () => {
  const f = fixture();
  f.enable();
  f.database()
    .prepare("UPDATE automations SET trigger_config=? WHERE id='auto'")
    .run(
      JSON.stringify({
        triggerType: "schedule",
        cron: "* * * * *",
        timezone: "UTC",
      }),
    );
  expect(await f.run()).toMatchObject({ status: "paused", consumed: 0 });
  expect(f.calls).toHaveLength(0);
});

it("a confirmed empty answer advances only the material cursor", async () => {
  const f = fixture();
  f.enable();
  f.controls.reply = '{"changes":[]}';
  expect((await f.run()).status).toBe("no-change");
  f.advance();
  expect((await f.run()).status).toBe("unchanged");
  f.controls.changes = { action: "cleanup", groups: [group(4)] };
  f.advance();
  expect((await f.run()).status).toBe("no-change");
  expect(f.calls).toHaveLength(2);
  expect(f.stage).not.toHaveBeenCalled();
});

it("stops a slot between approval and handoff", async () => {
  const f = fixture();
  f.enable();
  f.owners.check = async (_, phase) => {
    if (phase === "handoff") f.stop();

    return true;
  };

  expect((await f.run()).status).toBe("revoked");
  expect(f.calls).toHaveLength(0);
});

it("uses the original order on invalid output and projects a permutation only over the authorized snapshot", async () => {
  const f = fixture("ranking");
  f.enable();
  f.controls.reply = '{"order":["1","1"]}';
  expect((await f.run()).status).toBe("invalid");
  expect(f.order()).toEqual({ method: "deterministic", items: suggestions });
  f.advance();
  f.controls.reply = '{"order":["2","1"]}';
  expect((await f.run()).status).toBe("ranked");
  f.reopen();
  expect(f.order()).toEqual({
    method: "model",
    items: [...suggestions].reverse(),
  });

  for (const changed of [
    { membershipEpoch: 0 },
    { membershipEpoch: scope.membershipEpoch + 1 },
    { permissionEpoch: scope.permissionEpoch + 1 },
    { generation: scope.generation + 1 },
  ]) {
    expect(f.order(suggestions, { ...scope, ...changed })).toEqual({
      method: "deterministic",
      items: suggestions,
    });
  }

  expect(f.order(suggestions, { ...scope, projectId: "mobile" }).method).toBe(
    "deterministic",
  );
  expect(f.order(suggestions.map((s) => ({ ...s, version: 2 }))).method).toBe(
    "deterministic",
  );
  f.advance();
  expect((await f.run()).status).toBe("unchanged");
  expect(f.calls).toHaveLength(2);
  expect(f.stage).not.toHaveBeenCalled();
});

it("pages complete groups within both bounds without passing unseen revisions", () => {
  const groups = Array.from({ length: 25 }, (_, i) => group(i + 1));
  const first = selectPage({ action: "cleanup", groups }, null, now);

  if (typeof first === "string" || first.action !== "cleanup")
    throw new Error("missing page");
  expect(first.facts.length).toBeLessThanOrEqual(20);
  expect(first.prompt.length).toBeLessThanOrEqual(8000);
  const next = selectPage({ action: "cleanup", groups }, first.cursor, now);

  if (typeof next === "string" || next.action !== "cleanup")
    throw new Error("missing page");
  expect([...first.changed, ...next.changed]).toEqual(
    groups.flatMap((g) => g.changed),
  );
  expect(
    selectPage(
      {
        action: "cleanup",
        groups: [
          {
            sequence: 1,
            changed: ["1"],
            facts: groups.flatMap((g) => g.facts),
          },
        ],
      },
      null,
      now,
    ),
  ).toBe("oversize");
});

it("rejects invented or stale edits, missing evidence, pinned and overlapping targets", () => {
  const page = selectPage(cleanup, null, now);

  if (typeof page === "string" || page.action !== "cleanup")
    throw new Error("missing page");
  const change = correction("1");

  for (const invalid of [
    correction("unknown"),
    { ...change, citations: [] },
    { ...change, after: ["invented"] },
    { ...change, members: [{ ...change.members[0], deletionGeneration: 2 }] },
    { ...change, role: "owner" },
  ])
    expect(() =>
      candidates(page, "attempt", JSON.stringify({ changes: [invalid] })),
    ).toThrow();
  expect(() =>
    candidates(page, "attempt", JSON.stringify({ changes: [change, change] })),
  ).toThrow();
  page.facts[0].pinned = true;
  expect(() =>
    candidates(page, "attempt", JSON.stringify({ changes: [change] })),
  ).toThrow();
});

it("flags expired and superseded sources before inference", async () => {
  const f = fixture();
  f.enable();
  const row = group(1);
  row.facts[0].expiresAt = now;
  row.facts[0].superseded = true;
  f.controls.changes = { action: "cleanup", groups: [row] };
  expect((await f.run()).status).toBe("review");
  f.reopen();
  expect(f.findings(row.facts).map((f) => f.issue)).toEqual([
    "expired",
    "superseded",
  ]);
  expect(f.findings([fact("1")])).toEqual([]);
  expect(f.calls).toHaveLength(0);
});

it("ties upkeep to the due instant before consuming the scheduled claim", async () => {
  const f = fixture();
  f.enable();
  await expect(f.run({ slotId: String(now + 7 * 86400000) })).rejects.toThrow(
    "schedule",
  );
  expect(f.calls).toEqual([]);
  expect((await f.run()).status).toBe("staged");
  expect(f.calls).toHaveLength(1);
});

it("withdraws a cleanup revoked while the Memory owner staged it", async () => {
  const f = fixture();
  f.enable();
  f.stage.mockImplementation(async () => {
    f.controls.revokedAt = "retain";

    return "staged";
  });
  expect(await f.run()).toMatchObject({ status: "withdrawn", consumed: 1 });
  expect(
    f
      .database()
      .prepare("SELECT cursor FROM bot_maintenance_settings")
      .pluck()
      .get(),
  ).toBeNull();
  expect(f.calls).toHaveLength(1);
  expect(f.settle).toHaveBeenCalledWith(f.calls[0], "consumed");
});

it("removes a ranked projection when that opt-in is turned off", async () => {
  const f = fixture("ranking");
  f.enable();
  await f.run();
  expect(f.order().method).toBe("model");
  f.stop();
  expect(f.order().method).toBe("deterministic");
});

it.each(["ready", "disabled", "unavailable"] as const)(
  "routes a %s upkeep schedule only through the dedicated text path",
  async (state) => {
    const f = fixture("cleanup", state !== "unavailable");
    f.enable();

    if (state === "disabled") f.stop();
    const outcome = await f.sweep();
    expect(outcome).toEqual(
      state === "ready"
        ? { status: "succeeded", reason: null }
        : { status: "skipped", reason: state },
    );
    expect(f.calls).toHaveLength(state === "ready" ? 1 : 0);
    expect(f.host.harness.sdk.callsTo("threads.spawn")).toEqual([]);
    expect(f.host.harness.sdk.callsTo("threads.send")).toEqual([]);
  },
);

it("keeps a shared dependency once even when that dependency also changed", () => {
  const first = group(1);
  first.facts[0]!.dependencies = ["2"];
  first.facts.push(fact("2"));
  const next = { sequence: 2, changed: ["2"], facts: [] };

  const page = selectPage(
    { action: "cleanup", groups: [first, next] },
    null,
    now,
  );

  expect(page).toMatchObject({
    changed: ["1", "2"],
    cursor: "2",
    facts: [{ id: "1" }, { id: "2" }],
  });
  expect(() =>
    selectPage({ action: "cleanup", groups: [next] }, null, now),
  ).toThrow("Invalid change page");
  first.facts[0]!.value = "x".repeat(401);
  expect(selectPage({ action: "cleanup", groups: [first] }, null, now)).toBe(
    "oversize",
  );
});
