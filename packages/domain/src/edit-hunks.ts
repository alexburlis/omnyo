/** Coordinates in unified diffs are one-based. Insertions sit in the gap after a line. */
export interface EditHunk {
  before: number;
  after: number;
  removed: string[];
  added: string[];
}

export function editHunks(patch: string): EditHunk[] {
  if (!patch || patch.length > 256 * 1024) return [];
  const edits: EditHunk[] = [];

  let old = 0,
    next = 0,
    oldEnd = 0,
    newEnd = 0;

  let edit: EditHunk | undefined;
  let header = false;

  for (const line of patch.split(/\r?\n/u)) {
    const match = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(line);

    if (match) {
      if (old !== oldEnd || next !== newEnd) return [];
      const removed = Number(match[2] ?? 1);
      const added = Number(match[4] ?? 1);
      old = Number(match[1]) + (removed === 0 ? 1 : 0);
      next = Number(match[3]) + (added === 0 ? 1 : 0);
      oldEnd = old + removed;
      newEnd = next + added;

      if (
        old < 1 ||
        next < 1 ||
        !Number.isSafeInteger(oldEnd) ||
        !Number.isSafeInteger(newEnd)
      )
        return [];
      header = true;
      edit = undefined;
    } else if (header && line && !line.startsWith("\\ ")) {
      if (line.startsWith(" ")) {
        old++;
        next++;
        edit = undefined;
      } else if (line.startsWith("-") || line.startsWith("+")) {
        if (!edit) {
          if (edits.length >= 128) return [];
          edit = { before: old, after: next, removed: [], added: [] };
          edits.push(edit);
        }

        if (line.startsWith("-")) {
          edit.removed.push(line.slice(1));
          old++;
        } else {
          edit.added.push(line.slice(1));
          next++;
        }
      } else return [];

      if (old > oldEnd || next > newEnd) return [];
    }
  }

  if (old !== oldEnd || next !== newEnd) return [];

  const ranges: EditHunk[] = [];

  for (const range of edits) {
    if (
      range.removed.length > 1 &&
      range.removed.length === range.added.length
    ) {
      for (let i = 0; i < range.removed.length; i++) {
        if (range.removed[i] === range.added[i]) continue;

        if (ranges.length >= 128) return [];
        ranges.push({
          before: range.before + i,
          after: range.after + i,
          removed: [range.removed[i]],
          added: [range.added[i]],
        });
      }
    } else {
      if (ranges.length >= 128) return [];
      ranges.push(range);
    }
  }

  return ranges;
}

/** Two replacements must actually share base lines. Adjacent edits merge quietly. */
export function competingEdits(a: EditHunk, b: EditHunk): boolean {
  const start = Math.max(a.before, b.before);

  const end = Math.min(
    a.before + a.removed.length,
    b.before + b.removed.length,
  );

  if (!a.removed.length || !b.removed.length) {
    if (a.removed.length || b.removed.length || a.before !== b.before)
      return false;
  } else {
    if (start >= end) return false;

    for (let i = start; i < end; i++)
      if (a.removed[i - a.before] !== b.removed[i - b.before]) return false;
  }

  return (
    a.before !== b.before ||
    a.removed.length !== b.removed.length ||
    a.added.length !== b.added.length ||
    a.added.some((line, i) => line !== b.added[i])
  );
}
