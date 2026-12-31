import { execFileSync } from "node:child_process";

const topics = [
  [
    "Reliability",
    /\b(?:crash\w*|hangs?|deadlocks?|races?|corrupt\w*|data loss|duplicates?|replay\w*|stale|leak\w*|regression\w*)\b/iu,
  ],
  [
    "Performance",
    /\b(?:faster|speed|latency|memory|cache\w*|cpu|sqlite|performance|slow\w*|perf)\b/iu,
  ],
  [
    "Shared features",
    /\b(?:timeline\w*|worktrees?|streams?|watcher\w*|reconnect\w*|plugin sdk|interactions?|session import)\b/iu,
  ],
];

function readPages(path, filter) {
  const lines = execFileSync(
    "gh",
    ["api", "--paginate", "repos/get-bb/bb/" + path, "--jq", filter],
    { encoding: "utf8", timeout: 90000, maxBuffer: 16 * 1024 * 1024 },
  ).trim();

  return lines ? lines.split("\n").map((line) => JSON.parse(line)) : [];
}

export function reviewCandidates(rows) {
  const result = [];
  const seen = new Set();

  for (const [topic, pattern] of topics) {
    for (const { id, title, draft } of rows) {
      if (seen.has(id) || !pattern.test(title)) continue;
      seen.add(id);
      const target = typeof id === "number" ? "pull" : "commit";

      const label = title
        .split("\n")[0]
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .slice(0, 160);

      result.push(
        `[${topic}]${draft ? " [draft]" : ""} ${label} https://github.com/get-bb/bb/${target}/${id}`,
      );
    }
  }

  return result;
}

if (import.meta.main) {
  // INVARIANT: Overlap adjacent months to avoid gaps at month and timezone boundaries.
  const since = new Date(Date.now() - 32 * 86400000).toISOString();

  const commits = readPages(
    `commits?sha=main&per_page=100&since=${since}`,
    '.[] | {id: .sha, title: (.commit.message | split("\\n")[0])} | @json',
  );

  const pulls = readPages(
    "pulls?state=open&per_page=100&sort=updated&direction=desc",
    ".[] | {id: .number, title, draft} | @json",
  );

  const sections = [
    ["Open PRs", pulls],
    ["Recent main commits", commits],
  ];

  for (const [title, rows] of sections) {
    const matches = reviewCandidates(rows);

    if (!matches.length) continue;
    console.log(
      `${title} · ${matches.length} title matches among ${rows.length} · showing up to 20`,
    );

    for (const item of matches.slice(0, 20)) console.log(item);
  }
}
