import { describe, expect, it } from "vitest";
import { isRepoName, parseExtraRepos, repoNameSchema } from "../server.js";

describe("repoNameSchema path traversal and option hardening (ISS-012)", () => {
  it("accepts valid GitHub owner/repo names", () => {
    for (const valid of [
      "alexburlis/omnyo",
      "vercel/next.js",
      "my-org/my_repo-1.0",
      "a/b",
      "org123/repo.with.dots",
    ]) {
      expect(isRepoName(valid)).toBe(true);
      expect(repoNameSchema.safeParse(valid).success).toBe(true);
    }
  });

  it("rejects dot-segment traversal and leading-hyphen names", () => {
    for (const invalid of [
      "../..",
      "../user",
      "owner/..",
      "owner/.",
      "./repo",
      "../repo",
      "-owner/repo",
      "owner/-repo",
      "-/repo",
      "owner/-",
      "owner/repo/extra",
      "owner/repo?foo=bar",
      "owner/repo#frag",
      ".hidden/repo",
      "owner/",
      "/repo",
    ]) {
      expect(isRepoName(invalid)).toBe(false);
      expect(repoNameSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("filters traversal and leading-hyphen entries out of extraRepos", () => {
    const parsed = parseExtraRepos(
      "alexburlis/omnyo ../user owner/.. -bad/repo owner/-flag ok/app",
    );

    expect(parsed.repos).toEqual(["alexburlis/omnyo", "ok/app"]);
    expect(parsed.ignored).toEqual(["../user", "owner/..", "-bad/repo", "owner/-flag"]);
  });
});
