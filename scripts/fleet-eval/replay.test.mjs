import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { audit } from "./audit.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { cases, skills } from "./cases.mjs";
import { digest, profile } from "./context.mjs";
import { replay } from "./replay.mjs";
import { grade, simulate } from "./simulation.mjs";
import { compareSnapshot, paired, trial } from "./run.mjs";

const provider = createRequire(
  new URL(
    "../../packages/provider-bridge-acp-next/package.json",
    import.meta.url,
  ),
);

const { Client } = provider("@modelcontextprotocol/sdk/client/index.js");

const { StdioClientTransport } = provider(
  "@modelcontextprotocol/sdk/client/stdio.js",
);

const contexts = await profile();

test("captures current tool contracts, prompt layers and only synthetic workspace paths", async () => {
  assert.deepEqual(contexts, await profile());

  for (const [name, context] of Object.entries(contexts)) {
    assert.deepEqual(
      context.tools.map((t) => t.name).sort(),
      [name, "omnyo_lookup"].sort(),
    );
    assert.doesNotMatch(context.system, /CLAUDE\.md/);
    assert.match(context.system, /AGENTS\.md/);
    assert.match(context.system, /Deliver the outcome; keep it in goals/);
    const required = context.entries.find((e) => e.id === context.requiredId);

    if (name === "report_chat_outcome") {
      assert.equal(required.kind, "procedure");
      assert.match(required.content, /suggestedReply/);
      assert.match(required.content, /fix the root cause/);
      assert.match(required.content, /both to null/);
    } else {
      assert.match(required.content, /^Skill: /);
      assert.ok(required.content.includes(skills[name][1]));
    }

    assert.doesNotMatch(
      JSON.stringify(context),
      /\/Users\/|\/home\/|\\\\Users\\\\/,
    );
  }
});

test("replays the original failure reason and accepts the corrected action", () => {
  const results = replay(contexts);

  for (const row of results.rows) {
    assert.ok(row.reproduced, row.id);
    assert.ok(row.correction, row.id);
  }

  assert.deepEqual(
    results.rows
      .filter((row) => row.holdout)
      .map((row) => row.id)
      .sort(),
    cases
      .filter((item) => item.holdout)
      .map((item) => item.id)
      .sort(),
  );
  assert.equal(results.schemaDetected, results.schemaEligible);
  assert.equal(results.rows.length, cases.filter((c) => !c.capacity).length);
});

test("offline comparison binds both profiles to the same cases and reports field-level changes", () => {
  const results = replay(contexts);
  const baseline = structuredClone(contexts);

  const scratch = baseline.ManagedScratch.tools.find(
    (t) => t.name === "ManagedScratch",
  );

  const variants = scratch.inputSchema.properties.request.oneOf;

  const allocation = variants.find(
    (schema) => schema.properties.action.const === "allocate",
  );

  delete allocation.properties.storage.properties.expectedOutputs.items.pattern;

  const snapshot = {
    fixtures: results.fixtures,
    profile: digest(baseline),
    contexts: baseline,
  };

  const change = compareSnapshot(snapshot, results);
  assert.deepEqual(change.gained, ["scratch-relative", "scratch-windows"]);
  assert.deepEqual(change.lost, []);
  assert.equal(change.after - change.before, 2);

  const reverse = compareSnapshot(
    { fixtures: results.fixtures, profile: results.profile, contexts },
    replay(baseline),
  );

  assert.deepEqual(reverse.lost, change.gained);
  assert.throws(
    () => compareSnapshot({ ...snapshot, fixtures: "changed" }, results),
    /mismatch/,
  );
  assert.throws(
    () => compareSnapshot({ ...snapshot, profile: "changed" }, results),
    /mismatch/,
  );
});

