import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unlinkSync,
} from "node:fs";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { readGitHeadRevisionSync, sha256Hex } from "./build-cache.mjs";

const dayMs = 86_400_000;

const day = (ms) => new Date(ms).toISOString().slice(0, 10);

const history = (queue) => join(queue, "typecheck-history-v1");

const filename = /^\d{4}-\d\d-\d\d\.jsonl$/u;

function recent(dir, now) {
  const oldest = day(now - 29 * dayMs);
  const files = [];

  for (const name of readdirSync(dir)) {
    if (!filename.test(name)) continue;

    if (name.slice(0, 10) < oldest) {
      try {
        unlinkSync(join(dir, name));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    } else files.push(name);
  }

  return files.sort();
}

function save(queue, row) {
  const dir = history(queue);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  recent(dir, Date.now());
  appendFileSync(
    join(dir, day(row.end) + ".jsonl"),
    JSON.stringify(row) + "\n",
    { mode: 0o600 },
  );
}

function warn(error) {
  console.warn(
    "Local typecheck measurement unavailable",
    error.code ?? error.name,
  );
}

export function recordWait(queue, end, waitMs, admitted) {
  if (!waitMs) return;

  try {
    save(queue, { kind: "wait", end, waitMs, admitted });
  } catch (error) {
    warn(error);
  }
}

export function prerequisiteCache(output) {
  const rows = [
    ...stripVTControlCharacters(output).matchAll(
      /^[ \t]*Cached:\s+(\d+) cached,\s+(\d+) total\s*$/gmu,
    ),
  ];

  if (rows.length !== 1) return null;
  const hits = Number(rows[0][1]);
  const total = Number(rows[0][2]);

  return Number.isSafeInteger(total) && hits <= total ? { hits, total } : null;
}

export function typecheckSample(root, run) {
  const {
    end,
    elapsedMs,
    mode,
    workers,
    packages,
    cache,
    overlays,
    outcome,
    files,
  } = run;

  const profile =
    mode === "scoped" && cache && outcome === "passed"
      ? sha256Hex(
          JSON.stringify([
            files,
            packages,
            overlays,
            workers,
            cache,
            process.version,
            process.platform,
            process.arch,
            sha256Hex(
              readFileSync(new URL("../typecheck-dev.mjs", import.meta.url)),
            ),
            ...["turbo.json", "pnpm-lock.yaml"].map((file) =>
              sha256Hex(readFileSync(join(root, file))),
            ),
          ]),
        )
      : null;

  return {
    kind: "check",
    end,
    elapsedMs,
    mode,
    workers,
    packages,
    cache,
    overlays,
    outcome,
    profile,
    revision: readGitHeadRevisionSync(root),
  };
}

export function recordTypecheck(queue, root, run) {
  try {
    save(queue, typecheckSample(root, run));
  } catch (error) {
    warn(error);
  }
}

export function readTypecheckHistory(queue, now = Date.now()) {
  const dir = history(queue);
  let files;

  try {
    files = recent(dir, now);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }

  return files.flatMap((file) => {
    const rows = [];

    for (const line of readFileSync(join(dir, file), "utf8").split("\n")) {
      if (!line) continue;
      const row = JSON.parse(line);
      const duration = row.kind === "wait" ? row.waitMs : row.elapsedMs;

      if (
        !["wait", "check"].includes(row.kind) ||
        (row.kind === "check" &&
          (!["typecheck-full", "full", "scoped"].includes(row.mode) ||
            ![
              "passed",
              "failed",
              "execution-timeout",
              "cancelled",
              "wait-timeout",
            ].includes(row.outcome))) ||
        !Number.isSafeInteger(row.end) ||
        day(row.end) !== file.slice(0, 10) ||
        !Number.isSafeInteger(duration) ||
        duration < 0
      )
        throw new Error("Invalid typecheck history row");

      if (row.end <= now) rows.push(row);
    }

    return rows;
  });
}
