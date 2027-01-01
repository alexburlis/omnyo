import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { scopeKey } from "./supervisor/commitments.mjs";
import { replay } from "./supervisor/history.mjs";
import { measure } from "./supervisor/sample.mjs";

function source(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`CREATE TABLE threads(id TEXT PRIMARY KEY, owner_user_id TEXT, parent_thread_id TEXT, origin_kind TEXT, source_thread_id TEXT, visibility TEXT, deleted_at INTEGER, created_at INTEGER,updated_at INTEGER, launched_by_thread_id TEXT, origin_plugin_id TEXT, lifecycle_owner_thread_id TEXT, plugin_home INTEGER);
 INSERT INTO threads VALUES ('one','local-owner',NULL,NULL,NULL,'visible',NULL,0,1800,NULL,NULL,NULL,0);
 CREATE TABLE events(thread_id TEXT,turn_id TEXT,type TEXT,sequence INTEGER,created_at INTEGER,parent_tool_call_id TEXT,item_kind TEXT,data TEXT);
 CREATE INDEX events_thread_type_sequence_idx ON events(thread_id,type,sequence);
 CREATE INDEX events_thread_turn_type_item_sequence_idx ON events(thread_id,turn_id,type,sequence);
 CREATE TABLE thread_turn_marks(thread_id TEXT,turn_id TEXT,wait_id TEXT,created_at INTEGER);
 CREATE TABLE thread_waits(thread_id TEXT,created_at INTEGER,closed_at INTEGER);
 CREATE TABLE thread_questions(thread_id TEXT,created_at INTEGER,updated_at INTEGER,state TEXT);
 CREATE TABLE pending_interactions(thread_id TEXT,created_at INTEGER,resolved_at INTEGER);
 CREATE TABLE thread_producers(thread_id TEXT,created_at INTEGER,ended_at INTEGER);`);

  function add(seq, id, type, obj = {}, parent = null) {
    db.prepare("INSERT INTO events VALUES ('one',?,?,?,?,?,?,?)").run(
      id,
      type,
      seq,
      seq * 100,
      parent,
      obj.item?.type ?? null,
      JSON.stringify(obj),
    );
  }

  function request(seq, id, text = "check this", extra = {}) {
    add(seq, null, "client/turn/requested", {
      requestId: id,
      initiator: "user",
      input: [{ type: "text", text }],
      ...extra,
    });
    add(seq + 1, id, "turn/started");
    add(seq + 2, id, "turn/input/accepted", { clientRequestId: id });
  }

  function answer(seq, id, report) {
    add(seq, id, "item/completed", {
      item: {
        type: "toolCall",
        status: "completed",
        tool: "report_chat_outcome",
        arguments: { report },
      },
    });
    add(seq + 1, id, "item/completed", {
      item: {
        type: "agentMessage",
        phase: "final_answer",
        text: "never-emit-this",
      },
    });
    add(seq + 2, id, "turn/completed", { status: "completed" });
  }

  const task = {
    requestSeq: 1,
    task: "check stored number",
    status: "open",
    referenceSeq: null,
    evidence: "",
  };

  const open = {
    status: "open",
    owner: "agent",
    blocker: "analysis pending",
    next: "inspect report",
    objective: { goal: "compare", status: "ongoing", commitments: [task] },
  };

  request(1, "a");
  answer(5, "a", open);

  function next({
    text = "continue",
    referenceSeq = 12,
    exitCode = 0,
    taskName = task.task,
    extra = {},
    parent = null,
  } = {}) {
    request(9, "b", text, extra);
    add(
      12,
      "b",
      "item/completed",
      {
        item: {
          type: "commandExecution",
          status: "completed",
          exitCode,
          command: "never-emit-this",
        },
      },
      parent,
    );
    answer(13, "b", {
      status: "complete",
      kind: "action",
      outcome: "compared",
      evidence: "fresh",
      objective: {
        goal: "compare",
        status: "fulfilled",
        commitments: [
          {
            ...task,
            status: "verified",
            task: taskName,
            evidence: "checked",
            referenceSeq,
          },
          {
            ...task,
            requestSeq: 0,
            status: "verified",
            evidence: "cross-checked",
          },
        ],
      },
    });
  }

  return { db, next, add };
}

