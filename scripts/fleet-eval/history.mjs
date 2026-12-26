import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const toolNames = new Set([
  "ManagedScratch",
  "glance_set",
  "report_chat_outcome",
  "omnyo_lookup",
  "omnyo_state_machine_result",
  "chat_topics_set_name",
  "AskUserQuestion",
  "ToolSearch",
  "Skill",
  "runshelf",
  "runshelf_help",
  "js",
  "click",
  "search",
]);

const signalNames = [
  "scratch-relative",
  "scratch-restore",
  "scratch-stale",
  "scratch-digest",
  "scratch-space",
  "proof-missing",
  "proof-long",
  "link-invalid",
  "report-long",
  "report-shape",
  "lookup-ambiguous",
  "scratch-access",
  "scratch-namespace",
  "scratch-repository",
  "scratch-scan-bound",
  "scratch-keeper-missing",
  "scratch-keeper-inside",
  "scratch-keeper-limit",
  "scratch-keeper-symlink",
  "report-inactive",
];

function array(value) {
  return Array.isArray(value) ? value : [];
}

function ambiguous(result) {
  if (typeof result !== "string") return result?.status === "ambiguous";

  try {
    return JSON.parse(result)?.status === "ambiguous";
  } catch {
    return false;
  }
}

export function toolName(item) {
  if (typeof item?.tool !== "string") return "other";
  const name = item.tool.replace(/^mcp__omnyo(?:-bridge)?__/, "");

  if (
    [
      "ManagedScratch",
      "glance_set",
      "report_chat_outcome",
      "omnyo_lookup",
    ].includes(name) &&
    item.server != null &&
    !["bb", "omnyo", "omnyo-bridge"].includes(item.server)
  )
    return "other";

  return toolNames.has(name) ? name : "other";
}

export function signalsFor(name, item) {
  if (
    name === "omnyo_lookup" &&
    item.status === "completed" &&
    ambiguous(item.result)
  )
    return ["lookup-ambiguous"];

  if (item.status !== "failed") return [];
  const input = item.arguments ?? {};
  const message = JSON.stringify(item.error || item.result || "");
  const keys = [];

  if (name === "ManagedScratch") {
    const { action, storage, snapshotDigest } = input.request ?? {};

    if (
      input.request?.id &&
      /does not own or consume the allocation/i.test(message)
    )
      keys.push("scratch-access");

    if (action === "allocate" && storage) {
      if (/namespace identity changed/i.test(message))
        keys.push("scratch-namespace");

      if (
        /expectedOutputs/i.test(message) &&
        /absolute/i.test(message) &&
        array(storage.expectedOutputs).some(
          (path) =>
            typeof path === "string" &&
            !/^(?:\/|[A-Za-z]:[\\/])/.test(path.trim()),
        )
      )
        keys.push("scratch-relative");

      if (
        /restoreInputs/i.test(message) &&
        array(storage.restoreInputs).some(
          (entry) =>
            typeof entry?.sha256 !== "string" ||
            !/^[0-9a-f]{64}$/.test(entry.sha256),
        )
      )
        keys.push("scratch-restore");

      if (
        /pressure|storage admission|(?:storage|space).{0,80}(?:unavailable|denied|insufficient)|insufficient.{0,30}space/i.test(
          message,
        )
      )
        keys.push("scratch-space");
    }

    if (action === "release") {
      if (/allocation changed/i.test(message)) keys.push("scratch-stale");

      if (/contains a repository/i.test(message))
        keys.push("scratch-repository");

      if (/metadata scan exceeded/i.test(message))
        keys.push("scratch-scan-bound");

      if (/account for every declared retained output/i.test(message))
        keys.push("scratch-keeper-missing");

      if (/must already live outside/i.test(message))
        keys.push("scratch-keeper-inside");

      if (/content inspection bound/i.test(message))
        keys.push("scratch-keeper-limit");

      if (/cannot contain symbolic links/i.test(message))
        keys.push("scratch-keeper-symlink");

      if (snapshotDigest === undefined && /snapshotDigest/i.test(message))
        keys.push("scratch-digest");
    }
  }

  if (name === "glance_set") {
    const proof = array(input.proof);

    if (
      /reproduced/i.test(message) &&
      /command/i.test(message) &&
      proof.some((entry) => entry?.kind === "reproduced" && !entry.command)
    )
      keys.push("proof-missing");

    if (
      /command/i.test(message) &&
      /\b300\b/.test(message) &&
      proof.some(
        (entry) =>
          typeof entry?.command === "string" &&
          entry.command.trim().length > 300,
      )
    )
      keys.push("proof-long");

    if (
      /href/i.test(message) &&
      array(input.deliverables).some((entry) => entry?.href !== undefined)
    )
      keys.push("link-invalid");
  }

  if (name === "report_chat_outcome" && /report/i.test(message)) {
    if (/no active chat turn for this report/i.test(message))
      keys.push("report-inactive");
    const report = input.report;

    const required =
      report?.status === "complete"
        ? ["outcome", "evidence"]
        : report?.status === "open"
          ? ["blocker", "next"]
          : [];

    if (
      ["outcome", "evidence", "blocker", "next"].some((key) => {
        if (typeof report?.[key] !== "string") return false;
        const length = report[key].trim().length;

        if (/\b400\b/.test(message)) return length > 400;

        return key === "blocker"
          ? /\b160\b/.test(message) && length > 160
          : /\b140\b/.test(message) && length > 140;
      })
    )
      keys.push("report-long");

    if (
      /invalid|missing|required/i.test(message) &&
      (required.length === 0 ||
        (report.status === "complete" &&
          !report.kind &&
          /\bkind\b/i.test(message)) ||
        ["suggestedReply", "alternateReply"].some(
          (key) => !input[key] && message.includes(key),
        ) ||
        required.some(
          (key) => typeof report[key] !== "string" || !report[key].trim(),
        ))
    )
      keys.push("report-shape");
  }

  return keys;
}

