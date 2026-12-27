#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, realpath, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { withBuildQueue } from "./build-queue.mjs";
import { verificationWorkers } from "./lib/verification-workers.mjs";
import { prepareTemplates, templateTask } from "./lib/verify-templates.mjs";
import { fingerprint, sourceSnapshot } from "./lib/verification-inputs.mjs";

let root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

let started = performance.now();

const [mode, ...args] = process.argv.slice(2);

const budget = mode === "full" ? 180_000 : 15_000;

const usage = `Development: pnpm test -- apps/app/src/one.test.tsx scripts/two.test.mjs
             pnpm test --package @omnyo/app -- src/path/example.test.tsx
             pnpm test:dev --package @omnyo/server -- test/example.test.ts -t "behavior"
Major release: pnpm test:full
Development groups workspace files by package. Use --package for filters and receipts. It never runs the full suite.
Admission waits up to 120 minutes in development and 30 minutes in full mode.
Deadlines: development tests 15s; preparation commands 60s; full 180s. A timeout fails with incomplete coverage.
Optional --report-file PATH saves an exclusive execution receipt containing the Vitest result.
Optional --workspace PATH verifies an isolated source checkout with this runner.
Development checks stable Turbo prerequisites, then always executes the selected test fresh.
Optional --force forces full-mode execution; development accepts it for compatibility.`;

export function testQueueOptions(mode, root, values, positionals) {
  const options = { label: "test:" + mode, cwd: root, supersedeScope: null };

  if (mode === "full") return { ...options, taskClass: "test-full" };
  options.waitPolicy = "development";
  options.taskClass = "test";

  // INVARIANT: A report has an independent caller. Never cancel it, even for an identical selection.
  if (
    !values["report-file"] &&
    values.package &&
    positionals.length &&
    positionals.every(
      (path) =>
        /\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(path) &&
        !path.split(/[\\/]/u).includes(".."),
    )
  ) {
    const snapshot = sourceSnapshot(root);

    if (!snapshot) return options;
    options.inputSnapshot = snapshot;

    const files = [
      ...new Set(positionals.map((file) => resolve(root, file))),
    ].sort();

    options.supersedeScope =
      "test:dev:" +
      fingerprint(
        root,
        snapshot,
        values.package,
        files,
        values.testNamePattern ?? null,
        Boolean(values.force),
      );
  }

  return options;
}

function invocation(commandArgs) {
  const usesTurbo = commandArgs[0] === "exec" && commandArgs[1] === "turbo";

  return usesTurbo
    ? [
        process.execPath,
        resolve(root, "node_modules/turbo/bin/turbo"),
        ...commandArgs.slice(2),
      ]
    : ["pnpm", ...commandArgs];
}

async function runTestCommand(
  ticket,
  commandArgs,
  capture = false,
  showFailure = false,
  timeoutMs,
) {
  const remaining = timeoutMs ?? budget - (performance.now() - started);

  if (remaining <= 1000)
    throw new Error("Deadline exceeded; coverage is incomplete.");
  const [executable, ...argv] = commandArgs;

  const { code, signal, stdout } = await ticket.runCommand(executable, argv, {
    cwd: root,
    timeoutMs: remaining - 1000,
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });

  if (code !== 0 || signal) {
    if (showFailure && stdout) process.stdout.write(stdout);

    const error = new Error(
      "pnpm exited " + (signal ?? code) + ". Tests did not pass.",
    );

    error.stdout = stdout;
    throw error;
  }

  return stdout ?? "";
}

