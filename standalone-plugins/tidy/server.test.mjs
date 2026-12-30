import assert from "node:assert/strict";
import { test } from "node:test";
import { createFakePluginHost, makeThreadResponse } from "@omnyo/plugin-sdk/testing";
import plugin, { transitionCoordinator } from "./server.ts";

const REASON = "The requested change is complete and verified.";

function work(ready = true, change = {}) {
  return {
    basis: "current-basis",
    revision: "current-revision",
    primary: {
      label: ready ? "ready-to-archive" : "open",
      reason: { code: "assessed", text: REASON },
    },
    activity: [],
    requiredInput: [],
    optionalInput: [],
    failures: [],
    waits: [],
    nextActors: [],
    assessment: {
      availability: "available",
      reason: REASON,
      sourceSeq: 10,
      suggestion: "omitted",
      noSuggestionReason: "No reply is needed.",
      waitingOn: null,
    },
    postponement: null,
    archive: { eligible: true, recommended: ready, reason: ready ? REASON : "More work remains." },
    ...change,
  };
}

async function fixture(t, items = [{ id: "done", work: work() }], environmentStatus = null) {
  const state = {
    threads: items.map((item) => makeThreadResponse({ status: "idle", ...item })),
    inputs: new Map(),
    maintenance: new Map(),
    listFailure: false,
    archiveFailure: new Set(),
    archived: [],
    guardCalls: [],
    workCalls: [],
    workFailure: false,
    predictionCalls: 0,
    nativeReads: 0,
    workspaceReads: [],
    workspaceStatus: null,
    projectReads: 0,
    projects: [],
    manualArchives: 0,
    listCalls: 0,
    idReads: [],
    subscriptions: [],
    listHold: null,
    listStarted: null,
  };

  const host = createFakePluginHost({
    pluginId: "tidy",
    sdk: {
      subscribe: (subscription) => {
        state.subscriptions.push(subscription);

        return () => {};
      },
      threads: {
        list: async ({ offset = 0, limit = 100, threadIds }) => {
          if (threadIds === undefined) state.listCalls += 1;
          else state.idReads.push(threadIds);

          if (state.listFailure) throw new Error("fixture list unavailable");

          const page = structuredClone(
            (threadIds === undefined
              ? state.threads.slice(offset, offset + limit)
              : state.threads.filter((thread) => threadIds.includes(thread.id))
            ).filter((thread) => thread.archivedAt === null),
          );

          state.listStarted?.();

          if (state.listHold !== null) await state.listHold;

          return page;
        },
        get: async ({ threadId }) => {
          const thread = state.threads.find((entry) => entry.id === threadId);

          if (!thread) throw Object.assign(new Error("not found"), { status: 404 });

          return thread;
        },
        events: {
          list: async ({ threadId, beforeSeq, limit }) =>
            [
              { seq: state.inputs.get(threadId) ?? 1, data: { initiator: "user" } },
              ...(state.maintenance.get(threadId) ?? []).map((seq) => ({
                seq,
                data: { initiator: "system", maintenance: "auto-compaction" },
              })),
            ]
              .filter((request) => beforeSeq === undefined || request.seq < Number(beforeSeq))
              .sort((left, right) => right.seq - left.seq)
              .slice(0, Number(limit ?? 100)),
        },
        experimental_publishWork: async (input) => {
          if (state.workFailure) throw new Error("work update unavailable");
          state.workCalls.push(input);

          return work(false);
        },
        experimental_archiveReady: async ({ threadId, basis }) => {
          state.guardCalls.push({ threadId, basis });
          const thread = state.threads.find((entry) => entry.id === threadId);

          if (
            !thread?.work?.archive.recommended ||
            thread.work.basis !== basis ||
            state.archiveFailure.has(threadId)
          )
            throw new Error("Work changed before archive");
          thread.archivedAt = Date.now();
          state.archived.push(threadId);

          return { ok: true, archivedThreadIds: [threadId] };
        },
        archive: async () => {
          state.manualArchives += 1;
          throw new Error("manual archive must not be called");
        },
        interactions: {
          list: async () => {
            state.nativeReads += 1;

            return [];
          },
        },
      },
      experimental_attention: {
        snapshot: async () => {
          state.nativeReads += 1;

          return { questions: [], callbacks: [] };
        },
      },
      plugins: {
        callRpc: async () => {
          state.predictionCalls += 1;
          throw new Error("No prediction reads should occur");
        },
      },
      projects: {
        list: async () => {
          state.projectReads += 1;

          return state.projects;
        },
      },
      environments: {
        status: async ({ environmentId }) => {
          state.workspaceReads.push(environmentId);

          if (state.workspaceStatus !== null) return state.workspaceStatus(environmentId);

          return (
            environmentStatus ?? {
              outcome: "unavailable",
              failure: { code: "fixture_workspace_offline" },
            }
          );
        },
      },
    },
  });

  await plugin(host.api);
  t.after(() => host.harness.lifecycle.dispose());

  return { state, host, rpc: (method, input = null) => host.harness.callRpc(method, input) };
}

