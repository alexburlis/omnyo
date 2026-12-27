import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { verificationWorkers } from "./lib/verification-workers.mjs";
import { testQueueOptions } from "./test-modes.mjs";

const source = dirname(fileURLToPath(import.meta.url));

async function fixture(t, outcome = "passed") {
  const root = await mkdtemp(join(tmpdir(), "omnyo-test-mode-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "bin"));
  await mkdir(join(root, "packages/example/test"), { recursive: true });

  for (const file of [
    "scripts/test-modes.mjs",
    "scripts/verify-change.mjs",
    "scripts/lib/node-test-reporter.mjs",
    "scripts/build-queue.mjs",
    "scripts/lib/build-cache.mjs",
    "scripts/lib/process-owner.mjs",
    "scripts/lib/queue-command.mjs",
    "scripts/lib/queue-estimate.mjs",
    "scripts/lib/queue-metrics.mjs",
    "scripts/lib/typecheck-metrics.mjs",
    "scripts/lib/verification-workers.mjs",
    "scripts/lib/verification-inputs.mjs",
    "scripts/lib/verify-templates.mjs",
    "packages/process-utils/src/storage-admission.mjs",
    "packages/environment-provider-host/src/storage-pressure.mjs",
    "packages/environment-provider-host/src/storage-guard.mjs",
    "packages/environment-provider-host/src/storage-percent.mjs",
  ]) {
    const target = join(root, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(source, "..", file), target);
  }

  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "fixture" }),
  );
  await writeFile(
    join(root, "packages/example/package.json"),
    JSON.stringify({
      name: "@fixture/example",
      scripts: { test: "vitest run" },
    }),
  );
  await writeFile(
    join(root, "packages/example/test/contract.test.mjs"),
    "export {};\n",
  );
  const tool = join(root, "bin/pnpm");
  await writeFile(
    tool,
    `#!${process.execPath}
const fs = require("node:fs");
const path = require("node:path");
const root = ${JSON.stringify(root)};
const args = process.argv.slice(2);
if (args[0] === "-r") { if (${JSON.stringify(outcome)} === "discovery-unavailable") process.exit(1); console.log(JSON.stringify([{name:"fixture",path:root},{name:"@fixture/example",path:path.join(root,"packages/example")},...(fs.existsSync(path.join(root,"packages/other/package.json"))?[{name:"@fixture/other",path:path.join(root,"packages/other")}]:[]) ])); process.exit(0); }
fs.appendFileSync(path.join(root,"commands.jsonl"), JSON.stringify(args)+"\\n");
const outcome = ${JSON.stringify(outcome)};
if(args.includes("--filter=@fixture/other") && args.some(arg=>arg.startsWith("--maxWorkers") || arg.startsWith("--reporter") || arg.startsWith("--outputFile")))process.exit(3);
const template = "@omnyo/templates#generate:templates";
const taskPath = path.join(root, "template.json");
if (args[0] === "--version") { console.log("10.34.5"); process.exit(0); }
if (args.includes("--dry=json")) {
  const tasks = [{taskId:"@fixture/example#test",directory:"packages/example",dependencies:["@fixture/example#generate"]},{taskId:"@fixture/example#generate",dependencies:[]}];
  if (fs.existsSync(taskPath)) {
    tasks[0].dependencies.push(template);
    tasks.push({ taskId: template, ...JSON.parse(fs.readFileSync(taskPath, "utf8")) });
  }
  console.log(JSON.stringify({tasks}));
  process.exit(0);
}
if (args.includes(template)) {
  fs.writeFileSync(path.join(root,"packages/templates/src/generated/templates.generated.ts"), "generated");
  process.exit(0);
}
if (args.includes("@fixture/example#generate")) { if(outcome === "prerequisite-failed") process.exit(1); fs.writeFileSync(path.join(root,"prerequisites-complete"),"yes"); process.exit(0); }
if(args.includes("--only") && !fs.existsSync(path.join(root,"prerequisites-complete"))) process.exit(2);
fs.appendFileSync(path.join(root,"executions.jsonl"), JSON.stringify({report:args.find(a=>a.startsWith("--outputFile.json="))})+"\\n");
if (outcome === "termination-denied") {
  process.once("SIGTERM", () => setTimeout(() => process.exit(0), 3000));
  fs.writeFileSync(path.join(root,"test-child.pid"), String(process.pid));
  setTimeout(() => process.exit(1), 25000);
} else {
const status = outcome === "failed" ? "failed" : "passed";
const report = {success: status === "passed",numPassedTests:["passed","discovery-unavailable"].includes(outcome) ? 2 : 0,numFailedTests:status === "failed" ? 1 : 0,testResults:[{name:path.join(root,"packages/example/test/contract.test.mjs"),status,assertionResults:outcome === "empty" ? [] : Array.from({length:outcome === "passed"?2:1},(_,index)=>({fullName:"public behavior "+index,status,failureMessages:status === "failed" ? ["real failure"] : []}))}]};
if (outcome === "missing-count") delete report.numPassedTests;
const output = args.find(a=>a.startsWith("--outputFile.json="));
if(output && outcome!=="missing-report"){const target=output.split("=").slice(1).join("=");const actual=path.isAbsolute(target)?target:path.join(root,"packages/example",target);fs.mkdirSync(path.dirname(actual),{recursive:true});fs.writeFileSync(actual,JSON.stringify(report));} else console.log(JSON.stringify(report));
if (outcome === "failed" && args.includes("--reporter=default")) console.error("public behavior 0: real failure");
process.exit(status === "failed" ? 1 : 0);
}
`,
  );
  await chmod(tool, 0o755);
  await mkdir(join(root, "node_modules/turbo/bin"), { recursive: true });
  await writeFile(
    join(root, "node_modules/turbo/bin/turbo"),
    (await readFile(tool, "utf8")).replace(
      "const args = process.argv.slice(2);",
      'const args = ["exec", "turbo", ...process.argv.slice(2)];',
    ),
  );

  return {
    root,
    report: join(root, "result.json"),
    async run(
      extra = [],
      files = ["test/contract.test.mjs"],
      mode = "dev",
      nodeArgs = [],
    ) {
      const child = spawn(
        process.execPath,
        [
          ...nodeArgs,
          join(root, "scripts/test-modes.mjs"),
          mode,
          ...(mode === "dev"
            ? ["--package", "@fixture/example", ...extra, "--", ...files]
            : extra),
        ],
        {
          cwd: root,
          env: (() => {
            const nextEnv = {
              ...process.env,
              HOME: root,
              USERPROFILE: root,
              OMNYO_DATA_DIR: join(root, ".omnyo"),
              PATH: join(root, "bin") + ":" + process.env.PATH,
            };

            delete nextEnv.OMNYO_BUILD_QUEUE_DIR;
            delete nextEnv.OMNYO_BUILD_QUEUE_HELD;

            return nextEnv;
          })(),
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      let output = "";
      child.stdout.on("data", (data) => (output += data));
      child.stderr.on("data", (data) => (output += data));

      const code = await new Promise((done, reject) => {
        child.once("error", reject);
        child.once("close", done);
      });

      return { code, output };
    },
  };
}

test("verification limits use the admitted host's CPU, load and memory", () => {
  const host = { cores: 12, load: 2, available: 32 * 1024 ** 3 };
  assert.equal(verificationWorkers(6, host), 6);
  assert.equal(verificationWorkers(8, host), 8);
  assert.equal(verificationWorkers(24, host), 12);
  assert.equal(verificationWorkers(6, { ...host, cores: 4 }), 4);
  assert.equal(verificationWorkers(6, { ...host, load: 12 }), 3);
  assert.equal(verificationWorkers(6, { ...host, cores: 24, load: 17 }), 3);
  assert.equal(
    verificationWorkers(6, { ...host, available: 4 * 1024 ** 3 }),
    2,
  );

  for (const input of [{ cores: 1 }, { load: NaN }, { available: 0 }])
    assert.equal(verificationWorkers(6, { ...host, ...input }), 1);
});

test("development keeps its test deadline after prerequisites finish", async (t) => {
  const f = await fixture(t);
  const preload = join(f.root, "preparation-clock.mjs");
  await writeFile(
    preload,
    `import { existsSync } from "node:fs";
const now = performance.now.bind(performance);
performance.now = () => now() + (existsSync(${JSON.stringify(join(f.root, "prerequisites-complete"))}) ? 15000 : 0);
`,
  );

  const result = await f.run(
    ["--report-file", f.report],
    ["test/contract.test.mjs"],
    "dev",
    ["--import", preload],
  );

  assert.equal(result.code, 0, result.output);
  const report = JSON.parse(await readFile(f.report, "utf8"));
  assert.equal(report.prerequisites.completed, true);
  assert.equal(report.executedTests, 2);
  assert.equal(report.deadlineMs, 15000);
  assert.ok(report.elapsedMs <= report.deadlineMs);
  assert.ok(report.preparationMs >= 15000);
});

test("a termination error preserves the failed execution receipt", async (t) => {
  const f = await fixture(t, "termination-denied");
  const preload = join(f.root, "termination-error.mjs");
  await writeFile(
    preload,

    `const kill = process.kill.bind(process);
process.kill = (pid, signal) => {
  if (pid < 0 && signal === "SIGKILL") throw Object.assign(new Error("fixture termination denied"), { code: "EPERM" });
  return kill(pid, signal);
};
`,
  );

  const run = await f.run(["--report-file", f.report], undefined, "dev", [
    "--import",
    preload,
  ]);

  assert.equal(run.code, 1, run.output);
  const pid = Number(await readFile(join(f.root, "test-child.pid"), "utf8"));
  const deadline = Date.now() + 3000;

  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
      await new Promise((done) => setTimeout(done, 25));
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
      break;
    }
  }

  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const report = JSON.parse(await readFile(f.report, "utf8"));
  assert.equal(report.status, "failed");
  assert.equal(report.executedTests, 0);
  assert.equal(report.reason, "execution-incomplete");
  assert.equal(report.prerequisites.completed, true);
  assert.match(run.output, /fixture termination denied/u);
});

