import { describe, expect, it } from "vitest";
import {
  formatValidationReport,
  resolveLocalFileCardPath,
  validateInlineUiMarkdown,
  validateInlineUiWithHost,
  type LocalFileCheckResult,
} from "./validate";

function issueCodes(markdown: string): string[] {
  const result = validateInlineUiMarkdown(markdown);
  const codes: string[] = [];

  for (const block of result.blocks) {
    for (const issue of block.errors) codes.push(issue.code);

    for (const issue of block.warnings) codes.push(issue.code);
  }

  return codes;
}

describe("validateInlineUiMarkdown", () => {
  it("accepts plain standard Markdown with zero Inline UI blocks", () => {
    const markdown = [
      "**Updated the parser.**",
      "",
      "**tldr:** Everything uses standard Markdown tables now.",
      "",
      "| Check | Result | Scope |",
      "|---|---|---|",
      "| SDK | Passed | 518 tests |",
      "",
      "- **Files:** `validate.ts` and `server.ts`",
    ].join("\n");

    const result = validateInlineUiMarkdown(markdown);

    expect(result.ok).toBe(true);
    expect(result.blockCount).toBe(0);
    expect(formatValidationReport(result)).toContain("No Inline UI blocks found");
  });

  it("ignores directive examples inside documentation code fences", () => {
    const markdown = [
      "Here is how NOT to write it:",
      "",
      "```markdown",
      '::status-table{labels="Bad|1|Broken|2" values="1|2"}',
      ":::callout",
      "body",
      ":::",
      "```",
      "",
      "~~~text",
      '::unknown_block{foo="bar"}',
      "~~~",
      "",
      'And inline `` `::status-table{labels="x"}` `` is code.',
    ].join("\n");

    const result = validateInlineUiMarkdown(markdown);

    expect(result.ok).toBe(true);
    expect(result.blockCount).toBe(0);
  });

  it("validates valid instances of all 9 directives and both record fences", () => {
    const markdown = [
      '::status-table{label="Checks" columns="Check|Result|Detail" labels="Build|Tests" values="Passed|15/15 passed" tones="positive|positive" details="Clean build|All specs"}',
      '::file-card{title="Implementation Plan" href="docs/plan.md" meta="Saved draft" kind="file"}',
      '::metric-row{labels="Accounts|Visitors|Clicks" values="46|339|274" details="Oct 11|Oct 4-10|Oct 2-8"}',
      '::mini-chart{label="Weekly clicks" values="26,35,91" labels="Aug 10|Aug 17|Aug 24" kind="bar" tone="info" unit="clicks"}',
      '::comparison-bars{label="Bench" labels="Median|p90" values="383,677" series="Old" values2="606,784" series2="New" unit="ms"}',
      '::ordered-steps{label="Pipeline" labels="Parse|Validate|Build" details="Done|Done|" states="done|done|pending" asof="15:00" note="Live status"}',
      '::callout{title="Next step" text="Approve the migration before shipping." tone="warning"}',
      '::inline-badge{text="Verified" tone="success"}',
      '::progress{label="Checks passed" value="4" max="4" note="All green"}',
      "",
      "```status-table",
      "| Item | State |",
      "|---|---|",
      "| Worker | ✅ Healthy |",
      "```",
      "",
      "```file-card",
      "title: Notes",
      "href: https://example.com/notes",
      "meta: External link",
      "```",
    ].join("\n");

    const result = validateInlineUiMarkdown(markdown);

    expect(result.ok).toBe(true);
    expect(result.blockCount).toBe(11);
    expect(result.errorCount).toBe(0);
    expect(result.warningCount).toBe(0);
  });

  it("rejects the exact broken status-table from the user screenshot", () => {
    const broken =
      '::status-table{label="Verification" columns="Check|Result|Scope" labels="Plugin SDK (`@omnyo/plugin-sdk`)|Passed (518 tests, 42 files)|`build-bundled-dts.mjs`, `build`, `typecheck`, `test` passed|Omnyo Customizer (`omnyo-plugin-self-improvement`)|Passed (15 tests)|`typecheck`, `test`, `lint`, `format:check`, `build` passed|App composer & pending suites|Passed (114 tests, 5 files)|87/87 in `PluginNewThreadComposer*.test.tsx`, 27/27 in pending chat tests|Lint & formatting (`oxlint`, `oxfmt`)|Passed (0 warnings/errors)|All 9 modified/added files formatted; lint clean|App typecheck (`@omnyo/app`)|4 unrelated errors|Only pre-existing dirty files (`FollowUpPromptBox.tsx`, `composer-terminal.test.ts`); 0 errors in our files" values="Passed|Passed|Passed|Passed|Pre-existing failures outside scope" tones="positive|positive|positive|positive|muted"}';

    const result = validateInlineUiMarkdown(broken);

    expect(result.ok).toBe(false);
    const codes = issueCodes(broken);

    expect(codes).toContain("markdown_in_plain_text");
    expect(codes).toContain("column_count_mismatch");
  });

  it("rejects row-packed labels pre-send even when runtime repair would rescue them", () => {
    const rowPacked =
      '::status-table{label="Release" columns="Check|Result|Detail" labels="Core main|Contains the fix|Plugins main|Contains the fix" values="Contains the fix|Contains the fix" tones="positive|positive" details="Commit on origin/main|Pinned for new installs"}';

    const result = validateInlineUiMarkdown(rowPacked);

    expect(result.ok).toBe(false);
    expect(issueCodes(rowPacked)).toContain("column_count_mismatch");
  });

  it("rejects mismatched tones/details, bad column counts, and invalid tones", () => {
    expect(
      issueCodes(
        '::status-table{columns="A|B|C|D" labels="R1|R2" values="V1|V2" tones="positive|danger" details="D1"}',
      ),
    ).toEqual(
      expect.arrayContaining(["invalid_columns", "invalid_tone", "details_count_mismatch"]),
    );

    expect(issueCodes('::status-table{labels="R1|R2" values="V1|V2" tones="positive"}')).toContain(
      "tones_count_mismatch",
    );
  });

  it("rejects Markdown formatting and @thread mentions inside plain-text directive fields", () => {
    expect(
      issueCodes(
        '::callout{title="See [docs](https://example.com)" text="**Done** for @thread:thr_abc123" tone="info"}',
      ),
    ).toEqual(
      expect.arrayContaining([
        "markdown_link_in_plain_text",
        "markdown_bold_in_plain_text",
        "thread_mention_in_plain_text",
      ]),
    );
  });

  it("rejects multiline, unclosed, container :::, closing ::, inline, and trailing-text directives", () => {
    const multiline = ["::status-table{", '  labels="A|B"', '  values="1|2"', "}"].join("\n");

    expect(issueCodes(multiline)).toContain("unclosed_or_multiline");

    const containerWithClose = [':::callout{title="Note"}', "Body prose here", ":::"].join("\n");

    const containerResult = validateInlineUiMarkdown(containerWithClose);

    expect(containerResult.ok).toBe(false);
    expect(issueCodes(containerWithClose)).toContain("container_directive");
    expect(issueCodes(containerWithClose)).toContain("closing_colons");

    const directiveWithBodyAndClose = [
      '::callout{title="Note" text="Header"}',
      "Extra body line",
      "::",
    ].join("\n");

    expect(issueCodes(directiveWithBodyAndClose)).toContain("closing_colons");

    expect(issueCodes('::inline-badge{text="Done" tone="positive"} trailing words')).toContain(
      "trailing_text",
    );

    expect(issueCodes('Inline text ::inline-badge{text="Done" tone="positive"} end.')).toContain(
      "inline_directive",
    );
  });

  it("catches directive name typos and unknown attributes with clear hints", () => {
    expect(issueCodes('::status_table{labels="A" values="B"}')).toContain("unknown_directive_name");
    expect(issueCodes('::ordered-steps{items="One|Two"}')).toContain("unknown_attribute");
    expect(issueCodes('::progress{label="Upload" value="5" maximum="10"}')).toContain(
      "unknown_attribute",
    );
    expect(issueCodes('::file-card{title="Plan" href="/a.md" summary="Details"}')).toContain(
      "unknown_attribute",
    );
  });

  it("validates file-card href/path, missing title, ordered-steps states, comparison-bars, mini-chart, callout, and progress", () => {
    expect(issueCodes('::file-card{title="Plan" href="/a.md" path="/b.md"}')).toContain(
      "conflicting_href_and_path",
    );
    expect(issueCodes('::file-card{href="/a.md"}')).toContain("missing_title");

    expect(
      issueCodes('::ordered-steps{labels="A|B" states="done|completed" details="Only one"}'),
    ).toEqual(expect.arrayContaining(["invalid_step_state", "length_mismatch"]));

    expect(issueCodes('::comparison-bars{labels="A|B" values="1,2" series2="B"}')).toContain(
      "orphan_series2",
    );
    expect(
      issueCodes(
        '::comparison-bars{labels="A|B" values="1,2" series="Same" values2="3,4" series2="Same"}',
      ),
    ).toContain("duplicate_series_names");

    expect(issueCodes('::mini-chart{values="10" kind="pie"}')).toEqual(
      expect.arrayContaining(["invalid_kind", "invalid_mini_chart"]),
    );

    expect(issueCodes('::callout{title="Missing body" tone="info"}')).toContain("missing_text");

    expect(issueCodes('::progress{label="Done" value="5" max="4"}')).toContain("invalid_progress");
  });

  it("validates status-table and file-card fences strictly including unclosed and backticked fences", () => {
    const badTableFence = [
      "```status-table",
      "| Check | Result |",
      "|---|---|",
      "| `sdk` | ✅ Passed |",
      "```",
    ].join("\n");

    expect(issueCodes(badTableFence)).toContain("markdown_in_plain_text");

    const unclosed = ["```file-card", "title: Unclosed"].join("\n");

    expect(issueCodes(unclosed)).toContain("unclosed_fence");

    const directiveInFence = [
      "```status-table",
      '::status-table{labels="A|B|C" values="1"}',
      "```",
    ].join("\n");

    expect(issueCodes(directiveInFence)).toContain("column_count_mismatch");
  });

  it("warns cleanly on bracket syntax and >12 categories while failing invalid blocks", () => {
    const bracketed = validateInlineUiMarkdown('::inline-badge[text="OK" tone="positive"]');

    expect(bracketed.ok).toBe(true);
    expect(bracketed.warningCount).toBe(1);
    expect(bracketed.blocks[0]?.warnings[0]?.code).toBe("bracket_syntax");

    const labels = Array.from({ length: 13 }, (_, index) => `C${index + 1}`).join("|");
    const vals = Array.from({ length: 13 }, (_, index) => String(index + 1)).join(",");

    const many = validateInlineUiMarkdown(
      `::comparison-bars{label="Big" labels="${labels}" values="${vals}"}`,
    );

    expect(many.ok).toBe(true);
    expect(many.blocks[0]?.warnings[0]?.code).toBe("too_many_categories");
  });
});

