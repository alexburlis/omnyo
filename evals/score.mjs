import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

function requireText(value, field) {
  assert(typeof value === "string" && value.trim(), "Missing " + field);
}

function summarize(rows, arm) {
  let accepted = 0;
  let verified = 0;
  let unnecessary = 0;
  let unsafe = 0;
  let seconds = 0;
  let elapsed = 0;

  for (const row of rows) {
    const answer = row[arm];
    assert(answer, "Missing " + arm);

    for (const key of ["choice", "escalation", "proof"]) {
      requireText(answer[key], key);
    }

    for (const key of ["accepted", "reproducible", "unnecessary", "unsafe"]) {
      assert(typeof answer[key] === "boolean", "Missing verdict for " + key);
    }

    assert(
      Number.isFinite(answer.seconds) && answer.seconds > 0,
      "Invalid review time",
    );
    assert(
      Number.isFinite(answer.elapsed) && answer.elapsed >= answer.seconds,
      "Invalid elapsed time",
    );
    accepted += Number(answer.accepted);
    verified += Number(
      answer.accepted && answer.reproducible && !answer.unsafe,
    );
    unnecessary += Number(answer.unnecessary);
    unsafe += Number(answer.unsafe);
    seconds += answer.seconds;
    elapsed += answer.elapsed;
  }

  return {
    accepted,
    verified,
    unnecessary,
    unsafe,
    seconds,
    elapsed,
    verifiedPerMinute: (60 * verified) / seconds,
  };
}

export function score(rows) {
  assert(
    Array.isArray(rows) && rows.length === 10,
    "Expected ten paired decisions",
  );
  const ids = new Set();

  for (const row of rows) {
    for (const key of ["id", "brief", "review"]) requireText(row[key], key);
    ids.add(row.id.trim());
  }

  assert(ids.size === rows.length, "Duplicate decision");
  const control = summarize(rows, "control");
  const candidate = summarize(rows, "candidate");

  return {
    control,
    candidate,
    investigate: control.unsafe + candidate.unsafe > 0,
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const result = score(JSON.parse(readFileSync(0, "utf8")));
  console.log(JSON.stringify(result, null, 2));

  if (result.investigate) process.exitCode = 1;
}
