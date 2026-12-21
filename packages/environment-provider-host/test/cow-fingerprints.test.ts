import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  classifyCommitDelta,
  computeCommitFingerprints,
} from "../src/cow-workspace/fingerprints.js";

const execFileAsync = promisify(execFile);

const dirs: string[] = [];

async function commitFile(
  repo: string,
  relPath: string,
  content: string,
  message: string,
) {
  const full = path.join(repo, relPath);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
  await execFileAsync("git", ["add", relPath], { cwd: repo });
  await execFileAsync(
    "git",
    [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.com",
      "commit",
      "-m",
      message,
    ],
    { cwd: repo },
  );

  return (
    await execFileAsync("git", ["rev-parse", "HEAD"], { cwd: repo })
  ).stdout.trim();
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })),
  );
});

describe("commit fingerprints and delta classification", () => {
  it("classifies none, source-only, generated-inputs, dependencies, and setup-script", async () => {
    const repo = await fs.mkdtemp(path.join(os.tmpdir(), "omnyo-cow-fp-"));
    dirs.push(repo);
    await execFileAsync("git", ["init", "--initial-branch=main"], {
      cwd: repo,
    });

    const base = await commitFile(repo, "README.md", "v1\n", "base");

    const cSource = await commitFile(
      repo,
      "src/index.ts",
      "export const a = 1;\n",
      "source",
    );

    const cGen = await commitFile(
      repo,
      "packages/templates/src/templates/a.md",
      "tmpl\n",
      "gen",
    );

    const cDeps = await commitFile(
      repo,
      "pnpm-lock.yaml",
      "lockfileVersion: '9.0'\n",
      "deps",
    );

    const cSetup = await commitFile(
      repo,
      ".omnyo-env-setup.sh",
      "#!/bin/sh\necho hi\n",
      "setup",
    );

    expect((await classifyCommitDelta(repo, base, base)).kind).toBe("none");
    expect((await classifyCommitDelta(repo, base, cSource)).kind).toBe(
      "source-only",
    );
    expect((await classifyCommitDelta(repo, cSource, cGen)).kind).toBe(
      "generated-inputs",
    );
    expect((await classifyCommitDelta(repo, cGen, cDeps)).kind).toBe(
      "dependencies",
    );
    expect((await classifyCommitDelta(repo, cDeps, cSetup)).kind).toBe(
      "setup-script",
    );

    const fpBase = await computeCommitFingerprints(repo, base, {
      prepareDependencies: true,
    });

    const fpSource = await computeCommitFingerprints(repo, cSource, {
      prepareDependencies: true,
    });

    const fpDeps = await computeCommitFingerprints(repo, cDeps, {
      prepareDependencies: true,
    });

    expect(fpBase.lockfileFingerprint).toBe(fpSource.lockfileFingerprint);
    expect(fpBase.lockfileFingerprint).not.toBe(fpDeps.lockfileFingerprint);
    expect(fpBase.setupScriptSha256).toBeNull();
  });
});
