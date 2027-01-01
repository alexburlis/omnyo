import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { scopeKey } from "./supervisor/commitments.mjs";
import { decide, observe, predict } from "./supervisor/live.mjs";

const sensitive = "never print these task details";

function thread() {
  return {
    id: "thr_test",
    quiet: false,
    projectId: "project",
    environmentId: "environment",
    providerId: "provider",
    environmentHostId: "host",
    environmentBranchName: "feature",
    environmentPath: "workspace",
    attention: {
      kind: "none",
      requiredCount: 0,
      optionalCount: 0,
      callback: null,
    },
    title: sensitive,
    visibility: "visible",
    deletedAt: null,
    archivedAt: null,
    parentThreadId: null,
    sourceThreadId: null,
    originKind: null,
    originPluginId: null,
    lifecycleOwnerThreadId: null,
    pluginHome: false,
    agentLaunched: false,
    shelvedAt: null,
    status: "idle",
    runtime: { displayStatus: "idle" },
    queuedWork: "none",
    hasPendingInteraction: false,
    activity: {
      activeWorkflowCount: 0,
      activeBackgroundAgentCount: 0,
      activeBackgroundCommandCount: 0,
      activeSubagentCount: 0,
      activeGoalCount: 0,
      activePlanModeCount: 0,
    },
    work: {
      revision: "v1",
      producerEpoch: "e".repeat(64),
      basis: "b".repeat(64),
      primary: { label: "open", reason: { code: "assessed-open" } },
      activity: [],
      failures: [],
      waits: [],
      requiredInput: [],
      optionalInput: [],
      postponement: null,
      nextActors: [{ kind: "agent", id: null }],
      assessment: {
        availability: "available",
        sourceSeq: 19,
        ask: null,
        waitingOn: null,
        outcome: { kind: "open", owner: "agent" },
      },
      archive: {
        eligible: true,
        recommended: false,
        pendingObjective: sensitive,
        commitments: [
          {
            requestSeq: 1,
            task: sensitive,
            status: "verified",
            evidence: sensitive,
            referenceSeq: 3,
          },
          {
            requestSeq: 5,
            task: sensitive,
            status: "open",
            evidence: "",
            referenceSeq: null,
          },
        ],
      },
    },
  };
}

function proof(seq, exitCode = 0) {
  return {
    status: "matched",
    execution: {
      eventSeq: seq,
      status: "completed",
      exitCode,
      excerpt: sensitive,
      command: sensitive,
    },
  };
}

test("an idle assessed agent task is a proposal, never a message or authority", async () => {
  const item = thread();
  assert.equal(decide(item).reason, "propose");
  const calls = [];

  const result = await observe({
    list: async (id) => {
      calls.push(id);

      return [item];
    },
    proofs: async () => assert.fail(),
  });

  assert.equal(result.decisions.propose, 1);
  assert.deepEqual(calls, [undefined]);

  for (const field of [sensitive, item.id, item.work.basis])
    assert.ok(!JSON.stringify(result).includes(field));
});

test("prospective inspection binds to a specific completed turn and rechecks every proposal", async () => {
  const row = thread();

  const reader = {
    list: async () => [structuredClone(row)],
    proofs: async (id) => ({ threadId: id, proofs: [proof(3)] }),
  };

  assert.equal(await predict(reader, row.id, 18), null);
  assert.deepEqual(await predict(reader, row.id, 19), {
    reason: "propose",
    scope: scopeKey(sensitive, [JSON.stringify([5, sensitive])]),
  });
  assert.equal(
    await predict({ ...reader, list: async () => [] }, row.id, 19),
    null,
  );
  assert.deepEqual(
    await predict(
      {
        ...reader,
        proofs: async (id) => ({ threadId: id, proofs: [proof(3, 1)] }),
      },
      row.id,
      19,
    ),
    { reason: "conflict" },
  );

  const racing = {
    ...reader,
    proofs: async (id) => {
      row.queuedWork = "waiting";

      return reader.proofs(id);
    },
  };

  assert.equal(await predict(racing, row.id, 19), null);
  assert.equal(await predict(reader, row.id, 19), null);
  await assert.rejects(predict(reader, "thr_other", 19));
});

