import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { analyzeHistory } from "./history.mjs";

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE threads (id, project_id, provider_id, environment_id, created_at);
    CREATE TABLE environments (id, host_id);
    CREATE TABLE thread_failures (thread_id, created_at,error_code);
    CREATE TABLE thread_search_segments(thread_id,source_kind,text,created_at,source_seq);
    CREATE TABLE events (id, type, item_kind, created_at, thread_id, turn_id, sequence, environment_id, data);
    CREATE INDEX events_completed_item_truncation_idx ON events(item_kind, created_at, id)
      WHERE type = 'item/completed';
    INSERT INTO environments VALUES ('a','private-machine'), ('b','private-worker');
    INSERT INTO threads VALUES ('one','private-project','private-provider','a',1),
      ('two','private-other','private-second','a',1);
    INSERT INTO thread_failures VALUES ('one',1,'host_daemon_restarted'), ('one',2,'usageLimitExceeded'), ('two',100,'unknown');
    INSERT INTO thread_search_segments VALUES ('one','assistant_message','private-reply',1,1),('one','user_message','Still broken private-prompt',2,2),('two','user_message','Still broken',3,1);
  `);
  let id = 0;
  const statement = db.prepare("INSERT INTO events VALUES (?,?,?,?,?,?,?,?,?)");

  const add = (item, overrides = {}) => {
    const {
      type = "item/completed",
      kind = "toolCall",
      time = 1,
      thread = "one",
      turn = "turn",
      environment = null,
      sequence,
      data,
    } = overrides;

    id++;
    statement.run(
      id,
      type,
      kind,
      time,
      thread,
      turn,
      sequence ?? id,
      environment,
      data ?? JSON.stringify({ item: { status: "failed", ...item } }),
    );
  };

  return { add, read: (options) => analyzeHistory(db, 100, options) };
}

function scratch(request, error) {
  return { tool: "ManagedScratch", arguments: { request }, error };
}

test("classifies input and diagnostic together, with independent overlapping signals", (t) => {
  const { add, read } = fixture(t);

  const allocate = (storage, error) =>
    add(scratch({ action: "allocate", storage }, error));

  allocate(
    { expectedOutputs: ["relative"], restoreInputs: [{ sha256: "bad" }] },
    "expectedOutputs must be absolute, invalid restoreInputs",
  );
  allocate(
    {
      expectedOutputs: ["/out", "D:\\out"],
      restoreInputs: [{ sha256: "a".repeat(64) }],
    },
    "expectedOutputs must be absolute, invalid restoreInputs",
  );
  allocate({ expectedOutputs: ["relative"] }, "Storage admission denied");
  add(scratch({ action: "release" }, "snapshotDigest required"));
  add(
    scratch(
      { action: "release", snapshotDigest: null },
      "snapshotDigest invalid",
    ),
  );
  add(scratch({ action: "release", revision: 1 }, "allocation changed"));
  add(scratch({ action: "inspect" }, "allocation changed"));

  const glance = (input, result) =>
    add({ tool: "glance_set", arguments: input, result });

  glance(
    { proof: [{ kind: "reproduced" }] },
    "Reproduced proof names the command",
  );
  glance(
    { proof: [{ kind: "inspected" }] },
    "Reproduced proof names the command",
  );

  for (const length of [300, 301]) {
    glance({ proof: [{ command: "a".repeat(length) }] }, "command exceeds 300");
  }

  glance({ deliverables: [{ href: "invalid:" }] }, "invalid href");

  const report = (input, error) =>
    add({ tool: "report_chat_outcome", arguments: input, error });

  report({}, "report required");

  for (const length of [400, 401]) {
    report(
      { report: { status: "open", blocker: "a".repeat(length), next: "wait" } },
      "report exceeds 400",
    );
  }

  const lookup = (result) =>
    add({ tool: "omnyo_lookup", status: "completed", result });

  lookup(JSON.stringify({ status: "ambiguous" }));
  lookup({ status: "found", text: "ambiguous" });
  lookup("ambiguous");
  const { signals } = read();

  const extras = {
    "scratch-access": "does not own or consume the allocation",
    "scratch-namespace": "namespace identity changed",
    "scratch-repository": "contains a repository",
    "scratch-scan-bound": "metadata scan exceeded",
    "scratch-keeper-missing": "account for every declared retained output",
    "scratch-keeper-inside": "must already live outside",
    "scratch-keeper-limit": "content inspection bound",
    "scratch-keeper-symlink": "cannot contain symbolic links",
    "report-inactive": "No active chat turn for this report",
  };

  assert.equal(Object.keys(signals).length, 11 + Object.keys(extras).length);

  for (const [name, error] of Object.entries(extras)) {
    assert.equal(signals[name].count, 0);

    if (name === "report-inactive") report({}, error);
    else if (name === "scratch-namespace") allocate({}, error);
    else add(scratch({ id: "same", action: "release" }, error));
  }

  for (const [key, value] of Object.entries(read().signals))
    assert.equal(value.count, 1, key);
  assert.equal(signals["lookup-ambiguous"].sameTurnSuccesses, 0);
});

test("recognizes current limits and ignores similar tools on unrelated bridges", (t) => {
  const { add, read } = fixture(t);

  for (const tool of [
    "mcp__omnyo-bridge__report_chat_outcome",
    "mcp__other__report_chat_outcome",
  ]) {
    add({
      tool,
      error: "report.evidence maximum 140",
      arguments: {
        report: {
          status: "complete",
          outcome: "ok",
          evidence: "a".repeat(141),
        },
      },
    });
    add({
      tool,
      error: "report.blocker maximum 160",
      arguments: {
        report: { status: "open", blocker: "b".repeat(161), next: "wait" },
      },
    });
    add({
      tool,
      error: "report.kind required",
      arguments: {
        report: { status: "complete", outcome: "ok", evidence: "ok" },
      },
    });
  }

  const { signals } = read();
  assert.equal(signals["report-long"].count, 2);
  assert.equal(signals["report-shape"].count, 1);
});

test("orders allocation evidence by owner chat, id and sequence without exporting private state", (t) => {
  const { add, read } = fixture(t);
  const id = "private-id";

  const observation = (sequence, revision) =>
    add(
      {
        ...scratch({ action: "inspect", id }),
        status: "completed",
        result: JSON.stringify({
          allocations: [{ id, revision, ownerThreadId: "one", snapshot: null }],
        }),
      },
      { sequence },
    );

  observation(12, 4);
  observation(2, 3);
  add(
    scratch(
      { id, action: "release", revision: 3, snapshotDigest: null },
      "allocation changed",
    ),
    { sequence: 5 },
  );
  add(
    scratch(
      { id, action: "inspect" },
      "does not own or consume the allocation",
    ),
    { sequence: 6 },
  );
  add(
    scratch(
      { id, action: "inspect" },
      "does not own or consume the allocation",
    ),
    { sequence: 8, thread: "two" },
  );
  const summary = read();
  assert.deepEqual(summary.scratch, {
    earlierOwner: 1,
    laterObservation: 1,
    staleAgainstPrior: 0,
    differingNextInspection: 1,
  });
  assert.doesNotMatch(JSON.stringify(summary), /private-/);
});

test("uses thread sequence, turn, server, original tool and scratch action for later success", (t) => {
  const { add, read } = fixture(t);
  const failure = scratch({ action: "release" }, "allocation changed");
  const success = { ...scratch({ action: "release" }), status: "completed" };
  add(failure, { sequence: 10 });
  add(success, { sequence: 9 });
  add(success, { sequence: 11, turn: "new" });
  add(success, { sequence: 12, thread: "two", environment: "b" });
  add({ ...success, server: "private-server" }, { sequence: 13 });
  add(
    { ...scratch({ action: "allocate" }), status: "completed" },
    { sequence: 14 },
  );
  add({ tool: "private-tool" });
  add({ tool: "private-unrelated", status: "completed" });
  add({ tool: "private-unrelated" }, { turn: null });
  add({ tool: "private-unrelated", status: "completed" }, { turn: null });
  const result = read();
  assert.equal(result.signals["scratch-stale"].sameTurnSuccesses, 0);
  assert.equal(result.tools.other.sameTurnSuccesses, 0);
  assert.deepEqual(result.coverage, {
    threads: 2,
    projects: 2,
    providers: 2,
    machines: 2,
  });
  add(success, { sequence: 15 });
  add(success, { sequence: 16 });
  const after = read();
  assert.equal(after.tools.ManagedScratch.sameTurnSuccesses, 1);
  assert.equal(after.signals["scratch-stale"].sameTurnSuccesses, 1);
});

test("optional shell scan counts only failing commands and keeps private inputs out", (t) => {
  const { add, read } = fixture(t);

  const base = {
    command: "omnyo callback list --self --json",
    aggregatedOutput: "unknown command list private-example",
    status: "completed",
  };

  const kind = "commandExecution";
  add({ ...base, exitCode: 1 }, { kind });
  add({ ...base, exitCode: 0 }, { kind });
  add(
    {
      ...base,
      status: "denied",
      command: "private-command",
      aggregatedOutput: "Permission denied",
    },
    { kind },
  );
  add({ ...base, exitCode: 2 }, { kind, time: 100 });
  add({}, { kind, data: "invalid" });
  assert.equal(read().commands, undefined);
  const result = read({ commands: true });
  assert.equal(result.toolCalls, 0);
  assert.equal(result.commands.total, 4);
  assert.equal(result.commands.nonzeroOrFailed, 2);
  assert.equal(result.commands.matched, 2);
  assert.equal(result.commands.malformed, 1);

  for (const key of ["permission", "callbackList", "invalidCli"])
    assert.deepEqual(result.commands.signals[key], { count: 1, threads: 1 });
  assert.doesNotMatch(JSON.stringify(result), /private-|--self/);
});

test("filters completed calls at the exclusive cutoff and exports counts only", (t) => {
  const { add, read } = fixture(t);

  const item = {
    tool: "private-tool",
    arguments: { text: "private-prompt" },
    error: "private-error",
    result: "private-value",
  };

  add(item);
  add(item, { type: "item/started" });
  add(item, { kind: "other" });
  add(item, { time: 100 });
  add(item, { data: "private-malformed" });
  const summary = read();
  assert.equal(summary.prompts.persistentSymptom, 1);
  assert.equal(summary.incidents.restarts, 1);
  assert.equal(summary.incidents.quota, 1);
  assert.equal(summary.threadFailures.count, 2);
  assert.equal(summary.threadFailures.threads, 1);
  assert.equal(summary.toolCalls, 2);
  assert.equal(summary.toolFailures, 1);
  assert.equal(summary.malformed, 1);
  assert.equal(summary.tools.other.failures, 1);
  assert.doesNotMatch(JSON.stringify(summary), /private-/);
});