test("contributes evidence-bearing completion reports without treating omission as completion", async (t) => {
  const { host } = await fixture(t);

  const instructions = host.harness.inspection.registrations.instructionProvider({
    threadId: "done",
    projectId: "project-test",
  });

  assert.ok(instructions);
  assert.doesNotMatch(instructions, /report_chat_outcome/u);
  assert.match(instructions, /Keep completion bookkeeping out of the visible reply/u);
  assert.doesNotMatch(instructions, /(?:Completed|Not ready):/u);
  assert.match(instructions, /readiness remains unassessed/u);
  assert.match(instructions, /honor their output format/u);
  assert.match(
    instructions,
    /Answers, investigations, reviews, recommendations, plans and drafts are informational/u,
  );
  assert.match(instructions, /Either informational work or an action can be ready to archive/u);
  assert.match(instructions, /Only the user can accept a narrower finish line/u);
  assert.match(
    instructions,
    /A plan, audit, draft, preparation step or handoff is complete only when that bounded deliverable is the user's requested outcome/u,
  );
  assert.match(
    instructions,
    /A provider refusal, partial trial, failed attempt, stopped run or delegated handoff leaves a larger requested outcome unfinished/u,
  );
  assert.match(instructions, /Match each requested outcome to its evidence/u);
  assert.doesNotMatch(instructions, /Glance|Owner installation/u);
  assert.match(instructions, /Continue recoverable work within existing authority/u);
  assert.match(instructions, /Do not retry indefinitely or invent a blocker for optional work/u);
  assert.ok(
    !instructions.includes(
      "Do not leave a completed plan, audit, draft, preparation step or bounded handoff open",
    ),
  );
  assert.ok(!instructions.includes("a final response without it is offered as Ready to archive"));
});

test("lists the canonical recommendation without prediction, native-attention or per-thread reads", async (t) => {
  const { state, rpc } = await fixture(t, [
    { id: "done", status: "active", work: work() },
    { id: "open", work: work(false) },
    { id: "unknown", work: null },
  ]);

  const result = await rpc("queue_get");
  assert.deepEqual(
    result.entries.map((entry) => entry.threadId),
    ["done"],
  );
  assert.equal(result.entries[0].reason, REASON);
  assert.match(result.error, /unavailable for 1 chat/u);
  assert.equal(state.predictionCalls, 0);
  assert.equal(state.nativeReads, 0);
  assert.equal(state.listCalls, 1);
});

test("optional input does not create a competing archive veto", async (t) => {
  const { rpc } = await fixture(t, [
    {
      id: "done",
      work: work(true, {
        optionalInput: [{ id: "optional", kind: "question", label: "Optional preference" }],
      }),
    },
  ]);

  assert.deepEqual((await rpc("ready_ids")).threadIds, ["done"]);
});

async function assertReadyIds(rpc, expected) {
  assert.deepEqual((await rpc("ready_ids")).threadIds, expected);
}

test("retains Not done across new input on older hosts until explicitly resumed", async (t) => {
  const { rpc, state, host } = await fixture(t);
  await rpc("ready_ids");
  assert.deepEqual(await rpc("dismiss", { threadId: "done" }), {
    threadId: "done",
    dismissed: true,
  });

  const checked = await host.harness.runCli(["check", "done", "--json"]);
  const result = JSON.parse(checked.stdout);
  assert.equal(result.ready, false);
  assert.equal(result.verdict.ready, false);
  assert.match(result.verdict.reason, /Not done/u);
  await assertReadyIds(rpc, []);
  state.threads[0].lastReadAt = Date.now();
  await assertReadyIds(rpc, []);
  state.inputs.set("done", 2);
  await assertReadyIds(rpc, []);
  state.workFailure = true;
  assert.equal((await host.harness.runCli(["resume", "done"])).exitCode, 1);
  await assertReadyIds(rpc, []);
  state.workFailure = false;
  assert.equal((await host.harness.runCli(["resume", "done"])).exitCode, 0);
  assert.equal(state.workCalls.at(-1).contribution.signals.postponement, null);
  await assertReadyIds(rpc, ["done"]);
});

test("only the user can resume suggestions from the chat menu", async (t) => {
  const { host, rpc } = await fixture(t);
  await rpc("dismiss", { threadId: "done" });
  await assert.rejects(
    host.harness.callRpc(
      "resume",
      { threadId: "done" },
      {
        experimental_caller: { kind: "plugin", pluginId: "fixture-plugin" },
      },
    ),
    /chat menu/,
  );
  await assertReadyIds(rpc, []);
  assert.deepEqual(await rpc("resume", { threadId: "done" }), { threadId: "done", resumed: true });
  await assertReadyIds(rpc, ["done"]);
});

test("an automatic compaction neither records nor clears Not done", async (t) => {
  const { rpc, state } = await fixture(t);
  await rpc("ready_ids");
  state.maintenance.set("done", [3]);
  await rpc("dismiss", { threadId: "done" });
  await assertReadyIds(rpc, []);
  state.maintenance.set("done", [3, 5]);
  await assertReadyIds(rpc, []);
  state.inputs.set("done", 7);
  await assertReadyIds(rpc, []);
});

