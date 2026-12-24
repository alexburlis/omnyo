import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareReceipts,
  computeDualLimit,
  evaluateFloor,
  normalizeReceiptForDeterminism,
  runMeasurement,
  sanitizeReceipt,
} from "./measure-agent-context.mjs";

test("computeDualLimit and evaluateFloor enforce min(500, floor(5%)) and preserve zero baseline", () => {
  assert.deepEqual(computeDualLimit(0), {
    ceilingAbs: 500,
    ceilingPct: 0,
    dualLimit: 0,
  });
  assert.deepEqual(computeDualLimit(9833), {
    ceilingAbs: 500,
    ceilingPct: 491,
    dualLimit: 491,
  });
  assert.deepEqual(computeDualLimit(12000), {
    ceilingAbs: 500,
    ceilingPct: 600,
    dualLimit: 500,
  });

  const zeroPass = evaluateFloor({ baselineTokens: 0, floorTokens: 0 });
  assert.equal(zeroPass.passesFloor, true);
  assert.equal(zeroPass.shortfallTokens, 0);

  const zeroFail = evaluateFloor({ baselineTokens: 0, floorTokens: 1 });
  assert.equal(zeroFail.passesFloor, false);
  assert.equal(zeroFail.shortfallTokens, 1);

  const shortfall = evaluateFloor({ baselineTokens: 9833, floorTokens: 612 });
  assert.equal(shortfall.dualLimit, 491);
  assert.equal(shortfall.passesFloor, false);
  assert.equal(shortfall.shortfallTokens, 121);
});

test("sanitizeReceipt rejects private paths, secrets, and raw prompt keys", () => {
  assert.doesNotThrow(() =>
    sanitizeReceipt({
      schemaVersion: 1,
      rows: [{ fixture: "fresh-defaults", pathHint: "/synthetic/skills" }],
    }),
  );
  assert.throws(
    () => sanitizeReceipt({ rows: [{ leaked: "/Users/example/repo" }] }),
    /private host path/u,
  );
  const syntheticKey = ["sk", "1234567890abcdef1234"].join("-");
  assert.throws(
    () => sanitizeReceipt({ rows: [{ leaked: syntheticKey }] }),
    /secret-like value/u,
  );
  assert.throws(
    () => sanitizeReceipt({ rows: [{ promptBody: "hidden" }] }),
    /forbidden key/u,
  );
});

test("compareReceipts matches baseline and candidate rows without inventing live costs", () => {
  const baseline = {
    rows: [
      {
        provider: "codex",
        fixture: "fresh-defaults",
        transport: "stdio-jsonrpc",
        tokens: { productStartupTokens: 10000 },
      },
    ],
  };

  const candidate = {
    rows: [
      {
        provider: "codex",
        fixture: "fresh-defaults",
        transport: "stdio-jsonrpc",
        tokens: { productStartupTokens: 420 },
        live: {
          wholeTaskInputTokens: null,
          uncachedInputTokens: null,
          billedCostUsd: null,
        },
      },
    ],
  };

  const [row] = compareReceipts(baseline, candidate);
  assert.equal(row.dualLimit, 500);
  assert.equal(row.passesFloor, true);
  assert.equal(row.deltaTokens, -9580);
  assert.equal(row.wholeTaskInputTokens, null);
  assert.equal(row.billedCostUsd, null);
});

test("baseline measurement is deterministic, single-counted, and passes sensitivity check", async () => {
  const first = await runMeasurement({
    profile: "baseline",
    fixtures: "fresh-defaults,empty,child,restricted",
    providers: "codex",
  });

  const second = await runMeasurement({
    profile: "baseline",
    fixtures: "fresh-defaults,empty,child,restricted",
    providers: "codex",
  });

  assert.deepEqual(first.pluginLoadFailures, []);
  assert.equal(first.sensitivityCheck.passed, true);
  assert.ok(first.sensitivityCheck.deltaInstructionTokens > 0);
  assert.ok(first.sensitivityCheck.deltaToolTokens > 0);
  assert.equal(
    first.sensitivityCheck.deltaProductStartupTokens,
    first.sensitivityCheck.deltaInstructionTokens +
      first.sensitivityCheck.deltaToolTokens,
  );
  assert.deepEqual(
    normalizeReceiptForDeterminism(first),
    normalizeReceiptForDeterminism(second),
  );

  for (const row of first.rows) {
    assert.equal(
      row.tokens.renderedToolsTokens,
      row.tokens.eagerToolsTokens + row.tokens.deferredToolIndexTokens,
    );
    assert.equal(
      row.tokens.productStartupTokens,
      row.tokens.productInstructionsTokens +
        row.tokens.renderedToolsTokens +
        row.tokens.productSkillsTokens,
    );
  }

  const restricted = first.rows.find((row) => row.fixture === "restricted");
  assert.ok(restricted);
  assert.equal(restricted.extraNotes.restrictedEarlyReturn, true);
  assert.deepEqual(restricted.toolNames, []);
  assert.equal(restricted.tokens.productSkillsTokens, 0);

  const empty = first.rows.find((row) => row.fixture === "empty");
  assert.ok(empty);
  assert.equal(empty.tokens.productSkillsTokens, 0);
  assert.equal(
    empty.instructionBreakdown.some(
      (section) => section.category === "bundled-plugin",
    ),
    false,
  );
});