test("any live owner, wait, plan, uncertain status or user turn preempts an apparent opportunity", async () => {
  const patches = [
    (x) => (x.status = "stopping"),
    (x) => (x.runtime.displayStatus = "waiting-for-host"),
    (x) => (x.deletedAt = 1),
    (x) => (x.shelvedAt = 1),
    (x) => (x.archivedAt = 1),
    (x) => (x.parentThreadId = "parent"),
    (x) => (x.agentLaunched = true),
    (x) => (x.visibility = "hidden"),
    (x) => (x.hasPendingInteraction = true),
    (x) => (x.queuedWork = "waiting"),
    (x) => (x.work.interactiveOnly = true),
    (x) => x.work.requiredInput.push({}),
    (x) => x.work.optionalInput.push({}),
    (x) => x.work.waits.push({}),
    (x) => x.work.activity.push({}),
    (x) => x.work.failures.push({}),
    (x) => (x.work.postponement = {}),
    (x) => x.work.nextActors.push({ kind: "user" }),
    (x) => (x.work.nextActors = []),
    (x) => (x.work.primary.reason.code = "unverified-work"),
    (x) => (x.work.assessment.ask = "needs input"),
    (x) => (x.work.assessment.availability = "stale"),
    (x) => (x.work.assessment.waitingOn = "another host"),
    (x) => (x.work.assessment.outcome.owner = "user"),
    (x) => (x.work.assessment.outcome.owner = "external"),
    (x) => delete x.work.producerEpoch,
    (x) => delete x.work.basis,
    (x) => delete x.work.revision,
    (x) => delete x.work.archive.pendingObjective,
    (x) => delete x.work.archive.commitments,
    (x) => (x.work.archive.commitments[1].requestSeq = 19),
    (x) => (x.work.archive.commitments[1].status = "cancelled"),
    (x) => (x.work.archive.commitments[0].referenceSeq = 20),
    (x) => (x.work.archive.recommended = true),
    (x) => (x.work.archive.commitments[0].referenceSeq = 1),
    (x) => (x.work.archive.commitments[0].evidence = ""),
    (x) => x.work.archive.commitments.push(x.work.archive.commitments[0]),
    (x) => (x.work.archive.commitments[1].status = "unexpected"),
    (x) => delete x.activity.activeGoalCount,
    (x) => (x.work = null),
    ...Object.keys(thread().activity).map((k) => (x) => x.activity[k]++),
  ];

  for (const patch of patches) {
    const row = thread();
    patch(row);

    const result = await observe(
      {
        list: async () => [row],
        proofs: async () => assert.fail(String(patch)),
      },
      { inspect: true },
    );

    assert.equal(result.decisions.propose ?? 0, 0, String(patch));
  }
});

test("inspection only reads matching receipts, and drops results after any handoff change", async () => {
  for (const mutate of [
    (x) => (x.work.revision = "v2"),
    (x) => (x.work.basis = "c"),
    (x) => (x.work.producerEpoch = "d"),
    (x) => (x.queuedWork = "waiting"),
    (x) => x.work.assessment.sourceSeq++,
    (x) => x.work.archive.commitments[0].referenceSeq++,
    (x) => x.work.waits.push({}),
  ]) {
    const row = thread();
    let reads = 0;

    const result = await observe(
      {
        list: async () => [row],
        proofs: async (id, seq) => {
          assert.equal(id, row.id);
          assert.deepEqual(seq, [3]);
          reads++;
          mutate(row);

          return { threadId: id, proofs: [proof(3)] };
        },
      },
      { inspect: true },
    );

    assert.equal(reads, 1);
    assert.equal(result.decisions.changed, 1, String(mutate));
    assert.equal(result.evidence.passed, 0);
  }
});

test("a successful exit cannot complete an open task or excuse a missing or misbound receipt", async () => {
  for (const [response, reason] of [
    [{ threadId: "thr_test", proofs: [proof(3)] }, "propose"],
    [{ threadId: "thr_test", proofs: [proof(3, 1)] }, "conflict"],
    [{ threadId: "thr_test", proofs: [proof(3, null)] }, "unconfirmed"],
    [{ threadId: "thr_test", proofs: [{ status: "missing" }] }, "unconfirmed"],
    [{ threadId: "thr_test", proofs: [proof(4)] }, "unconfirmed"],
    [{ threadId: "thr_other", proofs: [proof(3)] }, "unconfirmed"],
    [{ threadId: "thr_test", proofs: [] }, "unconfirmed"],
  ]) {
    const result = await observe(
      { list: async () => [thread()], proofs: async () => response },
      { inspect: true },
    );

    assert.equal(result.decisions[reason], 1);
    assert.ok(!JSON.stringify(result).includes(sensitive));
  }
});

