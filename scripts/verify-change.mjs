#!/usr/bin/env node
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BuildQueueSupersededError, withBuildQueue } from "./build-queue.mjs";
import { sourceSnapshot } from "./lib/verification-inputs.mjs";
import { verificationWorkers } from "./lib/verification-workers.mjs";
import {
  prepareTemplates,
  templateCommand,
  templateTask,
} from "./lib/verify-templates.mjs";

const defaultRoot = fileURLToPath(new URL("../", import.meta.url));

const usage = `pnpm verify:change [--fail-fast] [--templates] [--overlays] [--typecheck] -- scripts/one.test.mjs scripts/two.test.mjs
Select Node and Vitest files in this checkout. Each Vitest package runs as a group.
--fail-fast requires each preceding step to pass before starting the next.
--templates prepares the template source once for all selected files.
--overlays runs both renderer and native checks.
--typecheck runs typecheck:dev with its own prerequisites and overlay selection.
Run typecheck:dev separately if supplying explicit prerequisites or overlay checks.
Preparation commands have 60 seconds each. Each check has five minutes after admission.`;

function select(root, file) {
  const path = resolve(root, file);
  const local = relative(root, path);

  if (
    !/\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(local) ||
    isAbsolute(local) ||
    local.startsWith(".." + sep) ||
    realpathSync(path) !== path ||
    !statSync(path).isFile()
  )
    throw new Error("Select an existing test in this checkout.");

  return local;
}

function vitestPackage(root, file, owners) {
  if (/\.[cm]?js$/u.test(file)) return null;

  const visited = [];
  let owner;

  for (
    let dir = dirname(resolve(root, file));
    dir !== root;
    dir = dirname(dir)
  ) {
    owner = owners.get(dir);

    if (owner) break;
    visited.push(dir);
    const path = resolve(dir, "package.json");

    if (!existsSync(path)) continue;

    if (realpathSync(path) !== path)
      throw new Error("Unexpected package location.");
    const { name, scripts } = JSON.parse(readFileSync(path, "utf8"));

    if (
      /^vitest\s+run(?:\s|$)/u.test(scripts?.test ?? "") &&
      typeof name === "string" &&
      /^(?:@[\w.-]+\/)?[\w.-]+$/u.test(name)
    )
      owner = name;
    break;
  }

  if (!owner)
    throw new Error("Select a test in a Vitest workspace package: " + file);

  for (const dir of visited) owners.set(dir, owner);

  return owner;
}

/** A submission has exactly one checkout, input snapshot and set of flags.
 * Different submissions always take their own place in line. */
export function prepareVerification(args, cwd = defaultRoot) {
  const root = realpathSync(cwd);

  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "fail-fast": { type: "boolean" },
      templates: { type: "boolean" },
      overlays: { type: "boolean" },
      typecheck: { type: "boolean" },
    },
  });

  const files = [...new Set(positionals.map((input) => select(root, input)))];

  if (
    (!files.length && !values.overlays && !values.typecheck) ||
    (values.templates && !files.length) ||
    (values.typecheck && (values.overlays || values.templates))
  )
    throw new Error(usage);

  const snapshot = sourceSnapshot(root);

  if (!snapshot) throw new Error("Verification needs a Git checkout.");
  const steps = [];

  if (values.templates)
    steps.push({
      id: templateTask,
      needs: [],
      command: templateCommand,
    });

  const groups = new Map();
  const owners = new Map();

  for (const file of files) {
    const pkg = vitestPackage(root, file, owners);

    if (pkg) {
      if (!groups.has(pkg)) groups.set(pkg, []);
      groups.get(pkg).push(file);
    } else {
      steps.push({
        id: file,
        needs: values.templates ? [templateTask] : [],
        nodeFile: resolve(root, file),
      });
    }
  }

  for (const [pkg, selected] of groups) {
    steps.push({
      id: pkg + "#test",
      needs: values.templates ? [templateTask] : [],
      command: [
        process.execPath,
        fileURLToPath(new URL("test-modes.mjs", import.meta.url)),
        "dev",
        "--workspace",
        root,
        "--package",
        pkg,
        "--",
        ...selected.map((file) => resolve(root, file)),
      ],
    });
  }

  if (values.typecheck)
    steps.push({
      id: "typecheck:dev",
      needs: [],
      command: ["pnpm", "run", "typecheck:dev"],
    });

  if (values.overlays)
    for (const id of ["check:overlays", "check:overlays:native"])
      steps.push({ id, needs: [], command: ["pnpm", "run", id] });

  if (values["fail-fast"])
    for (const [index, step] of steps.entries()) {
      const previous = steps[index - 1];

      if (previous && !step.needs.includes(previous.id))
        step.needs.push(previous.id);
    }

  return { root, snapshot, files, steps };
}

const reporter = new URL("./lib/node-test-reporter.mjs", import.meta.url);

function recordNodeResults({ code, signal, stdout }, batch, rows) {
  const output = stdout.trimEnd();
  const end = output.lastIndexOf("\n") + 1;
  process.stdout.write(output.slice(0, end));

  if (!output) throw new Error("Missing Node test report.");
  const summaries = JSON.parse(output.slice(end));

  for (const [index, { nodeFile }] of batch.entries()) {
    const matches = summaries.filter((summary) => summary.file === nodeFile);
    const summary = matches.length === 1 ? matches[0] : null;
    const passed = summary?.counts?.passed;
    const row = rows[index];

    if (Number.isSafeInteger(passed) && passed >= 0) row.passed = passed;

    if (Number.isFinite(summary?.duration_ms))
      row.elapsedMs = summary.duration_ms;

    if (summary?.success === false || summary?.counts?.failed > 0)
      row.reason = "Node tests failed.";
    else if (
      summary?.success !== true ||
      summary.counts?.failed !== 0 ||
      !row.passed
    )
      row.reason = "Missing required passing test result.";
    else row.status = "passed";
  }

  if ((code !== 0 || signal) && rows.every((row) => row.status === "passed"))
    throw new Error(`Node test runner failed (${signal ?? code}).`);
}

