import assert from "node:assert/strict";
import { once } from "node:events";
import { execFileSync, spawn } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { availableParallelism, homedir, loadavg, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { withBuildQueue } from "./build-queue.mjs";
import { atomicWriteFile, sha256Hex } from "./lib/build-cache.mjs";
import { templateTask } from "./lib/verify-templates.mjs";
import { sourceSnapshot } from "./lib/verification-inputs.mjs";
import { runSweep } from "./lib/verification-sweep.mjs";
import {
  executeVerification,
  prepareVerification,
  verifyChange,
} from "./verify-change.mjs";

const project = fileURLToPath(new URL("../", import.meta.url));

const files = ["a.test.mjs", "b.test.mjs"];

const generated = "packages/templates/src/generated/templates.generated.ts";

const source = "packages/templates/src/templates/fixture.md";

const generator = "packages/templates/scripts/generate-templates.mjs";

function environment(t, key, value) {
  const prior = process.env[key];

  const set = (next) => {
    if (next === undefined) delete process.env[key];
    else process.env[key] = next;
  };

  t.after(() => set(prior));
  set(value);
}

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "omnyo-verify-")));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  // SAFETY: Reuse the installed package manager while isolating the fixture's home and policy.
  environment(
    t,
    "COREPACK_HOME",
    process.env.COREPACK_HOME ??
      join(
        process.env.XDG_CACHE_HOME ??
          process.env.LOCALAPPDATA ??
          join(homedir(), ".cache"),
        "node/corepack",
      ),
  );
  environment(t, "COREPACK_ENABLE_NETWORK", "0");
  environment(t, "HOME", join(root, ".git", "home"));
  environment(t, "USERPROFILE", join(root, ".git", "home"));
  environment(t, "OMNYO_BUILD_QUEUE_DIR", join(root, ".git", "queue"));
  environment(t, "OMNYO_DATA_DIR", join(root, ".git", "data"));
  environment(t, "OMNYO_BUILD_QUEUE_HELD");
  environment(t, "OMNYO_BUILD_QUEUE_BYPASS");
  environment(t, "NODE_TEST_CONTEXT");

  function write(path, content) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }

  const read = (file) => readFileSync(join(root, file), "utf8");
  const original = (file) => readFileSync(join(project, file), "utf8");

  const turbo = ts.parseConfigFileTextToJson(
    "turbo.json",
    original("turbo.json"),
  ).config;

  write("turbo.json", {
    globalPassThroughEnv: ["COREPACK_HOME", "COREPACK_ENABLE_NETWORK"],
    tasks: { [templateTask]: turbo.tasks[templateTask] },
  });
  write(
    ".gitignore",
    ".turbo/\nnode_modules/\n.handled\n.generated\nsrc/generated/\npackages/templates/src/generated/\n",
  );
  write("package.json", {
    name: "fixture",
    packageManager: JSON.parse(original("package.json")).packageManager.split(
      "+",
    )[0],
  });
  write("pnpm-workspace.yaml", 'packages: ["packages/*"]\n');
  write(
    "pnpm-lock.yaml",
    "lockfileVersion: '9.0'\nimporters:\n  .: {}\n  packages/templates: {}\n",
  );
  write("packages/templates/package.json", {
    name: "@omnyo/templates",
    version: "0.0.1",
    scripts: { "generate:templates": "node ./scripts/generate-templates.mjs" },
  });
  write(
    generator,
    `import { appendFileSync } from "node:fs";
appendFileSync(".generated", "x");
${original(generator)}`,
  );
  const helper = "packages/templates/scripts/write-generated.mjs";
  write(helper, original(helper));
  write(source, "Fixture content\n");
  mkdirSync(join(root, "node_modules"));
  symlinkSync(
    join(project, "node_modules/turbo"),
    join(root, "node_modules/turbo"),
    "dir",
  );
  const modules = join(root, "packages/templates/node_modules");

  const parser = realpathSync(
    join(project, "packages/templates/node_modules/gray-matter"),
  );

  cpSync(parser, join(modules, "gray-matter"), { recursive: true });

  for (const name of Object.keys(
    JSON.parse(readFileSync(join(parser, "package.json"), "utf8")).dependencies,
  ))
    symlinkSync(join(dirname(parser), name), join(modules, name), "dir");

  for (const file of files)
    write(
      file,
      `import test from "node:test";
import { appendFileSync, readFileSync } from "node:fs";
import assert from "node:assert/strict";
test("${file}", () => {
  const output = readFileSync("${generated}", "utf8");
  assert.match(output, /Fixture content/);
  appendFileSync(".handled", "${file}\\n");
});
`,
    );

  const git = (...args) =>
    execFileSync("git", args, { cwd: root, timeout: 10_000 });

  git("init", "-q");
  mkdirSync(join(root, ".git", "home"));
  git("add", ".");
  git(
    "-c",
    "core.hooksPath=.no-hooks",
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "-qm",
    "Fixture",
    "--no-gpg-sign",
  );

  const admissions = [];
  const reports = [];

  const options = {
    root,
    log: (row) => reports.push(JSON.parse(row)),
    queue: (opts, run) =>
      withBuildQueue({ ...opts, timeoutMs: 10_000 }, (ticket) => {
        assert.equal(ticket.reentrant, false);
        admissions.push({ ...opts, ticket: ticket.ticketId });

        return run(ticket);
      }),
  };

  return {
    root,
    read,
    write,
    reports,
    admissions,
    options,
    batch: (args = ["--templates", ...files]) => verifyChange(args, options),
    count: () => read("packages/templates/.generated").length,
  };
}