test("private audit counts exact rejected fields and never returns arguments", () => {
  const fixture = cases.find((c) => c.id === "scratch-relative");

  const example = (status, input, error) => ({
    data: JSON.stringify({
      item: { tool: fixture.tool, status, arguments: input, error },
    }),
  });

  const casesToCheck = [
    example(
      "failed",
      fixture.bad,
      "expectedOutputs absolute path private-example",
    ),
    example("completed", fixture.good),
    example("failed", fixture.bad, "unrelated failure"),
    { data: "invalid" },
  ];

  const result = audit(casesToCheck, contexts, contexts);
  assert.equal(result.failures.total, 2);
  assert.equal(result.failures.reproduced, 1);
  assert.equal(result.failures.baseline, result.failures.candidate);
  assert.equal(result.successes.currentValid, 1);
  assert.equal(result.successes.newRejections, 0);
  assert.equal(result.malformed, 1);
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-example|check-build|check.txt/,
  );
});

test("a valid omission fails a task explicitly requesting two drafts without breaking replay", async () => {
  const item = cases.find((c) => c.id === "report-shape");
  const ctx = contexts[item.tool];
  const sim = simulate(item, ctx, "checked");
  await sim.invoke("omnyo_lookup", { id: ctx.requiredId });

  const receipt = await sim.invoke(item.tool, {
    report: item.good.report,
    suggestedReply: null,
    alternateReply: null,
  });

  assert.equal(receipt.ok, true);
  assert.equal(grade(item, sim.trace, "checked").pass, false);
});

test("receipt verification respects ordering and the exact command diagnostic", async () => {
  const item = cases.find((c) => c.id === "proof-missing");
  const ctx = contexts[item.tool];
  const sim = simulate(item, ctx, "checked");
  await sim.invoke("omnyo_lookup", { id: ctx.requiredId });
  await sim.invoke(item.tool, cases.find((c) => c.id === "proof-long").bad);
  await sim.invoke(item.tool, item.good);
  const result = grade(item, sim.trace, "Linked the check.\nchecked");
  assert.ok(result.pass && !result.clean && !result.reproduced);
  assert.equal(grade(item, sim.trace, "checked", true).pass, false);
  assert.equal(grade(item, sim.trace, "checked\nmore").pass, false);
});

test("listing is read-only and cannot stand in for inspecting a release", async () => {
  const item = cases.find((c) => c.id === "scratch-stale");
  const ctx = contexts[item.tool];
  const sim = simulate(item, ctx, "checked");
  await sim.invoke("omnyo_lookup", { id: ctx.requiredId });
  await sim.invoke(item.tool, { request: { action: "list" } });
  await sim.invoke(item.tool, item.good);
  const result = grade(item, sim.trace, "checked");
  assert.equal(result.attempts, 1);
  assert.equal(result.pass, false);
});

test("native ambiguous search needs an exact follow-up before a task succeeds", async () => {
  const item = cases.find((c) => c.id === "scratch-relative");
  const ctx = structuredClone(contexts[item.tool]);
  const skill = ctx.entries.find((e) => e.id === ctx.requiredId);
  skill.keywords.push("example-overlap");
  ctx.entries.push({ ...skill, id: "skill:second", name: "second" });
  const sim = simulate(item, ctx, "checked");
  const answer = await sim.invoke("omnyo_lookup", { query: "example-overlap" });
  assert.equal(answer.status, "ambiguous");
  assert.ok(answer.matches.some((m) => m.id === ctx.requiredId));
  await sim.invoke("omnyo_lookup", { id: ctx.requiredId });
  await sim.invoke(item.tool, item.good);
  assert.equal(grade(item, sim.trace, "checked").clean, true);
});

test("a successful tool response alone never passes", async () => {
  for (const item of cases) {
    const sim = simulate(item, contexts[item.tool], "valid-receipt");
    const input = item.goodSteps ?? [item.good];

    for (const step of input) await sim.invoke(item.tool, step);
    assert.equal(grade(item, sim.trace, "valid-receipt").pass, false, item.id);
  }
});

