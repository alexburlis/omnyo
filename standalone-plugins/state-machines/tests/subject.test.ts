import { describe, expect, it } from "vitest";
import {
  cleanSubjectTitle,
  extractContextSubject,
  extractInvocationSubject,
  formatStepThreadTitle,
} from "../src/subject.js";

describe("invocation subject extraction", () => {
  it("extracts shortId, runId, and issueTitle from Sentry Auto-Solve context", () => {
    const subject = extractContextSubject({
      runId: "asrun_4322a27763734fefb1d1141ff135ebb2",
      shortId: "OMNYO-N",
      issueKey: "burlis-management-gmbh:162621278",
      issueTitle: "?(assets/startup-shell-plugins-CqzNHYok)",
    });

    expect(subject).toEqual({
      key: "asrun_4322a27763734fefb1d1141ff135ebb2",
      label: "OMNYO-N",
      title: "startup-shell-plugins",
    });
  });

  it("cleans bundler hashes, plugin-app-assets, and anonymous frame wrappers", () => {
    expect(cleanSubjectTitle("?(assets/startup-shell-plugins-CFJ-XVl2)")).toBe(
      "startup-shell-plugins",
    );
    expect(cleanSubjectTitle("?(api/v1/plugin-app-assets/0123abcd/app)")).toBe("plugin app bundle");
    expect(cleanSubjectTitle("?(src/main.ts)")).toBe("src/main.ts");
    expect(cleanSubjectTitle("?(assets/startup-shell-settings)")).toBe("startup-shell-settings");
    expect(cleanSubjectTitle("Fix race condition")).toBe("Fix race condition");
  });

  it("extracts PR number or nested issue subject cleanly", () => {
    expect(
      extractContextSubject({
        prNumber: 42,
        prTitle: "Fix race condition",
      }),
    ).toEqual({
      key: "#42",
      label: "#42",
      title: "Fix race condition",
    });

    expect(extractInvocationSubject({}, "ent_123")).toEqual({
      key: "ent_123",
      label: "ent_123",
      title: null,
    });
  });

  it("formats step thread titles with semantic subject and attempt number", () => {
    expect(formatStepThreadTitle("Replicate bug", { label: "OMNYO-N" }, 1)).toBe(
      "OMNYO-N · Replicate bug",
    );
    expect(formatStepThreadTitle("Replicate bug", { label: "OMNYO-N" }, 2)).toBe(
      "OMNYO-N · Replicate bug · try 2",
    );
    expect(formatStepThreadTitle("Agent", null, 2)).toBe("Agent · try 2");
    expect(formatStepThreadTitle("Agent", null, 1, "try_123")).toBe("Agent · try_123");
  });
});