const run = (db, before = 2000) => replay(db, { since: 0, before });

function clock(start, tick = () => {}) {
  let time = start;

  return {
    now: () => time,
    wait: async (ms) => {
      time += ms;
      tick(time);
    },
  };
}

const proposal = () => ({
  reason: "propose",
  scope: scopeKey("compare", [JSON.stringify([1, "check stored number"])]),
});

function followUpClock(db, next) {
  return clock(0, (time) => {
    if (time === 50000) {
      next();
      db.exec(
        "UPDATE events SET created_at=created_at+40000 WHERE sequence>=9",
      );
    }
  });
}

test("the first live forecast stays frozen when the next answer contradicts it", async (t) => {
  const { db, next } = source(t);
  const calls = [];

  const result = await measure(
    db,
    async (id, seq) => {
      calls.push([id, seq]);

      return { reason: seq === 7 ? "owned" : "reportedDone" };
    },
    80,
    followUpClock(db, next),
  );

  assert.deepEqual(calls, [
    ["one", 7],
    ["one", 15],
  ]);
  assert.equal(result.paired, 2);
  assert.equal(result.proposedChats, 0);
  assert.deepEqual(result.predictions, { owned: 1, reportedDone: 1 });
  assert.deepEqual(result.feedback, {
    owned: { nudgeWithReceipt: 1 },
    reportedDone: { noNext: 1 },
  });
  assert.equal(result.missed, 0);

  for (const text of ['"one"', "never-emit", "stored number", "compare"])
    assert.ok(!JSON.stringify(result).includes(text));
});

test("continuation credit requires the same goal and every open task from the live observation", async (t) => {
  const task = JSON.stringify([1, "check stored number"]);
  const extra = JSON.stringify([1, "another check"]);

  for (const [goal, tasks, check] of [
    ["compare", [task], "matched"],
    ["another goal", [task], "differentScope"],
    ["compare", [task, extra], "differentScope"],
    ["compare", [JSON.stringify([2, "check stored number"])], "differentScope"],
  ]) {
    const { db, next } = source(t);
    const scope = scopeKey(goal, tasks);

    const report = await measure(
      db,
      async (_, seq) =>
        seq === 7 ? { reason: "propose", scope } : { reason: "reportedDone" },
      80,
      followUpClock(db, next),
    );

    assert.deepEqual(report.proposalChecks, { [check]: 1 });
    assert.deepEqual(
      report.feedback.propose,
      check === "matched" ? { nudgeWithReceipt: 1 } : { nudge: 1 },
    );
    assert.ok(!JSON.stringify(report).includes(scope));
  }

  assert.equal(
    scopeKey("compare", [task, extra]),
    scopeKey("compare", [extra, task]),
  );
});

test("a later correction cannot give a different proposal credit for a matching draft", async (t) => {
  const { db, next } = source(t);
  db.exec(
    "UPDATE events SET data=json_set(data,'$.item.arguments.suggestedReply','verify this') WHERE sequence=5",
  );
  const current = { reason: "propose", scope: scopeKey("other", []) };

  const report = await measure(
    db,
    async (_, seq) => (seq === 7 ? current : { reason: "reportedDone" }),
    80,
    followUpClock(db, () => {
      current.scope = proposal().scope;
      next({ text: "verify this" });
    }),
  );

  assert.deepEqual(run(db, 80000).feedback.propose, { draftWithReceipt: 1 });
  assert.deepEqual(report.proposalChecks, { differentScope: 1 });
  assert.deepEqual(report.feedback.propose, { draft: 1 });
});

test("a child completion missing its parent marker cannot replace the owner's answer", async (t) => {
  for (const column of [true, false]) {
    const { db, add, next } = source(t);
    add(
      4,
      "child",
      "turn/started",
      column ? {} : { parentToolCallId: "worker" },
      column ? "worker" : null,
    );
    add(8, "child", "turn/completed", { status: "completed" });
    const reads = [];

    const result = await measure(
      db,
      async (_, seq) => {
        reads.push(seq);

        return proposal();
      },
      30,
      clock(0),
    );

    assert.deepEqual(reads, [7]);
    assert.equal(result.paired, 1);
    assert.equal(result.unpairedProposals, 0);

    next();
    assert.deepEqual(run(db).feedback.propose, { nudgeWithReceipt: 1 });
  }
});