test("dismissal publishes an Open work status for every sidebar client", async (t) => {
  const { rpc, state } = await fixture(t);
  await rpc("ready_ids");
  await rpc("dismiss", { threadId: "done" });
  assert.deepEqual(state.workCalls, [
    {
      threadId: "done",
      pluginId: "tidy",
      contribution: {
        kind: "signals",
        signals: {
          complete: true,
          validUntil: null,
          activity: [],
          waits: [],
          failures: [],
          postponement: {
            reason: "Marked Not done. Archive suggestions are paused until you resume them.",
            until: null,
            resumeActor: { kind: "user", id: null, label: "Resume archive suggestions" },
          },
        },
      },
    },
  ]);
});

test("a failed sidebar update leaves the suggestion available for retry", async (t) => {
  const { rpc, state } = await fixture(t);
  await rpc("ready_ids");
  state.workFailure = true;
  await assert.rejects(rpc("dismiss", { threadId: "done" }), /work update unavailable/);
  await assertReadyIds(rpc, ["done"]);
});

test("a new server snapshot removes readiness without waiting for a prediction cache", async (t) => {
  const { rpc, state } = await fixture(t);
  await assertReadyIds(rpc, ["done"]);
  state.threads[0].work = work(false, {
    primary: { label: "working", reason: { code: "owned-work", text: "Release job running" } },
    archive: { eligible: false, recommended: false, reason: "Release job running" },
  });
  await assertReadyIds(rpc, []);
});

test("keeps the last known list and reports it while the shared snapshot cannot be read", async (t) => {
  const { rpc, state, host } = await fixture(t);
  const before = await rpc("ready_ids");
  assert.deepEqual(before.threadIds, ["done"]);
  assert.equal(before.stale, false);
  state.listFailure = true;
  const queue = await rpc("queue_get");
  assert.deepEqual(
    queue.entries.map((entry) => entry.threadId),
    ["done"],
  );
  assert.match(queue.error, /could not be read .*last known list/u);
  const failed = await rpc("ready_ids");
  assert.deepEqual(failed.threadIds, ["done"]);
  assert.equal(failed.stale, true);
  assert.deepEqual(host.harness.realtimeSignals.at(-1).payload.threadIds, ["done"]);
  assert.equal(host.harness.realtimeSignals.at(-1).payload.stale, true);

  state.listFailure = false;
  assert.equal((await rpc("ready_ids")).stale, false);
  assert.equal((await rpc("queue_get")).error, null);
});

test("does not offer anything when the first read fails, and says so", async (t) => {
  const { rpc, state } = await fixture(t);
  state.listFailure = true;
  const queue = await rpc("queue_get");
  assert.deepEqual(queue.entries, []);
  assert.match(queue.error, /could not be read/u);
});

function changeCallback(state) {
  const changed = state.subscriptions.find(
    (subscription) => subscription.event === "thread:changed",
  );

  assert.ok(changed);

  return changed.callback;
}

async function startReadiness(t, host, state) {
  const service = host.harness.runService("readiness");
  t.after(async () => {
    service.controller.abort();
    await service.done;
  });

  if (state) await settled(() => state.listCalls === 1);
}

function holdNextList(state) {
  let release;
  state.listHold = new Promise((resolve) => {
    release = resolve;
  });

  const started = new Promise((resolve) => {
    state.listStarted = resolve;
  });

  return { release, started };
}

function signalCount(host) {
  return host.harness.realtimeSignals.at(-1)?.payload.threadIds.length;
}

async function settled(condition) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }

  assert.fail("The change did not settle");
}

test("rereads only a changed chat and publishes its new recommendation", async (t) => {
  const { state, host } = await fixture(t, [
    { id: "done", work: work() },
    { id: "later", work: work(false) },
  ]);

  await startReadiness(t, host, state);
  await settled(() => state.subscriptions.length >= 2);
  await settled(() => signalCount(host) === 1);

  state.threads[1].work = work();
  changeCallback(state)({ id: "later", changes: ["work-changed"] });
  await settled(() => signalCount(host) === 2);

  assert.equal(state.listCalls, 1);
  assert.deepEqual(state.idReads, [["later"]]);
});

for (const change of ["queue-changed", "interactions-changed"]) {
  test(`rereads a chat after ${change}`, async (t) => {
    const { state, host } = await fixture(t);
    await startReadiness(t, host, state);
    await settled(() => signalCount(host) === 1);

    state.threads[0].work = work(false);
    changeCallback(state)({ id: "done", changes: [change] });
    await settled(() => signalCount(host) === 0);
    assert.equal(state.listCalls, 1);
  });
}