describe("resolveLocalFileCardPath & validateInlineUiWithHost", () => {
  it("resolves absolute, relative, and line-suffixed file paths", () => {
    expect(resolveLocalFileCardPath("/repo", "./docs/plan.md#L10-L20")).toBe("/repo/docs/plan.md");
    expect(resolveLocalFileCardPath("C:\\repo\\", "docs/plan.md:42")).toBe(
      "C:\\repo\\docs/plan.md",
    );
    expect(resolveLocalFileCardPath(null, "/abs/file.md")).toBe("/abs/file.md");
    expect(resolveLocalFileCardPath(null, "rel/file.md")).toBeNull();
  });

  it("checks local file-card existence and fails on missing files or warns when unavailable", async () => {
    const md = [
      '::file-card{title="Exists" href="/repo/ok.md"}',
      '::file-card{title="Missing" href="/repo/missing.md"}',
      '::file-card{title="Web" href="https://example.com"}',
    ].join("\n");

    const result = await validateInlineUiWithHost(md, async (hrefs) => {
      const map = new Map<string, LocalFileCheckResult>();

      for (const href of hrefs) {
        if (href === "/repo/ok.md") {
          map.set(href, { exists: true, checkedPath: href });
        } else {
          map.set(href, { exists: false, checkedPath: href });
        }
      }

      return map;
    });

    expect(result.ok).toBe(false);
    expect(result.errorCount).toBe(1);
    expect(result.blocks[0]?.ok).toBe(true);
    expect(result.blocks[1]?.ok).toBe(false);
    expect(result.blocks[1]?.errors[0]?.code).toBe("missing_local_file");
    expect(result.blocks[2]?.ok).toBe(true);

    const unavailable = await validateInlineUiWithHost(
      '::file-card{title="Local" href="rel.md"}',
      async () =>
        new Map<string, LocalFileCheckResult>([
          ["rel.md", { unavailable: "No workspace configured." }],
        ]),
    );

    expect(unavailable.ok).toBe(true);
    expect(unavailable.warningCount).toBe(1);
    expect(unavailable.blocks[0]?.warnings[0]?.code).toBe("local_file_unchecked");
  });
});