test("a missing or conflicting child start still breaks the comparison", (t) => {
  for (const state of ["absent", "conflicting", "later", "empty"]) {
    const { db, add, next } = source(t);

    if (state === "conflicting") {
      add(0, "child", "turn/started", {}, "worker");
      add(4, "child", "turn/started", {}, "another");
    }

    if (state === "empty") add(4, "child", "turn/started", {}, "");
    add(8, "child", "turn/completed", { status: "completed" });
    next();

    if (state === "later") add(16, "child", "turn/started", {}, "worker");
    assert.deepEqual(run(db).feedback.propose, { intervening: 1 });
  }
});

test("an owner arriving during inspection prevents a live prediction", async (t) => {
  const { db, next } = source(t);

  const result = await measure(
    db,
    async (id, seq) => {
      if (seq !== 7) return { reason: "reportedDone" };
      next();

      return proposal();
    },
    30,
    clock(0),
  );

  assert.equal(result.observed, 1);
  assert.equal(result.skipped, 1);
  assert.equal(result.proposedChats, 0);
  assert.equal(result.missed, 1);
  assert.deepEqual(result.feedback, { reportedDone: { noNext: 1 } });
});

test("ignore old completions and keep unpaired observations out of the scored cohort", async (t) => {
  const { db, next } = source(t);
  next({ extra: { senderThreadId: "worker" } });
  const calls = [];

  const r = await measure(
    db,
    async (id, seq) => {
      calls.push(seq);

      return proposal();
    },
    30,
    clock(850),
  );

  assert.deepEqual(calls, [15]);
  assert.equal(r.observed, 1);
  assert.equal(r.unpaired, 1);
  assert.deepEqual(r.predictions, { propose: 1 });
  assert.equal(r.unpairedProposals, 1);
  assert.deepEqual(r.proposalChecks, {});
  assert.equal(r.proposedChats, 0);
  assert.equal(r.paired, 0);
  assert.deepEqual(r.feedback, {});
});

test("never retroactively score an earlier answer after a stop or a changed source", async (t) => {
  for (const action of ["stop", "replace", "unavailable"]) {
    const { db, add } = source(t);

    if (action === "stop")
      add(8, null, "system/thread/interrupted", { reason: "manual-stop" });
    let reads = 0;

    const r = await measure(
      db,
      async () => {
        reads++;

        if (action === "replace")
          db.exec("UPDATE events SET turn_id='different' WHERE sequence=7");

        return action === "unavailable" ? null : proposal();
      },
      30,
      clock(0),
    );

    assert.equal(r.paired, 0);
    assert.equal(r.observed, 0);
    assert.equal(reads, action === "stop" ? 0 : 1);
  }
});

test("a failed observation is surfaced, and an empty interval cannot be replayed as a pass", async (t) => {
  const { db } = source(t);
  await assert.rejects(
    measure(
      db,
      async () => {
        throw new Error("offline");
      },
      30,
      clock(0),
    ),
    /offline/,
  );
  await assert.rejects(measure(db, proposal, 0, clock(0)));
  const r = await measure(db, proposal, 2, clock(800));
  assert.equal(r.observed, 0);
  assert.equal(r.paired, 0);
  assert.equal(r.missed, 0);
});

test("a forecast made after the observation deadline gets no credit", async (t) => {
  const { db } = source(t);
  const simulated = clock(0);

  const r = await measure(
    db,
    async () => {
      await simulated.wait(30000);

      return proposal();
    },
    30,
    simulated,
  );

  assert.equal(r.missed, 1);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.predictions, {});
  assert.deepEqual(r.feedback, {});
});