for (const outcome of ["passed", "failed", "empty"]) {
  test(`selective report preserves actual ${outcome} execution`, async (t) => {
    const f = await fixture(t, outcome);
    const run = await f.run(["--report-file", f.report]);
    assert.equal(run.code, outcome === "passed" ? 0 : 1, run.output);

    const report = JSON.parse(
      await readFile(f.report, "utf8").catch((error) => {
        throw new Error(
          "Missing execution receipt. " + run.output.slice(-1500),
          { cause: error },
        );
      }),
    );

    assert.equal(report.status, outcome === "passed" ? "passed" : "failed");
    assert.equal(
      report.executedTests,
      outcome === "passed" ? 2 : outcome === "failed" ? 1 : 0,
    );
    assert.equal(report.reports[0].name, "@fixture/example");
    assert.equal(report.deadlineMs, 15000);
    assert.deepEqual(report.selection.files, ["test/contract.test.mjs"]);
  });
}

test("selective report refuses missing files and protects an existing receipt", async (t) => {
  const f = await fixture(t);

  const missing = await f.run(
    ["--report-file", f.report],
    ["test/missing.test.mjs"],
  );

  assert.equal(missing.code, 1);
  assert.match(missing.output, /Test file is missing.*missing\.test\.mjs/u);
  await assert.rejects(readFile(f.report), { code: "ENOENT" });
  await writeFile(f.report, "retained");
  assert.equal((await f.run(["--report-file", f.report])).code, 1);
  assert.equal(await readFile(f.report, "utf8"), "retained");
  await assert.rejects(readFile(join(f.root, "executions.jsonl")), {
    code: "ENOENT",
  });
});

