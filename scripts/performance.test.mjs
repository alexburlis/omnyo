import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./performance.mjs", import.meta.url));

const root = fileURLToPath(new URL("../", import.meta.url));

const cases = [
  [
    "recognizes the user actions diagnostic",
    ["--diagnostic", "user-actions"],
    /Error: Required: --output/u,
  ],
  [
    "keeps user action timings separate from the scorecard",
    ["--diagnostic", "user-actions", "--baseline", "baseline.json"],
    /Error: Diagnostic must be .*cannot compare\/promote baselines/u,
  ],
  [
    "recognizes browser-actions before requiring output",
    ["--diagnostic", "browser-actions"],
    /Error: Required: --output/u,
  ],
  [
    "recognizes history-navigation before requiring output",
    ["--diagnostic", "history-navigation"],
    /Error: Required: --output/u,
  ],
  [
    "refuses browser-actions baseline comparison before requiring output",
    ["--diagnostic", "browser-actions", "--baseline", "baseline.json"],
    /Error: Diagnostic must be .*cannot compare\/promote baselines/u,
  ],
  [
    "refuses history-navigation baseline comparison before requiring output",
    ["--diagnostic", "history-navigation", "--baseline", "baseline.json"],
    /Error: Diagnostic must be .*cannot compare\/promote baselines/u,
  ],
  [
    "refuses an unknown diagnostic before requiring output",
    ["--diagnostic", "unknown-mode"],
    /Error: Diagnostic must be /u,
  ],
];

for (const [name, args, expected] of cases)
  test(name, () => {
    const result = spawnSync(
      process.execPath,
      ["--conditions=source", "--import", "tsx", script, "run", ...args],
      { cwd: root, encoding: "utf8", timeout: 5000, killSignal: "SIGKILL" },
    );

    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, expected);
  });

const pluginSource = "standalone-plugins/chat-topics/app.tsx";

const appBuild = "apps/app/dist/index.html";

const suiteOnly = "vitest.shared.ts";

function measurementFixture(t) {
  const fixture = mkdtempSync(join(tmpdir(), "omnyo-performance-test-"));
  t.after(() => rmSync(fixture, { recursive: true, force: true }));

  const save = (path, content) => {
    const location = join(fixture, path);
    mkdirSync(dirname(location), { recursive: true });
    writeFileSync(location, content);
  };

  save(
    ".gitignore",
    "node_modules/\n/apps/app/dist/\n.bundled-runtime/\n/.runner.mjs\n",
  );
  save("package.json", '{"type":"module"}\n');
  save(appBuild, "prepared app");
  save(
    "standalone-plugins/chat-topics/.bundled-runtime/index.js",
    "prepared plugin",
  );
  save(pluginSource, "prepared plugin source");

  for (const file of [
    "scripts/performance-actions/run.mjs",
    "apps/server/test/performance/app-performance.ts",
    "apps/server/test/performance/checkpoint.ts",
    "apps/server/test/performance/frontend-loading.test.ts",
    "apps/server/test/helpers/test-app.ts",
    "apps/server/test/helpers/seed.ts",
    "apps/server/test/helpers/provider-registry.ts",
    "apps/server/test/helpers/available-models.ts",
    "apps/server/test/setup/warm-test-harness.ts",
    "apps/server/vitest.config.ts",
    suiteOnly,
  ])
    save(file, "prepared suite");

  const scorecard = "apps/server/test/performance/scorecard.ts";
  copyFileSync(script, join(fixture, "scripts/performance.mjs"));
  copyFileSync(join(root, scorecard), join(fixture, scorecard));

  const zod = createRequire(import.meta.url).resolve("zod/package.json", {
    paths: [join(root, "apps/server")],
  });

  mkdirSync(join(fixture, "node_modules"));
  symlinkSync(dirname(zod), join(fixture, "node_modules/zod"), "junction");

  save(
    ".runner.mjs",
    `
    import childProcess from "node:child_process";
    import { readFileSync, writeFileSync } from "node:fs";
    import { syncBuiltinESMExports } from "node:module";
    import { categories } from "./${scorecard}";

    const { spawnSync, execFileSync } = childProcess;
    childProcess.spawnSync = (command, args, options) => {
      if (command !== "pnpm") return spawnSync(command, args, options);
      if (!options.env) return { status: 0 };

      const { changeFile, commit } = JSON.parse(process.env.PERFORMANCE_TEST_CHANGE);
      const output = options.env.OMNYO_FRONTEND_MEASUREMENT_OUTPUT;
      const diagnostic = options.env.OMNYO_PERFORMANCE_DIAGNOSTIC;
      const binding = JSON.parse(readFileSync(options.env.OMNYO_PERFORMANCE_BINDING));
      const sample = {
        durationMs: 1, error: null, requests: 1, responseBytes: 16, domNodes: null,
      };
      const report = diagnostic ? {
        diagnostic, binding, samples: 1, errors: [], failed: [],
        metrics: Array.from({ length: 100 }, (_, id) => ({ id })),
        rows: Array.from({ length: 100 }, (_, id) => ({ id, ...sample })),
      } : {
        schema: 1,
        recordedAt: "2026-01-01T00:00:00.000Z",
        source: binding.source,
        buildHash: binding.buildHash,
        contract: {
          suiteHash: binding.suiteHash, fixture: "test", machine: "test",
          platform: "test", cpu: "test", browser: "test", node: "test",
          viewport: "test", samples: 1,
        },
        environment: { node: "test", loadAverage: [0, 0, 0], parallelism: 1 },
        limits: ["Synthetic measurement"],
        errors: [],
        metrics: categories.map((category) => ({
          id: category, category, boundary: "test", surface: "http", cache: "warm",
          warmups: 0, limits: ["Synthetic measurement"], samples: [sample],
        })),
      };
      writeFileSync(output, JSON.stringify(report));
      if (changeFile) writeFileSync(changeFile, "changed during measurement");
      if (commit) {
        execFileSync("git", ["add", "--", commit]);
        execFileSync("git", ["commit", "-qm", "Same content after preparation"]);
      }
      return { status: 0 };
    };
    syncBuiltinESMExports();
  `,
  );

  const git = (...args) => execFileSync("git", args, { cwd: fixture });
  git("init", "-q", "--template=");
  git("config", "core.hooksPath", ".git/no-hooks");
  git("config", "user.name", "Omnyo Test");
  git("config", "user.email", "test@omnyo.local");
  git("config", "commit.gpgsign", "false");
  git("add", ".");
  git("commit", "-qm", "Fixture");

  const run = (args, change = {}) => {
    const result = spawnSync(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        "--import",
        "./.runner.mjs",
        "scripts/performance.mjs",
        ...args,
      ],
      {
        cwd: fixture,
        env: {
          ...process.env,
          PERFORMANCE_TEST_CHANGE: JSON.stringify(change),
        },
        encoding: "utf8",
        timeout: 5000,
        killSignal: "SIGKILL",
      },
    );

    assert.ifError(result.error);

    return result;
  };

  return {
    save,
    run,
    readReport: () =>
      JSON.parse(readFileSync(join(fixture, "result.json"), "utf8")),
    readMarkdown: () => readFileSync(join(fixture, "result.md"), "utf8"),
    hasMarkdown: () => existsSync(join(fixture, "result.md")),
  };
}