test("prediction is fixed before scoring the next direct owner turn", (t) => {
  const { db, next } = source(t);
  const before = run(db);
  assert.equal(before.decisions.propose, 1);
  next();
  assert.deepEqual(run(db, 850), before);
  const report = run(db);
  assert.equal(report.decisions.propose, 1);
  assert.equal(report.handoffs, 2);
  assert.equal(report.feedback.propose.nudgeWithReceipt, 1);
  assert.equal(report.feedback.reportedDone.noNext, 1);
  assert.equal(report.citations.passed, 1);
  assert.ok(!JSON.stringify(report).includes("never-emit"));
});

test("no receipt credit for different, missing, child, unsuccessful or future evidence", (t) => {
  for (const options of [
    { referenceSeq: 2 },
    { referenceSeq: 4 },
    { referenceSeq: null },
    { referenceSeq: 16 },
    { taskName: "added scope" },
    { parent: "child" },
    { exitCode: 1 },
  ]) {
    const { db, next } = source(t);
    next(options);
    assert.equal(run(db).feedback.propose.nudge, 1, JSON.stringify(options));
  }
});

test("a later request or automatic input does not establish a missed obligation", (t) => {
  for (const [options, label] of [
    [{ text: "go ahead and ship it" }, "otherInput"],
    [{ extra: { senderThreadId: "worker" } }, "intervening"],
    [{ extra: { initiator: "system" } }, "intervening"],
  ]) {
    const { db, next } = source(t);
    next(options);
    assert.equal(run(db).feedback.propose[label], 1);
  }
});

test("active holds at cutoff survive later cleanup, later holds do not leak backwards", (t) => {
  for (const sql of [
    "INSERT INTO thread_waits VALUES('one',600,900)",
    "INSERT INTO thread_questions VALUES('one',550,900,'answered')",
    "INSERT INTO pending_interactions VALUES('one',100,NULL)",
    "INSERT INTO thread_producers VALUES('one',200,750)",
  ]) {
    const { db } = source(t);
    db.exec(sql);
    assert.equal(run(db).decisions.owned, 1);
  }

  const { db, add } = source(t);
  db.exec("INSERT INTO thread_waits VALUES('one',900,NULL)");
  assert.equal(run(db).decisions.propose, 1);
  add(4, null, "thread/extensionState/updated", {
    kind: "provider-codex/goal",
    payload: { status: "active" },
  });
  assert.equal(run(db).decisions.owned, 1);
});

test("repeated references and assistant replies are not independent successful checks", (t) => {
  const { db, next } = source(t);
  next();
  db.exec(
    "UPDATE events SET data=json_set(data,'$.item.type','agentMessage'), item_kind='agentMessage' WHERE sequence=12",
  );
  db.exec(
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[1].referenceSeq',12) WHERE sequence=13",
  );
  const r = run(db);
  assert.equal(r.citations.passed, 0);
  assert.equal(r.citations.selfReport, 1);
  assert.equal(r.feedback.propose.nudge, 1);
  assert.equal(r.decisions.disagreement, 1);
});

test("observation windows use the time of handoff, not the next reply", (t) => {
  const { db, next } = source(t);
  next();
  const r = replay(db, { since: 701, before: 1600 });
  assert.equal(r.handoffs, 1);
  assert.equal(r.decisions.reportedDone, 1);
  assert.deepEqual(r.feedback, { reportedDone: { noNext: 1 } });
  assert.throws(() => replay(db, { since: 1600, before: 1600 }));
});

test("a successful citation shared across tasks counts once", (t) => {
  const { db, next } = source(t);
  next();
  db.exec(
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[1].referenceSeq',12) WHERE sequence=13",
  );
  const r = run(db);
  assert.equal(r.citations.passed, 1);
  assert.equal(r.feedback.propose.nudgeWithReceipt, 1);
});

test("the historical population excludes launched work like the live roster", (t) => {
  for (const column of [
    "launched_by_thread_id",
    "origin_plugin_id",
    "lifecycle_owner_thread_id",
    "plugin_home",
  ]) {
    const { db } = source(t);
    db.exec("UPDATE threads SET " + column + "=1");
    assert.equal(run(db).handoffs, 0);
  }
});

