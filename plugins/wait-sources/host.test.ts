import { execFile } from "node:child_process";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { experimental_createHostEntryHarness } from "@omnyo/plugin-sdk/testing/host";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import hostEntry, { capacitySample, runCommand } from "./host.js";

const execFileAsync = promisify(execFile);

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "omnyo-wait-sources-"));
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
  await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
});

describe("wait sources host entry", () => {
  it("uses macOS available space and rejects an unknown pressure reading", () => {
    const fs = { available: 12288n, total: 409600n };
    expect(capacitySample("1\n", fs)).toEqual({
      pressure: "normal",
      availableBytes: 12288,
      totalBytes: 409600,
    });
    expect(capacitySample("2", fs).pressure).toBe("warning");
    expect(capacitySample("4", fs).pressure).toBe("critical");
    expect(() => capacitySample("", fs)).toThrow(/Unknown/);
  });
  it.runIf(process.platform === "darwin")(
    "reads a real sample on the selected volume",
    async () => {
      const harness = experimental_createHostEntryHarness(hostEntry);

      const sample = await harness.experimental_call("macCapacity", {
        path: directory,
      });

      expect(["normal", "warning", "critical"]).toContain(sample.pressure);
      expect(sample.totalBytes).toBeGreaterThan(0);
      expect(sample.availableBytes).toBeLessThanOrEqual(sample.totalBytes);
    },
  );
  it("reports whether a path exists, and what it is", async () => {
    const harness = experimental_createHostEntryHarness(hostEntry);
    const file = join(directory, "done.txt");

    await expect(
      harness.experimental_call("stat", { path: file }),
    ).resolves.toEqual({
      exists: false,
      kind: null,
      size: null,
      modifiedAt: null,
    });

    await writeFile(file, "ok");

    await expect(
      harness.experimental_call("stat", { path: file }),
    ).resolves.toMatchObject({
      exists: true,
      kind: "file",
      size: 2,
    });
    await expect(
      harness.experimental_call("stat", { path: directory }),
    ).resolves.toMatchObject({ exists: true, kind: "directory" });
    await harness.experimental_dispose();
  });

  it("runs a check command through the shell and returns its exit and output", async () => {
    const harness = experimental_createHostEntryHarness(hostEntry);

    await expect(
      harness.experimental_call("runCheck", {
        command: "echo ready && exit 0",
      }),
    ).resolves.toEqual({ exitCode: 0, stdout: "ready\n", timedOut: false });
    await expect(
      harness.experimental_call("runCheck", { command: "exit 3" }),
    ).resolves.toEqual({ exitCode: 3, stdout: "", timedOut: false });
    await harness.experimental_dispose();
  });

  it("stops a command that runs past its limit", async () => {
    const started = Date.now();

    await expect(
      runCommand("sleep 5", new AbortController().signal, 200),
    ).resolves.toEqual({ exitCode: null, stdout: "", timedOut: true });
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it("checks git ancestry on a local repository safely", async () => {
    const runGit = async (...args: string[]) =>
      (
        await execFileAsync(
          "git",
          [
            "-c",
            "commit.gpgSign=false",
            "-c",
            `core.hooksPath=${devNull}`,
            ...args,
          ],
          {
            cwd: directory,
            env: {
              ...Object.fromEntries(
                Object.entries(process.env).filter(
                  ([name]) => !name.toUpperCase().startsWith("GIT_"),
                ),
              ),
              GIT_CONFIG_NOSYSTEM: "1",
              GIT_CONFIG_GLOBAL: devNull,
            },
          },
        )
      ).stdout.trim();

    await runGit("init", "-q");
    await runGit("config", "user.name", "Test");
    await runGit("config", "user.email", "test@example.com");
    await writeFile(join(directory, "a.txt"), "1\n");
    await runGit("add", "a.txt");
    await runGit("commit", "-qm", "first");
    const first = await runGit("rev-parse", "HEAD");

    await writeFile(join(directory, "b.txt"), "2\n");
    await runGit("add", "b.txt");
    await runGit("commit", "-qm", "second");
    const second = await runGit("rev-parse", "HEAD");

    const harness = experimental_createHostEntryHarness(hostEntry);

    try {
      await expect(
        harness.experimental_call("gitContains", {
          repoPath: directory,
          ref: "HEAD",
          commit: first,
        }),
      ).resolves.toMatchObject({ status: "contained", headCommit: second });

      const unrelated = await runGit(
        "commit-tree",
        await runGit("rev-parse", "HEAD^{tree}"),
        "-m",
        "unrelated",
      );

      await expect(
        harness.experimental_call("gitContains", {
          repoPath: directory,
          ref: "HEAD",
          commit: unrelated,
        }),
      ).resolves.toMatchObject({ status: "pending", headCommit: second });

      await runGit("replace", "--graft", second, unrelated);
      await expect(
        harness.experimental_call("gitContains", {
          repoPath: directory,
          ref: "HEAD",
          commit: unrelated,
        }),
      ).resolves.toMatchObject({ status: "pending", headCommit: second });

      await runGit("replace", "-d", second);
      await writeFile(
        join(directory, ".git", "info", "grafts"),
        `${second} ${unrelated}\n`,
      );
      await expect(
        harness.experimental_call("gitContains", {
          repoPath: directory,
          ref: "HEAD",
          commit: unrelated,
        }),
      ).resolves.toMatchObject({ status: "pending", headCommit: second });

      await expect(
        harness.experimental_call("gitContains", {
          repoPath: directory,
          ref: "HEAD",
          commit: "f".repeat(40),
        }),
      ).resolves.toMatchObject({ status: "problem", headCommit: second });

      for (const input of [
        { repoPath: directory, ref: "missing-ref", commit: first },
        {
          repoPath: join(directory, "missing-repo"),
          ref: "HEAD",
          commit: first,
        },
      ]) {
        await expect(
          harness.experimental_call("gitContains", input),
        ).resolves.toMatchObject({
          status: "problem",
          headCommit: null,
        });
      }
    } finally {
      await harness.experimental_dispose();
    }
  });
});
