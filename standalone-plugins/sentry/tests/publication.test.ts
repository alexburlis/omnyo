import { describe, expect, it } from "vitest";
import { completionSchema } from "../contract";
import { hasRunMarker, publicBody } from "../src/publication-identity";
import { publicTitle, scrubPublicText } from "../src/public-text";
import { assertPublishable, renderPullRequest } from "../src/report";
import { route, incident } from "./fixtures";

function proposal() {
  return completionSchema.parse({
    outcome: "fix-ready",
    classification: "Reproduced",
    summary: "Fix terminal operation failure",
    rootCause: "A missing state transition left the operation incomplete.",
    change: "Complete the existing transition.",
    commit: "a".repeat(40),
    changedFiles: ["src/operation.ts"],
    reproduction: {
      command: "node --test",
      before: "failed",
      after: "passed",
      evidence: ["proof.json"],
    },
    limitations: [],
    checks: [],
  });
}

describe("public content", () => {
  it.each([
    ["Token in header", "authorization: Bearer tok_example_123", "tok_example_123"],
    ["Shell argument", "run --api-key synthetic-value", "synthetic-value"],
    ["Quoted dotenv", 'SETTING="synthetic\nsecond line"', "second line"],
    ["Unquoted dotenv", "SETTING=synthetic second word", "second word"],
    ["Private source link", "https://example.test/?code=synthetic", "example.test"],
    ["Signed public link", "https://acme.sentry.io/issues/42/?token=synthetic", "synthetic"],
    ["Internal SSH", "test-user@buildhost:/workspace/manual", "buildhost"],
    ["Receipt", "See artifacts/receipts/local-proof.json", "local-proof.json"],
    ["Truncated key", "-----BEGIN " + "EXAMPLE KEY-----\nsynthetic-material", "synthetic-material"],
  ])("scrubs %s before title truncation and body publication", (_name, value, secret) => {
    expect(scrubPublicText(value)).not.toContain(secret);
    expect(publicTitle(value)).not.toContain(secret);
  });

  it("scrubs multiline secrets across the run marker at the publishing boundary", () => {
    const body = [
      "-----BEGIN " + "EXAMPLE KEY-----",
      "sentry-run:run-1",
      "synthetic-material",
      "-----END EXAMPLE KEY-----",
      "> AGENT GENERATED",
    ].join("\n");

    const safe = publicBody(body, "run-1");
    expect(safe).not.toContain("synthetic-material");
    expect(hasRunMarker(safe, "run-1")).toBe(true);
    expect(safe.endsWith("> AGENT GENERATED")).toBe(true);
  });

  it("removes credentials, personal data and receipt locations across report fields", () => {
    const report = proposal();
    report.summary = "Repaired parser for user@example.com";
    report.rootCause = "Failed with Authorization: Bearer tok_example_123";
    report.change = 'EXAMPLE_SETTING="example private value"';
    report.reproduction!.before = "at /home/example user/source/app.ts";
    report.reproduction!.after = String.raw`at C:\Users\example\Private Folder\proof.log`;
    report.reproduction!.evidence = ["internal/receipt.json"];
    report.limitations = [
      "See https://service.internal/private?token=example-value",
      [
        "-----BEGIN " + "EXAMPLE KEY-----",
        "example-key-material",
        "-----END EXAMPLE KEY-----",
      ].join("\n"),
      "sentry-run:other-run",
    ];
    const body = renderPullRequest(incident(), "run-1", report);

    for (const privateText of [
      "user@example.com",
      "tok_example_123",
      "example private value",
      "source/app.ts",
      "Private Folder",
      "proof.log",
      "internal/receipt.json",
      "service.internal",
      "example-key-material",
      "EXAMPLE KEY",
      "other-run",
    ])
      expect(body).not.toContain(privateText);
    expect(body).toContain("sentry-run:run-1");
    expect(body).toContain("node --test");
  });
});

describe("publication decision and content boundary", () => {
  it("refuses a hypothesis, unverified checks, paused route and wrong head", () => {
    const configured = {
      ...route(),
      enabled: true,
      delivery: "pr" as const,
      githubRepository: "owner/client",
    };

    const report = proposal();

    const verification = {
      head: "a".repeat(40),
      tree: "b".repeat(40),
      changedFiles: report.changedFiles,
      checks: [{ name: "Tests", exitCode: 0, durationMs: 10, output: "" }],
    };

    expect(() => assertPublishable(configured, report, verification)).not.toThrow();
    expect(() =>
      assertPublishable({ ...configured, enabled: false }, report, verification),
    ).toThrow();
    expect(() =>
      assertPublishable(configured, { ...report, classification: "Hypothesis" }, verification),
    ).toThrow();
    expect(() =>
      assertPublishable(configured, report, { ...verification, head: "c".repeat(40) }),
    ).toThrow();
    expect(() => assertPublishable(configured, report, { ...verification, checks: [] })).toThrow();
    expect(() =>
      assertPublishable(configured, report, {
        ...verification,
        checks: [{ ...verification.checks[0]!, termination: "timeout" }],
      }),
    ).toThrow("Required verification did not pass");
    expect(() =>
      assertPublishable(configured, report, {
        ...verification,
        checks: [{ ...verification.checks[0]!, signal: "SIGTERM" }],
      }),
    ).toThrow("Required verification did not pass");
  });

  it("includes proof, uncertainty, the exact incident marker and required attribution", () => {
    const body = renderPullRequest(incident(), "run-1", proposal());
    expect(body).toContain("https://acme.sentry.io/issues/101/");
    expect(body).toContain("sentry-run:run-1");
    expect(body).toContain("node --test");
    expect(body.trimEnd().endsWith("> AGENT GENERATED")).toBe(true);
  });
});