test("conflicting reports and untrusted or ambiguous inputs give no permission to proceed", (t) => {
  for (const sql of [
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[0].referenceSeq',4) WHERE sequence=5",
    "UPDATE events SET data=json_remove(data,'$.item.arguments.report.blocker') WHERE sequence=5",
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[0].evidence',NULL) WHERE sequence=5",
    "UPDATE events SET data=json_set(data,'$.item.server','untrusted') WHERE sequence=5",
    "UPDATE events SET data=json_set(data,'$.parentToolCallId','worker') WHERE sequence=5",
    "UPDATE events SET data=json_set(data,'$.requestId',NULL,'$.clientRequestId',NULL) WHERE sequence in(1,3)",
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[0].task','') WHERE sequence=5",
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[0].status','cancelled') WHERE sequence=5",
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.status','fulfilled') WHERE sequence=5",
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[0].requestSeq',9) WHERE sequence=5",
  ]) {
    const { db } = source(t);
    db.exec(sql);
    assert.equal(run(db).decisions.propose ?? 0, 0, sql);
  }
});

test("a fresh but contradictory assessment cannot validate the previous prediction", (t) => {
  const { db, next } = source(t);
  next();
  db.exec(
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.commitments[1].requestSeq',1) WHERE sequence=13",
  );
  const r = run(db);
  assert.equal(r.decisions.disagreement, 1);
  assert.equal(r.feedback.propose.nudgeWithReceipt ?? 0, 0);
});

test("a second accepted input breaks the relationship to the original handoff", (t) => {
  const { db, next, add } = source(t);
  next();
  add(8, null, "client/turn/requested", {
    requestId: "extra",
    initiator: "user",
    input: [{ type: "text", text: "wait" }],
  });
  db.exec(
    "UPDATE events SET sequence=sequence+10,created_at=created_at+10 WHERE sequence>=12",
  );
  add(12, "b", "turn/input/accepted", { clientRequestId: "extra" });
  const r = run(db);
  assert.equal(r.feedback.propose.intervening, 1);
  assert.equal(r.handoffs, 1);
});

function steeredTurn(t) {
  const { db, next, add } = source(t);
  db.exec(
    "UPDATE events SET sequence=sequence+1, created_at=created_at+100 WHERE sequence>=5",
  );
  add(4, null, "client/turn/requested", {
    initiator: "user",
    requestId: "extra",
    input: [{ type: "text", text: "Also check the archived number" }],
  });
  add(5, "a", "turn/input/accepted", { clientRequestId: "extra" });

  const task = {
    requestSeq: 0,
    task: "check the archived number",
    status: "open",
    referenceSeq: null,
    evidence: "",
  };

  const append = db.prepare(
    "UPDATE events SET data=json_insert(data,'$.item.arguments.report.objective.commitments[#]',json(?)) WHERE sequence=?",
  );

  append.run(JSON.stringify(task), 6);
  next();

  return {
    db,
    cover(name = task.task) {
      append.run(
        JSON.stringify({
          ...task,
          requestSeq: 4,
          task: name,
          status: "verified",
          referenceSeq: 12,
          evidence: "checked",
        }),
        13,
      );
    },
  };
}

test("accepted steering still binds later work even if that turn cannot be scored", (t) => {
  for (const since of [0, 850]) {
    const { db, cover } = steeredTurn(t);
    const assess = () => replay(db, { since, before: 2000 });
    assert.deepEqual(assess().decisions, { partial: 1 });
    cover();
    const result = assess();
    assert.equal(result.handoffs, 1);
    assert.deepEqual(result.decisions, { reportedDone: 1 });
    assert.deepEqual(result.feedback, { reportedDone: { noNext: 1 } });
    assert.equal(result.citations.passed, 1);
  }
});

test("a later report cannot rename a task from a steered answer or invent its owner", (t) => {
  const renamed = steeredTurn(t);
  renamed.cover("other task");
  assert.deepEqual(run(renamed.db).decisions, { partial: 1 });
  const synthetic = steeredTurn(t);
  synthetic.cover();
  synthetic.db.exec(
    "UPDATE events SET data=json_set(data,'$.senderThreadId','another') WHERE sequence=4",
  );
  assert.deepEqual(run(synthetic.db).decisions, { disagreement: 1 });
});