test("a periodic full read heals a change that was never announced", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const { state, host } = await fixture(t);
  await startReadiness(t, host, state);
  await settled(() => signalCount(host) === 1);

  state.threads[0].work = work(false);
  t.mock.timers.tick(5 * 60_000);
  await settled(() => signalCount(host) === 0);
  assert.equal(state.listCalls, 2);
});

test("a stream of changes on one chat cannot hold back another chat's recommendation", async (t) => {
  const { rpc, state, host } = await fixture(t, [
    { id: "done", work: work(false) },
    { id: "noisy", status: "active", work: work(false) },
  ]);

  await startReadiness(t, host, state);

  const callback = changeCallback(state);
  state.listStarted = () => callback({ id: "noisy", changes: ["work-changed"] });
  state.threads[0].work = work();

  const ready = await rpc("ready_ids");
  state.listStarted = null;
  assert.deepEqual(ready.threadIds, ["done"]);
});

test("a change during a full read keeps a removed chat out of the applied snapshot", async (t) => {
  const { state, host, rpc } = await fixture(t, [{ id: "done", work: work(false) }]);
  await startReadiness(t, host, state);

  const { release, started } = holdNextList(state);

  state.threads[0].work = work();
  const pending = rpc("ready_ids");
  await started;
  state.listStarted = null;
  state.threads[0].work = work(false);
  state.listHold = null;
  changeCallback(state)({ id: "done", changes: ["status-changed"] });
  release();
  assert.deepEqual((await pending).threadIds, []);
});

test("returns only the server-recorded wait without parsing a model waitingOn string", async (t) => {
  const { rpc } = await fixture(t, [
    {
      id: "review",
      work: work(false, {
        primary: {
          label: "waiting",
          reason: { code: "external-wait", text: "Waiting for App Store review" },
        },
      }),
    },
  ]);

  assert.deepEqual((await rpc("ready_ids")).waiting, [
    { threadId: "review", on: "Waiting for App Store review" },
  ]);
});

test("lists a chat the server labels External and ignores an unclassified waitingOn", async (t) => {
  const assessment = { ...work().assessment, waitingOn: "App Store review" };

  const { rpc } = await fixture(t, [
    {
      id: "review",
      work: work(false, {
        primary: {
          label: "external",
          reason: { code: "predicted-external-wait", text: "Waiting on App Store review" },
        },
        assessment,
      }),
    },
    { id: "stale", work: work(false, { assessment }) },
  ]);

  assert.deepEqual((await rpc("ready_ids")).waiting, [
    { threadId: "review", on: "Waiting on App Store review" },
  ]);
});

test("uses the core guard with the current basis and preserves deliberate manual archiving", async (t) => {
  const { rpc, state } = await fixture(t);
  assert.deepEqual(await rpc("archive", { threadIds: ["done"] }), { archived: 1, failures: [] });
  assert.deepEqual(state.guardCalls, [{ threadId: "done", basis: "current-basis" }]);
  assert.equal(state.manualArchives, 0);
});

test("reports a race rejected by the core archive guard without using a manual archive fallback", async (t) => {
  const { rpc, state } = await fixture(t);
  state.archiveFailure.add("done");
  const result = await rpc("archive", { threadIds: ["done"] });
  assert.equal(result.archived, 0);
  assert.match(result.failures[0].message, /Work changed/u);
  assert.equal(state.manualArchives, 0);
});

test("does not archive a dismissed, shelved or hidden chat", async (t) => {
  const { rpc, state } = await fixture(t, [
    { id: "done", work: work() },
    { id: "shelf", shelvedAt: 20, work: work() },
    { id: "hidden", visibility: "hidden", work: work() },
  ]);

  await rpc("dismiss", { threadId: "done" });
  const result = await rpc("archive", { threadIds: ["done", "shelf", "hidden"] });
  assert.equal(result.archived, 0);
  assert.equal(result.failures.length, 3);
  assert.equal(state.guardCalls.length, 0);
});

test("keeps workspace notes advisory while the core guard owns eligibility", async (t) => {
  const { rpc } = await fixture(t, [{ id: "done", environmentId: "fixture-env", work: work() }]);
  const queue = await rpc("queue_get");
  assert.equal(queue.entries.length, 1);
  assert.equal(queue.entries[0].caveats[0].code, "workspace-unreadable");
  assert.equal((await rpc("archive", { threadIds: ["done"] })).archived, 1);
});

test("check lists shared-checkout changes as advisory notes, not as unfinished work", async (t) => {
  const { host } = await fixture(t, [{ id: "done", environmentId: "fixture-env", work: work() }], {
    outcome: "available",
    workspace: {
      workingTree: { hasUncommittedChanges: true, files: ["a.ts", "b.ts"] },
      mergeBase: null,
    },
  });

  const result = await host.harness.runCli(["check", "done"]);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Ready to archive: /u);
  assert.match(
    result.stdout,
    /Workspace notes \(advisory; they never block readiness and may belong to other chats\):\n {2}- 2 uncommitted files in the workspace/u,
  );
});

