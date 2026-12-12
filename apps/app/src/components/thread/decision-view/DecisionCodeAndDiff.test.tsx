// @vitest-environment jsdom

import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { QuestionPreview } from "@/components/ui/question-form";
import { fileChangeRow } from "@/test/fixtures/thread-timeline-rows";
import {
  DecisionDiffViewer,
  DecisionHighlightedCode,
  detectCodeOrDiffLanguage,
  looksLikeUnifiedDiff,
  selectFileChangeTimelineItems,
} from "./DecisionCodeAndDiff";
import { parseDecisionPatch } from "./DecisionPatch";

afterEach(() => {
  cleanup();
});

const SAMPLE_UNIFIED_DIFF = [
  "--- a/apps/app/src/header.tsx",
  "+++ b/apps/app/src/header.tsx",
  "@@ -10,3 +10,3 @@",
  " export function Header() {",
  "-  return <OldHeader />;",
  "+  return <DecisionHeader />;",
  " }",
].join("\n");

describe("DecisionCodeAndDiff language and patch detection", () => {
  it("detects unified diffs, JSON, shell commands, and code snippets while keeping ASCII tables plain", () => {
    expect(looksLikeUnifiedDiff(SAMPLE_UNIFIED_DIFF)).toBe(true);
    expect(detectCodeOrDiffLanguage(SAMPLE_UNIFIED_DIFF)).toBe("diff");
    expect(detectCodeOrDiffLanguage('{\n  "mode": "triage"\n}')).toBe("json");
    expect(detectCodeOrDiffLanguage("$ git push origin main")).toBe("shell");
    expect(
      detectCodeOrDiffLanguage("export function run() {\n  return 1;\n}"),
    ).toBe("ts");
    expect(detectCodeOrDiffLanguage("A  |  B\n---+---\n1  |  2")).toBeNull();
  });

  it("parses valid unified diffs into Pierre diff file metadata without fake a/ -> b/ renames", () => {
    const files = parseDecisionPatch(SAMPLE_UNIFIED_DIFF);

    expect(files).not.toBeNull();
    expect(files.length).toBe(1);
    expect(files[0]?.name).toBe("apps/app/src/header.tsx");
    expect(files[0]?.prevName).toBeUndefined();
    expect(files[0]?.type).toBe("change");
  });

  it("matches exact itemId file-change rows before falling back to waiting rows", () => {
    const rows = [
      fileChangeRow({
        id: "fc_exact",
        callId: "item_target",
        path: "src/exact.ts",
        approvalStatus: "waiting_for_approval",
      }),
      fileChangeRow({
        id: "fc_other",
        callId: "item_other",
        path: "src/other.ts",
        approvalStatus: "waiting_for_approval",
      }),
    ];

    expect(
      selectFileChangeTimelineItems(rows, "item_target").map((c) => c.path),
    ).toEqual(["src/exact.ts"]);
    expect(
      selectFileChangeTimelineItems(rows, "item_missing").map((c) => c.path),
    ).toEqual(["src/exact.ts", "src/other.ts"]);
  });
});

describe("DecisionHighlightedCode and DecisionDiffViewer rendering", () => {
  it("renders shell commands with syntax highlight tokens", () => {
    const { container } = render(
      <DecisionHighlightedCode
        code="git commit -m 'ship it' && pnpm test"
        language="shell"
        commandPrompt
      />,
    );

    const code = container.querySelector(".omnyo-code-highlight code");

    expect(code).not.toBeNull();
    expect(code?.querySelectorAll(".sh__line").length).toBeGreaterThan(0);
    expect(code?.textContent).toContain("git commit");
  });

  it("renders raw diff previews in QuestionPreview with diff highlighting instead of plain monochrome pre", async () => {
    const { container } = render(
      <QuestionPreview preview={SAMPLE_UNIFIED_DIFF} />,
    );

    await waitFor(() =>
      expect(
        container.querySelector('[data-decision-diff-viewer="rich"]'),
      ).not.toBeNull(),
    );
  });

  it("renders hunk-only unified diffs with semantic added/removed highlight lines", () => {
    const hunkOnly = "@@ -1,2 +1,2 @@\n-old line\n+new line";
    const { container } = render(<DecisionDiffViewer patchText={hunkOnly} />);

    expect(container.querySelector(".sh__line--diff-add")).not.toBeNull();
    expect(container.querySelector(".sh__line--diff-remove")).not.toBeNull();
  });
});