export async function executeVerification(plan, ticket, results, host) {
  const { root, snapshot, files, steps } = plan;

  const validate = () => {
    if (sourceSnapshot(root) !== snapshot)
      throw new Error(
        "Verification inputs changed. Submit the current selection again.",
      );
  };

  if (ticket.verifiedSnapshot !== snapshot) validate();

  for (const file of files) select(root, file);

  let templates;

  function invoke([program, ...args], timeoutMs, capture) {
    return ticket.runCommand(program, args, {
      cwd: root,
      timeoutMs,
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    });
  }

  async function run(command, timeoutMs = 60_000, capture = true) {
    const { code, signal, stdout } = await invoke(command, timeoutMs, capture);

    if (code !== 0 || signal) {
      if (stdout) process.stdout.write(stdout);
      throw new Error(
        `${command[0]} failed (${signal ?? code ?? "missing exit status"}).`,
      );
    }

    return stdout;
  }

  const ready = (step) =>
    step.needs.every((id) =>
      results.some((r) => r.id === id && r.status === "passed"),
    );

  while (results.length < steps.length) {
    const step = steps[results.length];

    if (!ready(step)) {
      results.push({ id: step.id, status: "blocked" });
      continue;
    }

    const batch = [step];

    if (step.nodeFile) {
      // INVARIANT: A fail-fast successor is never ready in the same wave.
      const limit = verificationWorkers(4, host);

      while (batch.length < limit) {
        const next = steps[results.length + batch.length];

        if (!next?.nodeFile || !ready(next)) break;
        batch.push(next);
      }
    }

    const start = performance.now();
    const rows = batch.map(({ id }) => ({ id, status: "failed" }));

    try {
      if (step.id === templateTask) {
        templates = await prepareTemplates(root, run);
        rows[0].reuse = templates.reuse;
        rows[0].status = "passed";
      } else {
        templates?.validate();

        if (step.nodeFile) {
          const output = await invoke(
            [
              process.execPath,
              "--test",
              `--test-reporter=${reporter.href}`,
              `--test-concurrency=${batch.length}`,
              ...batch.map((item) => item.nodeFile),
            ],
            300_000,
            true,
          );

          recordNodeResults(output, batch, rows);
        } else {
          await run(step.command, 300_000, false);
          rows[0].status = "passed";
        }
      }
    } catch (error) {
      for (const row of rows) {
        row.status = "failed";
        row.reason = error.message;
      }

      if (
        error.timedOut ||
        error.name === "AbortError" ||
        error instanceof BuildQueueSupersededError
      )
        throw error;
    } finally {
      const elapsedMs = performance.now() - start;

      for (const row of rows) results.push({ elapsedMs, ...row });
    }

    validate();
  }
}

export async function verifyChange(
  args,
  { root = defaultRoot, queue = withBuildQueue, log = console.log } = {},
) {
  const start = performance.now();
  const plan = prepareVerification(args, root);
  log(JSON.stringify({ steps: plan.steps, requires: "Every check passes" }));
  const submitted = performance.now();
  const timings = { preparationMs: submitted - start };
  const results = [];
  let entered;
  let completed;
  let failure;

  try {
    await queue(
      {
        label: "verify:change",
        taskClass: "verification",
        waitPolicy: "development",
        cwd: plan.root,
        inputSnapshot: plan.snapshot,
        build: plan.steps.some(
          (step) => step.id === templateTask || step.id === "typecheck:dev",
        ),
        supersedeScope: null,
      },
      async (ticket) => {
        entered = ticket.admittedAt ?? performance.now();
        timings.waitMs = ticket.waitedMs;

        try {
          await executeVerification(plan, ticket, results);

          if (
            results.length !== plan.steps.length ||
            results.some((result) => result.status !== "passed")
          ) {
            const failed = results.find((result) => result.status === "failed");

            throw new Error(
              failed
                ? "Required verification did not pass. " +
                    failed.id +
                    " failed. " +
                    failed.reason
                : "Required verification did not pass. A required result is missing.",
            );
          }
        } finally {
          completed = performance.now();
        }
      },
    );
  } catch (error) {
    failure = error;
  }

  if (!failure && results.length !== plan.steps.length)
    failure = new Error("Verification finished without the required results.");
  const released = performance.now();
  timings.exclusiveMs = entered === undefined ? 0 : released - entered;
  timings.cleanupMs = completed === undefined ? 0 : released - completed;
  timings.waitMs ??= released - submitted;

  for (const step of plan.steps.slice(results.length))
    results.push({ id: step.id, status: "skipped" });
  log(
    JSON.stringify({
      results,
      status: failure ? "failed" : "passed",
      counts: {
        selected: plan.steps.length,
        executed: results.filter(
          (r) => r.status === "passed" || r.status === "failed",
        ).length,
        blocked: results.filter((r) => r.status === "blocked").length,
        skipped: results.filter((r) => r.status === "skipped").length,
      },
    }),
  );
  timings.reportingMs = performance.now() - released;
  log(JSON.stringify({ timings }));

  if (failure) throw failure;

  return { results, timings };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);

  if (args.includes("--help")) console.log(usage);
  else
    await verifyChange(args).catch((error) => {
      console.error(error.message);
      process.exitCode = 1;
    });
}
