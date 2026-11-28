import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isSemanticComment } from "../../../scripts/lib/semantic-comment.mjs";
import { rules } from "../../../scripts/oxlint-plugin.mjs";

const root = resolve(import.meta.dirname, "../../..");

describe("semantic comment policy", () => {
  it("allows SAFETY, INVARIANT, JSDoc, and tool directives", () => {
    for (const comment of [
      "// SAFETY: value is validated by Zod above",
      "// INVARIANT: array length matches header count",
      "/* SAFETY: host ID is canonicalized */",
      "/** Public API summary. */",
      "/**\n * Multi-line JSDoc.\n */",
      "// @ts-expect-error deliberate type test",
      "// oxlint-disable-next-line no-unused-vars",
      "#!/usr/bin/env node",
    ]) {
      expect(isSemanticComment(comment), comment).toBe(true);
    }
  });

  it("rejects casual narration, empty markers, and decorative banners", () => {
    for (const comment of [
      "// fetch the user",
      "/* step 1 */",
      "// SAFETY:",
      "// INVARIANT:   ",
      "/* SAFETY: */",
      "/**/",
      "/*** banner ***/",
    ]) {
      expect(isSemanticComment(comment), comment).toBe(false);
    }
  });

  it("reports only non-semantic comments in omnyo/no-comments", () => {
    const comments = [
      {
        value: " SAFETY: validated",
        raw: "// SAFETY: validated",
        range: [0, 20],
      },
      {
        value: " INVARIANT: sorted",
        raw: "// INVARIANT: sorted",
        range: [21, 41],
      },
      { value: "* JSDoc ", raw: "/** JSDoc */", range: [42, 54] },
      { value: " casual note", raw: "// casual note", range: [55, 69] },
    ];

    const reports = [];

    const visitor = rules["no-comments"].create({
      sourceCode: {
        getText: (node) =>
          node ? node.raw : comments.map((c) => c.raw).join("\n"),
        getAllComments: () => comments,
      },
      report: (entry) => reports.push(entry),
    });

    visitor.Program();
    expect(reports).toHaveLength(1);
    expect(reports[0].node.raw).toBe("// casual note");
  });

  it("aligns remove-typescript-comments.mjs with .oxlintrc.json ignorePatterns", () => {
    const script = readFileSync(
      resolve(root, "scripts/remove-typescript-comments.mjs"),
      "utf8",
    );

    expect(script).toContain(".oxlintrc.json");
    expect(script).toContain("tools/oxlint/**");
    expect(script).toContain("apps/web/src/components/consent/**");
    expect(script).toContain("packages/plugin-sdk/bundled-types/**");
    expect(script).toContain("examples/**");
  });
});
