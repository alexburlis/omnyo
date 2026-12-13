import { createHash } from "node:crypto";
import { z } from "zod";
import { type GitHubGet, type Target, WatchHold } from "./bot-checks.js";
import { assertSafeChangedFiles, assertSafeDiffContent } from "./git-auto-solve.js";

function markerLine(patch: string) {
  let line = 0,
    start = 0,
    separator = false;

  for (const row of patch.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(row);

    if (hunk) {
      line = Number(hunk[1]);
      start = 0;
      separator = false;
      continue;
    }

    if (!Number.isSafeInteger(line) || line <= 0 || row[0] === "-" || row[0] === "\\") continue;

    if (row.startsWith("+<<<<<<< ")) {
      start = line;
      separator = false;
    } else if (start && /^\+=======\s*$/u.test(row)) separator = true;
    else if (start && separator && row.startsWith("+>>>>>>> ")) return start;
    line++;
  }

  return null;
}

export async function readReviewFiles(
  target: Target,
  head: string,
  get: GitHubGet,
  recheck: () => void,
) {
  const { repo, number, repositoryId } = target;

  const repository = z.object({
    id: z.literal(repositoryId),
    full_name: z.string().refine((value) => value.toLowerCase() === repo.toLowerCase()),
  });

  const pr = z.object({
    number: z.literal(number),
    state: z.literal("open"),
    base: z.object({ repo: repository, sha: z.string().regex(/^[a-f0-9]{40}$/u) }),
    head: z.object({ repo: repository, sha: z.literal(head) }),
    changed_files: z.int().min(1).max(100),
  });

  const pull = "pulls/" + number;

  async function checked(path: string) {
    recheck();
    const value = await get(path);
    recheck();

    return value;
  }

  const before = pr.parse(await checked(pull));

  const rows = z
    .array(
      z.object({
        filename: z
          .string()
          .min(1)
          .max(1024)
          .refine((name) => !name.startsWith("/") && !name.split("/").includes("..")),
        patch: z
          .string()
          .max(512 * 1024)
          .optional(),
      }),
    )
    .length(before.changed_files)
    .parse(await checked(pull + "/files?per_page=100"));

  const names = rows.map((row) => row.filename);
  assertSafeChangedFiles(names);

  if (new Set(names).size !== names.length) throw new WatchHold("Changed paths are incomplete.");

  const files = rows.map(({ filename: file, patch }) => {
    assertSafeDiffContent(file);

    if (patch) assertSafeDiffContent(patch);

    return { file, line: patch ? markerLine(patch) : null };
  });

  const after = pr.parse(await checked(pull));

  if (before.base.sha !== after.base.sha || before.changed_files !== after.changed_files)
    throw new WatchHold("The pull request changed.");

  // The head and base bind the selected diff. Persist no file bodies or excerpts.
  return {
    files,
    revision: createHash("sha256")
      .update(JSON.stringify([before, rows]))
      .digest("hex"),
  };
}
