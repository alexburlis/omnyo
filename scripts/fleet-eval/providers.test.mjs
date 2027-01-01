import assert from "node:assert/strict";
import test from "node:test";
import { profile, lookup } from "./context.mjs";
import { validateRoute } from "./run.mjs";
import { replay } from "./replay.mjs";

const [codex, agy, claude] = await Promise.all(
  ["codex", "agy", "claude-code"].map((provider) => profile(provider)),
);

test("separates provider instructions without changing cases or scores", async () => {
  assert.deepEqual(codex, await profile());
  assert.deepEqual(agy, await profile("agy"));
  const reference = replay(codex);

  for (const contexts of [agy, claude]) {
    const other = replay(contexts);
    assert.equal(reference.fixtures, other.fixtures);
    assert.deepEqual(other.rows, reference.rows);
    assert.notEqual(reference.profile, other.profile);
    assert.throws(() => validateRoute(contexts, codex), /mismatch/);
  }

  assert.throws(
    () =>
      validateRoute(
        { ...codex, workspace: { ...codex.workspace, model: "unrelated" } },
        codex,
      ),
    /mismatch/,
  );
  assert.match(claude.workspace.system, /CLAUDE\.md/);
  assert.match(agy.workspace.system, /Deliver the requested outcome/);
  assert.equal(agy.workspace.providerId, "acp-antigravity");
  assert.equal(agy.workspace.discoveryStrategy, "lazy-mcp");
  assert.equal(codex.workspace.discoveryStrategy, "native-tool-search");
  assert.match(codex.workspace.system, /Use tools directly/);
  assert.equal(
    codex.workspace.tools.find((tool) => tool.name === "workspace")?.exposure,
    "deferred-native",
  );

  for (const contexts of [codex, agy]) {
    assert.match(
      contexts.ManagedScratch.system,
      /Omit unknown output paths. Inspect before release/,
    );
    assert.match(contexts.workspace.system, /procedure:core-waits-callbacks/);
    assert.doesNotMatch(contexts.workspace.system, /CLAUDE\.md/);
    assert.match(contexts.workspace.system, /AGENTS\.md/);
  }
});

test("tool search uses native discovery on Codex and lookup on Agy", async () => {
  const hit = await lookup(agy.workspace, { query: "workspace" });
  assert.equal(hit.id, "tool:workspace");
  assert.notEqual(
    (await lookup(codex.workspace, { query: "workspace" })).id,
    hit.id,
  );
});

test("each suggested guide exists and resolves before a tool action", async () => {
  for (const contexts of [codex, agy, claude]) {
    for (const [name, context] of Object.entries(contexts)) {
      const tool = context.tools.find((t) => t.name === name);
      const id = context.requiredId;
      assert.ok(tool.description.includes(JSON.stringify({ id })), name);
      const hit = await lookup(context, { id });
      assert.equal(hit.status, "matched");
      assert.equal(hit.id, id);

      if (name === "report_chat_outcome")
        assert.match(hit.content, /140 characters/);
    }
  }
});

test("overlapping guide reads stay in their own catalog", async () => {
  const sources = [codex.workspace, agy.workspace, claude.workspace].map(
    (context, i) => {
      const copy = structuredClone(context);
      const skill = copy.entries.find((entry) => entry.id === copy.requiredId);
      skill.content += "\nCatalog " + i;

      return copy;
    },
  );

  const replies = await Promise.all(
    sources.map((source) => lookup(source, { id: source.requiredId })),
  );

  for (const [i, reply] of replies.entries()) {
    assert.equal(reply.status, "matched");
    assert.ok(reply.content.endsWith("Catalog " + i));
  }
});
