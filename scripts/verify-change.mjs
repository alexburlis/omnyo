#!/usr/bin/env node
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { BuildQueueSupersededError, withBuildQueue } from "./build-queue.mjs";
import { sourceSnapshot } from "./lib/verification-inputs.mjs";
import { prepareTemplates, templateTask } from "./lib/verify-templates.mjs";

const defaultRoot = fileURLToPath(new URL("../", import.meta.url));

const usage = `pnpm verify:change [--templates] [--overlays] [--typecheck] -- scripts/one.test.mjs scripts/two.test.mjs
Select related Node tests for this checkout. Each file must pass at least one test.
--templates prepares the template source once for all selected files.
--overlays runs both renderer and native checks.
--typecheck runs typecheck:dev with its own prerequisites and overlay selection.
Run typecheck:dev separately if supplying explicit prerequisites or overlay checks.
Preparation commands have 60 seconds each. Each check has five minutes after admission.`;

function select(root, file) {
  const path = resolve(root, file);
  const local = relative(root, path);

  if (
    !/\.(?:test|spec)\.[cm]?js$/u.test(local) ||
    isAbsolute(local) ||
    local.startsWith(".." + sep) ||
    realpathSync(path) !== path ||
    !statSync(path).isFile()
  )
    throw new Error("Select an existing Node test in this checkout.");

  return local;
}

/** A submission has exactly one checkout, input snapshot and set of flags.
 * Different submissions always take their own place in line. */
export function prepareVerification(args, cwd = defaultRoot) {
  const root = realpathSync(cwd);

  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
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
      command: [
        process.execPath,
        "node_modules/turbo/bin/turbo",
        "run",
        templateTask,
        "--env-mode=strict",
        "--no-update-notifier",
        "--output-logs=hash-only",
      ],
    });

  for (const file of files)
    steps.push({
      id: file,
      needs: values.templates ? [templateTask] : [],
      command: [
        process.execPath,
        "--test",
        "--test-reporter=tap",
        resolve(root, file),
      ],
    });

  if (values.typecheck)
    steps.push({
      id: "typecheck:dev",
      needs: [],
      command: ["pnpm", "run", "typecheck:dev"],
    });

  if (values.overlays)
    for (const id of ["check:overlays", "check:overlays:native"])
      steps.push({ id, needs: [], command: ["pnpm", "run", id] });

  return { root, snapshot, files, steps };
}

export async function executeVerification(plan, ticket, results) {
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

  async function run([program, ...args], timeoutMs = 60_000, capture = true) {
    const { code, signal, stdout } = await ticket.runCommand(program, args, {
      cwd: root,
      timeoutMs,
      env: { ...process.env, TURBO_TELEMETRY_DISABLED: "1" },
      stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
    });

    if (code !== 0 || signal) {
      if (stdout) process.stdout.write(stdout);
      throw new Error(
        `${program} failed (${signal ?? code ?? "missing exit status"}).`,
      );
    }

    return stdout;
  }

  for (const step of steps) {
    if (
      step.needs.some(
        (id) => !results.some((r) => r.id === id && r.status === "passed"),
      )
    ) {
      results.push({ id: step.id, status: "blocked" });
      continue;
    }

    const start = performance.now();
    const result = { id: step.id, status: "failed" };

    try {
      if (step.id === templateTask) {
        templates = await prepareTemplates(root, run, step.command);
        result.reuse = templates.reuse;
      } else {
        const test = files.includes(step.id);
        templates?.validate();
        const output = await run(step.command, 300_000, test);

        if (test) {
          process.stdout.write(output);
          result.passed = Number(/^# pass (\d+)$/mu.exec(output)?.[1] ?? 0);

          if (!result.passed || !/^# fail 0$/mu.test(output))
            throw new Error("Missing required passing test result.");
        }
      }

      result.status = "passed";
    } catch (error) {
      result.reason = error.message;

      if (
        error.timedOut ||
        error.name === "AbortError" ||
        error instanceof BuildQueueSupersededError
      )
        throw error;
    } finally {
      result.elapsedMs = performance.now() - start;
      results.push(result);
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
  log(JSON.stringify({ results, status: failure ? "failed" : "passed" }));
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
