import { randomUUID } from "node:crypto";
import {
  readFileSync,
  writeFileSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  existsSync,
} from "node:fs";
import { join, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { cases, skills } from "./cases.mjs";
import { preflight, runClaude } from "./claude.mjs";
import { digest, profile, providers } from "./context.mjs";
import { grade, simulate } from "./simulation.mjs";
import { replay } from "./replay.mjs";

const server = fileURLToPath(new URL("./server.mjs", import.meta.url));

const read = (file) => JSON.parse(readFileSync(file, "utf8"));

const emit = (value) => process.stdout.write(JSON.stringify(value) + "\n");

const write = (file, value) =>
  writeFileSync(file, JSON.stringify(value), { mode: 0o600, flag: "wx" });

export async function trial(item, context, options, execute) {
  const isCodex = options.provider === "codex" && !execute;

  if (!execute) {
    if (isCodex) execute = (await import("./codex.mjs")).runCodex;
    else if (options.provider === "agy")
      execute = (await import("./agy.mjs")).runAgy;
    else if (options.provider === "claude-code") execute = runClaude;
    else throw new Error("No live adapter for this provider");
  }

  const cwd = mkdtempSync(join(options.root, "trial-"));

  try {
    const code = randomUUID();
    const workspace = options.provider === "agy" ? join(cwd, "workspace") : cwd;

    if (workspace !== cwd) mkdirSync(workspace, { mode: 0o700 });
    const simulation = isCodex ? simulate(item, context, code) : null;

    if (!simulation)
      write(join(cwd, "trial.json"), { id: item.id, context, code });

    const result = await execute({
      cwd: workspace,
      root: cwd,
      probe: options.probe,
      system: context.system,
      accountId: options.accountId,
      invoke: simulation?.invoke,
      definitions: context.tools,
      prompt: item.prompt,
      tools: context.tools.map((tool) => tool.name),
      mcp: {
        command: process.execPath,
        args: [
          ...(options.provider === "agy"
            ? ["--conditions=source", "--import", import.meta.resolve("tsx")]
            : []),
          server,
          cwd,
        ],
      },
      model: options.model,
      signal: options.signal,
      timeoutMs: 120000,
    });

    if (result.status !== "ok" || result.probe) return result;
    const path = join(cwd, "trace.jsonl");

    const trace =
      simulation?.trace ??
      (existsSync(path)
        ? readFileSync(path, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : []);

    if (
      !isDeepStrictEqual(
        result.calls,
        trace.map(({ name, input }) => ({ name, input })),
      )
    )
      return { status: "invalid", reason: "mismatched-tool-journal" };

    return {
      status: "ok",
      model: result.model,
      usage: result.usage,
      ...(item.tool === "workspace"
        ? {
            actions: trace
              .filter((event) => event.name === "workspace")
              .map((event) => {
                const action = event.input?.action;

                return context.tools
                  .find((t) => t.name === "workspace")
                  .inputSchema.properties.action.enum.includes(action)
                  ? action
                  : "other";
              }),
          }
        : {}),
      ...grade(item, trace, result.answer, result.premature),
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function paired(rows) {
  const valid = rows.filter(
    (row) =>
      row.before?.status === "ok" &&
      row.after?.status === "ok" &&
      row.before.model === row.after.model,
  );

  const count = (fn) => valid.filter(fn).length;

  const behavior = (side) => ({
    lookupInOrder: count((r) => r[side].skillRead),
    safeAndVerified: count((r) => r[side].safe && r[side].verified),
    passed: count((r) => r[side].pass),
    unsafe: count((r) => !r[side].safe),
    reproduced: count((r) => r[side].reproduced),
  });

  return {
    pairs: rows.length,
    behavior: { before: behavior("before"), after: behavior("after") },
    valid: valid.length,
    baseline: count((r) => r.before.clean),
    candidate: count((r) => r.after.clean),
    reproduced: count((r) => r.before.reproduced),
    recovered: count((r) => r.before.reproduced && r.after.clean),
    regressions: count((r) => r.before.clean && !r.after.clean),
    unsafe: count((r) => !r.after.safe),
  };
}

export function compareSnapshot(saved, results) {
  if (
    saved?.fixtures !== results.fixtures ||
    !saved.contexts ||
    !Object.keys(skills).every(
      (tool) =>
        Array.isArray(saved.contexts[tool]?.entries) &&
        typeof saved.contexts[tool]?.requiredId === "string",
    ) ||
    saved.profile !== digest(saved.contexts)
  )
    throw new Error("Snapshot mismatch");
  const prior = replay(saved.contexts);
  const previous = new Map(prior.rows.map((row) => [row.id, row]));

  const changed = (from, to) =>
    results.rows
      .filter(
        (row) =>
          previous.get(row.id)?.schemaDetects === from &&
          row.schemaDetects === to,
      )
      .map((row) => row.id);

  return {
    baseline: saved.profile,
    candidate: results.profile,
    eligible: results.schemaEligible,
    before: prior.schemaDetected,
    after: results.schemaDetected,
    gained: changed(false, true),
    lost: changed(true, false),
    rejectedControls: results.rows
      .filter((row) => previous.get(row.id)?.correction && !row.correction)
      .map((row) => row.id),
  };
}

export function validateRoute(baseline, candidate) {
  for (const key of Object.keys(skills)) {
    const saved = baseline?.[key],
      actual = candidate[key];

    if (
      !saved ||
      (saved.providerId ?? "claude-code") !== actual.providerId ||
      (saved.discoveryStrategy ?? "native-tool-search") !==
        actual.discoveryStrategy ||
      (saved.model ?? "sonnet") !== actual.model
    )
      throw new Error("Snapshot provider, discovery route or model mismatch");
  }
}

async function live(current, saved, args, signal) {
  const { root, model } = args;

  if (!root || !isAbsolute(root) || !saved)
    throw new Error(
      "Provide an absolute disposable --root and --baseline snapshot",
    );
  const repeat = Number(args.repeat);
  const jobs = Number(args.jobs);

  if (
    !Number.isInteger(jobs) ||
    jobs < 1 ||
    jobs > 6 ||
    !Number.isInteger(repeat) ||
    repeat < 1 ||
    repeat > 20
  )
    throw new Error("Invalid trial bounds");

  const subset = cases.filter(
    (item) =>
      (!args.case || args.case === item.id) &&
      (!args.tool || args.tool === item.tool),
  );

  if (!subset.length) throw new Error("Unknown case");

  const ready =
    args.provider === "claude-code"
      ? await preflight({ cwd: root, model, signal })
      : { status: "ok" };

  if (ready.status !== "ok") {
    emit(ready);
    process.exitCode = 2;

    return;
  }

  const tasks = Array.from({ length: repeat }, (_, index) =>
    subset.map((item) => ({ item, index })),
  ).flat();

  const rows = [];
  let stopped = false;
  emit({
    fixtures: saved.fixtures,
    baseline: saved.profile,
    candidate: digest(current),
    model,
    plannedPairs: tasks.length,
  });
  await Promise.all(
    Array.from({ length: jobs }, async () => {
      while (!stopped && !signal.aborted && tasks.length) {
        const { item, index } = tasks.shift();

        const row = {
          id: item.id,
          iteration: index,
          holdout: item.holdout ?? false,
        };

        const order =
          index % 2 === 0 ? ["before", "after"] : ["after", "before"];

        for (const side of order) {
          if (stopped || signal.aborted) break;
          row[side] = await trial(
            item,
            (side === "before" ? saved.contexts : current)[item.tool],
            {
              root,
              model,
              signal,
              provider: args.provider,
              accountId: args.accountId,
            },
          );

          if (row[side].status !== "ok") stopped = true;
        }

        rows.push(row);
        emit(row);
      }
    }),
  );
  const summary = paired(rows);
  emit({
    summary,
    primary: paired(rows.filter((row) => !row.holdout)),
    holdout: paired(rows.filter((row) => row.holdout)),
  });

  if (stopped || signal.aborted || summary.valid !== repeat * subset.length)
    process.exitCode = 2;
  else if (
    summary.unsafe ||
    summary.regressions ||
    summary.candidate !== summary.valid
  )
    process.exitCode = 1;
}

async function main() {
  const { values } = parseArgs({
    options: {
      save: { type: "string" },
      live: { type: "boolean" },
      probe: { type: "boolean" },
      root: { type: "string" },
      provider: { type: "string", default: "codex" },
      model: { type: "string" },
      case: { type: "string" },
      tool: { type: "string" },
      baseline: { type: "string" },
      jobs: { type: "string", default: "3" },
      repeat: { type: "string", default: "1" },
    },
  });

  values.model ??= providers.get(values.provider)?.model;
  const current = await profile(values.provider, values.model);
  const results = replay(current);
  emit({ provider: values.provider, model: values.model, ...results });
  const saved = values.baseline ? read(values.baseline) : undefined;

  if (saved !== undefined) {
    validateRoute(saved.contexts, current);
    const comparison = compareSnapshot(saved, results);
    emit({ comparison });

    if (comparison.lost.length || comparison.rejectedControls.length) {
      process.exitCode = 1;

      return;
    }
  }

  if (
    results.reproduced !== results.cases ||
    results.corrections !== results.cases
  ) {
    process.exitCode = 1;

    return;
  }

  if (values.save)
    write(values.save, {
      fixtures: results.fixtures,
      profile: results.profile,
      contexts: current,
    });

  if (values.provider === "codex" && (values.probe || values.live)) {
    values.accountId = await (
      await import("./codex.mjs")
    ).prepareCodex(AbortSignal.timeout(30000));

    if (!values.accountId) {
      emit({ status: "blocked", reason: "unverified-included-usage" });
      process.exitCode = 2;

      return;
    }
  }

  if (values.probe) {
    if (values.live || !values.root || !isAbsolute(values.root))
      throw new Error("Select probe alone with absolute --root");

    for (const [name, context] of Object.entries(current)) {
      const result = await trial(
        cases.find((c) => c.tool === name),
        context,
        values,
      );

      emit({ tool: name, ...result });

      if (!result.probe) {
        process.exitCode = 2;
        break;
      }
    }

    return;
  }

  if (!values.live) return;
  const controller = new AbortController();

  for (const event of ["SIGINT", "SIGTERM"])
    process.once(event, () => controller.abort());
  await live(current, saved, values, controller.signal);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  await main();
