import assert from "node:assert/strict";
import test from "node:test";
import { assertSharedSchemas, audit } from "./audit.mjs";
import { cases } from "./cases.mjs";
import { profile } from "./context.mjs";

const contexts = await profile("codex");

const fixture = cases.find((item) => item.id === "scratch-relative");

function event(providers, status = "failed") {
  return {
    providers,
    data: JSON.stringify({
      item: {
        tool: fixture.tool,
        status,
        arguments: status === "failed" ? fixture.bad : fixture.good,
        error:
          status === "failed"
            ? "expectedOutputs absolute path private-error"
            : null,
      },
    }),
  };
}

test("thread attribution conserves counts in a single pass and suppresses arbitrary names", () => {
  const prior = structuredClone(contexts);

  const tool = prior.ManagedScratch.tools.find(
    (t) => t.name === "ManagedScratch",
  );

  tool.inputSchema = { type: "object" };

  function* rows() {
    yield event("codex");
    yield event("acp-antigravity");
    yield event("acp-antigravity", "completed");
    yield event("claude-code", "completed");
    yield event("private-provider");
    yield event(null);
    yield event("__proto__");
    yield { providers: "codex", data: "invalid" };
  }

  const result = audit(rows(), prior, contexts);
  const { byProvider } = result;

  assert.deepEqual(Object.keys(byProvider).sort(), [
    "acp-antigravity",
    "claude-code",
    "codex",
    "unknown",
  ]);
  assert.equal(byProvider.codex.failures.reproduced, 1);
  assert.equal(byProvider.codex.malformed, 1);
  assert.equal(byProvider["acp-antigravity"].successes.currentValid, 1);
  assert.equal(byProvider["acp-antigravity"].failures.candidate, 1);
  assert.equal(byProvider["claude-code"].failures.total, 0);
  assert.equal(byProvider.unknown.failures.reproduced, 3);
  assert.deepEqual(result.categories["scratch-relative"], {
    matched: 5,
    baseline: 0,
    candidate: 5,
  });
  assert.equal(result.failures.reproduced, 5);
  assert.equal(result.successes.currentValid, 2);
  assert.equal(result.malformed, 1);
  assert.doesNotMatch(
    JSON.stringify(result),
    /private-|__proto__|check-build|check\.txt/,
  );
});

test("differing instructions can share a schema audit, differing tool inputs cannot", async () => {
  const agy = await profile("agy");
  assertSharedSchemas(contexts, agy);
  assertSharedSchemas(contexts, await profile("claude-code"));

  agy.glance_set.tools.find((tool) => tool.name === "glance_set").inputSchema =
    {};
  assert.throws(() => assertSharedSchemas(contexts, agy), /glance_set/);
});

test("ACP summary metadata is measured separately from raw controls", () => {
  const record = event("acp-antigravity", "completed");
  const data = JSON.parse(record.data);
  data.item.arguments.toolSummary = "private";
  record.data = JSON.stringify(data);
  const result = audit([record], contexts, contexts);
  assert.equal(result.successes.currentValid, 0);
  assert.deepEqual(result.acpSummary, {
    present: 1,
    validWithoutSummary: 1,
    newRejections: 0,
  });
  assert.doesNotMatch(JSON.stringify(result), /private/);
});