test("unsupported actions and unexpected arguments fail closed without echoing private input", () => {
  const entry = fileURLToPath(new URL("supervisor.mjs", import.meta.url));

  for (const args of [
    ["send"],
    ["shadow", "--thread", "--help"],
    ["shadow", "--start", sensitive],
  ]) {
    const result = spawnSync(process.execPath, [entry, ...args], {
      encoding: "utf8",
      timeout: 5000,
    });

    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes(sensitive));
  }
});

test("completed side answers cannot close outstanding tasks", () => {
  const row = thread();
  row.work.nextActors = [{ kind: "unknown" }];
  row.work.assessment.outcome = { kind: "action" };
  assert.equal(decide(row).reason, "disagreement");
  delete row.work.archive.pendingObjective;
  assert.equal(decide(row).reason, "disagreement");
  row.work.archive.commitments.pop();
  assert.equal(decide(row).reason, "insufficient");
  row.work.archive.verifiedObjective = "checked original";
  assert.equal(decide(row).reason, "reportedDone");
  row.work.nextActors = [{ kind: "user" }];
  assert.equal(decide(row).kind, "hold");
});

test("receipts are deduplicated and inspected only in supported batches", async () => {
  const row = thread();
  row.work.assessment.sourceSeq = 100;
  const [first, open] = row.work.archive.commitments;
  row.work.archive.commitments = [
    ...Array.from({ length: 13 }, (_, i) => ({
      ...first,
      referenceSeq: 3 + i,
      task: String(i),
    })),
    first,
    open,
  ];
  const sizes = [];

  const result = await observe(
    {
      list: async () => [row],
      proofs: async (threadId, refs) => {
        sizes.push(refs.length);

        return { threadId, proofs: refs.map((ref) => proof(ref)) };
      },
    },
    { inspect: true },
  );

  assert.deepEqual(sizes, [10, 3]);
  assert.equal(result.evidence.passed, 13);
  assert.equal(result.decisions.propose, 1);
});

test("an absent or duplicate row cannot become a fresh prediction", async () => {
  const row = thread();
  await assert.rejects(observe({ list: async () => [row, row] }));
  await assert.rejects(observe({ list: async () => [] }, { thread: row.id }));

  const result = await observe(
    {
      list: async (id) => (id ? [] : [row]),
      proofs: async () => ({ threadId: row.id, proofs: [proof(3)] }),
    },
    { inspect: true },
  );

  assert.equal(result.decisions.changed, 1);
});

test("withdrawn authority invalidates even a handoff without citations", async () => {
  const row = thread();
  row.work.archive.commitments.shift();

  const result = await observe(
    {
      list: async (id) => {
        if (id) row.work.requiredInput.push({ kind: "permission" });

        return [row];
      },
      proofs: async () => assert.fail(),
    },
    { inspect: true },
  );

  assert.deepEqual(result.decisions, { changed: 1 });
});

test("cancelled work stops inspection before another batch of proofs", async () => {
  const row = thread();
  const [first, open] = row.work.archive.commitments;
  row.work.archive.commitments = [
    ...Array.from({ length: 11 }, (_, i) => ({
      ...first,
      referenceSeq: 3 + i,
      task: String(i),
    })),
    open,
  ];
  let batches = 0;

  const result = await observe(
    {
      list: async () => [row],
      proofs: async (threadId, refs) => {
        batches++;
        row.work.postponement = {};

        return { threadId, proofs: refs.map((ref) => proof(ref)) };
      },
    },
    { inspect: true },
  );

  assert.equal(batches, 1);
  assert.deepEqual(result.decisions, { changed: 1 });
  assert.equal(result.evidence.passed, 0);
});