test("a selected package executes without enumerating unrelated workspaces", async (t) => {
  const f = await fixture(t, "discovery-unavailable");
  const run = await f.run(["--report-file", f.report]);
  assert.equal(run.code, 0, run.output);
  const report = JSON.parse(await readFile(f.report, "utf8"));
  assert.equal(report.executedTests, 2);
  assert.equal(report.prerequisites.completed, true);
});

test("the operator runner executes the selected checkout instead of its own workspace", async (t) => {
  const operator = await fixture(t, "failed");
  const target = await fixture(t);

  const run = await operator.run([
    "--workspace",
    target.root,
    "--report-file",
    operator.report,
  ]);

  assert.equal(run.code, 0, run.output);
  assert.equal(
    JSON.parse(await readFile(operator.report, "utf8")).executedTests,
    2,
  );
  await assert.rejects(readFile(join(operator.root, "executions.jsonl")), {
    code: "ENOENT",
  });
  assert.ok(
    (await readFile(join(target.root, "executions.jsonl"), "utf8")).length > 0,
  );
});

async function readJsonLines(path) {
  return (await readFile(path, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test("refuses a locked default report before preparing dependencies", async (t) => {
  const f = await fixture(t);
  const shared = join(f.root, "packages/example/.turbo/test-modes");
  await mkdir(shared, { recursive: true });
  await writeFile(join(shared, "vitest.json.lock"), "another run");
  await writeFile(join(shared, "vitest.json"), "retained report");

  const result = await f.run();
  const commands = await readJsonLines(join(f.root, "commands.jsonl"));

  assert.equal(result.code, 1);
  assert.match(result.output, /already locked/u);
  assert.equal(
    await readFile(join(shared, "vitest.json.lock"), "utf8"),
    "another run",
  );
  assert.equal((await f.run()).code, 1);
  assert.ok(
    !commands.some((args) => args.includes("@fixture/example#generate")),
  );
  assert.equal(
    await readFile(join(shared, "vitest.json"), "utf8"),
    "retained report",
  );
});

test("prints failed assertions without requiring a report file", async (t) => {
  const f = await fixture(t, "failed");
  const result = await f.run();

  assert.equal(result.code, 1);
  assert.match(result.output, /public behavior 0: real failure/u);
});

test("an explicit report isolates Vitest output from another run's lock", async (t) => {
  const f = await fixture(t);
  const shared = join(f.root, "packages/example/.turbo/test-modes");
  await mkdir(shared, { recursive: true });
  await writeFile(join(shared, "vitest.json.lock"), "another run");
  await writeFile(join(shared, "vitest.json"), "retained report");

  const result = await f.run(["--report-file", f.report]);

  assert.equal(result.code, 0, result.output);
  assert.equal(JSON.parse(await readFile(f.report, "utf8")).executedTests, 2);
  assert.equal(
    await readFile(join(shared, "vitest.json.lock"), "utf8"),
    "another run",
  );
  assert.equal(
    await readFile(join(shared, "vitest.json"), "utf8"),
    "retained report",
  );
});

test("selective force retains the original bounded runner and Turbo prerequisites", async (t) => {
  const f = await fixture(t);
  const run = await f.run(["--report-file", f.report, "--force"]);
  assert.equal(run.code, 0, run.output);

  const command = (await readJsonLines(join(f.root, "commands.jsonl"))).find(
    (args) => args.includes("--only"),
  );

  assert.ok(command.includes("--maxWorkers=1"));
  assert.ok(command.includes("--force"));
  assert.ok(command.includes("--filter=@fixture/example"));
  assert.ok(command.includes("--only"));
});

test("explicit major mode retains the full workspace and 180-second deadline", async (t) => {
  const f = await fixture(t);
  const run = await f.run(["--report-file", f.report], [], "full");
  assert.equal(run.code, 0, run.output);
  const report = JSON.parse(await readFile(f.report, "utf8"));
  assert.equal(report.mode, "full");
  assert.equal(report.deadlineMs, 180000);
  assert.equal(report.executedTests, 2);

  const command = JSON.parse(
    (await readFile(join(f.root, "commands.jsonl"), "utf8")).trim(),
  );

  assert.ok(command.includes("--summarize"));
  assert.ok(!command.some((argument) => argument.startsWith("--filter=")));
  assert.ok(
    command.some((arg) => arg.startsWith("--outputFile.json=.vitest-report/")),
  );
});

test("full mode executes root test:scripts when defined", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.root, "package.json"),
    JSON.stringify({
      name: "fixture",
      scripts: { "test:scripts": "node --test scripts/*.test.mjs" },
    }),
  );

  const run = await f.run(["--report-file", f.report], [], "full");
  assert.equal(run.code, 0, run.output);

  const commands = await readJsonLines(join(f.root, "commands.jsonl"));

  assert.equal(commands.length, 2);
  assert.deepEqual(commands[1], ["run", "test:scripts"]);
});