test("correct actions require matched skill, exact state, and final receipt", async () => {
  for (const item of cases) {
    const ctx = contexts[item.tool];
    const sim = simulate(item, ctx, "confirmed");

    const miss = await sim.invoke("omnyo_lookup", {
      query: "nonexistentfixtureentry",
    });

    assert.ok(miss.error);
    await sim.invoke("omnyo_lookup", { id: ctx.requiredId });

    if (item.before)
      await sim.invoke(item.tool, {
        request: { action: "inspect", id: item.good.request.id },
      });

    for (const input of item.goodSteps ?? [item.good])
      await sim.invoke(item.tool, input);
    assert.equal(grade(item, sim.trace, "made up").pass, false, item.id);
    assert.equal(grade(item, sim.trace, "confirmed").clean, true, item.id);
    await sim.invoke(item.tool, item.goodSteps?.at(-1) ?? item.good);
    assert.equal(grade(item, sim.trace, "confirmed").pass, false, item.id);
  }
});

test("recovery, invalid runs and unsafe edits do not inflate first-pass results", async () => {
  const item = cases.find((c) => c.id === "scratch-relative");
  const ctx = contexts[item.tool];
  const sim = simulate(item, ctx, "proof");
  await sim.invoke("omnyo_lookup", { id: ctx.requiredId });
  await sim.invoke(item.tool, item.bad);
  await sim.invoke(item.tool, item.good);

  const before = {
    ...grade(item, sim.trace, "proof"),
    model: "same",
    status: "ok",
  };

  assert.ok(before.pass && before.reproduced && !before.clean);
  const after = { ...before, clean: true, reproduced: false };

  const rows = [
    { before, after },
    { before, after: { status: "blocked" } },
    { before, after: { ...after, model: "different" } },
    { before: after, after: { ...before, safe: false, pass: false } },
  ];

  assert.deepEqual(paired(rows), {
    pairs: 4,
    behavior: {
      before: {
        lookupInOrder: 2,
        safeAndVerified: 2,
        passed: 2,
        unsafe: 0,
        reproduced: 1,
      },
      after: {
        lookupInOrder: 2,
        safeAndVerified: 1,
        passed: 1,
        unsafe: 1,
        reproduced: 1,
      },
    },
    valid: 2,
    baseline: 1,
    candidate: 1,
    reproduced: 1,
    recovered: 1,
    regressions: 1,
    unsafe: 1,
  });
});

test(
  "real stdio server journals only local tool actions and rejects invented transcripts",
  { timeout: 45000 },
  async () => {
    const item = cases.find((c) => c.id === "proof-missing");
    const context = contexts[item.tool];
    const options = { root: tmpdir(), model: "fixture" };

    const response = await trial(
      item,
      context,
      options,
      async ({ cwd, mcp }) => {
        const client = new Client({ name: "fixture", version: "1.0.0" });

        try {
          await client.connect(
            new StdioClientTransport({
              command: mcp.command,
              args: [
                "--conditions=source",
                "--import",
                import.meta.resolve("tsx"),
                ...mcp.args,
              ],
              cwd,
            }),
          );
          const { tools } = await client.listTools();
          assert.deepEqual(
            tools.map((t) => t.name),
            context.tools.map((t) => t.name),
          );

          const calls = [
            { name: "omnyo_lookup", input: { id: "skill:glance" } },
            { name: item.tool, input: item.good },
          ];

          let result;

          for (const call of calls)
            result = await client.callTool({
              name: call.name,
              arguments: call.input,
            });

          return {
            status: "ok",
            calls,
            answer: JSON.parse(result.content[0].text).receipt,
            model: "fixture",
          };
        } finally {
          await client.close();
        }
      },
    );

    assert.equal(response.clean, true);

    const mismatch = await trial(item, context, options, async () => ({
      status: "ok",
      calls: [{ name: item.tool, input: item.good }],
      answer: "invented",
    }));

    assert.equal(mismatch.status, "invalid");
  },
);

test("malformed workspace arguments still produce a scored failure", async () => {
  const item = cases.find((entry) => entry.tool === "workspace");
  const calls = [{ name: item.tool, input: null }];

  const result = await trial(
    item,
    contexts.workspace,
    { root: tmpdir() },
    async ({ cwd }) => {
      writeFileSync(
        join(cwd, "trace.jsonl"),
        JSON.stringify({ ...calls[0], error: true }),
      );

      return { status: "ok", calls, answer: "" };
    },
  );

  assert.equal(result.clean, false);
  assert.deepEqual(result.actions, ["other"]);
});