function scratchHistory() {
  const events = new Map();
  const key = (thread, id) => JSON.stringify([thread, id]);

  function record(thread, id, entry) {
    if (typeof id !== "string" || !id || !thread) return;
    const target = key(thread, id);

    if (!events.has(target)) events.set(target, []);
    events.get(target).push(entry);
  }

  return {
    observe({ threads, sequence }, item, keys) {
      const request = item.arguments?.request;

      if (keys.includes("scratch-access") || keys.includes("scratch-stale")) {
        record(threads, request.id, {
          sequence,
          type: keys.includes("scratch-access") ? "access" : "stale",
          revision: request.revision,
          digest: request.snapshotDigest,
        });
      }

      if (item.status !== "completed" || item.error) return;
      let result = item.result;

      if (typeof result === "string") {
        try {
          result = JSON.parse(result);
        } catch {
          return;
        }
      }

      for (const allocation of array(result?.allocations)) {
        if (!allocation || !Number.isInteger(allocation.revision)) continue;
        record(threads, allocation.id, {
          sequence,
          type: "observed",
          owner: allocation.ownerThreadId === threads,
          revision: allocation.revision,
          digest: allocation.snapshot?.digest ?? null,
          inspection: request?.action === "inspect",
        });
      }
    },
    summarize() {
      let earlierOwner = 0;
      let laterObservation = 0;
      let staleAgainstPrior = 0;
      let differingNextInspection = 0;

      const differs = (row, seen) =>
        row.revision !== seen.revision || row.digest !== seen.digest;

      for (const rows of events.values()) {
        rows.sort((a, b) => a.sequence - b.sequence);
        let previous;

        for (const row of rows) {
          if (row.type === "observed") previous = row;
          else if (row.type === "access" && previous?.owner) earlierOwner++;
          else if (row.type === "stale" && previous && differs(row, previous))
            staleAgainstPrior++;
        }

        let next;

        for (const row of rows.reverse()) {
          if (row.type === "observed") next = row;
          else if (row.type === "access" && next) laterObservation++;
          else if (
            row.type === "stale" &&
            next?.inspection &&
            differs(row, next)
          )
            differingNextInspection++;
        }
      }

      return {
        earlierOwner,
        laterObservation,
        staleAgainstPrior,
        differingNextInspection,
      };
    },
  };
}

function coverage() {
  const groups = {
    threads: new Set(),
    projects: new Set(),
    machines: new Set(),
    providers: new Set(),
  };

  return {
    add(row) {
      for (const [field, values] of Object.entries(groups)) {
        if (row[field] != null) values.add(row[field]);
      }
    },
    counts() {
      return Object.fromEntries(
        Object.entries(groups).map(([field, values]) => [field, values.size]),
      );
    },
  };
}

export const eventsQuery = `SELECT e.thread_id AS threads, t.project_id AS projects, env.host_id AS machines,
    t.provider_id AS providers, e.turn_id, e.sequence, e.data
  FROM events AS e INDEXED BY events_completed_item_truncation_idx
  LEFT JOIN threads AS t ON t.id = e.thread_id
  LEFT JOIN environments AS env ON env.id = COALESCE(e.environment_id, t.environment_id)
  WHERE e.type = 'item/completed' AND e.item_kind = 'toolCall' AND e.created_at < ?`;