test("related requests share one admitted prerequisite and keep both fresh results", async (t) => {
  const f = fixture(t);
  const result = await f.batch();
  assert.equal(f.admissions.length, 1);
  assert.equal(f.admissions[0].build, true);
  assert.equal(f.admissions[0].waitPolicy, "development");
  assert.deepEqual(
    result.results.map((step) => [step.id, step.status]),
    [
      [templateTask, "passed"],
      [files[0], "passed"],
      [files[1], "passed"],
    ],
  );
  assert.equal(f.count(), 1);
  assert.deepEqual(f.read(".handled").trim().split("\n").sort(), files);
  t.diagnostic(
    JSON.stringify({
      kind: "batched",
      admissions: 1,
      prerequisites: f.count(),
      ...result,
    }),
  );

  f.write(
    files[0],
    'import test from "node:test"; test("failure", () => { throw Error("required failure"); });',
  );
  await assert.rejects(f.batch(), /did not pass.*a\.test\.mjs failed/u);
  assert.deepEqual(
    f.reports.at(-2).results.map((r) => r.status),
    ["passed", "failed", "passed"],
  );
  assert.equal(f.admissions.length, 2);
  assert.equal(f.read(".handled").split(files[1]).length, 3);

  f.write(generator, "process.exit(1);");
  await assert.rejects(f.batch(), /did not pass/u);
  assert.deepEqual(
    f.reports.at(-2).results.map((r) => r.status),
    ["failed", "blocked", "blocked"],
  );
});

