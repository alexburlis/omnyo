import { devNull } from "node:os";
import { git } from "./git.js";

const objectId = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

/** The caller binds the PR head and merge to the reviewed branch and target. */
export async function proveLanding(
  repo: string,
  head: string,
  retainedHead: string,
  expectedMerge: string,
): Promise<"ancestor" | "squash" | null> {
  const ids = [head, retainedHead, expectedMerge];

  if (!ids.every((id) => objectId.test(id) && id.length === head.length))
    return null;

  function read(...args: string[]) {
    return git(repo, args, undefined, {
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_GRAFT_FILE: devNull,
      GIT_NO_LAZY_FETCH: "1",
    });
  }

  const [shallow, lineage, outside, bases] = await Promise.all([
    read("rev-parse", "--is-shallow-repository"),
    read("rev-list", "--parents", "-1", expectedMerge, "--"),
    read("rev-list", "-1", `${retainedHead}..${expectedMerge}`, "--"),
    read("merge-base", "--all", head, expectedMerge),
  ]);

  const [merge, parent, ...otherParents] = lineage.trim().split(" ");
  const base = bases.trim();

  if (
    shallow.trim() !== "false" ||
    outside.trim() ||
    merge !== expectedMerge ||
    !objectId.test(base)
  )
    return null;

  if (base === head) return "ancestor";

  if (!parent || otherParents.length || base === merge) return null;

  function changes(from: string, to: string) {
    return read(
      "-c",
      "core.quotePath=true",
      "diff-tree",
      "-r",
      "--raw",
      "--no-commit-id",
      "--no-abbrev",
      "--no-renames",
      "--no-relative",
      "--no-ext-diff",
      "--no-textconv",
      "--ignore-submodules=none",
      from,
      to,
      "--",
    );
  }

  const [topic, landed] = await Promise.all([
    changes(base, head),
    changes(parent, merge),
  ]);

  if (!topic || topic !== landed) return null;

  if (retainedHead !== merge) {
    const current = new Set((await changes(parent, retainedHead)).split("\n"));

    if (topic.split("\n").some((line) => line && !current.has(line)))
      return null;
  }

  return "squash";
}