async function selectedFile(input, pkgRoot) {
  if (!/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(input)) {
    throw new Error(
      `Select an existing test file, not a directory or pattern: ${input}`,
    );
  }

  const candidates = [
    ...new Set([resolve(pkgRoot, input), resolve(root, input)]),
  ];

  const matches = [];

  for (const candidate of candidates) {
    try {
      const actual = await realpath(candidate);

      if (!(await stat(actual)).isFile()) continue;
      const local = relative(pkgRoot, actual);

      if (
        !local ||
        local === ".." ||
        local.startsWith(`..${sep}`) ||
        isAbsolute(local)
      )
        continue;

      if (!matches.includes(actual)) matches.push(actual);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  if (matches.length !== 1) {
    throw new Error(
      `Test file is missing, outside the selected package, or ambiguous: ${input}`,
    );
  }

  return relative(pkgRoot, matches[0]).split(sep).join("/");
}

async function main() {
  const { values, positionals } = parseArgs({
    args: args.filter((argument) => argument !== "--"),
    allowPositionals: true,
    options: {
      package: { type: "string" },
      workspace: { type: "string" },
      testNamePattern: { type: "string", short: "t" },
      "report-file": { type: "string" },
      force: { type: "boolean" },
      help: { type: "boolean" },
    },
  });

  if (values.help) {
    console.log(usage);

    return;
  }

  if (!["dev", "full"].includes(mode)) throw new Error(usage);

  if (values.workspace) root = await realpath(resolve(values.workspace));

  if (
    mode === "dev" &&
    !values.package &&
    positionals.length &&
    Object.keys(values).every((key) => key === "workspace")
  ) {
    const { verifyChange } = await import("./verify-change.mjs");

    return verifyChange(positionals, { root });
  }

  if (mode === "dev" && (!values.package || positionals.length === 0))
    throw new Error(usage);

  if (
    mode === "full" &&
    (values.package || values.testNamePattern || positionals.length)
  ) {
    throw new Error(
      "Full mode accepts no selection: it runs all workspace test tasks.",
    );
  }

  await withBuildQueue(
    testQueueOptions(mode, root, values, positionals),
    async (ticket) => {
      const run = (command, ...options) =>
        runTestCommand(ticket, invocation(command), ...options);

      started = performance.now();

      const graph =
        mode === "dev"
          ? JSON.parse(
              await run(
                [
                  "exec",
                  "turbo",
                  "run",
                  "test",
                  `--filter=${values.package}`,
                  "--dry=json",
                ],
                true,
                true,
                60_000,
              ),
            )
          : null;

      const selectedTask = graph?.tasks?.find(
        (task) => task.taskId === values.package + "#test",
      );

      if (mode === "dev" && typeof selectedTask?.directory !== "string")
        throw new Error(
          `No workspace test task for package ${values.package}.`,
        );

      const selectedRoot =
        mode === "dev"
          ? await realpath(resolve(root, selectedTask.directory))
          : null;

      if (
        selectedRoot &&
        (selectedRoot === root ||
          relative(root, selectedRoot).startsWith("..") ||
          isAbsolute(relative(root, selectedRoot)))
      )
        throw new Error("The selected package must belong to this workspace.");

      const packages =
        mode === "dev"
          ? [{ name: values.package, path: selectedRoot }]
          : JSON.parse(await run(["-r", "list", "--depth=-1", "--json"], true));

      const rootManifest =
        mode === "full"
          ? JSON.parse(await readFile(resolve(root, "package.json"), "utf8"))
          : null;

      const hasRootScriptTests = Boolean(
        rootManifest?.scripts?.["test:scripts"],
      );

      const testPackages = [];

      for (const pkg of packages) {
        if (pkg.path === root) continue;

        const manifest = JSON.parse(
          await readFile(resolve(pkg.path, "package.json"), "utf8"),
        );

        if (
          manifest.scripts?.test &&
          (mode === "full" || manifest.name === pkg.name)
        )
          testPackages.push({
            ...pkg,
            vitest: /(?:^|\s)vitest\s+run(?:\s|$)/u.test(manifest.scripts.test),
          });
      }

      const vitestPackages = testPackages.filter((pkg) => pkg.vitest);
      const otherPackages = testPackages.filter((pkg) => !pkg.vitest);
      const command = ["exec", "turbo", "run", "test"];
      let otherCommand;
      let selection;
      let selectedPackage;

      if (mode === "dev") {
        const pkg = testPackages.find((entry) => entry.name === values.package);

        if (!pkg)
          throw new Error(
            `No workspace test task for package ${values.package}.`,
          );
        const pkgRoot = await realpath(pkg.path);
        selectedPackage = pkg;

        const files = [
          ...new Set(
            await Promise.all(
              positionals.map((file) => selectedFile(file, pkgRoot)),
            ),
          ),
        ];

        const maxWorkers = Math.min(files.length, verificationWorkers(6));

        selection = {
          package: pkg.name,
          files,
          testNamePattern: values.testNamePattern ?? null,
        };
        command.push(
          `--filter=${pkg.name}`,
          "--concurrency=1",
          "--log-prefix=none",
          "--",
          ...files,
          `--maxWorkers=${maxWorkers}`,
          "--passWithNoTests=false",
          "--reporter=default",
          "--reporter=json",
        );

        if (values.testNamePattern)
          command.push("--testNamePattern", values.testNamePattern);
      } else {
        const slots = verificationWorkers(6 * 4);

        const concurrency = Math.min(6, Math.max(1, Math.floor(slots / 2)));

        const workers = Math.min(4, Math.floor(slots / concurrency));

        selection = {
          packages: testPackages.map((pkg) => pkg.name).sort(),
          concurrency,
          workersPerPackage: workers,
        };
        command.push(`--concurrency=${concurrency}`);

        if (vitestPackages.length && otherPackages.length) {
          const filters = (group) => group.map((pkg) => "--filter=" + pkg.name);
          otherCommand = [...command, ...filters(otherPackages)];

          if (values.force) otherCommand.push("--force");
          command.push(...filters(vitestPackages));
        }

        if (vitestPackages.length)
          command.push("--", `--maxWorkers=${workers}`);
      }

      let reportHandle;

      const reportPath = values["report-file"]
        ? resolve(values["report-file"])
        : null;

      if (reportPath) reportHandle = await open(reportPath, "wx", 0o600);

      if (mode === "dev") command.splice(4, 0, "--only", "--force");
      else if (values.force) command.splice(4, 0, "--force");

      const fullOutput =
        mode === "full" && reportPath && vitestPackages.length
          ? ".vitest-report/" + randomUUID() + ".json"
          : null;

      const vitestOutputPath = reportPath
        ? reportPath + "." + randomUUID() + ".vitest.json"
        : ".turbo/test-modes/vitest.json";

      const vitestPath =
        mode === "dev" ? resolve(selectedPackage.path, vitestOutputPath) : null;

      let reportLock;
      const lockPath = vitestPath ? vitestPath + ".lock" : null;

      if (vitestPath) command.push("--outputFile.json=" + vitestOutputPath);

      if (fullOutput) {
        command.splice(4, 0, "--summarize", "--log-prefix=none");
        command.push("--reporter=json", "--outputFile.json=" + fullOutput);
      }

      console.log(
        JSON.stringify({
          mode,
          selection,
          deadlineMs: budget,
          command: invocation(command),
        }),
      );

      const result = {
        schema: 1,
        mode,
        selection,
        deadlineMs: budget,
        command: invocation(command),
        ...(otherCommand ? { otherCommand: invocation(otherCommand) } : {}),
        status: "failed",
        executedTests: 0,
        reports: [],
      };

      let executionStartedAt = null;

      try {
        let output;
        let failure;
        let executionStarted = false;

        try {
          if (mode === "dev") {
            const dependencies = selectedTask.dependencies;

            if (
              !Array.isArray(dependencies) ||
              dependencies.some(
                (id) =>
                  !/^(?:(?:@[a-zA-Z0-9_.-]+\/)?[a-zA-Z0-9_.-]+|\/\/)#[a-zA-Z0-9_:.-]+$/.test(
                    id,
                  ) || !graph.tasks.some((task) => task.taskId === id),
              )
            )
              throw new Error("Invalid Turbo prerequisite graph.");

            const prereqConcurrency = verificationWorkers(8);

            const template = graph.tasks.find(
              (entry) => entry.taskId === templateTask,
            );

            const remaining = dependencies.filter((id) => id !== templateTask);

            const prerequisiteCommand = [
              "exec",
              "turbo",
              "run",
              ...remaining,
              `--concurrency=${prereqConcurrency}`,
              "--log-prefix=none",
            ];

            result.prerequisites = {
              taskIds: dependencies,
              command: remaining.length
                ? invocation(prerequisiteCommand)
                : null,
              completed: false,
            };

            await mkdir(dirname(vitestPath), { recursive: true });

            try {
              reportLock = await open(lockPath, "wx", 0o600);
            } catch (error) {
              if (error.code !== "EEXIST") throw error;

              throw new Error(
                "The test report is already locked. Use --report-file PATH for a separate run.",
                { cause: error },
              );
            }

            let templates;

            if (template) {
              templates = await prepareTemplates(
                root,
                (command) =>
                  runTestCommand(ticket, command, true, true, 60_000),
                template,
              );
              result.prerequisites.templates = templates.reuse;
            }

            if (remaining.length)
              await run(prerequisiteCommand, true, true, 60_000);

            templates?.validate();

            result.prerequisites.completed = true;

            if (!reportPath) await rm(vitestPath, { force: true });
          }

          executionStarted = true;

          if (mode === "dev") executionStartedAt = performance.now();
          output = await run(
            command,
            mode === "dev",
            mode === "dev",
            mode === "dev" ? budget : undefined,
          );

          if (otherCommand) await run(otherCommand, false, false);

          if (mode === "full" && hasRootScriptTests) {
            await run(["run", "test:scripts"], false, false);
          }
        } catch (error) {
          output = error.stdout ?? "";

          if (error.timedOut && output) process.stdout.write(output);
          failure = error;
        }

        if (!executionStarted) throw failure;

        let fileReport;

        if (vitestPath) {
          try {
            fileReport = JSON.parse(await readFile(vitestPath, "utf8"));
          } catch (error) {
            if (failure) throw failure;
            throw error;
          }
        }

        const fullReports = [];

        if (fullOutput) {
          for (const pkg of vitestPackages) {
            const path = resolve(pkg.path, fullOutput);

            try {
              const value = JSON.parse(await readFile(path, "utf8"));

              if (
                !failure &&
                (value.success !== true ||
                  value.numFailedTests !== 0 ||
                  !Number.isSafeInteger(value.numPassedTests) ||
                  value.numPassedTests <= 0)
              )
                throw new Error("Invalid test counts");
              fullReports.push({ pkg, value });
            } catch (error) {
              failure ??= new Error(
                "Missing or invalid Vitest report for " + pkg.name,
                { cause: error },
              );
            }
          }
        }

        const values = fileReport
          ? [fileReport]
          : mode === "full" && reportPath
            ? fullReports.map((report) => report.value)
            : output.split("\n").flatMap((line) => {
                try {
                  const value = JSON.parse(line);

                  return typeof value.numPassedTests === "number" &&
                    typeof value.numFailedTests === "number"
                    ? [value]
                    : [];
                } catch {
                  return [];
                }
              });

        result.reports = values.map((value, index) => {
          const pkg = selectedPackage ?? fullReports[index]?.pkg;

          return {
            name: pkg?.name ?? null,
            root: pkg ? relative(root, pkg.path).split(sep).join("/") : null,
            value,
          };
        });
        result.executedTests = values.reduce(
          (count, report) =>
            count + report.numPassedTests + report.numFailedTests,
          0,
        );

        if (
          mode === "full" &&
          (!reportPath || otherPackages.length || hasRootScriptTests)
        )
          result.executedTests = null;

        if (failure) throw failure;

        if (
          mode === "dev" &&
          (!Number.isSafeInteger(result.executedTests) ||
            result.executedTests <= 0 ||
            fileReport?.numFailedTests !== 0 ||
            fileReport?.success !== true)
        ) {
          throw new Error(
            "Missing or invalid results. Skipped or empty selections do not pass.",
          );
        }

        if (mode === "dev") {
          const suites = (fileReport.testResults ?? []).filter(
            (suite) =>
              typeof suite.name === "string" &&
              suite.status === "passed" &&
              suite.assertionResults?.some(
                (assertion) => assertion.status === "passed",
              ),
          );

          const covered = new Set(
            await Promise.all(
              suites.map((suite) =>
                realpath(resolve(selectedPackage.path, suite.name)),
              ),
            ),
          );

          for (const file of selection.files) {
            if (!covered.has(resolve(selectedPackage.path, file)))
              throw new Error(
                "Missing required passing test result for " + file,
              );
          }
        }

        result.status = "passed";
      } catch (error) {
        result.reason = error.timedOut ? "timeout" : "execution-incomplete";
        throw error;
      } finally {
        result.elapsedMs = Math.round(
          performance.now() - (executionStartedAt ?? started),
        );

        if (executionStartedAt !== null)
          result.preparationMs = Math.round(executionStartedAt - started);

        if (fullOutput)
          await Promise.all(
            vitestPackages.map((pkg) =>
              rm(resolve(pkg.path, fullOutput), { force: true }),
            ),
          );

        if (reportLock) {
          await reportLock.close();

          if (executionStartedAt !== null)
            await rm(vitestPath, { force: true });

          await rm(lockPath);
        }

        if (reportHandle) {
          try {
            await reportHandle.writeFile(JSON.stringify(result) + "\n");
          } finally {
            await reportHandle.close();
          }
        }
      }

      console.log(
        JSON.stringify({
          mode,
          status: "passed",
          executedTests: result.executedTests,
          elapsedMs: result.elapsedMs,
          ...(result.preparationMs !== undefined
            ? { preparationMs: result.preparationMs }
            : {}),
        }),
      );
    },
  );
}

if (
  process.argv[1] &&
  (await realpath(process.argv[1])) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(`Test mode failed: ${error.message}`);
    console.error(
      JSON.stringify({
        mode,
        status: "failed",
        elapsedMs: Math.round(performance.now() - started),
      }),
    );
    process.exitCode = 1;
  });
}