const runArgs = [
  "run",
  "--output",
  "result.json",
  "--playwright",
  "fake.mjs",
  "--samples",
  "1",
];

const diagnosticArgs = [...runArgs, "--diagnostic", "user-actions"];

test("invalidates a completed diagnostic when source, suite or build drifts", async (t) => {
  for (const changeFile of [
    pluginSource,
    "standalone-plugins/chat-topics/new.ts",
    suiteOnly,
    appBuild,
  ])
    await t.test(changeFile, (t) => {
      const fixture = measurementFixture(t);
      const prepare = fixture.run(["prepare"]);
      assert.equal(prepare.status, 0, prepare.stderr);

      const result = fixture.run(diagnosticArgs, { changeFile });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /changed during measurement/u);
      assert.doesNotMatch(result.stdout, /diagnostic passed/u);
      const report = fixture.readReport();
      assert.equal(report.diagnostic, "user-actions");
      assert.equal(report.rows.length, 100);
      assert.deepEqual(report.errors, [result.stderr.trim()]);
      assert.equal(fixture.hasMarkdown(), false);
    });
});

test("allows a same-content commit during a diagnostic", (t) => {
  const fixture = measurementFixture(t);
  fixture.save(pluginSource, "ready, uncommitted content");
  const prepare = fixture.run(["prepare"]);
  assert.equal(prepare.status, 0, prepare.stderr);

  const result = fixture.run(diagnosticArgs, { commit: pluginSource });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /user-actions diagnostic passed/u);
  assert.deepEqual(fixture.readReport().errors, []);
});

test("records a stale full scorecard in JSON and Markdown", (t) => {
  const fixture = measurementFixture(t);
  const prepare = fixture.run(["prepare"]);
  assert.equal(prepare.status, 0, prepare.stderr);

  const result = fixture.run(runArgs, { changeFile: appBuild });
  assert.equal(result.status, 1, result.stderr);
  assert.deepEqual(fixture.readReport().errors, [result.stderr.trim()]);
  const summary = fixture.readMarkdown();
  assert.match(summary, /changed during measurement/u);
  assert.equal(result.stdout, summary);
});

test("the script suite runs each static overlay and performance action test once", () => {
  const { scripts } = JSON.parse(
    readFileSync(join(root, "package.json"), "utf8"),
  );

  assert.equal(
    scripts["test:scripts"],
    "pnpm run check:overlays:native && pnpm run test:scripts:static",
  );

  const globs = scripts["test:scripts:static"]
    .split(/\s+/u)
    .filter((part) => part.startsWith("scripts/"));

  const overlays = readdirSync(join(root, "scripts")).filter((file) =>
    /^overlay-.*\.test\.mjs$/u.test(file),
  );

  assert.ok(overlays.length > 0);

  for (const file of overlays)
    assert.equal(
      globs.filter((glob) => matchesGlob("scripts/" + file, glob)).length,
      1,
      file,
    );

  const directory = "scripts/performance-actions";

  const files = readdirSync(join(root, directory)).filter((file) =>
    file.endsWith(".test.mjs"),
  );

  assert.ok(files.length > 0);

  for (const file of files) {
    const path = `${directory}/${file}`;
    assert.ok(
      globs.filter((glob) => matchesGlob(path, glob)).length === 1,
      `test:scripts must run exactly once for ${path}`,
    );
  }
});