test("populated-install excludes disabled plugins and keeps user content outside product total", async () => {
  const result = await runMeasurement({
    profile: "baseline",
    fixtures: "populated-install",
    providers: "codex",
    verifySensitivity: false,
  });

  assert.deepEqual(result.pluginLoadFailures, []);

  const row = result.rows.find(
    (entry) =>
      entry.fixture === "populated-install" && entry.provider === "codex",
  );

  assert.ok(row);

  const disabledPluginIds = ["workflows", "inline-vis", "state-machines"];

  for (const pluginId of disabledPluginIds) {
    assert.ok(row.disabledPlugins.includes(pluginId));
    assert.equal(row.enabledPlugins.includes(pluginId), false);
    assert.equal(
      row.instructionBreakdown.some(
        (section) =>
          section.owner === pluginId ||
          section.owner.startsWith(`${pluginId}:`),
      ),
      false,
    );
    assert.equal(
      Object.entries(row.skillOrigins).some(
        ([name, origin]) =>
          name === pluginId ||
          origin === pluginId ||
          origin === `plugin:${pluginId}`,
      ),
      false,
    );
  }

  for (const toolName of [
    "omnyo_workflow_run",
    "inline_vis_validate",
    "omnyo_state_machines",
  ]) {
    assert.equal(row.toolNames.includes(toolName), false);
  }

  assert.ok(row.tokens.userContentTokens > 0);
  assert.ok(row.tokens.userProjectSkillsTokens > 0);
  assert.equal(
    row.tokens.productStartupTokens,
    row.tokens.productInstructionsTokens +
      row.tokens.renderedToolsTokens +
      row.tokens.productSkillsTokens,
  );
});

test("candidate meets dual startup budget on every searchable route and keeps static compat and restricted intact", async () => {
  const baseline = await runMeasurement({ profile: "baseline" });
  const candidate = await runMeasurement({ profile: "candidate" });

  assert.deepEqual(baseline.pluginLoadFailures, []);
  assert.deepEqual(candidate.pluginLoadFailures, []);
  assert.equal(baseline.sensitivityCheck.passed, true);
  assert.equal(candidate.sensitivityCheck.passed, true);

  const comparisons = compareReceipts(baseline, candidate);

  for (const row of comparisons) {
    if (row.fixture === "restricted") {
      assert.equal(row.floorTokens, row.baselineTokens);
      continue;
    }

    if (row.provider === "acp-static") {
      assert.equal(row.passesFloor, false);
      continue;
    }

    assert.equal(
      row.passesFloor,
      true,
      `${row.fixture}/${row.provider} exceeded dual limit: ${row.floorTokens} > ${row.dualLimit}`,
    );
  }

  const candidateRestricted = candidate.rows.find(
    (row) => row.fixture === "restricted",
  );

  assert.ok(candidateRestricted);
  assert.equal(candidateRestricted.extraNotes.restrictedEarlyReturn, true);
  assert.deepEqual(candidateRestricted.toolNames, []);
  assert.equal(candidateRestricted.tokens.productSkillsTokens, 0);

  const baselinePopulated = baseline.rows.find(
    (row) => row.fixture === "populated-install" && row.provider === "codex",
  );

  const candidatePopulated = candidate.rows.find(
    (row) => row.fixture === "populated-install" && row.provider === "codex",
  );

  assert.ok(baselinePopulated && candidatePopulated);
  assert.equal(
    candidatePopulated.tokens.userContentTokens,
    baselinePopulated.tokens.userContentTokens,
  );
  assert.equal(
    candidatePopulated.tokens.userProjectSkillsTokens,
    baselinePopulated.tokens.userProjectSkillsTokens,
  );
});
