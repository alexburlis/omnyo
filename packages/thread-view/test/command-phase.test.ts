import { describe, expect, it } from "vitest";
import {
  analyzeWorkFailureRecovery,
  classifyShellCommandPhase,
  extractPrimaryShellExecutable,
  isBenignNonZeroCommandExit,
  isSearchNoMatchCommand,
  type WorkFailureStep,
} from "../src/index.js";

describe("command-phase and benign exit-1 probes", () => {
  it("classifies shell phases and primary executables", () => {
    expect(classifyShellCommandPhase("rg -n foo src/")).toBe("investigate");
    expect(classifyShellCommandPhase("pnpm build")).toBe("build");
    expect(classifyShellCommandPhase("pnpm test")).toBe("test");
    expect(classifyShellCommandPhase("git push")).toBe("ship");
    expect(
      extractPrimaryShellExecutable(
        `for p in a b; do echo "=== $p ==="; CLAUDE_CONFIG_DIR="/tmp/$p" claude auth status --json 2>&1; done`,
      ),
    ).toBe("claude");
    expect(
      extractPrimaryShellExecutable(`/bin/zsh -lc "rtk proxy rg -n foo src/"`),
    ).toBe("rg");
  });

  it.each([
    [
      "AGY rg with quoted alternation and 2>/dev/null",
      `rg -n "claudeProfile|withClaudeProfile" apps/host-daemon/src/ 2>/dev/null`,
      1,
      "Command exited with code 1.\n\nNo output from the command.",
      true,
    ],
    [
      "AGY claude auth status loop",
      `for p in 1c26a0cb c63bb81b; do echo "=== $p ==="; CLAUDE_CONFIG_DIR="/Users/a/$p" claude auth status --json 2>&1; done`,
      1,
      `{"loggedIn":false}`,
      false,
    ],
    [
      "Codex zsh -lc rg search",
      `/bin/zsh -lc "rg -n needle src/"`,
      1,
      "",
      true,
    ],
    ["Codex diff probe", `diff -u a.ts b.ts`, 1, "-old\n+new", false],
    ["Codex test predicate", `test -f missing.txt`, 1, "", false],
    ["Codex pgrep probe", `pgrep -P 12345`, 1, "", false],
    ["Claude grep search", `grep -rn "pattern" .`, 1, "", true],
    [
      "Claude gh auth status",
      `gh auth status`,
      1,
      "You are not logged into any GitHub hosts.",
      false,
    ],
    ["git diff --quiet", `git diff --quiet HEAD`, 1, "", false],
    ["command -v lookup", `command -v nonexistent`, 1, "", false],
    ["agy login --status", `agy login --status`, 1, "Not signed in", false],
  ])(
    "treats %s as benign exit 1",
    (_label, command, exitCode, output, isSearch) => {
      expect(isBenignNonZeroCommandExit(command, exitCode, output)).toBe(true);
      expect(isSearchNoMatchCommand(command, exitCode, output)).toBe(isSearch);
    },
  );

  it.each([
    ["test failure", "pnpm test", 1, "Tests failed"],
    ["oxlint exit 1", "oxlint src/", 1, "1 warning"],
    ["oxlint exit 254", "pnpm exec oxlint --fix src/", 254, "ERR_PNPM"],
    [
      "rg syntax/flag error exit 2",
      "rg --bad-flag foo",
      2,
      "unrecognized flag",
    ],
    [
      "rg exit 1 with missing directory",
      "rg foo missing-dir/",
      1,
      "No such file or directory",
    ],
    [
      "rg exit 1 with Exit code 2 output",
      "rg '(' file.txt",
      1,
      "Error: Exit code 2\nregex parse error",
    ],
    ["build chained with rg", "pnpm build && rg foo src/", 1, ""],
    ["git push exit 1", "git push", 1, "rejected"],
    ["rg redirected to file", "rg foo src/ > out.txt", 1, ""],
    ["plain git diff without --quiet/--exit-code", "git diff", 1, ""],
  ])("keeps %s as a real failure", (_label, command, exitCode, output) => {
    expect(isBenignNonZeroCommandExit(command, exitCode, output)).toBe(false);
    expect(isSearchNoMatchCommand(command, exitCode, output)).toBe(false);
  });
});

describe("analyzeWorkFailureRecovery", () => {
  const cmd = (command: string, outcome: "pass" | "fail"): WorkFailureStep => ({
    category: "command",
    command,
    failed: outcome === "fail",
    interrupted: false,
    succeeded: outcome === "pass",
  });

  it("recovers test, build, lint, and exploration misses appropriately", () => {
    expect(
      analyzeWorkFailureRecovery([
        cmd("pnpm test", "fail"),
        {
          category: "file-change",
          failed: false,
          interrupted: false,
          succeeded: true,
        },
        cmd("pnpm test", "pass"),
      ]),
    ).toEqual({
      totalFailed: 1,
      unrecoveredCount: 0,
      recoveredWorkCount: 1,
      recoveredExplorationCount: 0,
      interruptedCount: 0,
    });

    expect(
      analyzeWorkFailureRecovery([
        cmd("pnpm build", "fail"),
        cmd("pnpm build", "pass"),
      ]),
    ).toEqual({
      totalFailed: 1,
      unrecoveredCount: 0,
      recoveredWorkCount: 1,
      recoveredExplorationCount: 0,
      interruptedCount: 0,
    });

    expect(
      analyzeWorkFailureRecovery([
        cmd("pnpm exec oxlint --fix src/", "fail"),
        cmd("pnpm exec oxlint --deny-warnings src/", "pass"),
      ]),
    ).toEqual({
      totalFailed: 1,
      unrecoveredCount: 0,
      recoveredWorkCount: 1,
      recoveredExplorationCount: 0,
      interruptedCount: 0,
    });

    expect(
      analyzeWorkFailureRecovery([
        {
          category: "exploration",
          failed: true,
          interrupted: false,
          succeeded: false,
        },
        {
          category: "exploration",
          failed: false,
          interrupted: false,
          succeeded: true,
        },
      ]),
    ).toEqual({
      totalFailed: 1,
      unrecoveredCount: 0,
      recoveredWorkCount: 0,
      recoveredExplorationCount: 1,
      interruptedCount: 0,
    });
  });

  it("keeps cross-phase and hard errors unrecovered", () => {
    expect(
      analyzeWorkFailureRecovery([
        cmd("pnpm test", "fail"),
        cmd("git push", "pass"),
      ]).unrecoveredCount,
    ).toBe(1);

    expect(
      analyzeWorkFailureRecovery([
        cmd("pnpm build", "fail"),
        cmd("git status", "pass"),
      ]).unrecoveredCount,
    ).toBe(1);

    expect(
      analyzeWorkFailureRecovery([
        {
          category: "error",
          failed: true,
          interrupted: false,
          succeeded: false,
        },
        cmd("pnpm test", "pass"),
      ]).unrecoveredCount,
    ).toBe(1);
  });
});