test("check distinguishes an unassessed chat from a known outstanding request", async (t) => {
  const { host } = await fixture(t, [
    { id: "open", work: work(false) },
    {
      id: "unknown",
      work: work(false, {
        primary: {
          label: "open",
          reason: { code: "assessment-skipped", text: "Evidence unavailable." },
        },
        assessment: { ...work().assessment, availability: "skipped" },
        archive: { eligible: true, recommended: false, reason: "Evidence unavailable." },
      }),
    },
  ]);

  assert.match((await host.harness.runCli(["check", "open"])).stdout, /Open: More work remains/u);
  assert.match(
    (await host.harness.runCli(["check", "unknown"])).stdout,
    /Unassessed: Evidence unavailable/u,
  );
});

test("check explains its own running turn and the recorded assessment", async (t) => {
  const { host } = await fixture(t, [
    {
      id: "running",
      status: "active",
      work: work(false, {
        primary: {
          label: "working",
          reason: { code: "owned-work", text: "The agent is working." },
        },
        activity: [
          {
            id: "turn:running",
            kind: "turn",
            label: "The agent is working.",
            phase: "running",
            actor: { kind: "agent", id: "running", label: "Agent" },
          },
        ],
        assessment: {
          ...work().assessment,
          availability: "failed",
          reason: "Predictions need fresh included Codex allowance.",
        },
        archive: {
          eligible: false,
          recommended: false,
          reason: "The chat still has unresolved work.",
        },
      }),
    },
  ]);

  const result = await host.harness.runCli(["check", "."], { threadId: "running" });
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Not ready to archive: The agent is working\./u);
  assert.doesNotMatch(result.stdout, /unresolved work/u);
  assert.equal(result.stdout.match(/The agent is working/gu).length, 1);
  assert.match(result.stdout, /inside this chat's own turn/u);
  assert.match(result.stdout, /Completion assessment: failed\. Predictions need fresh/u);
});

test("a newer work change prevents an older list response from restoring readiness", async (t) => {
  const { rpc, state, host } = await fixture(t);
  await startReadiness(t, host);
  await assertReadyIds(rpc, ["done"]);
  const { release, started } = holdNextList(state);

  const stale = rpc("queue_get");
  await started;
  state.threads[0].work = work(false, {
    primary: { label: "working", reason: { code: "owned-work", text: "A new job is running" } },
    archive: { eligible: false, recommended: false, reason: "A new job is running" },
  });

  changeCallback(state)({ id: "done", changes: ["work-changed"] });
  release();
  const result = await stale;
  assert.deepEqual(result.entries, []);
  await assertReadyIds(rpc, []);
});

async function settle() {
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
}

async function openProposals(host) {
  return host.api.storage.kv.list("archive-proposal:");
}

test("one pinned approval archives only the reviewed, unchanged chats in the project", async (t) => {
  const { host, state, rpc } = await fixture(t, [
    { id: "source", title: "Coordinator", work: work(false) },
    { id: "first", title: "First", work: work() },
    { id: "second", title: "Second", work: work() },
    { id: "changed", title: "Changed", work: work() },
    { id: "elsewhere", projectId: "other", work: work() },
  ]);

  const proposal = await host.harness.runCli(["propose", "--json"], { threadId: "source" });
  assert.equal(proposal.exitCode, 0);
  const { threadIds, pinned } = JSON.parse(proposal.stdout);
  assert.deepEqual(new Set(threadIds), new Set(["first", "second", "changed"]));
  assert.equal(pinned, true);
  assert.deepEqual(state.archived, []);

  const [pending] = host.harness.pendingInteractions;
  assert.equal(host.harness.pendingInteractions.length, 1);
  assert.equal(pending.threadId, "source");
  assert.equal(pending.rendererId, "archive-approval");
  assert.equal(pending.title, "Archive 3 ready chats");
  assert.deepEqual(new Set(pending.payload.threadIds), new Set(threadIds));
  assert.equal(pending.presentation.label.pending, "Archive 3 ready chats");
  assert.ok(pending.timeoutMs <= 7 * 24 * 60 * 60 * 1000);
  assert.ok(pending.timeoutMs > 7 * 24 * 60 * 60 * 1000 - 60_000);

  const { chats } = await rpc("archive_review", {
    sourceThreadId: "source",
    threadIds: [...threadIds, "elsewhere", "source"],
  });

  assert.deepEqual(
    chats.slice(-2).map(({ state }) => state),
    ["unavailable", "unavailable"],
  );

  const reviewed = chats
    .filter(({ basis }) => basis !== null)
    .map(({ threadId, title, basis }) => ({ threadId, title, basis }));

  const input = { sourceThreadId: "source", reviewed };

  await assert.rejects(
    host.harness.callRpc("archive_approval", input, {
      experimental_caller: { kind: "plugin", pluginId: "fixture-plugin" },
    }),
    /Approve this archive from the approval above the composer/u,
  );
  assert.deepEqual(state.archived, []);

  state.threads.find(({ id }) => id === "changed").work = work(true, { basis: "different-turn" });
  const approval = await rpc("archive_approval", input);
  assert.equal(approval.archived, 2);
  assert.deepEqual(new Set(state.archived), new Set(["first", "second"]));
  assert.deepEqual(
    approval.failures.map(({ threadId }) => threadId),
    ["changed"],
  );
  assert.equal(state.guardCalls.length, 2);
  await rpc("ready_ids");
  await settle();
  assert.equal(host.harness.pendingInteractions.length, 1);
  assert.equal((await openProposals(host)).length, 1);

  assert.deepEqual(
    await pending.describeSubmission({
      archived: 2,
      failures: [{ threadId: "changed", message: "This chat changed since it was reviewed." }],
    }),
    {
      title: "Archived 2 of 3 chats",
      detail: "- Changed: This chat changed since it was reviewed.",
    },
  );
  assert.deepEqual(await pending.describeSubmission({ archived: 0, failures: [] }), {
    title: "Already archived",
  });

  host.harness.submitInteraction(pending.id, approval);
  await settle();
  assert.deepEqual(await openProposals(host), []);
  assert.equal((await rpc("archive_approval", input)).archived, 0);
  assert.deepEqual(
    (
      await rpc("archive_review", { sourceThreadId: "source", threadIds: ["first", "second"] })
    ).chats.map(({ state }) => state),
    ["archived", "archived"],
  );
});

