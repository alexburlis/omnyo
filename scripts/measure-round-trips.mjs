import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const usage =
  "node scripts/measure-round-trips.mjs --before rollout.jsonl#1-2 [--after rollout.jsonl#3]";

export async function measure(lines, first, last) {
  if (
    !Number.isSafeInteger(first) ||
    !Number.isSafeInteger(last) ||
    first < 1 ||
    last < first
  )
    throw new Error("Expected an inclusive range of turns starting at 1.");

  let turn = 0,
    started,
    previous,
    active,
    config;

  const calls = new Map();

  const stats = {
    turns: 0,
    wallMs: 0,
    activeMs: 0,
    toolCalls: 0,
    waitCalls: 0,
    emptyWaits: 0,
    toolErrors: 0,
    usageEvents: 0,
    outputTokens: 0,
  };

  for await (const line of lines) {
    let event;

    try {
      event = JSON.parse(line);
    } catch {
      throw new Error(
        "Malformed rollout JSON. No transcript content is printed.",
      );
    }

    const p = event?.payload;
    const type = p?.type;
    const message = event?.type === "event_msg";
    const start = message && type === "task_started";

    if (start) turn++;

    if (turn < first) continue;
    const time = Date.parse(event.timestamp);

    if (!Number.isFinite(time) || time < previous)
      throw new Error("Invalid or out-of-order rollout timestamp.");
    previous = time;

    if (start) {
      if (active) throw new Error("Unfinished turn in selection.");
      started ??= time;
      active = { id: p.turn_id, time, context: false, usage: false };
      continue;
    }

    if (!active) continue;

    if (event.type === "turn_context") {
      if (typeof p.model !== "string" || !p.model)
        throw new Error("Missing model.");

      if (
        config &&
        (config.model !== p.model || config.effort !== (p.effort ?? null))
      )
        throw new Error("Model or effort changed within the selection.");
      config = { model: p.model, effort: p.effort ?? null };
      active.context = true;
    }

    if (event.type === "response_item") {
      if (type === "custom_tool_call" || type === "function_call") {
        if (!p.call_id || calls.has(p.call_id))
          throw new Error("Missing or repeated call ID.");
        calls.set(p.call_id, p.name);
        stats.toolCalls++;

        if (p.name === "wait") stats.waitCalls++;
      }

      if (
        type === "custom_tool_call_output" ||
        type === "function_call_output"
      ) {
        const name = calls.get(p.call_id);

        if (!calls.delete(p.call_id))
          throw new Error("Unpaired tool response.");

        if (typeof p.output === "string") {
          if (
            name === "wait" &&
            /^Script running with cell ID \w+\s+Wall time [^\n]+\nOutput:\s*$/u.test(
              p.output,
            )
          )
            stats.emptyWaits++;

          if (/^Script failed\b/u.test(p.output)) stats.toolErrors++;
        }
      }
    }

    if (!message) continue;

    if (type === "token_count" && p.info?.last_token_usage) {
      const tokens = p.info.last_token_usage.output_tokens;

      if (!Number.isSafeInteger(tokens) || tokens < 0)
        throw new Error("Missing output token count.");
      active.usage = true;
      stats.usageEvents++;
      stats.outputTokens += tokens;
    }

    if (type === "turn_aborted") throw new Error("Aborted turn in selection.");

    if (type === "task_complete") {
      if (
        !active.id ||
        active.id !== p.turn_id ||
        calls.size ||
        !active.context ||
        !active.usage
      )
        throw new Error("Incomplete turn evidence.");
      stats.turns++;
      stats.activeMs += time - active.time;
      stats.wallMs = time - started;
      active = undefined;

      if (turn === last) return { ...config, ...stats };
    }
  }

  throw new Error("No complete turn window for that selection.");
}

async function windowFrom(spec) {
  const match = /^(.+)#(\d+)(?:-(\d+))?$/u.exec(spec);

  if (!match) throw new Error(usage);
  const input = createReadStream(match[1], { encoding: "utf8" });

  try {
    return await measure(
      createInterface({ input, crlfDelay: Infinity }),
      Number(match[2]),
      Number(match[3] ?? match[2]),
    );
  } finally {
    input.destroy();
  }
}

export function compare(before, after) {
  if (before.model !== after.model || before.effort !== after.effort)
    throw new Error("Compare the same model and reasoning effort.");
  const delta = {};

  for (const key of Object.keys(before))
    if (typeof before[key] === "number") delta[key] = after[key] - before[key];

  return { before, after, delta };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      before: { type: "string" },
      after: { type: "string" },
      help: { type: "boolean" },
    },
  });

  if (values.help) console.log(usage);
  else {
    if (!values.before) throw new Error(usage);

    const [before, after] = await Promise.all([
      windowFrom(values.before),
      values.after && windowFrom(values.after),
    ]);

    console.log(
      JSON.stringify(
        {
          ...(after ? compare(before, after) : { before }),
          interpretation:
            "Delta is after minus before. Usage events are a proxy. Tool errors count explicit script failures. Include all wake turns and compare identical tasks, gates and results independently.",
        },
        null,
        2,
      ),
    );
  }
}