test("even a matching receipt must be successful and every commitment unambiguous", async () => {
  const failed = proof(3, 1);
  failed.execution.status = "failed";

  const result = await observe(
    {
      list: async () => [thread()],
      proofs: async (id) => ({ threadId: id, proofs: [failed] }),
    },
    { inspect: true },
  );

  assert.deepEqual(result.decisions, { conflict: 1 });

  for (const mutate of [
    (r) => (r.work.archive.verifiedObjective = "conflicting"),
    (r) => (r.work.archive.dismissal = { inputSeq: 5, count: 1 }),
    (r) => (r.work.nextActors[0].id = "other-thread"),
    (r) => (r.work.producerEpoch = "malformed"),
    (r) => (r.work.notices = [{ severity: "warning" }]),
    (r) => (r.work.archive.commitments[1].task = "x".repeat(121)),
    (r) => (r.work.archive.commitments[1].evidence = undefined),
    (r) => (r.work.archive.commitments[1].referenceSeq = 6),
    (r) =>
      r.work.archive.commitments.push({
        ...r.work.archive.commitments[1],
        task: " " + sensitive + " ",
      }),
  ]) {
    const row = thread();
    mutate(row);
    assert.equal(decide(row).kind, "hold", String(mutate));
  }
});

test("duplicate flags and unknown actions never select a different chat or database", () => {
  const entry = fileURLToPath(new URL("supervisor.mjs", import.meta.url));

  for (const argv of [
    ["shadow", "--thread", "thr_one", "--thread", "thr_two"],
    ["shadow", "--inspect", "--inspect"],
    ["replay", sensitive, "--since", "1", "--since", "2"],
    ["replay", sensitive, "--before", "1", "--before", "2"],
    ["sample", sensitive, "--seconds", "0"],
    ["sample", sensitive, "--seconds", "1", "--seconds", "2"],
    ["sample", sensitive, "--seconds", "2.5"],
    ["sample", sensitive],
    ["sample", sensitive, "--seconds", "604801"],
    ["sample", sensitive, "--seconds", "2", "--send"],
  ]) {
    const result = spawnSync(process.execPath, [entry, ...argv], {
      encoding: "utf8",
      timeout: 5000,
    });

    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.ok(!result.stderr.includes(sensitive));
  }
});

test("a changed environment or an attention signal invalidates a proposed action before reading any proof", async () => {
  for (const patch of [
    (r) => (r.queuedWork = "waiting"),
    (r) => (r.queuedWork = "failed"),
    (r) => (r.quiet = true),
    (r) => (r.environmentHostId = "changed"),
    (r) => (r.environmentId = "changed"),
    (r) => (r.environmentBranchName = "changed"),
    (r) => (r.environmentPath = "changed"),
    (r) => (r.providerId = "changed"),
    (r) => (r.projectId = "changed"),
    (r) => (r.attention.kind = "callback-waiting"),
    (r) => (r.attention.callback = {}),
    (r) => r.attention.optionalCount++,
    (r) => r.attention.requiredCount++,
    (r) => delete r.attention,
  ]) {
    const initial = thread();
    const current = structuredClone(initial);
    patch(current);

    const report = await observe(
      {
        list: async (id) => [id ? current : initial],
        proofs: async () => assert.fail(String(patch)),
      },
      { inspect: true },
    );

    assert.deepEqual(report.decisions, { changed: 1 }, String(patch));
  }
});

test("an unread input arriving while a proof is in flight wins over a successful result", async () => {
  const row = thread();
  const started = Promise.withResolvers();
  const pending = Promise.withResolvers();

  const seen = observe(
    {
      list: async () => [structuredClone(row)],
      proofs: async () => {
        started.resolve();

        return pending.promise;
      },
    },
    { inspect: true },
  );

  await started.promise;
  row.queuedWork = "waiting";
  pending.resolve({ threadId: row.id, proofs: [proof(3)] });
  const report = await seen;
  assert.deepEqual(report.decisions, { changed: 1 });
  assert.equal(report.evidence.passed, 0);
});

test("check the whole roster before reading evidence from a duplicate row", async () => {
  const row = thread();
  let calls = 0;
  await assert.rejects(
    observe(
      {
        list: async (id) => (id ? [row] : [row, row]),
        proofs: async () => {
          calls++;

          return { threadId: row.id, proofs: [proof(3)] };
        },
      },
      { inspect: true },
    ),
  );
  assert.equal(calls, 0);
});

test("a quoted cancellation alongside an open obligation is never a mandate to continue", () => {
  const row = thread();
  row.work.archive.commitments[0].status = "cancelled";
  row.work.archive.commitments[0].referenceSeq = 5;
  assert.equal(decide(row).reason, "withdrawn");
});