async function proposeSetup(t, extra = [{ id: "first", work: work() }]) {
  const result = await fixture(t, [{ id: "source", work: work(false) }, ...extra]);
  await result.host.harness.runCli(["propose"], { threadId: "source" });

  return result;
}

async function assertProposalWithdrawn(host) {
  await settle();
  assert.deepEqual(host.harness.pendingInteractions, []);
  assert.deepEqual(await openProposals(host), []);
}

test("propose tells the agent the approval is pinned and never pastes a directive", async (t) => {
  const { host } = await fixture(t, [
    { id: "source", work: work(false) },
    { id: "first", title: "First", work: work() },
  ]);

  const first = await host.harness.runCli(["propose"], { threadId: "source" });
  assert.equal(first.exitCode, 0);
  assert.match(first.stdout, /Pinned an approval to archive 1 chat above the owner's composer/u);
  assert.match(first.stdout, /Do not paste a directive/u);
  assert.doesNotMatch(first.stdout, /::archive-chats/u);

  const again = await host.harness.runCli(["propose"], { threadId: "source" });
  assert.match(again.stdout, /already pinned/u);
  assert.equal(host.harness.pendingInteractions.length, 1);
  assert.equal(host.harness.pendingInteractions[0].title, "Archive 1 ready chat");
});

test("withdraws the pinned approval once no listed chat is still ready", async (t) => {
  const { host, state, rpc } = await proposeSetup(t, [
    { id: "first", work: work() },
    { id: "second", work: work() },
  ]);

  state.threads.find(({ id }) => id === "first").work = work(false);
  await rpc("ready_ids");
  await settle();
  assert.equal(host.harness.pendingInteractions.length, 1);

  state.threads.find(({ id }) => id === "second").archivedAt = Date.now();
  await rpc("ready_ids");
  await assertProposalWithdrawn(host);
});

test("Not now settles the approval without archiving", async (t) => {
  const { host, state } = await proposeSetup(t);
  host.harness.cancelInteraction(host.harness.pendingInteractions[0].id);
  await settle();
  assert.deepEqual(await openProposals(host), []);
  assert.deepEqual(state.archived, []);
});

test("archiving the source chat withdraws its approval", async (t) => {
  const { host, state } = await proposeSetup(t);
  const source = state.threads.find(({ id }) => id === "source");
  await host.harness.emitThreadEvent("thread.archived", { thread: source });
  await assertProposalWithdrawn(host);
});

test("re-pins an interrupted approval after the plugin restarts", async (t) => {
  const { host } = await proposeSetup(t);
  const restarted = await host.harness.lifecycle.reload(plugin);
  t.after(() => restarted.harness.lifecycle.dispose());
  assert.equal((await openProposals(restarted)).length, 1);
  assert.deepEqual(restarted.harness.pendingInteractions, []);

  await startReadiness(t, restarted);
  await settle();
  assert.equal(restarted.harness.pendingInteractions.length, 1);
  assert.equal(restarted.harness.pendingInteractions[0].threadId, "source");
  assert.deepEqual(restarted.harness.pendingInteractions[0].payload, { threadIds: ["first"] });
});

test("an approval being answered stays pinned while its chats leave Ready", async (t) => {
  const { host, state, rpc } = await proposeSetup(t, [
    { id: "first", title: "First", work: work() },
  ]);

  const approval = await rpc("archive_approval", {
    sourceThreadId: "source",
    reviewed: [{ threadId: "first", title: "First", basis: "current-basis" }],
  });

  assert.equal(approval.archived, 1);
  assert.deepEqual(state.archived, ["first"]);
  await rpc("ready_ids");
  await settle();
  assert.equal(host.harness.pendingInteractions.length, 1);
});

test("clears sticky approving state after approval RPC fails so later unready chats withdraw", async (t) => {
  const { host, state, rpc } = await proposeSetup(t, [
    { id: "first", title: "First", work: work() },
  ]);

  state.archiveFailure.add("first");

  const approval = await rpc("archive_approval", {
    sourceThreadId: "source",
    reviewed: [{ threadId: "first", title: "First", basis: "current-basis" }],
  });

  assert.equal(approval.archived, 0);
  assert.equal(approval.failures.length, 1);

  state.threads.find(({ id }) => id === "first").work = work(false);
  await rpc("ready_ids");
  await assertProposalWithdrawn(host);
});

test("a work change during retry-wait clears the pending retry timer and heals immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { state, host } = await fixture(t);
  state.listFailure = true;

  await startReadiness(t, host);
  await settled(() => host.harness.realtimeSignals.at(-1)?.payload.stale === true);

  state.listFailure = false;
  changeCallback(state)({ id: "done", changes: ["work-changed"] });
  await settled(() => host.harness.realtimeSignals.at(-1)?.payload.stale === false);
  assert.equal(state.listCalls, 2);

  state.listFailure = true;
  t.mock.timers.tick(30_000);
  await settle();
  assert.equal(state.listCalls, 2);
});