const commandsQuery = `SELECT thread_id, data
  FROM events INDEXED BY events_completed_item_truncation_idx
  WHERE type='item/completed' AND item_kind='commandExecution' AND created_at < ?`;

const commandSignals = {
  missingPath:
    /no such file or directory|path .*does not exist|cannot find path|file not found/i,
  missingTool: /command not found|not recognized as .*cmdlet/i,
  invalidCli:
    /unknown (?:option|command|argument)|unrecognized arguments|unexpected argument|invalid option/i,
  permission: /operation not permitted|permission denied|access is denied/i,
  timeout: /timed out|timeout exceeded/i,
  staleEdit:
    /file has (?:not been read|been modified)|read (?:it|the file) first|failed to find expected lines|does not match the current contents/i,
  busy: /already in use|address in use|is busy|already running|already registered/i,
  storage: /no space left on device|out of disk space|ENOSPC/i,
};

function commandHistory(db, cutoffMs) {
  const summary = { total: 0, nonzeroOrFailed: 0, malformed: 0, matched: 0 };
  const names = [...Object.keys(commandSignals), "callbackList"];

  const hits = new Map(
    names.map((key) => [key, { count: 0, threads: new Set() }]),
  );

  for (const row of db.prepare(commandsQuery).iterate(cutoffMs)) {
    summary.total++;
    let item;

    try {
      item = JSON.parse(row.data)?.item;
    } catch {
      summary.malformed++;
      continue;
    }

    if (!item || typeof item !== "object") {
      summary.malformed++;
      continue;
    }

    if (
      !(Number.isInteger(item.exitCode) && item.exitCode !== 0) &&
      item.status !== "failed" &&
      item.status !== "denied"
    )
      continue;
    summary.nonzeroOrFailed++;

    const output =
      typeof item.aggregatedOutput === "string"
        ? item.aggregatedOutput.slice(0, 3500)
        : "";

    const signals = Object.keys(commandSignals).filter((key) =>
      commandSignals[key].test(output),
    );

    if (
      signals.includes("invalidCli") &&
      typeof item.command === "string" &&
      /\bomnyo\s+callback\s+list\b/u.test(item.command)
    )
      signals.push("callbackList");

    if (signals.length) summary.matched++;

    for (const key of signals) {
      const hit = hits.get(key);
      hit.count++;

      if (row.thread_id != null) hit.threads.add(row.thread_id);
    }
  }

  return {
    ...summary,
    signals: Object.fromEntries(
      [...hits].map(([key, { count, threads }]) => [
        key,
        { count, threads: threads.size },
      ]),
    ),
  };
}