test("draft matches are counted separately from direct continuations", (t) => {
  const { db, next } = source(t);
  db.exec(
    "UPDATE events SET data=json_set(data,'$.item.arguments.suggestedReply','check the stored number') WHERE sequence=5",
  );
  next({ text: "check the stored number" });
  const result = run(db);
  assert.deepEqual(result.feedback.propose, { draftWithReceipt: 1 });
  assert.equal(result.proposedChats, 1);
  assert.ok(!JSON.stringify(result).includes("stored number"));
});

test("a later request cannot silently remove earlier work or fabricate a cancellation", (t) => {
  for (const [quote, reason] of [
    [null, "partial"],
    ["discard it", "withdrawn"],
    ["continue", "withdrawn"],
  ]) {
    const { db, next } = source(t);
    next();

    const tasks = [
      {
        requestSeq: 0,
        status: "open",
        task: "remaining",
        referenceSeq: null,
        evidence: "",
      },
    ];

    if (quote)
      tasks.push({
        requestSeq: 1,
        task: "check stored number",
        status: "cancelled",
        referenceSeq: 9,
        evidence: quote,
      });

    const update = {
      status: "open",
      owner: "agent",
      blocker: "pending",
      next: "verify",
      objective: { goal: "compare", status: "ongoing", commitments: tasks },
    };

    db.prepare(
      "UPDATE events SET data=json_set(data,'$.item.arguments.report',json(?)) WHERE sequence=13",
    ).run(JSON.stringify(update));
    const result = run(db);
    assert.equal(result.decisions[reason], 1);
    assert.equal(result.proposedChats, 1);
    assert.equal(result.feedback.propose.nudge, 1);
  }
});

test("a receipt for one task cannot close another silently dropped task or a different objective", (t) => {
  for (const sql of [
    "UPDATE events SET data=json_set(data,'$.item.arguments.report.objective.goal','unrelated') WHERE sequence=13",
    "UPDATE events SET data=json_insert(data,'$.item.arguments.report.objective.commitments[#]',json_object('requestSeq',1,'task','also compare the totals','evidence','','referenceSeq',null,'status','open')) WHERE sequence=5",
  ]) {
    const { db, next } = source(t);
    next();
    db.exec(sql);
    assert.equal(run(db).feedback.propose.nudge, 1);
  }
});

test("a generated input with a user initiator never counts as a human nudge", (t) => {
  for (const extra of [
    {
      systemMessageSubject: {
        kind: "message-source",
        source: { kind: "script", label: "test" },
      },
    },
    { inputGroups: [[{ type: "text", text: "continue" }]] },
  ]) {
    const { db, next } = source(t);
    next({ extra });
    assert.equal(run(db).feedback.propose.intervening, 1);
  }
});

test("a delivery owned by a wait never becomes a voluntary owner follow-up", (t) => {
  const { db, next } = source(t);
  next();
  db.exec(
    "INSERT INTO thread_turn_marks VALUES('one','b','existing-delivery',1000)",
  );
  const r = run(db);
  assert.equal(r.handoffs, 1);
  assert.equal(r.waitTurns, 1);
  assert.deepEqual(r.feedback.propose, { intervening: 1 });
  assert.equal(r.citations.passed, 0);
  assert.equal(run(db, 850).waitTurns, 0);
});

test("a later wait cannot rewrite an earlier decision", (t) => {
  const { db } = source(t);
  db.exec("INSERT INTO thread_turn_marks VALUES('one','a','late',900)");
  assert.equal(run(db).decisions.propose, 1);
  assert.equal(run(db).waitTurns, 0);
});

test("a stop separates an earlier decision from a later owner nudge", (t) => {
  for (const reason of ["manual-stop", "host-daemon-restarted", "other"]) {
    const { db, next, add } = source(t);
    const prior = run(db);
    add(8, null, "system/thread/interrupted", { reason });
    next();
    assert.deepEqual(run(db, 800), prior);
    const r = run(db);
    assert.deepEqual(r.feedback.propose, { intervening: 1 });
    assert.deepEqual(r.nudges, {
      [reason === "manual-stop" ? "manualStop" : "interrupted"]: 1,
    });
    assert.equal(r.decisions.reportedDone, 1);
  }
});

