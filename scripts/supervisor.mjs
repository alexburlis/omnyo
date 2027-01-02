import { parseArgs } from "node:util";
import { local, observe, validThread } from "./supervisor/live.mjs";

const usage = `node scripts/supervisor.mjs
node scripts/supervisor.mjs shadow [--inspect] [--thread <id>]
node scripts/supervisor.mjs replay <database> [--since <UTC-ms>] [--before <UTC-ms>]
node scripts/supervisor.mjs sample <database> --seconds <1-604800>
Shadow reads current work. Inspect also checks cited command results.
Replay reads a local history interval, including since and excluding before.
Sample compares live predictions to later owner inputs during a bounded run.
Only aggregates are printed. No mode sends a message or executes a saved command.`;

function parse(options) {
  const result = parseArgs({ ...options, tokens: true });

  const flags = result.tokens
    .filter((t) => t.kind === "option")
    .map((t) => t.name);

  if (new Set(flags).size !== flags.length) throw new Error();

  return result;
}

function instant(value) {
  if (!/^\d+$/u.test(value) || !Number.isSafeInteger(Number(value)))
    throw new Error();

  return Number(value);
}

function command([mode = "shadow", ...args]) {
  if (mode === "shadow") {
    const { values } = parse({
      args,
      options: { inspect: { type: "boolean" }, thread: { type: "string" } },
    });

    if (values.thread !== undefined && !validThread(values.thread))
      throw new Error();

    return () => observe(local, values);
  }

  if (mode === "sample") {
    const { positionals, values } = parse({
      args,
      allowPositionals: true,
      options: { seconds: { type: "string" } },
    });

    const seconds = instant(values.seconds);

    if (
      positionals.length !== 1 ||
      !positionals[0] ||
      seconds < 1 ||
      seconds > 604800
    )
      throw new Error();

    return async () => {
      const { sample } = await import("./supervisor/sample.mjs");

      return sample(positionals[0], local, seconds);
    };
  }

  if (mode === "replay") {
    const { positionals, values } = parse({
      args,
      allowPositionals: true,
      options: { since: { type: "string" }, before: { type: "string" } },
    });

    const since = instant(values.since ?? "0"),
      before = instant(values.before ?? String(Date.now()));

    if (positionals.length !== 1 || !positionals[0] || since >= before)
      throw new Error();

    return async () => {
      const { readHistory } = await import("./supervisor/history.mjs");

      return readHistory(positionals[0], { since, before });
    };
  }

  throw new Error();
}

async function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);

    return;
  }

  let run;

  try {
    run = command(args);
  } catch {
    console.error(usage);
    process.exitCode = 2;

    return;
  }

  try {
    console.log(JSON.stringify(await run(), null, 2));
  } catch {
    console.error(
      "Could not read a consistent Omnyo snapshot. Check CLI or database access and retry.",
    );
    process.exitCode = 1;
  }
}

await main(process.argv.slice(2));
