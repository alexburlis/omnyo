import type { PullFile, ReviewThread } from "./data.js";
import type { ReviewContext, Anchor } from "./pull-review.js";

export type Discussion = ReviewThread & { status: "unknown" | "resolved" | "outdated" | "open" };

export function discussions(threads: ReviewThread[], context: ReviewContext | null): Discussion[] {
  const byId = new Map(context?.threads.map((t) => [t.id, t]));

  return threads.map((t) => {
    const meta = t.id && byId.get(t.id);

    if (!meta) return { ...t, status: "unknown" };

    return { ...t, status: meta.outdated ? "outdated" : meta.resolved ? "resolved" : "open" };
  });
}

export type Section = { patch: string; hunk: string; anchors: Anchor[]; threads: Discussion[] };

export function annotate(file: PullFile, threads: Discussion[]) {
  const sections: Section[] = [];
  const unplaced = new Set(threads);
  const indexed = new Map<string, Discussion[]>();

  for (const t of threads) {
    if (t.status === "outdated" || t.status === "unknown" || !t.line || !t.side) continue;
    const key = t.side + t.line;
    const bucket = indexed.get(key) ?? [];
    bucket.push(t);
    indexed.set(key, bucket);
  }

  const patch = file.patch;

  if (!patch) return { sections, unplaced: [...unplaced] };
  const hunks = patch.replace(/\n$/, "").split(/\n(?=@@ -)/);

  for (const raw of hunks) {
    const [header, ...lines] = raw.split("\n");
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header);

    if (!match) return { sections: [], unplaced: threads };
    let left = Number(match[1]);
    let right = Number(match[2]);
    let fromLeft = left;
    let fromRight = right;
    let part: string[] = [];
    let anchors: Anchor[] = [];

    for (let i = 0; i < lines.length; i++) {
      const row = lines[i]!;
      const notes: Discussion[] = [];
      part.push(row);

      if (row.startsWith("-") || row.startsWith(" ")) {
        notes.push(...(indexed.get("LEFT" + left) ?? []));

        if (row.startsWith("-")) anchors.push({ path: file.path, line: left, side: "LEFT" });
        left++;
      }

      if (row.startsWith("+") || row.startsWith(" ")) {
        notes.push(...(indexed.get("RIGHT" + right) ?? []));
        anchors.push({ path: file.path, line: right, side: "RIGHT" });
        right++;
      }

      if (lines[i + 1]?.startsWith("\\")) part.push(lines[++i]!);

      if (!notes.length && i < lines.length - 1) continue;

      for (const t of notes) unplaced.delete(t);
      const oldStart = fromLeft === left && Number(match[1]) !== left ? left - 1 : fromLeft;
      const newStart = fromRight === right && Number(match[2]) !== right ? right - 1 : fromRight;

      const fragment =
        "@@ -" +
        oldStart +
        "," +
        (left - fromLeft) +
        " +" +
        newStart +
        "," +
        (right - fromRight) +
        " @@";

      const title = part.length === lines.length ? header : fragment;
      sections.push({
        patch: [title, ...part].join("\n") + "\n",
        hunk: match[0],
        anchors,
        threads: notes,
      });
      part = [];
      anchors = [];
      fromLeft = left;
      fromRight = right;
    }
  }

  return { sections, unplaced: [...unplaced] };
}

export function groupFiles(files: PullFile[]) {
  const groups = new Map<string, PullFile[]>();

  for (const file of files) {
    const folder = file.path.slice(0, file.path.lastIndexOf("/") + 1);
    const items = groups.get(folder) ?? [];
    items.push(file);
    groups.set(folder, items);
  }

  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}