test("transitionCoordinator clears retry timer on every exit from retry-wait", () => {
  const timerA = { id: "timer-a" };
  const timerB = { id: "timer-b" };
  const cleared = [];
  let nextTimer = timerA;

  const runtime = {
    startRetry: () => nextTimer,
    clearRetry: (timer) => cleared.push(timer),
  };

  let resolved = false;

  const draining = transitionCoordinator(
    { kind: "idle" },
    { type: "REQUEST_FULL", waiter: () => (resolved = true) },
    runtime,
  );

  assert.equal(draining.state.kind, "draining");
  assert.equal(draining.startDrain, true);

  const inWait = transitionCoordinator(
    draining.state,
    { type: "BATCH_ERR", full: true, ids: ["a"] },
    runtime,
  );

  assert.equal(inWait.state.kind, "retry-wait");
  assert.equal(inWait.state.timer, timerA);
  assert.deepEqual(inWait.resolveWaiters.length, 1);
  inWait.resolveWaiters[0]();
  assert.equal(resolved, true);

  const exitedByChange = transitionCoordinator(
    inWait.state,
    { type: "MARK_CHANGED", threadId: "b" },
    runtime,
  );

  assert.equal(exitedByChange.state.kind, "draining");
  assert.equal(exitedByChange.startDrain, true);
  assert.equal(exitedByChange.state.queued.ids.has("a"), true);
  assert.equal(exitedByChange.state.queued.ids.has("b"), true);
  assert.deepEqual(cleared, [timerA]);

  nextTimer = timerB;

  const inWaitTwo = transitionCoordinator(
    { kind: "draining", queued: { full: false, ids: new Set(), waiters: [] } },
    { type: "BATCH_ERR", full: false, ids: ["x"] },
    runtime,
  );

  const exitedByFull = transitionCoordinator(inWaitTwo.state, { type: "REQUEST_FULL" }, runtime);
  assert.equal(exitedByFull.state.kind, "draining");
  assert.equal(exitedByFull.startDrain, true);

  const exitedByRetry = transitionCoordinator(inWaitTwo.state, { type: "RETRY_FIRED" }, runtime);
  assert.equal(exitedByRetry.state.kind, "draining");
  assert.equal(exitedByRetry.startDrain, true);

  const exitedByDispose = transitionCoordinator(inWaitTwo.state, { type: "DISPOSE" }, runtime);
  assert.equal(exitedByDispose.state.kind, "disposed");
  assert.deepEqual(cleared, [timerA, timerB, timerB, timerB]);

  const afterDispose = transitionCoordinator(
    exitedByDispose.state,
    { type: "MARK_CHANGED", threadId: "c" },
    runtime,
  );

  assert.equal(afterDispose.state.kind, "disposed");
  assert.equal(afterDispose.startDrain, false);
});

test("populates summary from assessment recap, strips agent attribution noise, and adds ready approval details", async (t) => {
  const { rpc, host } = await fixture(t, [
    { id: "source", work: work(false) },
    {
      id: "clean",
      title: "Clean release",
      work: work(true, {
        primary: {
          label: "ready-to-archive",
          reason: {
            code: "assessed-complete",
            text: "Live on web and macOS. (reported by the agent)",
          },
        },
        assessment: {
          ...work().assessment,
          recap: "  Shipped Sentry overhaul across web and desktop  ",
        },
      }),
    },
  ]);

  const queue = await rpc("queue_get");
  assert.equal(queue.entries.length, 1);
  assert.equal(queue.entries[0].summary, "Shipped Sentry overhaul across web and desktop");
  assert.equal(queue.entries[0].reason, "Live on web and macOS.");

  const shown = await rpc("entry_get", { threadId: "clean" });
  assert.equal(shown.entry?.summary, "Shipped Sentry overhaul across web and desktop");
  assert.equal(shown.entry?.reason, "Live on web and macOS.");

  const cliList = await host.harness.runCli(["list"]);
  assert.match(
    cliList.stdout,
    /Shipped Sentry overhaul across web and desktop\n {2}Live on web and macOS\./u,
  );

  const review = await rpc("archive_review", {
    sourceThreadId: "source",
    threadIds: ["clean"],
  });

  assert.equal(review.chats[0]?.state, "ready");
  assert.equal(review.chats[0]?.detail, "Shipped Sentry overhaul across web and desktop");
});

