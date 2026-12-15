import { openSeoMigration } from "./openseo.js";
import {
  createWorkflowImports,
  workflowImportMigration,
  workflowRevisionMigration,
  workflowCliBindingMigration,
} from "./workflow-import.js";
import {
  createWorkflowDispatch,
  workflowDispatchMigration,
} from "./workflow-dispatch.js";

import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { join } from "node:path";
import { existsSync, writeFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
import {
  makeHostResponse,
  createTempDirTracker,
  createFakePluginHost,
} from "@omnyo/plugin-sdk/testing";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import {
  createAutomation,
  createManualRun,
  closeAutomationRun,
  getAutomation,
  getRunningAutomationRun,
  migrations,
  claimAutomationScheduledRun,
  type Db,
} from "./data.js";
import {
  botScheduleMigration,
  claimBotSlot,
  readSlot,
  scheduleView,
} from "./bot-schedule-store.js";
import { createBotSchedules } from "./bot-schedules.js";
import { createReviewedScriptHost } from "./script-host.js";
import { checkOutcome } from "./script-runner.js";
import {
  writeInlineAutomationScript,
  resolveAutomationScriptPath,
} from "./script-files.js";
import { sweepDueAutomations, SWEEP_INTERVAL_MS } from "./sweep.js";
import { nextBotTimes, resolveBotWallTime } from "./schedule-helpers.js";
import type {
  ScheduleAccess,
  ScheduleDraft,
  ScheduleControl,
} from "./bot-schedule-contract.js";
import type {
  ScheduleOwners,
  ScheduleReceipt,
} from "./bot-schedule-delivery.js";

const temp = createTempDirTracker("bot-schedule-");

const databases: Db[] = [];

afterEach(() => {
  for (const db of databases.splice(0)) if (db.open) db.close();
  temp.cleanup();
});

const target = { assignmentId: "assignment", generation: 1, projectId: "web" };

const ctx: ExperimentalPluginRpcHandlerContext = {
  callerSurface: "app",
  experimental_caller: { kind: "client" },
  experimental_callerUser: { userId: "owner", role: "owner" },
  experimental_signal: new AbortController().signal,
  experimental_humanActionContext: {
    ...{ ownerKey: "workspace" },
    sessionId: "session",
    ownerInteractive: true,
    ownerAdminInteractive: true,
    expiresAt: Number.MAX_SAFE_INTEGER,
  },
};

const zone = "Europe/Berlin";

const time = (s: string) => Date.parse(s + "Z");

const env = { values: () => undefined };

const start = time("2026-10-24T08:00");

const receipt: ScheduleReceipt = {
  requestId: "req",
  digest: "digest",
  state: { phase: "terminal", outcome: "completed" },
};

async function setup(mode: "script" | "agent" = "agent") {
  const dir = temp.create();
  const path = join(dir, "automation.db");

  function open() {
    const db = new Database(path);
    databases.push(db);

    return db;
  }

  let db = open();
  let now = start;
  const host = createReviewedScriptHost(dir, async () => "host", "");

  const scriptFile = await writeInlineAutomationScript({
    dataDir: dir,
    automationId: "check",
    content: "/usr/bin/grep -Fq -- 'changed'",
  });

  const script = await resolveAutomationScriptPath({
    dataDir: dir,
    automationId: "check",
    scriptFile,
  });

  for (const migration of migrations) db.exec(migration);

  const trigger = {
    triggerType: "schedule" as const,
    cron: "30 2 * * *",
    timezone: zone,
  };

  const at = time("2026-10-25T00:30");

  for (const id of ["job", "check"]) {
    const isScript = id === "check";
    createAutomation(db, {
      id,
      projectId: "web",
      name: "Morning checks",
      enabled: !isScript,
      trigger,
      nextRunAt: isScript ? null : at,
      runMode: isScript ? "script" : "agent",
      execution: isScript
        ? {
            mode: "script",
            interpreter: "sh",
            scriptFile,
            timeoutMs: 1000,
            workingDirectory: { type: "automation-storage" },
          }
        : {
            mode: "agent",
            prompt: "Review checks",
            model: "alias",
            providerId: "codex",
            reasoningLevel: "medium",
            permissionMode: "accept-edits",
            environment: {
              type: "host",
              hostId: "host",
              workspace: { type: "personal" },
            },
          },
      origin: "human",
      createdByThreadId: null,
    });
  }

  db.exec(botScheduleMigration);
  const id = mode === "script" ? "check" : "job";

  const access: ScheduleAccess = {
    target,
    ownerId: "owner",
    workspaceId: "workspace",
    botId: "review",
    project: "Web",
    name: "Reviewer",
    audience: "private",
    destination: "home",
    roleRevision: 1,
    grantId: "grant",
    grantRevision: 1,
    assignmentRevision: 1,
    executionRevision: 1,
    policyRevision: 1,
    inputGrant: { id: "input-grant", revision: 2 },
    ruleRevision: 1,
    ceiling: "read",
    hostId: "host",
    hostIdentity: "host-key",
    dependencies: [],
    model:
      mode === "script"
        ? null
        : {
            providerId: "codex",
            model: "alias",
            reasoningLevel: "medium",
            profileId: null,
            accountId: "account",
            accountRevision: 2,
            launcherRevision: "native",
            allowanceId: "allowance",
            cap: 1,
            included: true,
          },
  };

  const draft: ScheduleDraft = {
    target,
    source: { kind: "job", automationId: id },
    timezone: zone,
    missed: "skip",
    maxAgeMs: 86400000,
    delivery: "history",
    inputId: "selected",
  };

  const submit = vi.fn<ScheduleOwners["submit"]>(async (e) => {
    e.verify();

    return receipt;
  });

  const lookup = vi.fn<ScheduleOwners["lookup"]>(async () => null);

  const readInput = vi.fn<ScheduleOwners["readInput"]>(async () =>
    Buffer.from("changed"),
  );

  const deliver = vi.fn<ScheduleOwners["deliver"]>(async (e) => {
    e.verify();

    return { receiptId: "private" };
  });

  const owners: ScheduleOwners = {
    targets: () => [{ ...target, name: "Reviewer" }],
    resolve: () => access,
    canRead: () => true,
    canManage: () => true,
    closedReceipt: async () => null,
    submit,
    lookup,
    readInput,
    deliver,
    lookupDelivery: async () => null,
    workflowReceipt: async () => {
      throw new Error("Unknown response.");
    },
    workflowText: async () => {
      throw new Error("Not a graph.");
    },
  };

  function create(workflows?: ReturnType<typeof createWorkflowDispatch>) {
    return createBotSchedules({
      db,
      env,
      host,
      workflows,
      interval: SWEEP_INTERVAL_MS,
      owners,
      clock: () => now,
      changed: () => {},
    });
  }

  let service = create();

  async function confirm(d = draft) {
    const review = await service.handlers.bot_schedule_preview(d, ctx);

    return service.handlers.bot_schedule_confirm(
      { draft: d, revision: review.revision },
      ctx,
    );
  }

  async function control(
    action: ScheduleControl["action"],
    automationId = id,
    requestId = randomUUID(),
  ) {
    const status = scheduleView(db, automationId);

    return service.handlers.bot_schedule_control(
      {
        action,
        projectId: "web",
        automationId,
        requestId,
        revision: status.review.revision,
        runId: status.runs[0]?.id,
      },
      ctx,
    );
  }

  return {
    id,
    dir,
    script,
    host,
    draft,
    access,
    owners,
    submit,
    lookup,
    readInput,
    deliver,
    at,
    confirm,
    control,
    bindWorkflow(workflows: ReturnType<typeof createWorkflowDispatch>) {
      service = create(workflows);
    },
    get db() {
      return db;
    },
    get service() {
      return service;
    },
    clock: (t: number) => {
      now = t;
    },
    restart() {
      db.close();
      db = open();
      service = create();
    },
  };
}

test("rejects a different owner workspace even with the same principal and assignment", async () => {
  const f = await setup();
  f.access.workspaceId = "other";
  await expect(f.confirm()).rejects.toThrow(/assignment|workspace/i);
  expect(f.submit).not.toHaveBeenCalled();
});

test("revoked promotion stays manageable without old content and requires a fresh review after restart", async () => {
  const f = await setup();
  const saved = await f.confirm();
  f.access.grantId = "replacement";
  f.owners.canRead = (_, r) => r.access.grantId === f.access.grantId;
  f.clock(f.at);
  await f.service.due(f.id, f.at);
  f.restart();

  const list = (owner = ctx) =>
    f.service.handlers.bot_schedule_list({ projectId: "web" }, owner);

  const hidden = await list();
  expect(hidden).toMatchObject({
    schedules: [],
    recovery: [{ automationId: f.id, action: "pause" }],
  });
  expect(JSON.stringify(hidden)).not.toContain("Review checks");
  expect(
    await list({
      ...ctx,
      experimental_callerUser: { userId: "stranger", role: "owner" },
    }),
  ).toMatchObject({ recovery: [] });
  await expect(f.control("again")).rejects.toThrow();
  await expect(f.control("pause")).resolves.toBeNull();
  expect(await list()).toMatchObject({
    schedules: [],
    recovery: [{ automationId: f.id, action: "review" }],
  });
  await expect(f.control("resume")).rejects.toThrow();
  expect(f.submit).not.toHaveBeenCalled();
  const fresh = await f.confirm();
  expect(fresh.review.revision).not.toBe(saved.review.revision);
  expect(fresh.review.access.grantId).toBe("replacement");
  expect(fresh.runs).toEqual([]);
  expect(fresh.next!.at).toBeGreaterThan(f.at);
  expect(f.submit).not.toHaveBeenCalled();
});

test("unknown issued receipts stay held across revoked access and restart", async () => {
  const f = await setup();
  f.submit.mockRejectedValueOnce(new Error("Lost acknowledgement"));
  await f.confirm();
  f.clock(f.at);
  await f.service.due(f.id, f.at);
  f.owners.canRead = () => false;
  f.owners.resolve = () => null;
  f.restart();
  await f.service.recover(f.at);
  expect(
    await f.service.handlers.bot_schedule_list({ projectId: "web" }, ctx),
  ).toMatchObject({ schedules: [], recovery: [{ action: "reconcile" }] });
  await expect(f.control("reconcile")).rejects.toThrow(/receipt/);
  await expect(f.control("pause")).rejects.toThrow();
  expect(scheduleView(f.db, f.id).runs[0]!.phase).toBe("dispatching");
  expect(f.submit).toHaveBeenCalledOnce();
  expect(f.deliver).not.toHaveBeenCalled();
});

test("spring gap has no claim and fall overlap has only the earlier instant", async () => {
  const calendar = { timezone: zone, cron: "30 2 * * *" };
  expect(nextBotTimes(calendar, time("2026-03-28T02:00"), 1)).toEqual([
    time("2026-03-30T00:30"),
  ]);
  expect(() => resolveBotWallTime("2026-03-29T02:30", zone)).toThrow(
    "does not exist",
  );
  const f = await setup();
  f.clock(time("2026-03-28T02:00"));
  const row = await f.confirm();
  expect(row.review.dates[0].at).toBe(time("2026-03-30T00:30"));
  expect(claimBotSlot(f.db, f.id, time("2026-03-29T01:30"), 10000)).toBeNull();
  f.clock(row.review.dates[0].at);
  await f.service.due(f.id, row.review.dates[0].at);
  expect(f.submit).toHaveBeenCalledOnce();
});

test.each(["manual", "sweep"] as const)(
  "the %s winner dispatches once across reopen and a lost acknowledgement",
  async (winner) => {
    const f = await setup();
    const result = await f.confirm();
    expect(result.review.dates.map((o) => o.offset)).toEqual([
      "+02:00",
      "+01:00",
      "+01:00",
    ]);
    expect(result.next?.at).toBe(f.at);
    f.clock(f.at);
    let release!: () => void;

    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    f.submit.mockImplementationOnce(async () => {
      await gate;
      throw new Error("lost");
    });
    const manual = () => f.service.manual(f.id, "manual");
    const fake = createFakePluginHost({ pluginId: "automations" });

    function barrier() {
      let enter!: () => void;

      const wait = new Promise<void>((resolve) => {
        enter = resolve;
      });

      return { wait, enter };
    }

    const gates = { manual: barrier(), sweep: barrier() };
    const manualRun = gates.manual.wait.then(manual);
    let sweepRun: Promise<void> | undefined;
    await sweepDueAutomations(fake.api, f.db, {
      env,
      botSchedules: {
        ...f.service,
        due(id, at) {
          sweepRun = gates.sweep.wait.then(() => f.service.due(id, at));

          return sweepRun;
        },
      },
      pluginDataDir: f.dir,
      serverHostId: "host",
      now: f.at,
    });
    expect(sweepRun).toBeDefined();
    expect(getRunningAutomationRun(f.db, f.id)).toBeNull();
    gates[winner].enter();
    await vi.waitFor(() => expect(f.submit).toHaveBeenCalledOnce());
    gates[winner === "manual" ? "sweep" : "manual"].enter();
    await (winner === "manual" ? sweepRun : manualRun);
    expect(scheduleView(f.db, f.id).runs).toHaveLength(1);
    release();
    await Promise.all([manualRun, sweepRun]);
    expect(fake.harness.sdk.callsTo("threads.spawn")).toHaveLength(0);
    await fake.harness.dispose();
    f.restart();
    await f.service.recover(f.at);
    const run = await manual();
    expect(readSlot(f.db, run.id).reason).toMatch(/unknown/);
    f.lookup.mockResolvedValue(receipt);
    await f.service.recover(f.at);
    expect(scheduleView(f.db, f.id).runs).toMatchObject([
      { phase: "succeeded", intended: f.at, receipt: "req" },
    ]);
    f.clock(f.at + 3600000);
    await f.service.due(f.id, f.at + 3600000);
    expect(f.submit).toHaveBeenCalledOnce();
    expect(getAutomation(f.db, f.id)?.nextRunAt).toBe(time("2026-10-26T01:30"));
  },
);

test("reopening an admitted claim keeps the original marker and skips ordinary dispatch", async () => {
  const f = await setup();
  await f.confirm();
  expect(
    claimAutomationScheduledRun(f.db, {
      automationId: f.id,
      expectedNextRunAt: f.at,
      newNextRunAt: null,
      now: f.at,
    }),
  ).toEqual({ advanced: false });
  const claim = claimBotSlot(f.db, f.id, f.at, 10000);
  f.restart();
  f.clock(f.at);
  await f.service.recover(f.at);
  expect((await f.service.manual(f.id)).id).toBe(claim?.id);
  expect(f.submit).toHaveBeenCalledOnce();
  expect(() =>
    createManualRun(f.db, { automationId: f.id, runMode: "agent", now: f.at }),
  ).toThrow("reviewed");
});

test.each(["skip", "latest-once", "ask"] as const)(
  "two day sleep applies %s only to the newest eligible slot",
  async (missed) => {
    const f = await setup();
    await f.confirm({ ...f.draft, missed });
    const at = time("2026-10-27T01:31");
    f.clock(at);
    await f.service.due(f.id, at);
    const rows = scheduleView(f.db, f.id).runs;
    expect(rows.map((r) => r.phase)).toEqual([
      missed === "skip"
        ? "skipped"
        : missed === "ask"
          ? "approval"
          : "succeeded",
      "skipped",
      "skipped",
    ]);
    expect(f.submit).toHaveBeenCalledTimes(missed === "latest-once" ? 1 : 0);

    if (missed === "ask") {
      await f.control("approve");
      expect(f.submit).toHaveBeenCalledOnce();
      await expect(f.control("approve")).rejects.toThrow();
    }
  },
);

test("cancel deferred attachment without disturbing the standalone job, then hand over after settlement", async () => {
  const f = await setup();

  const active = createManualRun(f.db, {
    automationId: f.id,
    runMode: "agent",
    now: start,
  }).run;

  const original = getAutomation(f.db, f.id);
  expect((await f.confirm()).phase).toBe("handover");
  await f.control("cancel");
  expect(getAutomation(f.db, f.id)).toEqual(original);
  expect(getRunningAutomationRun(f.db, f.id)?.id).toBe(active.id);
  await f.confirm();
  closeAutomationRun(f.db, {
    runId: active.id,
    status: "succeeded",
    now: start + 100,
  });
  await f.service.recover(start + 200);
  expect(scheduleView(f.db, f.id).phase).toBe("active");
  expect(getAutomation(f.db, f.id)?.nextRunAt).toBe(f.at);
  expect(
    f.db.prepare("SELECT id FROM automations WHERE enabled=1").all(),
  ).toEqual([{ id: f.id }]);
});

test.each(["launcher", "host", "account", "model", "grant"])(
  "a changed %s holds the occurrence under the original key",
  async (field) => {
    const f = await setup();
    await f.confirm();
    f.clock(f.at);
    const m = f.access.model!;

    if (field === "launcher") m.launcherRevision = "other";

    if (field === "host") f.access.hostIdentity = "other";

    if (field === "model") m.model = "foreign-only";

    if (field === "account") m.accountRevision++;

    if (field === "grant") f.access.grantRevision++;
    const run = await f.service.manual(f.id);
    expect(readSlot(f.db, run.id).reason).toMatch(/Held/);
    expect(f.submit).not.toHaveBeenCalled();
    expect((await f.service.manual(f.id)).id).toBe(run.id);
  },
);

test("only owner admin can confirm and stale previews have no effect", async () => {
  const f = await setup();
  const review = await f.service.handlers.bot_schedule_preview(f.draft, ctx);
  const confirm = { draft: f.draft, revision: review.revision };
  await expect(
    f.service.handlers.bot_schedule_confirm(confirm, {
      ...ctx,
      experimental_humanActionContext: null,
    }),
  ).rejects.toThrow("owner");
  f.access.grantRevision++;
  await expect(
    f.service.handlers.bot_schedule_confirm(confirm, ctx),
  ).rejects.toThrow("review changed");
  expect(scheduleView.bind(null, f.db, f.id)).toThrow();
});

test("cancel a frozen question before due, then revoke another attachment and prevent replacement after admission", async () => {
  const f = await setup();

  const draft: ScheduleDraft = {
    ...f.draft,
    delivery: "home",
    source: {
      kind: "ask",
      question: "Inspect this report",
      attachments: [{ id: "file", revision: "3" }],
      local: "2026-10-25T02:30",
    },
  };

  const first = await f.confirm(draft);
  await f.control("cancel", first.automationId);
  draft.source = {
    ...draft.source,
    kind: "ask",
    question: "Inspect the next report",
    local: "2026-10-25T02:30",
    attachments: [{ id: "file", revision: "4" }],
  };
  const second = await f.confirm(draft);
  f.clock(f.at);
  f.owners.resolve = () => null;
  await f.service.due(first.automationId, f.at);
  await f.service.due(second.automationId, f.at);
  expect(f.submit).not.toHaveBeenCalled();
  expect(f.deliver).not.toHaveBeenCalled();
  expect(scheduleView(f.db, first.automationId).phase).toBe("cancelled");
  expect(scheduleView(f.db, second.automationId).runs[0].reason).toMatch(
    /Held/,
  );
  await expect(f.control("cancel", second.automationId)).rejects.toThrow();
});

test("script-only path reads the selected input with no model or inherited interpreter", async () => {
  const f = await setup("script");
  await f.confirm();
  f.clock(f.at);
  await f.service.due(f.id, f.at);
  expect(scheduleView(f.db, f.id).runs[0].phase).toBe("succeeded");
  expect(f.readInput).toHaveBeenCalledOnce();
  expect(f.submit).not.toHaveBeenCalled();

  const p = await f.host.pin({
    automationId: "check",
    hostId: "host",
    scriptFile: "script.sh",
    timeoutMs: 1000,
    inputId: "input",
  });

  await expect(
    f.host.execute(p, Buffer.from("nothing"), () => {}),
  ).resolves.toBe("unmet");
  await expect(f.host.pin({ ...p, hostId: "remote" })).rejects.toThrow(
    "coordinator",
  );
  const effect = join(f.dir, "unexpected");

  for (const script of [
    "echo x > " + effect,
    "curl http://127.0.0.1",
    "omnyo run",
    "sh -c 'echo x > " + effect + "'",
    "sh -c 'curl http://127.0.0.1'",
    "sh -c 'omnyo run'",
    "/usr/bin/grep -Fq -- 'other'",
  ]) {
    writeFileSync(f.script, script);
    await expect(
      f.host.execute(p, Buffer.from("changed"), () => {
        throw new Error("reached launch");
      }),
    ).rejects.toThrow(/fixed-string|changed/);
  }

  expect(existsSync(effect)).toBe(false);

  for (const malformed of [
    { timedOut: true },
    { exitCode: 2 },
    { stderr: "error" },
    { output: "malformed" },
  ])
    expect(
      checkOutcome({
        timedOut: false,
        exitCode: 0,
        output: "",
        stderr: "",
        ...malformed,
      }),
    ).toBe("failed");
});

test("holds an edited precheck before reading the message or starting a worker", async () => {
  const f = await setup();
  await f.confirm({
    ...f.draft,
    source: { kind: "job", automationId: f.id, precheckId: "check" },
  });
  f.db
    .prepare(
      "UPDATE automations SET execution=json_set(execution,'$.timeoutMs',10) WHERE id='check'",
    )
    .run();
  f.clock(f.at);
  await f.service.due(f.id, f.at);
  expect(scheduleView(f.db, f.id).runs[0]).toMatchObject({
    started: null,
    reason: expect.stringMatching(/Held/),
  });
  expect(f.readInput).not.toHaveBeenCalled();
  expect(f.submit).not.toHaveBeenCalled();
});

test("pause during a check blocks the launch and preserves the operator hold", async () => {
  const f = await setup();
  await f.confirm({
    ...f.draft,
    source: { kind: "job", automationId: f.id, precheckId: "check" },
  });
  f.readInput.mockImplementationOnce(async () => {
    await f.control("pause");

    return Buffer.from("changed");
  });
  f.clock(f.at);
  await f.service.due(f.id, f.at);
  expect(f.submit).not.toHaveBeenCalled();
  expect(scheduleView(f.db, f.id).phase).toBe("paused");
});

test("manual bypass is a separate authorized attempt and only runs once", async () => {
  const f = await setup();
  await f.confirm({
    ...f.draft,
    source: { kind: "job", automationId: f.id, precheckId: "check" },
  });
  f.readInput.mockResolvedValue(Buffer.from("nothing"));
  f.clock(f.at);
  await f.service.due(f.id, f.at);
  const [last] = scheduleView(f.db, f.id).runs;
  expect(last.phase).toBe("unmet");
  expect(f.submit).not.toHaveBeenCalled();

  const input = {
    projectId: "web",
    automationId: f.id,
    runId: last.id,
    revision: scheduleView(f.db, f.id).review.revision,
    action: "bypass" as const,
    requestId: randomUUID(),
  };

  await f.service.handlers.bot_schedule_control(input, ctx);
  await f.service.handlers.bot_schedule_control(input, ctx);
  expect(f.submit).toHaveBeenCalledOnce();
  expect(f.readInput).toHaveBeenCalledOnce();
});

test("lost private delivery acknowledgement is looked up without repeating either effect", async () => {
  const f = await setup();

  const draft: ScheduleDraft = {
    ...f.draft,
    source: {
      kind: "ask",
      local: "2026-10-25T02:30",
      question: "Inspect the report",
      attachments: [],
    },
    delivery: "home",
  };

  const review = await f.service.handlers.bot_schedule_preview(draft, ctx);
  const row = await f.confirm(draft);

  const replay = await f.service.handlers.bot_schedule_confirm(
    { draft, revision: review.revision },
    ctx,
  );

  expect(replay.automationId).toBe(row.automationId);
  f.deliver.mockRejectedValueOnce(new Error("lost"));
  f.clock(f.at);
  await f.service.due(row.automationId, f.at);
  expect(scheduleView(f.db, row.automationId).runs[0].phase).toBe("delivering");
  f.restart();
  f.owners.lookupDelivery = async () => ({ receiptId: "confirmed" });
  await f.service.recover(f.at);
  expect(scheduleView(f.db, row.automationId).phase).toBe("finished");
  expect(f.submit).toHaveBeenCalledOnce();
  expect(f.deliver).toHaveBeenCalledOnce();
});

test("resuming a paused one-time Ask only reconciles the already claimed worker", async () => {
  const f = await setup();

  const status = await f.confirm({
    ...f.draft,
    source: {
      kind: "ask",
      local: "2026-10-25T02:30",
      question: "Review once",
      attachments: [],
    },
    delivery: "home",
  });

  const id = status.automationId;
  f.clock(f.at);
  f.submit.mockResolvedValueOnce({ ...receipt, state: { phase: "running" } });
  await f.service.due(id, f.at);
  await f.control("pause", id);
  f.clock(f.at + 60000);
  f.lookup.mockResolvedValue(receipt);
  await f.service.recover(f.at + 60000);
  expect(f.deliver).not.toHaveBeenCalled();
  expect(f.lookup).not.toHaveBeenCalled();
  await f.control("resume", id);
  await f.service.recover(f.at + 60000);
  expect(f.lookup).toHaveBeenCalledOnce();
  expect(f.submit).toHaveBeenCalledOnce();
  expect(f.deliver).toHaveBeenCalledOnce();
  expect(scheduleView(f.db, id)).toMatchObject({
    phase: "finished",
    next: null,
    runs: [{ phase: "succeeded" }],
  });
});

test("replacing an unstarted Ask cancels only the prior question", async () => {
  const f = await setup();

  const ask = {
    kind: "ask" as const,
    local: "2026-10-25T02:30",
    question: "Original",
    attachments: [],
  };

  const first = await f.confirm({ ...f.draft, source: ask });

  const next = await f.confirm({
    ...f.draft,
    source: { ...ask, replace: first.automationId, question: "Updated" },
  });

  f.clock(f.at);
  await f.service.due(first.automationId, f.at);
  await f.service.due(next.automationId, f.at);
  expect(f.submit).toHaveBeenCalledOnce();
  expect(f.submit.mock.calls[0][0].slot.review.summary).toBe("Updated");
  expect(getAutomation(f.db, f.id)?.nextRunAt).toBe(f.at);
});

test("long work coalesces later slots while preserving the original role and one active worker", async () => {
  const f = await setup();
  await f.confirm({ ...f.draft, missed: "latest-once" });
  f.clock(f.at);
  f.submit.mockResolvedValueOnce({ ...receipt, state: { phase: "running" } });
  await f.service.due(f.id, f.at);
  const future = time("2026-10-28T01:32");
  f.access.roleRevision++;
  f.owners.resolve = (_owner, _draft, pinned) => ({
    ...f.access,
    roleRevision: pinned?.roleRevision ?? f.access.roleRevision,
  });
  f.clock(future);
  await f.service.due(f.id, future);
  expect(f.submit).toHaveBeenCalledOnce();
  f.lookup.mockResolvedValue(receipt);
  await f.service.recover(future);
  await f.service.due(f.id, future);
  expect(scheduleView(f.db, f.id).runs.map((r) => r.phase)).toEqual([
    "succeeded",
    "skipped",
    "skipped",
    "succeeded",
  ]);
  expect(f.submit).toHaveBeenCalledTimes(2);
  expect(f.submit.mock.calls[1][0].slot.review.access.roleRevision).toBe(1);
});

test("lost submission acknowledgement looks up the original run without repeating its precheck", async () => {
  const f = await setup();
  f.submit.mockRejectedValueOnce(new Error("Lost acknowledgement"));
  f.lookup.mockResolvedValueOnce(receipt);
  await f.confirm({
    ...f.draft,
    source: { kind: "job", automationId: f.id, precheckId: "check" },
  });
  f.clock(f.at);
  await f.service.due(f.id, f.at);
  await f.service.recover(f.at);
  expect(f.readInput).toHaveBeenCalledOnce();
  expect(f.submit).toHaveBeenCalledOnce();
  expect(f.lookup).toHaveBeenCalledOnce();
  expect(f.lookup.mock.calls[0]![0].slot.id).toBe(
    f.submit.mock.calls[0]![0].slot.id,
  );
  expect(scheduleView(f.db, f.id).runs[0].phase).toBe("succeeded");
});

test("imported schedule reuses its exact graph admission and blocks a changed grant before delivery", async () => {
  const f = await setup();
  const host = createFakePluginHost({ pluginId: "automations" });
  host.harness.sdk.stub("projects.get", async () => ({
    id: "web",
    name: "Web",
    kind: "standard",
    createdAt: 1,
    updatedAt: 1,
    gitRemoteUrl: null,
    sources: [],
  }));
  const { db } = f;

  for (const migration of [
    workflowImportMigration,
    workflowDispatchMigration,
    workflowRevisionMigration,
    workflowCliBindingMigration,
    openSeoMigration,
  ])
    db.exec(migration);
  const imports = createWorkflowImports(host.api, db);
  const workflows = createWorkflowDispatch(host.api, db, imports);
  f.bindWorkflow(workflows);

  const graphCaller: ExperimentalPluginRpcHandlerContext = {
    callerSurface: "plugin",
    experimental_caller: { kind: "plugin", pluginId: "state-machines" },
    experimental_signal: new AbortController().signal,
  };

  const graphDb = new Database(join(f.dir, "graph.sqlite"));
  databases.push(graphDb);
  const state = createFakePluginHost({ pluginId: "state-machines" });

  const imported = (name: string) =>
    new URL(
      "../../../standalone-plugins/state-machines/src/imported/" + name + ".ts",
      import.meta.url,
    ).pathname;

  const { ImportedWorkflowService } = await vi.importActual<{
    ImportedWorkflowService: new (db: Db, runner: object) => object;
  }>(imported("service"));

  const { importedWorkflowHandlers } = await vi.importActual<{
    importedWorkflowHandlers: (
      service: object,
    ) => Record<
      string,
      (
        input: object,
        ctx: ExperimentalPluginRpcHandlerContext,
      ) => Promise<unknown>
    >;
  }>(imported("rpc"));

  const { createImportedTextRunner } = await vi.importActual<{
    createImportedTextRunner: (api: typeof state.api) => object;
  }>(imported("provider"));

  const restart = () =>
    importedWorkflowHandlers(
      new ImportedWorkflowService(graphDb, createImportedTextRunner(state.api)),
    );

  let handlers = restart();
  const texts: string[] = [];
  let lost = true;
  let revoke = true;
  const recorded = new Map<string, string>();
  f.owners.workflowReceipt = async (effect, graphRunId, requestId) => {
    effect.verify();
    const text = recorded.get(graphRunId + "/" + requestId);

    if (!text) throw new Error("No matching receipt.");

    return text;
  };

  f.owners.workflowText = async (effect, step) => {
    effect.verify();
    texts.push(step.prompt);

    recorded.set(step.graphRunId + "/" + step.requestId, "done");

    if (texts.length === 1) {
      await f.control("pause", jobId);
      throw new Error("Lost response after completion.");
    }

    return "done";
  };

  let jobId = "";
  let executionDigest = "";
  state.harness.sdk.stub("plugins.callRpc", async ({ method, input }) => {
    if (method === "workflowModelCapabilities") return { available: true };

    if (method === "bot_workflow_verify")
      return f.service.graphHandlers.bot_workflow_verify(input, graphCaller);

    if (method === "bot_workflow_text")
      return f.service.graphHandlers.bot_workflow_text(input, graphCaller);
    throw new Error("Unreviewed provider handoff");
  });
  const admissions = new Set<string>();
  host.harness.sdk.stub("plugins.callRpc", async ({ method, input }) => {
    if (method === "sm_workflow_admit") admissions.add(JSON.stringify(input));

    if (method === "sm_workflow_export" && revoke) {
      revoke = false;
      f.access.grantRevision++;
    }

    const result = await handlers[method]!(input, {
      ...graphCaller,
      experimental_caller: { kind: "plugin", pluginId: "automations" },
    });

    if (method === "sm_workflow_admit" && lost) {
      lost = false;
      throw new Error("Lost admission.");
    }

    return result;
  });

  try {
    const review = await imports.workflow_inspect({
      kind: "file",
      text: JSON.stringify({
        schemaVersion: 1,
        revision: 1,
        title: "Review notes",
        description: "Review selected notes",
        skills: [],
        inputs: [{ id: "notes", label: "Notes", type: "text" }],
        trigger: { kind: "weekly", weekday: 1, time: "09:00", timezone: zone },
        flow: {
          kind: "graph",
          engine: "restricted",
          startStepId: "one",
          steps: [
            {
              kind: "model",
              id: "one",
              prompt: "Summarize notes.",
              nextStepId: "two",
            },
            {
              kind: "model",
              id: "two",
              prompt: "Verify summary.",
              nextStepId: "end",
            },
            { kind: "export", id: "end" },
          ],
        },
      }),
    });

    const projectId = "web";

    const copy = await imports.workflow_install({
      projectId,
      reviewId: review.reviewId,
      packageDigest: review.packageDigest,
      requestId: "copy",
    });

    const target = { projectId, importId: copy.importId };

    const bound = await imports.workflow_bind({
      ...target,
      expectedRevision: 0,
      bindings: {
        hostId: "host",
        providerId: "codex",
        model: "alias",
        inputs: { notes: "Selected" },
      },
    });

    await imports.workflow_preview(target);
    executionDigest = copy.executionDigest;
    await imports.workflow_confirm({
      ...target,
      expectedRevision: bound.bindingRevision,
      executionDigest,
    });

    const job = await imports.prepareAutomation(
      target,
      true,
      workflows.requireCapability,
    );

    jobId = job.id;

    const status = await f.confirm({
      ...f.draft,
      source: { kind: "job", automationId: job.id },
      delivery: "home",
    });

    const at = status.next!.at;
    f.clock(at);
    await f.service.due(job.id, at);
    expect(admissions.size).toBe(1);
    expect(texts).toEqual([]);
    await f.service.recover(at);
    expect(admissions.size).toBe(1);
    expect(texts).toHaveLength(1);
    expect(texts[0]).toContain("Summarize notes.");
    expect(scheduleView(db, job.id).phase).toBe("paused");
    handlers = restart();
    await f.control("resume", job.id);
    await f.control("reconcile", job.id);
    expect(texts).toHaveLength(2);
    expect(texts[1]).toContain("Verify summary.");
    expect(f.deliver).not.toHaveBeenCalled();
    expect(
      graphDb.prepare("SELECT count(*) n FROM sm_imported_runs").get(),
    ).toEqual({ n: 1 });
    expect(scheduleView(db, job.id).runs[0].reason).toMatch(/unknown/);
    f.access.grantRevision--;
    await f.control("reconcile", job.id);
    expect(f.deliver).toHaveBeenCalledTimes(1);
    expect(texts).toHaveLength(2);
    expect(scheduleView(db, job.id).runs[0].phase).toBe("succeeded");
    expect(
      db.prepare("SELECT manifest FROM bot_schedule_runs").get(),
    ).toMatchObject({ manifest: expect.stringContaining("done") });
    expect(
      db.prepare("SELECT count(*) n FROM workflow_dispatches").get(),
    ).toEqual({ n: 1 });
  } finally {
    await state.harness.dispose();
    await host.harness.dispose();
  }
});

test("Wait Sources gates the pinned check with live access and never reaches the regular shell", async () => {
  const f = await setup("script");
  await f.confirm();
  const review = f.service.conditionReview(f.id);

  const request = {
    receipt: "a".repeat(64),
    expires: Date.now() + 60000,
    condition: {
      family: "command",
      target: f.id,
      scriptDigest: review.check!.scriptDigest,
      hostId: "host",
      revision: review.access.ruleRevision,
      grant: review.access.inputGrant,
    },
  };

  const ordinary = vi.fn(() => {
    throw new Error("Unrestricted host path");
  });

  const ws = createFakePluginHost({
    pluginId: "omnyo--wait-sources",
    experimental_callHostRpc: ordinary,
    sdk: {
      hosts: {
        get: async ({ hostId }) =>
          makeHostResponse({ id: hostId, status: "connected" }),
      },
    },
  });

  const { createWaitSourcesPlugin } = await vi.importActual<{
    createWaitSourcesPlugin: () => (api: typeof ws.api) => Promise<void>;
  }>(new URL("../../wait-sources/server.ts", import.meta.url).pathname);

  let granted = true;
  const execute = vi.spyOn(f.host, "execute");
  f.owners.readCondition = async (_slot, verify, id) => {
    expect(id).toBe("selected");
    verify();

    return Buffer.from("changed");
  };

  ws.harness.sdk.stub("plugins.callRpc", async ({ method, input }) => {
    const current = isDeepStrictEqual(request, input) && granted;

    if (method === "bot_condition_current") return current;

    if (!current || method !== "bot_condition_run")
      throw new Error("Review changed");

    return f.service.runCondition(request.receipt, f.id, () => {
      if (!granted) throw new Error("Grant revoked");
    });
  });

  try {
    await createWaitSourcesPlugin()(ws.api);

    const run = (hostId = "host") =>
      ws.harness.behavior.callRpc(
        "bot_condition",
        { ...request, condition: { ...request.condition, hostId } },
        {
          callerSurface: "plugin",
          experimental_caller: { kind: "plugin", pluginId: "automations" },
          experimental_callerUser: null,
        },
      );

    expect(await run("unsupported")).toBe("unavailable");
    expect(execute).not.toHaveBeenCalled();
    expect(await run()).toBe("met");
    expect(execute).toHaveBeenCalledOnce();
    const effect = join(f.dir, "unexpected");

    for (const changed of [
      "echo x > " + effect,
      "curl http://127.0.0.1",
      "sh -c 'omnyo run'",
      "/usr/bin/grep -Fq -- 'other'",
    ]) {
      writeFileSync(f.script, changed);
      expect(await run()).toBe("unavailable");
    }

    writeFileSync(f.script, "/usr/bin/grep -Fq -- 'changed'");
    f.owners.readCondition = async () => {
      granted = false;

      return Buffer.from("changed");
    };

    expect(await run()).toBe("unavailable");
    expect(existsSync(effect)).toBe(false);
    expect(ordinary).not.toHaveBeenCalled();
    expect(f.submit).not.toHaveBeenCalled();
    expect(scheduleView(f.db, f.id).runs).toHaveLength(0);
  } finally {
    await ws.harness.lifecycle.dispose();
  }
});