test("ready Node files overlap under one command and each needs its own pass", async (t) => {
  const f = fixture(t);

  for (const [index, file] of files.entries()) {
    f.write(
      file,
      `
      import { existsSync, writeFileSync } from "node:fs";
      import { setTimeout } from "node:timers/promises";
      import test from "node:test";
      test("shares the wave", async () => {
        writeFileSync(".git/${file}", "started");
        for (let i = 0; i < 200; i++) {
          if (existsSync(".git/${files[1 - index]}")) return;
          await setTimeout(20);
        }
        throw new Error("sibling did not start");
      });
    `,
    );
  }

  f.write("empty.test.mjs", "export {};");
  f.write(
    "skipped.test.mjs",
    'import test from "node:test"; test.skip("skip", () => {});',
  );
  f.write(
    "failed.test.mjs",
    'import test from "node:test"; test("fails", () => { throw Error("failed"); });',
  );
  f.write(
    "last.test.mjs",
    'import test from "node:test"; test("one", () => {}); test("two", () => {});',
  );

  const plan = prepareVerification(
    [
      ...files,
      files[0],
      "empty.test.mjs",
      "skipped.test.mjs",
      "failed.test.mjs",
      "last.test.mjs",
    ],
    f.root,
  );

  const results = [];
  let commands = 0;

  await f.options.queue({ cwd: f.root }, (ticket) =>
    executeVerification(
      plan,
      {
        ...ticket,
        runCommand(...args) {
          commands++;

          return ticket.runCommand(...args);
        },
      },
      results,
      { cores: 2, load: 0, available: 8 * 1024 ** 3 },
    ),
  );

  assert.equal(f.admissions.length, 1);
  assert.equal(commands, 3);
  assert.deepEqual(
    results.map(({ id, status }) => [id, status]),
    [
      [files[0], "passed"],
      [files[1], "passed"],
      ["empty.test.mjs", "failed"],
      ["skipped.test.mjs", "failed"],
      ["failed.test.mjs", "failed"],
      ["last.test.mjs", "passed"],
    ],
  );
  assert.equal(results.at(-1).passed, 2);
});

test("a changed snapshot stops the next Node wave", async (t) => {
  const f = fixture(t);
  f.write(
    files[0],
    'import test from "node:test"; import { writeFileSync } from "node:fs"; test("changes source", () => writeFileSync("helper.mjs", "changed"));',
  );
  f.write(files[1], 'import test from "node:test"; test("passed", () => {});');
  f.write(
    "next.test.mjs",
    'import { writeFileSync } from "node:fs"; writeFileSync(".handled", "ran");',
  );

  const plan = prepareVerification([...files, "next.test.mjs"], f.root);
  const results = [];

  await assert.rejects(
    f.options.queue({ cwd: f.root }, (ticket) =>
      executeVerification(plan, ticket, results, {
        cores: 2,
        load: 0,
        available: 8 * 1024 ** 3,
      }),
    ),
    /Verification inputs changed/u,
  );
  assert.deepEqual(
    results.map((row) => row.id),
    files,
  );
  assert.throws(() => f.read(".handled"), { code: "ENOENT" });
});

test("fail-fast blocks the remaining checks on a failing or empty result, preserving evidence", async (t) => {
  const f = fixture(t);

  for (const failure of ["first", "second", "empty", null]) {
    const calls = [];
    let admissions = 0;

    const run = verifyChange(["--fail-fast", "--typecheck", ...files], {
      ...f.options,
      queue: async (_, admit) => {
        admissions++;

        return admit({
          waitedMs: 0,
          runCommand: async (program, args) => {
            calls.push([program, ...args]);

            const fail =
              (failure === "first" && calls.length === 1) ||
              (failure === "second" && calls.length === 2);

            return {
              code: fail ? 1 : 0,
              stdout:
                failure === "empty"
                  ? ""
                  : JSON.stringify([
                      {
                        file: args.at(-1),
                        success: !fail,
                        counts: { passed: fail ? 0 : 1, failed: fail ? 1 : 0 },
                      },
                    ]),
            };
          },
        });
      },
    });

    if (failure)
      await assert.rejects(run, /Required verification did not pass/u);
    else await run;
    assert.equal(admissions, 1);
    const executed = failure === null ? 3 : failure === "second" ? 2 : 1;
    assert.equal(calls.length, executed);
    const report = f.reports.at(-2);
    assert.deepEqual(report.counts, {
      selected: 3,
      executed,
      blocked: 3 - executed,
      skipped: 0,
    });
    assert.deepEqual(
      report.results.map((r) => r.status),
      failure === null
        ? ["passed", "passed", "passed"]
        : failure === "second"
          ? ["passed", "failed", "blocked"]
          : ["failed", "blocked", "blocked"],
    );
    assert.equal(report.status, failure ? "failed" : "passed");
  }
});