export function analyzeHistory(db, cutoffMs, { commands = false } = {}) {
  if (!Number.isSafeInteger(cutoffMs) || cutoffMs < 1)
    throw new RangeError("invalid-cutoff");

  const scratch = scratchHistory();

  const threadFailures = db
    .prepare(`SELECT COUNT(*) AS count, COUNT(DISTINCT thread_id) AS threads
    FROM thread_failures WHERE created_at < ?`)
    .get(cutoffMs);

  const origins = db
    .prepare(
      "SELECT COUNT(*) AS threads, COUNT(DISTINCT project_id) AS projects FROM threads WHERE created_at < ?",
    )
    .get(cutoffMs);

  const incidents = db
    .prepare(
      "SELECT count(*) AS total, sum(CASE WHEN error_code='host_daemon_restarted' THEN 1 ELSE 0 END) AS restarts, sum(CASE WHEN error_code in ('usageLimitExceeded','usage_limit_reached_429','individual_quota_reached') THEN 1 ELSE 0 END) AS quota FROM thread_failures WHERE created_at < ?",
    )
    .get(cutoffMs);

  const prompts = {
    indexed: 0,
    afterReply: 0,
    persistentSymptom: 0,
    delegation: 0,
    waiting: 0,
  };

  const prior = new Set();

  for (const row of db
    .prepare(
      "SELECT thread_id,source_kind, CASE WHEN source_kind='user_message' AND length(text)<=1400 THEN text END AS body FROM thread_search_segments WHERE source_kind IN ('user_message','assistant_message') AND created_at < ? ORDER BY thread_id,source_seq",
    )
    .iterate(cutoffMs)) {
    if (row.source_kind === "assistant_message") {
      prior.add(row.thread_id);
      continue;
    }

    prompts.indexed++;

    if (!prior.delete(row.thread_id) || !row.body) continue;
    prompts.afterReply++;

    if (
      /\bstill (?:doesn.?t|isn.?t|can.?t|not|does not|won.?t|broken|happens|fails?|the same|getting|seeing|there)|\b(?:didn.?t|doesn.?t|does not|did not) (?:work|fix|help)|\bsame (?:issue|problem|error|bug)|\bnothing (?:has )?changed/i.test(
        row.body,
      )
    )
      prompts.persistentSymptom++;

    if (
      /\b(?:you (?:do|run|fix|handle|test|check|verify) (?:that|this|it|yourself)|do (?:that|it|this) yourself|don.?t (?:ask|tell) me to|stop (?:asking|telling) me to)\b/i.test(
        row.body,
      )
    )
      prompts.delegation++;

    if (
      /\b(?:why (?:is|are) .*?(?:waiting|stuck|blocked)|why (?:did you|do you) stop|stop (?:waiting|stopping)|still waiting|what are you waiting|no callback|stale callback|cancel (the|this) wait)\b/i.test(
        row.body,
      )
    )
      prompts.waiting++;
  }

  const scope = coverage();
  const tools = {};

  const signals = Object.fromEntries(
    signalNames.map((name) => [
      name,
      { count: 0, scope: coverage(), sameTurnSuccesses: 0 },
    ]),
  );

  const lastSuccess = new Map();
  const failed = [];
  let toolCalls = 0;
  let toolFailures = 0;
  let malformed = 0;

  for (const row of db.prepare(eventsQuery).iterate(cutoffMs)) {
    toolCalls++;
    scope.add(row);
    let item;

    try {
      item = JSON.parse(row.data)?.item;
    } catch {
      malformed++;
      continue;
    }

    if (
      typeof item?.tool !== "string" ||
      !item.tool ||
      typeof item.status !== "string"
    ) {
      malformed++;
      continue;
    }

    const name = toolName(item);

    const tool = (tools[name] ??= {
      calls: 0,
      failures: 0,
      sameTurnSuccesses: 0,
    });

    tool.calls++;
    const keys = signalsFor(name, item);

    if (name === "ManagedScratch") scratch.observe(row, item, keys);

    for (const key of keys) {
      signals[key].count++;
      signals[key].scope.add(row);
    }

    const action =
      name === "ManagedScratch" ? item.arguments?.request?.action : null;

    const match =
      row.turn_id && (name !== "ManagedScratch" || action)
        ? JSON.stringify([
            row.threads,
            row.turn_id,
            item.server,
            item.tool,
            action,
          ])
        : null;

    if (item.status === "failed") {
      tool.failures++;
      toolFailures++;

      if (match) failed.push({ match, sequence: row.sequence, tool, keys });
    } else if (match && item.status === "completed" && !item.error) {
      lastSuccess.set(
        match,
        Math.max(lastSuccess.get(match) ?? -1, row.sequence),
      );
    }
  }

  for (const { match, sequence, tool, keys } of failed) {
    if (!(lastSuccess.get(match) > sequence)) continue;
    tool.sameTurnSuccesses++;

    for (const key of keys) signals[key].sameTurnSuccesses++;
  }

  return {
    cutoffMs,
    origins,
    incidents,
    prompts,
    coverage: scope.counts(),
    threadFailures,
    toolCalls,
    toolFailures,
    malformed,
    tools,
    scratch: scratch.summarize(),
    ...(commands ? { commands: commandHistory(db, cutoffMs) } : {}),
    signals: Object.fromEntries(
      Object.entries(signals).map(
        ([key, { count, scope: group, sameTurnSuccesses }]) => [
          key,
          { count, ...group.counts(), sameTurnSuccesses },
        ],
      ),
    ),
  };
}

function main(args) {
  const commands = args.at(-1) === "--commands";
  const positional = commands ? args.slice(0, -1) : args;
  const [file, cutoff = String(Date.now())] = positional;

  if (
    !file ||
    positional.length > 2 ||
    !/^\d+$/.test(cutoff) ||
    !Number.isSafeInteger(Number(cutoff)) ||
    Number(cutoff) < 1
  ) {
    process.stderr.write(
      '{"error":"expected-database-and-optional-cutoff-ms"}\n',
    );
    process.exitCode = 2;

    return;
  }

  try {
    const db = new DatabaseSync(file, { readOnly: true });

    try {
      db.exec("BEGIN");
      const summary = analyzeHistory(db, Number(cutoff), { commands });
      db.exec("COMMIT");
      process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
    } finally {
      db.close();
    }
  } catch {
    process.stderr.write('{"error":"history-read-failed"}\n');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2));
