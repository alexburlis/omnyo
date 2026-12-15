import { it, expect, vi } from "vitest";
import { readReviewFiles } from "../bot-review-files.js";

const target = { repo: "sample/repo", repositoryId: 41, number: 8 };

const repo = { id: target.repositoryId, full_name: target.repo };

const head = "a".repeat(40);

const base = "b".repeat(40);

const pr = {
  number: target.number,
  state: "open",
  head: { repo, sha: head },
  base: { repo, sha: base },
  changed_files: 2,
};

const files: Record<string, string>[] = [
  {
    filename: "README.md",
    patch:
      "@@ -10,2 +10,5 @@\n-old\n context\n+<<<<<<< HEAD\n+unretained line\n+=======\n+>>>>>>> topic",
  },
  { filename: "photo.png" },
];

it("returns paths and changed line numbers only, with a final head and base check", async () => {
  const read = vi.fn(async (path: string) => (path === "pulls/8" ? pr : files));
  const check = vi.fn();
  const result = await readReviewFiles(target, head, read, check);
  expect(result.files).toEqual([
    { file: "README.md", line: 11 },
    { file: "photo.png", line: null },
  ]);
  expect(JSON.stringify(result)).not.toContain("unretained line");
  expect(check).toHaveBeenCalledTimes(6);
  expect(read.mock.calls.map(([path]) => path)).toEqual([
    "pulls/8",
    "pulls/8/files?per_page=100",
    "pulls/8",
  ]);
});

it.each([
  { head: { repo, sha: "c".repeat(40) } },
  { base: { repo, sha: "c".repeat(40) } },
  { head: { repo: { ...repo, id: 51 }, sha: head } },
  { changed_files: 4 },
  { state: "closed" },
])("withholds evidence if the same watched PR cannot be verified after reading", async (change) => {
  let seen = false;
  await expect(
    readReviewFiles(
      target,
      head,
      async (path) => {
        if (path !== "pulls/8") return files;

        if (seen) return { ...pr, ...change };
        seen = true;

        return pr;
      },
      () => {},
    ),
  ).rejects.toThrow();
});

it("rejects incomplete or sensitive paths and revocation before the file read", async () => {
  for (const entries of [[files[0]!], [{ filename: ".env" }, files[0]!], [files[0]!, files[0]!]])
    await expect(
      readReviewFiles(
        target,
        head,
        async (path) => (path === "pulls/8" ? pr : entries),
        () => {},
      ),
    ).rejects.toThrow();
  let active = true;

  const get = vi.fn(async () => {
    active = false;

    return pr;
  });

  await expect(
    readReviewFiles(target, head, get, () => {
      if (!active) throw new Error("revoked");
    }),
  ).rejects.toThrow("revoked");
  expect(get).toHaveBeenCalledOnce();
});