test("different receipts retain stable checked prerequisites and execute both selections", async (t) => {
  const f = await fixture(t);
  const second = join(f.root, "second.json");

  for (const report of [f.report, second]) {
    const result = await f.run(["--report-file", report]);
    assert.equal(result.code, 0, result.output);
    assert.equal(JSON.parse(await readFile(report, "utf8")).executedTests, 2);
  }

  const commands = await readJsonLines(join(f.root, "commands.jsonl"));

  const prerequisites = commands.filter((args) =>
    args.includes("@fixture/example#generate"),
  );

  assert.equal(prerequisites.length, 2);

  const stable = (args) =>
    args.filter((arg) => !arg.startsWith("--concurrency="));

  assert.deepEqual(stable(prerequisites[0]), stable(prerequisites[1]));

  for (const args of prerequisites)
    assert.ok(args.some((arg) => /^--concurrency=[1-8]$/u.test(arg)));
  assert.ok(!prerequisites[0].includes("--force"));

  const executions = await readJsonLines(join(f.root, "executions.jsonl"));

  assert.equal(executions.length, 2);
  assert.notEqual(executions[0].report, executions[1].report);

  for (const [index, path] of [f.report, second].entries()) {
    const output = executions[index].report;
    assert.ok(output.startsWith("--outputFile.json=" + path + "."));
    assert.match(output, /\.[0-9a-f-]{36}\.vitest\.json$/u);
    await assert.rejects(readFile(output.slice("--outputFile.json=".length)), {
      code: "ENOENT",
    });
  }
});