test("a rejected request leaves no phantom queue and a stop survives a missing start", (t) => {
  const { db, add, next } = source(t);
  db.exec("DELETE FROM events WHERE sequence<7");
  db.exec(
    "UPDATE events SET data=json_set(data,'$.status','interrupted') WHERE sequence=7",
  );
  add(1, null, "client/turn/requested", { requestId: "ignored" });
  add(2, null, "client/turn/rejected", { requestId: "ignored" });
  add(3, null, "system/thread/interrupted", { reason: "manual-stop" });
  next();
  assert.deepEqual(run(db).nudges, { manualStop: 1 });
  db.exec("DELETE FROM events WHERE sequence=2");
  assert.deepEqual(run(db).nudges, { busy: 1 });
});

test("a stop during a turn also invalidates a subsequently delivered report", (t) => {
  for (const seq of [2, 4]) {
    const { db, next, add } = source(t);

    if (seq === 2)
      db.exec(
        "UPDATE events SET sequence=sequence+1, created_at=created_at+100 WHERE sequence IN (2,3)",
      );
    add(seq, null, "system/thread/interrupted", { reason: "manual-stop" });
    next();
    assert.equal(run(db).proposedChats, 0);
    assert.equal(run(db).nudges.manualStop, 1);
  }
});

test("count direct nudges at request time, including those without a usable answer", (t) => {
  for (const [sql, category] of [
    ["SELECT 1", "answered"],
    [
      "UPDATE events SET data=json_set(data,'$.status','failed') WHERE sequence=7",
      "failed",
    ],
    [
      "UPDATE events SET data=json_set(data,'$.status','interrupted') WHERE sequence=7",
      "interrupted",
    ],
    [
      "UPDATE events SET data=json_set(data,'$.item.text',char(9,10,32)) WHERE sequence=6",
      "noAnswer",
    ],
    [
      "UPDATE events SET data=json_set(data,'$.item.phase','commentary') WHERE sequence=6",
      "noAnswer",
    ],
    ["DELETE FROM events WHERE sequence=7", "busy"],
    ["INSERT INTO thread_turn_marks VALUES('one','a','wait',600)", "wait"],
    ["INSERT INTO thread_waits VALUES('one',600,NULL)", "owned"],
  ]) {
    const { db, next } = source(t);
    next();
    db.exec(sql);
    const cutoff = run(db, 1000);
    assert.deepEqual(run(db, 900).nudges, {});
    assert.deepEqual(cutoff.nudges, { [category]: 1 });
    assert.deepEqual(run(db).nudges, cutoff.nudges);
    assert.deepEqual(replay(db, { since: 901, before: 2000 }).nudges, {});

    if (category !== "answered") assert.equal(cutoff.proposedChats, 0);
  }
});

test("synthetic sends, duplicates and longer instructions are excluded from nudge counts", (t) => {
  for (const options of [
    { extra: { senderThreadId: "another" } },
    { extra: { requestId: "a" } },
    { extra: { retryOfRequestId: "a" } },
    { text: "continue, but stop before sending" },
  ]) {
    const { db, next } = source(t);
    next(options);
    assert.deepEqual(run(db).nudges, {});
  }
});

test("a context compaction without an answer gives no evidence of a stalled task", (t) => {
  for (const parent of [null, "child"]) {
    const { db, add, next } = source(t);
    db.exec("DELETE FROM events WHERE sequence=6");
    add(
      6,
      "a",
      "item/completed",
      { item: { type: "contextCompaction" } },
      parent,
    );
    next();
    const result = run(db);
    assert.deepEqual(result.nudges, {
      [parent ? "noAnswer" : "compaction"]: 1,
    });
    assert.equal(result.proposedChats, 0);
    assert.equal(result.handoffs, 1);
    assert.deepEqual(replay(db, { since: 850, before: 1500 }).nudges, {
      beforeWindow: 1,
    });
  }
});

