import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { digest, profile, validators } from "./context.mjs";
import { compileSchemas } from "./replay.mjs";
import { eventsQuery, signalsFor, toolName } from "./history.mjs";

const fields = {
  "scratch-relative": /^request\.storage\.expectedOutputs\.\d+$/,
  "scratch-restore": /^request\.storage\.restoreInputs\.\d+\.sha256$/,
  "scratch-digest": /^request\.snapshotDigest$/,
  "proof-missing": /^proof\.\d+\.command$/,
  "proof-long": /^proof\.\d+\.command$/,
  "link-invalid": /^deliverables\.\d+\.href$/,
  "report-long": /^report\.(?:outcome|evidence|blocker|next)$/,
  "report-shape":
    /^(?:report(?:\.(?:status|kind|outcome|evidence|blocker|next))?|suggestedReply|alternateReply)$/,
};

function rejectedFields(validate, input) {
  if (validate(input)) return [];

  return validate.errors.map((error) => {
    const parts = error.instancePath.split("/").slice(1);

    if (error.keyword === "required") parts.push(error.params.missingProperty);

    return parts.join(".");
  });
}

export function audit(rows, before, after) {
  const left = compileSchemas(before);
  const right = compileSchemas(after);
  const successes = { total: 0, currentValid: 0, newRejections: 0 };

  const failures = {
    total: 0,
    identified: 0,
    reproduced: 0,
    baseline: 0,
    candidate: 0,
    regressed: 0,
  };

  const categories = {};
  let malformed = 0;

  for (const { data } of rows) {
    let item;

    try {
      item = JSON.parse(data)?.item;
    } catch {
      malformed++;
      continue;
    }

    const tool = toolName(item);

    if (!Object.hasOwn(validators, tool)) continue;
    const input = item.arguments;
    const runtime = validators[tool].safeParse(input);

    if (item.status === "completed") {
      successes.total++;

      if (!runtime.success) continue;
      successes.currentValid++;

      if (left.get(tool)(input) && !right.get(tool)(input))
        successes.newRejections++;
      continue;
    }

    if (item.status !== "failed") continue;
    failures.total++;

    const keys = signalsFor(tool, item).filter((key) =>
      Object.hasOwn(fields, key),
    );

    if (!keys.length) continue;
    failures.identified++;

    if (runtime.success) continue;

    function matches(key, path) {
      if (!fields[key].test(path)) return false;

      return runtime.error.issues.some((issue) => {
        if (issue.path.join(".") !== path) return false;

        if (key === "proof-long" || key === "report-long")
          return issue.code === "too_big";

        if (key === "proof-missing") return issue.code === "custom";

        if (key === "report-shape") return issue.code !== "too_big";

        return true;
      });
    }

    const old = rejectedFields(left.get(tool), input);
    const current = rejectedFields(right.get(tool), input);

    const hits = keys.filter((key) =>
      runtime.error.issues.some((issue) => matches(key, issue.path.join("."))),
    );

    if (!hits.length) continue;
    failures.reproduced++;
    let caughtBefore = false;
    let caughtAfter = false;
    let regressed = false;

    for (const key of hits) {
      const row = (categories[key] ??= {
        matched: 0,
        baseline: 0,
        candidate: 0,
      });

      row.matched++;
      const exact = (path) => matches(key, path);

      if (old.some((path) => exact(path) && !current.includes(path)))
        regressed = true;

      if (old.some(exact)) {
        row.baseline++;
        caughtBefore = true;
      }

      if (current.some(exact)) {
        row.candidate++;
        caughtAfter = true;
      }
    }

    if (caughtBefore) failures.baseline++;

    if (caughtAfter) failures.candidate++;

    if (regressed) failures.regressed++;
  }

  return { successes, failures, categories, malformed };
}

async function main() {
  const [file, cutoff, baseline] = process.argv.slice(2);

  if (
    !file ||
    !baseline ||
    !Number.isSafeInteger(Number(cutoff)) ||
    Number(cutoff) < 1
  )
    throw new Error("Missing audit arguments");
  const snapshot = JSON.parse(readFileSync(baseline, "utf8"));

  if (snapshot.profile !== digest(snapshot.contexts))
    throw new Error("Invalid profile");
  const current = await profile();
  const db = new DatabaseSync(file, { readOnly: true });

  try {
    const result = audit(
      db.prepare(eventsQuery).iterate(Number(cutoff)),
      snapshot.contexts,
      current,
    );

    process.stdout.write(
      JSON.stringify({
        cutoffMs: Number(cutoff),
        before: snapshot.profile,
        after: digest(current),
        ...result,
      }) + "\n",
    );

    if (
      result.malformed ||
      result.successes.newRejections ||
      result.failures.regressed ||
      !result.failures.reproduced
    )
      process.exitCode = 1;
  } finally {
    db.close();
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    await main();
  } catch {
    process.stderr.write(
      "Unable to audit the supplied database and profile. Check the three arguments and schema.\n",
    );
    process.exitCode = 2;
  }
}