test("queue overlaps project and bounded unique workspace reads without reordering chats", async (t) => {
  const environments = ["a", "b", "a", null, "c", "d", "e"];

  const items = environments.map((environmentId, index) => ({
    id: `chat-${index}`,
    environmentId,
    updatedAt: 10 - index,
    work: work(),
  }));

  const { state, rpc } = await fixture(t, items);
  const projects = Promise.withResolvers();
  const gates = new Map(["a", "b", "c", "d", "e"].map((id) => [id, Promise.withResolvers()]));
  state.projects = projects.promise;
  state.workspaceStatus = (id) => gates.get(id).promise;

  const pending = rpc("queue_get");
  await settled(() => state.projectReads === 1 && state.workspaceReads.length >= 4);
  assert.deepEqual(state.workspaceReads, ["a", "b", "c", "d"]);
  gates.get("b").reject(new Error("offline-b"));
  await settled(() => state.workspaceReads.length === 5);
  assert.deepEqual(state.workspaceReads, ["a", "b", "c", "d", "e"]);

  for (const id of ["e", "d", "c", "a"]) {
    gates.get(id).resolve({ outcome: "unavailable", failure: { code: "offline-" + id } });
  }

  projects.resolve([{ id: "project-1", name: "Example" }]);

  const queue = await pending;
  assert.equal(queue.error, null);
  assert.deepEqual(
    queue.entries.map((entry) => entry.threadId),
    items.map((item) => item.id),
  );
  assert.deepEqual(state.workspaceReads, ["a", "b", "c", "d", "e"]);

  for (const [index, entry] of queue.entries.entries()) {
    const id = environments[index];
    assert.equal(entry.projectName, "Example");
    assert.deepEqual(
      entry.caveats,
      id === null
        ? []
        : [
            {
              code: "workspace-unreadable",
              text: `the workspace state could not be read (offline-${id})`,
            },
          ],
    );
  }
});

test("project lookup failure rejects the queue and stops pending workspace reads", async (t) => {
  const items = ["a", "b", "c", "d", "e"].map((id) => ({ id, environmentId: id, work: work() }));
  const { state, rpc } = await fixture(t, items);
  const projects = Promise.withResolvers();
  const workspace = Promise.withResolvers();
  state.projects = projects.promise;
  state.workspaceStatus = () => workspace.promise;

  const pending = rpc("queue_get");
  await settled(() => state.projectReads === 1 && state.workspaceReads.length >= 4);
  projects.reject(new Error("projects unavailable"));
  await assert.rejects(pending, /projects unavailable/u);
  workspace.resolve({ outcome: "unavailable", failure: { code: "offline" } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(state.workspaceReads, ["a", "b", "c", "d"]);
});

test("text skips workspace details and project selection precedes the queue limit", async (t) => {
  const others = Array.from({ length: 100 }, (_, i) => ({
    id: "other-" + i,
    environmentId: "env-" + i,
    projectId: "other",
    updatedAt: 20 + i,
    work: work(),
  }));

  const { host, state, rpc } = await fixture(t, [
    ...others,
    { id: "target", environmentId: "chosen", projectId: "wanted", updatedAt: 10, work: work() },
    { id: "second", environmentId: "chosen", projectId: "wanted", updatedAt: 9, work: work() },
  ]);

  const run = (args) => host.harness.runCli(args);
  assert.match((await run(["list"])).stdout, /2 more not shown/u);
  const filtered = await run(["list", "--project=wanted"]);
  assert.match(filtered.stdout, /\[target\]/u);
  assert.doesNotMatch(filtered.stdout, /more not shown|other-/u);
  assert.match((await run(["show", "target"])).stdout, /\[target\]/u);
  assert.equal(state.projectReads, 0);
  assert.deepEqual(state.workspaceReads, []);
  const queue = JSON.parse((await run(["list", "--json", "--project", "wanted"])).stdout);
  assert.equal(queue.omitted, 0);
  assert.deepEqual(
    queue.entries.map((e) => e.threadId),
    ["target", "second"],
  );
  assert.equal(queue.entries[0].caveats[0].code, "workspace-unreadable");
  assert.deepEqual(state.workspaceReads, ["chosen"]);
  assert.equal(state.projectReads, 1);
  const all = await rpc("queue_get");
  assert.equal(all.omitted, 2);
  assert.equal(all.entries.length, 100);
  assert.equal(state.workspaceReads.length, 101);
});