test("a boolean exit code cannot validate a command receipt or a plan step", (t) => {
  for (const plan of [false, true]) {
    const { db, next } = source(t);
    next({ exitCode: false });

    if (plan) {
      setPlan(db, 5, [{ step: "compare", status: "pending" }]);
      setPlan(db, 13, [{ step: "compare", status: "completed" }]);
    }

    const r = run(db);
    assert.equal(r.citations.passed, 0);
    assert.deepEqual(r.feedback[plan ? "reviewPlan" : "propose"], { nudge: 1 });
  }
});

test("renaming an unfinished commitment in a later report cannot erase it, even at a window boundary", (t) => {
  const { db, next } = source(t);
  next({ taskName: "new unrelated task" });

  for (const since of [0, 800]) {
    const result = replay(db, { since, before: 2000 });
    assert.equal(result.decisions.partial, 1);
  }
});

test("an unsupported claim of completion is unresolved even when a command passed", (t) => {
  for (const field of ["goal", "commitments", "status"]) {
    const { db, next } = source(t);
    next();
    db.prepare(
      "UPDATE events SET data=json_remove(data,?) WHERE sequence=13",
    ).run("$.item.arguments.report.objective." + field);
    const report = run(db);
    assert.equal(report.decisions.reportedDone ?? 0, 0);
    assert.equal(report.feedback.propose.nudge, 1);
  }
});

function setPlan(db, sequence, steps, parent = null) {
  const payload = { item: { type: "planSteps", status: "completed", steps } };
  db.prepare(
    "UPDATE events SET data=?, item_kind='planSteps',parent_tool_call_id=? WHERE sequence=?",
  ).run(JSON.stringify(payload), parent, sequence);
}

test("unfinished plan work is review-only even when a later nudge and command coincide", (t) => {
  const { db, next } = source(t);
  const step = "private step description";
  setPlan(db, 5, [{ step, status: "active" }]);
  const earlier = run(db);
  assert.deepEqual(earlier.decisions, { reviewPlan: 1 });
  next();
  setPlan(db, 13, [{ step, status: "completed" }]);
  const r = run(db);
  assert.deepEqual(run(db, 850), earlier);
  assert.deepEqual(r.feedback.reviewPlan, { nudgeWithStep: 1 });
  assert.equal(r.proposedChats, 0);
  assert.equal(r.citations.passed, 0);
  assert.ok(!JSON.stringify(r).includes(step));
});

test("plan progress needs the same step, a fresh command before the update and an uninterrupted owner turn", (t) => {
  for (const mutate of [
    (db) => setPlan(db, 13, [{ step: "another step", status: "completed" }]),
    (db) => setPlan(db, 13, [{ step: "x", status: "pending" }]),
    (db) => setPlan(db, 13, [{ step: "x", status: "completed" }], "child"),
    (db) =>
      db.exec(
        "UPDATE events SET data=json_set(data,'$.item.exitCode',1) WHERE sequence=12",
      ),
    (db) => db.exec("UPDATE events SET sequence=16 WHERE sequence=12"),
    (db) =>
      db.exec(
        "UPDATE events SET parent_tool_call_id='child' WHERE sequence=12",
      ),
    (db) => db.exec("INSERT INTO thread_waits VALUES('one',1100,NULL)"),
  ]) {
    const { db, next } = source(t);
    setPlan(db, 5, [{ step: "x", status: "pending" }]);
    next();
    setPlan(db, 13, [{ step: "x", status: "completed" }]);
    mutate(db);
    const feedback = run(db).feedback.reviewPlan;
    assert.equal(feedback.nudge, 1);
    assert.equal(feedback.nudgeWithStep, undefined);
  }
});

test("a completed plan, a nested plan or a pre-existing wait cannot trigger plan review", (t) => {
  for (const mutate of [
    (db) => setPlan(db, 5, [{ step: "x", status: "completed" }]),
    (db) => setPlan(db, 5, [{ step: "x", status: "pending" }], "child"),
    (db) => db.exec("INSERT INTO thread_waits VALUES('one',200,NULL)"),
  ]) {
    const { db } = source(t);
    setPlan(db, 5, [{ step: "x", status: "pending" }]);
    mutate(db);
    assert.equal(run(db).decisions.reviewPlan ?? 0, 0);
  }
});