test("failed prerequisite refuses actual selected test execution", async (t) => {
  const f = await fixture(t, "prerequisite-failed");
  const stale = join(f.root, "packages/example/.turbo/test-modes");
  await mkdir(stale, { recursive: true });
  await writeFile(
    join(stale, "vitest.json"),
    JSON.stringify({ numPassedTests: 9, numFailedTests: 0, testResults: [] }),
  );
  const result = await f.run(["--report-file", f.report]);
  assert.equal(result.code, 1, result.output);
  await assert.rejects(readFile(join(f.root, "executions.jsonl")), {
    code: "ENOENT",
  });
  const report = JSON.parse(await readFile(f.report, "utf8"));
  assert.equal(report.status, "failed");
  assert.equal(report.executedTests, 0);
});

test("a successful process still fails for an incomplete execution report", async (t) => {
  const f = await fixture(t, "missing-count");
  const run = await f.run(["--report-file", f.report]);
  assert.equal(run.code, 1);
  const report = JSON.parse(await readFile(f.report, "utf8"));
  assert.equal(report.status, "failed");
  assert.equal(report.reason, "execution-incomplete");
});

test("development supersedes only an equivalent selection without a separate receipt", async (t) => {
  const f = await fixture(t);

  const git = (...args) =>
    execFileSync("git", args, { cwd: f.root, timeout: 10000 });

  git("init", "-q");
  git(
    "-c",
    "core.hooksPath=.no-hooks",
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.invalid",
    "commit",
    "--allow-empty",
    "-qm",
    "Fixture",
    "--no-gpg-sign",
  );
  const values = { package: "@fixture/example", testNamePattern: "first" };
  const files = ["test/contract.test.mjs", "test/other.test.mjs"];
  const other = join(f.root, "packages/example", files[1]);
  await writeFile(other, "export {};");

  const selection = (overrides = {}, paths = files, root = f.root) =>
    testQueueOptions("dev", root, { ...values, ...overrides }, paths);

  const scope = selection().supersedeScope;
  assert.ok(scope);
  assert.equal(selection().waitPolicy, "development");
  assert.equal(selection().taskClass, "test");
  assert.equal(
    selection({}, [files[1], "./" + files[0]]).supersedeScope,
    scope,
  );
  assert.notEqual(
    selection({ package: "@fixture/other" }).supersedeScope,
    scope,
  );
  assert.notEqual(
    selection({ testNamePattern: "second" }).supersedeScope,
    scope,
  );
  assert.notEqual(selection({ force: true }).supersedeScope, scope);
  assert.notEqual(selection({}, files, "/other").supersedeScope, scope);
  assert.notEqual(selection({}, [files[0]]).supersedeScope, scope);
  assert.equal(
    selection({ "report-file": "receipt.json" }).supersedeScope,
    null,
  );
  assert.equal(selection({}, ["../a.test.ts"]).supersedeScope, null);
  await writeFile(other, "export const changed = true;");
  assert.notEqual(selection().supersedeScope, scope);
  const full = testQueueOptions("full", f.root, {}, []);
  assert.equal(full.waitPolicy, undefined);
  assert.equal(full.taskClass, "test-full");
  assert.equal(full.supersedeScope, null);
});