test("a plan parses each nearest Vitest manifest once and rechecks it on resubmission", (t) => {
  const f = fixture(t);
  const manifest = "packages/example/package.json";
  const scripts = { test: "vitest run" };
  const initial = JSON.stringify({ name: "@fixture/example", scripts });
  f.write(manifest, initial);

  const names = Array.from(
    { length: 20 },
    (_, i) => "packages/example/src/" + (i % 2) + "/" + i + ".test.ts",
  );

  for (const file of names) f.write(file, "export {};");

  const parse = t.mock.method(JSON, "parse");
  const { steps } = prepareVerification(names, f.root);
  parse.mock.restore();
  assert.equal(
    parse.mock.calls.filter((call) => call.arguments[0] === initial).length,
    1,
  );
  assert.equal(steps.length, 1);
  assert.equal(steps[0].id, "@fixture/example#test");
  assert.deepEqual(
    steps[0].command.slice(-names.length),
    names.map((name) => join(f.root, name)),
  );

  f.write(manifest, { name: "@fixture/changed", scripts });
  assert.equal(
    prepareVerification(names, f.root).steps[0].id,
    "@fixture/changed#test",
  );
  f.write("packages/example/src/1/package.json", {
    name: "@fixture/nested",
    scripts: { test: "node --test" },
  });
  assert.throws(
    () => prepareVerification(names, f.root),
    /Select a test in a Vitest workspace package/u,
  );
});

test("incompatible checkout, flags and missing results cannot be joined or silently pass", async (t) => {
  const f = fixture(t);
  assert.throws(() =>
    prepareVerification([join(project, "scripts/test-modes.test.mjs")], f.root),
  );
  assert.throws(() =>
    prepareVerification(["--typecheck", "--templates", files[0]], f.root),
  );
  assert.throws(() => prepareVerification(["--unknown", files[0]], f.root));
  assert.throws(() => prepareVerification(["missing.test.mjs"], f.root));
  const calls = [];
  await assert.rejects(
    verifyChange(["--overlays", files[0]], {
      ...f.options,
      queue: async (_opts, callback) =>
        callback({
          waitedMs: 0,
          async runCommand(name, args) {
            calls.push([name, ...args]);

            return {
              code: args.includes("check:overlays") ? 1 : 0,
              stdout: "",
            };
          },
        }),
    }),
  );
  assert.deepEqual(
    calls.slice(1).map((cmd) => cmd.at(-1)),
    ["check:overlays", "check:overlays:native"],
  );
  assert.deepEqual(
    f.reports.at(-2).results.map((r) => r.status),
    ["failed", "failed", "passed"],
  );
});

test(
  "a successful parent keeps ownership until its helper finishes",
  { skip: process.platform === "win32", timeout: 15_000 },
  async (t) => {
    const f = fixture(t);

    const parent = `
      const {spawn}=require("node:child_process");
      spawn(process.execPath, ["-e", process.argv[1]], {stdio: "ignore"}).unref();
    `;

    const short = `
      setTimeout(() => require("node:fs").writeFileSync(".handled", "done"), 100);
    `;

    const stuck = "setTimeout(() => process.exit(1),10000)";

    await f.options.queue({ cwd: f.root }, async (ticket) => {
      const run = (helper) =>
        ticket.runCommand(process.execPath, ["-e", parent, helper], {
          timeoutMs: 5000,
        });

      const result = await run(short);

      assert.equal(result.code, 0);
      assert.equal(f.read(".handled"), "done");
      await assert.rejects(run(stuck), /live descendants/u);
    });
  },
);

