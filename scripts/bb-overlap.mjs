#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const sourceFile =
  /\.(?:[cm]?[jt]sx?|css|scss|html|sql|swift|py|sh|c|h|cpp|rs|go|kt|java)$/iu;

const excluded =
  /(?:^|\/)(?:__generated__|generated|vendor|vendored|fixtures|__fixtures__|node_modules|dist|coverage)\/|\.(?:gen|generated|min)\./iu;

const testFile =
  /(?:^|\/)(?:__tests__|tests?|e2e|benchmarks?|stories)\/|\.(?:test|spec|stories|e2e|bench)\./iu;

function git(args, input) {
  return execFileSync("git", args, { input, maxBuffer: 64 * 1024 * 1024 });
}

function commit(ref) {
  return git(["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"])
    .toString()
    .trim();
}

function include(path) {
  return sourceFile.test(path) && !excluded.test(path);
}

function* files(revision) {
  const tree = git(["ls-tree", "-rz", "--full-tree", revision]).toString();
  const blobs = [];

  for (const entry of tree.split("\0")) {
    if (!entry.startsWith("100")) continue;
    const split = entry.indexOf("\t");
    const path = entry.slice(split + 1);

    if (!include(path)) continue;
    blobs.push({ path, id: entry.slice(0, split).split(" ")[2] });
  }

  for (let i = 0; i < blobs.length; i += 128) {
    const batch = blobs.slice(i, i + 128);
    const input = batch.map(({ id }) => id + "\n").join("");
    const data = git(["cat-file", "--batch"], input);
    let offset = 0;

    for (const { id, path } of batch) {
      const header = data.indexOf(10, offset);

      const [oid, type, size] = data
        .toString("ascii", offset, header)
        .split(" ");

      const end = header + 1 + Number(size);

      if (oid !== id || type !== "blob" || data[end] !== 10)
        throw new Error("Incomplete Git response for " + path);
      const content = data.toString("utf8", header + 1, end);

      if (!content.includes("\0")) yield { path, content };
      offset = end + 1;
    }
  }
}

function normalize(text) {
  return text
    .replaceAll("@get-bb/", "@omnyo/")
    .replaceAll("get-bb/bb", "alexburlis/omnyo")
    .replace(/(?<![A-Za-z0-9])bb(?![a-z0-9])/gu, "omnyo")
    .replace(/Bb(?![a-z0-9])/gu, "Omnyo")
    .replace(/(?<![A-Z])BB(?![A-Z0-9])/gu, "OMNYO");
}

function* windows(entries, width, literal) {
  for (const { path, content } of entries) {
    if (!include(path)) continue;
    const group = testFile.test(path) ? "tests" : "source";
    const language = extname(path).toLowerCase();
    const text = literal ? content : normalize(content);

    const lines = text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    for (let i = width; i <= lines.length; i++) {
      const block = lines.slice(i - width, i).join("\n");
      yield {
        group,
        key: hash("sha256", group + language + "\n" + block, "base64"),
      };
    }
  }
}

export function compare(ours, snapshots, width = 5, literal = false) {
  if (!Number.isSafeInteger(width) || width < 1 || snapshots.length === 0)
    throw new Error(
      "Supply a positive window size and at least one BB revision.",
    );
  const counts = new Map();

  for (const { group, key } of windows(ours, width, literal)) {
    const record = counts.get(key);

    if (record) record.total++;
    else counts.set(key, { group, total: 1, seen: 0, best: 0 });
  }

  if (!counts.size) throw new Error("No Omnyo windows to compare.");

  const summary = {};

  for (const group of ["source", "tests", "all"]) {
    summary[group] = { total: 0, bySnapshot: [], matched: 0 };
  }

  for (const snapshot of snapshots) {
    let hasWindows = false;

    for (const { key } of windows(snapshot, width, literal)) {
      hasWindows = true;
      const record = counts.get(key);

      if (record && record.seen < record.total) record.seen++;
    }

    if (!hasWindows) throw new Error("No BB windows to compare.");
    const hits = { source: 0, tests: 0 };

    for (const record of counts.values()) {
      hits[record.group] += record.seen;
      record.best = Math.max(record.best, record.seen);
      record.seen = 0;
    }

    summary.source.bySnapshot.push(hits.source);
    summary.tests.bySnapshot.push(hits.tests);
    summary.all.bySnapshot.push(hits.source + hits.tests);
  }

  for (const { group, total, best } of counts.values()) {
    summary[group].total += total;
    summary[group].matched += best;
    summary.all.total += total;
    summary.all.matched += best;
  }

  for (const row of Object.values(summary)) {
    const percent = (n) =>
      row.total ? Number(((100 * n) / row.total).toFixed(2)) : null;

    row.bySnapshotPct = row.bySnapshot.map(percent);
    row.matchedPct = percent(row.matched);
    row.changedOrNewPct = percent(row.total - row.matched);
  }

  return summary;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const { values, positionals } = parseArgs({
    options: {
      omnyo: { type: "string", default: "HEAD" },
      window: { type: "string", default: "5" },
      literal: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });

  const omnyo = commit(values.omnyo);
  const bb = positionals.map(commit);
  const width = Number(values.window);
  const summary = compare(files(omnyo), bb.map(files), width, values.literal);
  console.log(
    JSON.stringify(
      { omnyo, bb, width, literal: values.literal, summary },
      null,
      2,
    ),
  );
}