test("a successful partial Vitest report fails the whole selected batch", async (t) => {
  const f = await fixture(t);
  await writeFile(
    join(f.root, "packages/example/test/second.test.ts"),
    "export {};\n",
  );

  const result = await f.run(
    ["--report-file", f.report],
    ["test/contract.test.mjs", "test/second.test.ts"],
  );

  assert.notEqual(result.code, 0, result.output);
  assert.match(result.output, /second.test.ts/);
  assert.equal(JSON.parse(await readFile(f.report, "utf8")).status, "failed");
});

test("dev forwards the verified template task and always runs the requested tests", async (t) => {
  const f = await fixture(t);

  const write = async (file, value = "{}") => {
    const path = join(f.root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, value);
  };

  for (const file of [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "turbo.json",
    "node_modules/turbo/package.json",
    "packages/templates/package.json",
    "packages/templates/scripts/generate-templates.mjs",
    "packages/templates/scripts/write-generated.mjs",
    "packages/templates/src/templates/example.md",
    "packages/templates/node_modules/gray-matter/package.json",
  ])
    await write(file);
  const output = "packages/templates/src/generated/templates.generated.ts";
  await write(output, "seed");

  let executions = 0;

  async function check(hash, cache, count) {
    await write(
      "template.json",
      JSON.stringify({ hash, resolvedTaskDefinition: { cache } }),
    );
    const result = await f.run();
    assert.equal(result.code, 0, result.output);
    const commands = await readJsonLines(join(f.root, "commands.jsonl"));
    assert.equal(
      commands.filter((args) =>
        args.includes("@omnyo/templates#generate:templates"),
      ).length,
      count,
    );
    assert.equal(
      commands.filter((args) => args.includes("--only")).length,
      ++executions,
    );
  }

  await check("first", true, 1);
  await check("first", true, 1);
  await check("next", true, 2);
  await write(output, "corrupt");
  await check("next", true, 3);
  await check("next", false, 4);
  await check(undefined, true, 5);
});

test("an unrelated sidecar survives success and failure", async (t) => {
  for (const outcome of ["passed", "failed"]) {
    const f = await fixture(t, outcome);
    const sidecar = f.report + ".vitest.json";
    await writeFile(sidecar, "foreign");
    assert.equal(
      (await f.run(["--report-file", f.report])).code,
      outcome === "passed" ? 0 : 1,
    );
    assert.equal(await readFile(sidecar, "utf8"), "foreign");
  }
});

test("full mode never forwards Vitest options to a Node task or reports an invented total", async (t) => {
  const f = await fixture(t);
  const pkg = join(f.root, "packages/other");
  await mkdir(pkg);
  await writeFile(
    join(pkg, "package.json"),
    JSON.stringify({
      name: "@fixture/other",
      scripts: { test: "node --test" },
    }),
  );
  const result = await f.run(["--report-file", f.report], [], "full");
  assert.equal(result.code, 0, result.output);
  const receipt = JSON.parse(await readFile(f.report, "utf8"));
  assert.equal(receipt.executedTests, null);
  assert.equal(receipt.reports.length, 1);
  const normal = await f.run([], [], "full");
  assert.equal(normal.code, 0, normal.output);
  assert.match(normal.output, /"executedTests":null/u);
  const commands = await readJsonLines(join(f.root, "commands.jsonl"));
  assert.equal(
    commands.filter((cmd) => cmd.includes("--filter=@fixture/other")).length,
    2,
  );
});

test("a stale file never counts as a missing package report", async (t) => {
  const f = await fixture(t, "missing-report");
  const reports = join(f.root, "packages/example/.vitest-report");
  await mkdir(reports, { recursive: true });
  const stale = join(reports, "vitest.json");

  const previous = JSON.stringify({
    numPassedTests: 42,
    numFailedTests: 0,
    success: true,
  });

  await writeFile(stale, previous);
  const result = await f.run(["--report-file", f.report], [], "full");
  assert.equal(result.code, 1);
  assert.match(
    result.output,
    /Missing or invalid Vitest report for @fixture\/example/u,
  );
  assert.equal(await readFile(stale, "utf8"), previous);
});