test("one ticket owns a single command and drains it before release", async (t) => {
  const f = fixture(t);
  let launch;

  const args = [
    "-e",
    'require("node:fs").writeFileSync(".handled","finished")',
  ];

  await assert.rejects(
    f.options.queue({ cwd: f.root }, (ticket) => {
      launch = ticket.runCommand;
      launch(process.execPath, args);
      assert.throws(() => launch(process.execPath, args), /ticket is busy/u);
    }),
    /before its command completed/u,
  );
  assert.equal(f.read(".handled"), "finished");
  assert.throws(() => launch(process.execPath, args), /ticket is closed/u);
});

test(
  "a real queue rejects stale inputs behind a live holder and at admission",
  { timeout: 20_000 },
  async (t) => {
    const f = fixture(t);

    const holder = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
    import { withBuildQueue } from ${JSON.stringify(new URL("./build-queue.mjs", import.meta.url).href)};
    await withBuildQueue({ label: "fixture", timeoutMs: 5000 }, async () => {
      process.stdout.write("ready");
      for await (const _ of process.stdin) break;
    });`,
      ],
      { cwd: f.root, timeout: 12_000, stdio: ["pipe", "pipe", "inherit"] },
    );

    const closed = once(holder, "close");
    t.after(() => holder.stdin.end());
    assert.equal(
      String(await Promise.race([once(holder.stdout, "data"), closed])),
      "ready",
    );

    const submit = (onTicketCreated) =>
      verifyChange(files, {
        ...f.options,
        queue: (opts, task) =>
          withBuildQueue(
            {
              ...opts,
              timeoutMs: 60_000,
              signal: AbortSignal.timeout(8_000),
              onTicketCreated,
            },
            task,
          ),
      });

    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    await assert.rejects(
      submit(() => {
        f.write(source, "changed behind a live holder");
        t.mock.timers.tick(15_000);
      }),
      /Source changed while queued/u,
    );
    assert.equal(JSON.parse(f.read(".git/queue/owner.json")).pid, holder.pid);
    assert.equal(f.reports.at(-2).counts.executed, 0);

    await assert.rejects(
      submit(() => {
        f.write(source, "changed just before admission");
        holder.stdin.end();
      }),
      /Source changed while queued/u,
    );
    assert.equal((await closed)[0], 0);
    assert.throws(() => f.read(".handled"), { code: "ENOENT" });
    assert.deepEqual(
      f.reports.at(-2).results.map((r) => r.status),
      ["skipped", "skipped"],
    );
  },
);

test("a package-local submission detects changes to dirty and untracked checkout inputs", (t) => {
  const f = fixture(t);
  const pkg = join(f.root, "packages/templates");

  for (const file of [source, files[0], "new-helper.mjs"]) {
    f.write(file, "dirty");
    const submitted = sourceSnapshot(pkg);
    f.write(file, "revised");
    assert.notEqual(sourceSnapshot(pkg), submitted);
  }
});

test("changed dirty or new source during admission starts no worker", async (t) => {
  const f = fixture(t);

  for (const file of [source, "helper.mjs", "turbo.json"]) {
    f.write(file, "dirty");
    let workers = 0;
    await assert.rejects(
      verifyChange(files, {
        ...f.options,
        queue: async (_opts, callback) => {
          f.write(file, "changed");

          return callback({
            waitedMs: 10,
            runCommand: () => {
              workers++;
            },
          });
        },
      }),
      /inputs changed/u,
    );
    assert.equal(workers, 0);
    assert.deepEqual(
      f.reports.at(-2).results.map((step) => step.status),
      ["skipped", "skipped"],
    );
  }
});

test("Turbo restores only verified templates and reruns invalid or incomplete inputs", async (t) => {
  const f = fixture(t);
  const observations = [];

  async function check(name, runs) {
    const { results, timings } = await f.batch(["--templates", files[0]]);
    assert.equal(f.count(), runs, name);
    assert.equal(results[1].passed, 1);
    observations.push({ name, runs, reuse: results[0].reuse, timings });
    assert.equal(
      f.read(".handled"),
      (files[0] + "\n").repeat(observations.length),
    );

    return f.read(generated);
  }

  const cold = await check("cold", 1);
  assert.equal(await check("warm", 1), cold);
  assert.equal(observations[1].reuse, "hit");
  f.write(source, "Fixture content changed\n");
  assert.notEqual(await check("dirty source", 2), cold);
  f.write(source.replace("fixture", "new"), "New template\n");
  assert.match(await check("untracked source", 3), /New template/u);
  f.write("pnpm-lock.yaml", f.read("pnpm-lock.yaml") + "# dependency change\n");
  await check("dependency lock", 4);
  const dependency = "packages/templates/node_modules/gray-matter/index.js";
  f.write(dependency, f.read(dependency) + "\n// parser revision\n");
  await check("installed dependency", 5);
  f.write(".gitignore", f.read(".gitignore") + "generated.md\n");
  f.write(source.replace("fixture", "generated"), "Generated input\n");
  const revised = await check("generated input", 6);
  assert.match(revised, /Generated input/u);
  environment(t, "NODE_OPTIONS", "--no-warnings");
  await check("runtime flags", 7);
  f.write(
    "packages/templates/scripts/write-generated.mjs",
    f.read("packages/templates/scripts/write-generated.mjs") +
      "\n// generator revision\n",
  );
  await check("toolchain", 8);
  rmSync(join(f.root, generated));
  assert.equal(await check("missing output", 9), revised);
  f.write(generated, "corrupted");
  assert.equal(await check("corrupt output", 10), revised);
  f.write(".turbo/verify-change/templates.json", "{");
  assert.equal(await check("incomplete evidence", 11), revised);
  t.diagnostic(JSON.stringify({ kind: "turbo", observations }));
});

test("interrupted sweeps resume whole pairs only when all outputs and conditions match", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "omnyo-sweep-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const units = ["keep", "change", "stop", "last"].map((id) => ({
    id,
    candidate: "candidate-A",
    conditions: "warm",
    outputs: ["before", "after"].map((name) => join(dir, id + "-" + name)),
  }));

  let interrupt = true;
  const events = [];

  const options = {
    async load(id) {
      try {
        return JSON.parse(readFileSync(join(dir, id), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    },
    save: (receipt) =>
      atomicWriteFile(join(dir, receipt.id), JSON.stringify(receipt)),
    async admit(run) {
      events.push("enter");

      try {
        return await run({});
      } finally {
        events.push("release");
      }
    },
    async measure(unit) {
      events.push(unit.id, "warmup", "before");
      writeFileSync(unit.outputs[0], unit.conditions);

      if (interrupt && unit.id === "stop") throw new Error("interrupted");
      events.push("after");
      writeFileSync(unit.outputs[1], unit.conditions);

      return unit.outputs.map(() => sha256Hex(unit.conditions));
    },
  };

  await assert.rejects(runSweep(units, options), (error) => {
    assert.deepEqual(error.units, {
      keep: "completed",
      change: "completed",
      stop: "interrupted",
      last: "missing",
    });

    return true;
  });
  events.length = 0;
  interrupt = false;
  units[1].conditions = "cold";
  assert.deepEqual(await runSweep(units, options), {
    keep: "retained",
    change: "completed",
    stop: "completed",
    last: "completed",
  });
  assert.deepEqual(
    events,
    ["change", "stop", "last"].flatMap((id) => [
      "enter",
      id,
      "warmup",
      "before",
      "after",
      "release",
    ]),
  );
  units[0].candidate = "candidate-B";
  writeFileSync(units[1].outputs[1], "damaged");
  assert.deepEqual(await runSweep(units, options), {
    keep: "completed",
    change: "completed",
    stop: "retained",
    last: "retained",
  });
  units[0].conditions = "revised";
  await assert.rejects(
    runSweep(units, { ...options, measure: async () => [] }),
    /incomplete/u,
  );
});

// INVARIANT: Host-dependent duration gates belong only in the explicit paired acceptance run.
test(
  "paired replay measures the same fresh checks with preparation inside and outside admission",
  { skip: process.env.OMNYO_MEASURE_VERIFICATION !== "1" },
  async (t) => {
    const f = fixture(t);
    await f.batch();
    const expected = sha256Hex(f.read(generated));
    const separate = [];
    let start = performance.now();
    let admissions = f.admissions.length;

    for (const file of files)
      separate.push(await f.batch(["--templates", file]));
    const separateMs = performance.now() - start;
    assert.equal(f.admissions.length - admissions, 2);
    admissions = f.admissions.length;
    start = performance.now();
    const batched = await f.batch();
    const batchedMs = performance.now() - start;
    assert.equal(f.admissions.length - admissions, 1);

    const coverage = (batch) =>
      batch.results
        .filter(({ id }) => id !== templateTask)
        .map(({ id, status, passed }) => ({ id, status, passed }));

    assert.deepEqual(separate.flatMap(coverage), coverage(batched));
    assert.equal(f.count(), 1);
    t.diagnostic(
      JSON.stringify({
        kind: "synthetic-batching",
        cache: "warm",
        separateMs,
        batchedMs,
        separate,
        batched,
      }),
    );
    const observations = [];

    async function trial(side, pair) {
      const start = performance.now();
      const before = f.read(".handled");
      const load = loadavg()[0];
      let row;

      if (side === "prepared") {
        row = await f.batch(files);
      } else {
        const timings = {};
        const results = [];
        let entered;
        let done;
        await f.options.queue(
          {
            label: "verify:change",
            taskClass: "verification",
            waitPolicy: "development",
            cwd: f.root,
            build: false,
            supersedeScope: null,
          },
          async (ticket) => {
            entered = ticket.admittedAt;
            timings.waitMs = ticket.waitedMs;
            const preparation = performance.now();
            const plan = prepareVerification(files, f.root);
            f.options.log(
              JSON.stringify({
                steps: plan.steps,
                requires: "Every check passes",
              }),
            );
            timings.preparationMs = performance.now() - preparation;
            await executeVerification(plan, ticket, results);
            const reporting = performance.now();
            f.options.log(JSON.stringify({ results, status: "passed" }));
            done = performance.now();
            timings.reportingMs = done - reporting;
          },
        );
        const released = performance.now();
        timings.exclusiveMs = released - entered;
        timings.cleanupMs = released - done;
        row = { results, timings };
      }

      const elapsedMs = performance.now() - start;

      const outputs = row.results.map(({ id, status, passed }) => ({
        id,
        status,
        passed,
      }));

      assert.deepEqual(
        outputs,
        files.map((id) => ({ id, status: "passed", passed: 1 })),
      );
      const handled = f.read(".handled");
      assert.ok(handled.startsWith(before));
      assert.deepEqual(
        handled.slice(before.length).trim().split("\n").sort(),
        files,
      );
      assert.equal(f.count(), 1);
      assert.equal(sha256Hex(f.read(generated)), expected);
      observations.push({
        pair,
        side,
        load,
        elapsedMs,
        ...row.timings,
        outputs,
      });
    }

    for (let pair = 1; pair <= 5; pair++) {
      const order = pair % 2 ? ["inside", "prepared"] : ["prepared", "inside"];

      for (const side of order) await trial(side, pair);
    }

    function summary(side, n) {
      const rows = observations.filter((row) => row.side === side).slice(0, n);

      const stats = (key) => {
        const times = rows.map((row) => row[key]).sort((a, b) => a - b);

        return {
          min: times[0],
          median: times[Math.floor(n / 2)],
          p90: times[Math.ceil(n * 0.9) - 1],
          max: times.at(-1),
        };
      };

      return {
        side,
        n,
        waitMs: stats("waitMs"),
        exclusiveMs: stats("exclusiveMs"),
        elapsedMs: stats("elapsedMs"),
      };
    }

    const summaries = [3, 5].map((n) => ({
      inside: summary("inside", n),
      prepared: summary("prepared", n),
    }));

    t.diagnostic(
      JSON.stringify({
        kind: "synthetic-paired",
        cores: availableParallelism(),
        observations,
        summaries,
      }),
    );

    for (const { inside, prepared } of summaries)
      assert.ok(prepared.exclusiveMs.median < inside.exclusiveMs.median);
  },
);

test(
  "development files batch by Vitest package and validate automatic template reuse",
  { timeout: 120_000, skip: process.platform === "win32" },
  async (t) => {
    const f = fixture(t);
    const pkg = "packages/templates";
    const manifest = JSON.parse(f.read(pkg + "/package.json"));
    manifest.scripts.test = "vitest run";
    f.write(pkg + "/package.json", manifest);
    const config = JSON.parse(f.read("turbo.json"));
    config.tasks.test = { dependsOn: [templateTask] };
    f.write("turbo.json", config);
    symlinkSync(
      join(project, "node_modules/vitest"),
      join(f.root, "node_modules/vitest"),
      "dir",
    );
    mkdirSync(join(f.root, "node_modules/.bin"));
    symlinkSync(
      join(project, "node_modules/vitest/vitest.mjs"),
      join(f.root, "node_modules/.bin/vitest"),
    );

    const names = ["one.test.ts", "two.test.ts"].map(
      (name) => pkg + "/" + name,
    );

    for (const name of names)
      f.write(
        name,
        `
    import {expect,test} from "vitest";
    import {readFileSync,appendFileSync} from "node:fs";
    test("reads templates",()=>{
      expect(readFileSync("src/generated/templates.generated.ts","utf8")).toContain("Fixture content");
      appendFileSync(".handled","x");
    });
  `,
      );
    const input = [...names, names[0]];

    const trace = join(f.root, "node_modules/trace.cjs");
    f.write(
      "node_modules/trace.cjs",
      `if (process.argv[3] === "${templateTask}")
      require("node:fs").appendFileSync(${JSON.stringify(join(f.root, ".turbo/launches"))}, "x");
    `,
    );
    environment(t, "NODE_OPTIONS", `--require="${trace}"`);

    for (const i of [1, 2, 3]) {
      if (i === 3) f.write(generated, "corruption");
      const { results } = await f.batch(input);
      assert.equal(f.admissions.length, i);
      assert.equal(results.length, 1);
      assert.equal(results[0].status, "passed");
      assert.equal(f.count(), i === 3 ? 2 : 1);
      assert.equal(f.read(".turbo/launches").length, i === 3 ? 2 : 1);
      assert.equal(f.read(pkg + "/.handled").length, i * 2);
    }

    const mixed = execFileSync(
      process.execPath,
      [
        join(project, "scripts/test-modes.mjs"),
        "dev",
        "--workspace",
        f.root,
        "--",
        ...input,
        files[0],
      ],
      { cwd: f.root, encoding: "utf8", timeout: 45_000 },
    );

    assert.match(mixed, /"executedTests":2/u);
    assert.ok(f.read(".handled").includes(files[0]));
    assert.equal(f.read(pkg + "/.handled").length, 8);
    assert.equal(f.count(), 2);

    await f.batch(["--templates", ...names]);
    assert.equal(f.count(), 2);
    assert.equal(f.read(pkg + "/.handled").length, 10);

    config.tasks[templateTask].cache = false;
    f.write("turbo.json", config);
    await f.batch(names);
    await f.batch(names);
    assert.equal(f.count(), 4);
    assert.equal(f.read(pkg + "/.handled").length, 14);

    f.write("packages/other/package.json", {
      name: "@fixture/other",
      scripts: { test: "vitest run" },
    });
    f.write("packages/other/check.test.ts", "export {};");

    const plan = prepareVerification(
      [...names, "packages/other/check.test.ts", files[0]],
      f.root,
    );

    assert.equal(plan.steps.length, 3);
    assert.throws(() =>
      prepareVerification(["--templates", "--typecheck", ...names], f.root),
    );
  },
);
