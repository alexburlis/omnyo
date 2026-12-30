import { describe, expect, it } from "vitest";
import {
  actionProof,
  correction,
  coversRequest,
  dropped,
  type ArchiveEvent,
} from "../../../src/services/threads/archive-proof.js";

const build = {
  requestSeq: 1,
  task: "Build",
  status: "verified" as const,
  referenceSeq: null,
  evidence: "Build passed",
};

const test = { ...build, task: "Test", evidence: "Tests passed" };

const event: ArchiveEvent = {
  seq: 2,
  type: "commandExecution",
  command: "pnpm build",
  output: null,
  ok: 1,
};

describe("archive proof", () => {
  it("requires a fresh success for the requested operation", () => {
    expect(actionProof([], "Build", build, 1)).toBe(false);
    expect(
      actionProof([event], "Build", { ...build, evidence: "Done" }, 1),
    ).toBe(false);
    const edit = { ...event, type: "fileChange", paths: "src/login.ts" };
    const fix = { ...build, task: "Fix login" };
    expect(actionProof([edit], "Fix login.ts", fix, 1)).toBe(2);
    expect(actionProof([edit], "Fix cart.ts", fix, 1)).toBe(false);
    expect(actionProof([event], "Build", build, 1)).toBe(2);
    expect(actionProof([event], "Test", test, 1)).toBe(false);
    expect(actionProof([event], "Fix login", build, 1)).toBe(false);
    expect(
      actionProof([event], "Build", { ...build, referenceSeq: 3 }, 1),
    ).toBe(false);
    expect(
      actionProof([{ ...event, seq: 4, ok: 0 }, event], "Build", build, 1),
    ).toBe(false);
    expect(actionProof([event], "Build", build, 3)).toBe(false);
    expect(actionProof([{ ...event, seq: 4 }, event], "Build", build, 3)).toBe(
      4,
    );
    expect(
      actionProof(
        [],
        "What changed?",
        { ...build, task: "Explain changes" },
        1,
      ),
    ).toBeNull();
  });
  it.each([
    "It still fails",
    "That didn't work",
    "Wrong target",
    "Regression",
    "Actually do B instead",
  ])("invalidates earlier evidence on %s", (text) =>
    expect(correction.test(text)).toBe(true),
  );
  it.each([
    "pnpm build",
    "git status",
    "echo deployed",
    "vercel deploy --dry-run",
    "gh release create v1 --repo a/b --draft",
  ])("rejects unrelated or incomplete delivery via %s", (command) => {
    for (const request of [
      "Deploy to production",
      "Release v1 --repo a/b",
      "Send an email",
      "Push to GitHub",
    ]) {
      expect(
        actionProof(
          [{ ...event, command }],
          request,
          { ...build, task: request },
          1,
        ),
      ).toBe(false);
    }
  });
  it("requires the requested release tag, repository and a matching receipt", () => {
    const release = {
      ...event,
      command: "gh release create v1 --repo a/b",
      output: "https://github.com/a/b/releases/tag/v1",
    };

    const task = { ...build, task: "Release" };
    expect(actionProof([release], "Release v1 for a/b", task, 1)).toBe(2);
    expect(actionProof([release], "Release v2 for a/b", task, 1)).toBe(false);
    expect(actionProof([release], "Release v1 for a/c", task, 1)).toBe(false);
    expect(
      actionProof(
        [{ ...release, output: null }],
        "Release v1 for a/b",
        task,
        1,
      ),
    ).toBe(false);
  });
  it.each([
    "Don't skip shipping.",
    "Can we skip shipping?",
    "If that fails, skip shipping.",
    'He said "skip shipping."',
    "Skip shipping for now.",
    "Skip design.",
    "Skip shipping?",
  ])("does not treat %s as cancelling shipment", (message) => {
    expect(dropped(message, "skip shipping.", "Ship")).toBe(false);
    expect(dropped(message, message, "Ship")).toBe(false);
  });
  it("accepts only the named task and the complete cancellation sentence", () => {
    expect(
      dropped("Skip shipping. What changed?", "Skip shipping.", "Ship"),
    ).toBe(true);
    expect(
      dropped("Skip shipping. What changed?", "Skip shipping.", "Build"),
    ).toBe(false);
  });
  it.each([
    "Build and test",
    "Build + test",
    "Build, then test",
    "Build\ntest",
    "1. Build 2. Test",
    "Both tasks",
    "Build and ship",
  ])("withholds partial results for %s", (message) => {
    expect(coversRequest(message, [build], [], 1)).toBe(false);
  });
  it("needs separate matching tasks and evidence", () => {
    expect(coversRequest("Build and test", [build, test], [], 1)).toBe(true);
    expect(
      coversRequest(
        "Explain login and explain billing",
        [
          { ...build, task: "Explain login" },
          { ...test, task: "Explain logout" },
        ],
        [],
        1,
      ),
    ).toBe(false);
    expect(coversRequest("Build and ship", [build, test], [], 1)).toBe(false);
    expect(
      coversRequest(
        "Build and test",
        [build, { ...test, evidence: build.evidence }],
        [],
        1,
      ),
    ).toBe(false);
    expect(
      coversRequest(
        "Build and test",
        [
          { ...build, referenceSeq: 2 },
          { ...test, referenceSeq: 2 },
        ],
        [],
        1,
      ),
    ).toBe(false);
  });
});
