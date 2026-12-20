import {
  badgeProblem,
  calloutProblem,
  isDocumentedTone,
  metricRowProblem,
  parseDirectiveAttributeBody,
  progressProblem,
  type DirectiveAttributes,
} from "./block-fields";
import { parseMiniChart } from "./chart-model";
import { parseComparison } from "./comparison-model";
import { parseFileCard, parseRecordFence, parseStatusTable, webAddress } from "./record-fields";
import { stepsProblem, validStepStates } from "./steps-model";

export const INLINE_UI_BLOCK_KINDS = [
  "status-table",
  "file-card",
  "metric-row",
  "mini-chart",
  "comparison-bars",
  "ordered-steps",
  "callout",
  "inline-badge",
  "progress",
] as const;

export type InlineUiBlockKind = (typeof INLINE_UI_BLOCK_KINDS)[number];

export interface InlineUiBlockIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
}

export interface InlineUiBlockReport {
  index: number;
  line: number;
  kind: InlineUiBlockKind | "unknown";
  syntax: "directive" | "fence";
  ok: boolean;
  errors: InlineUiBlockIssue[];
  warnings: InlineUiBlockIssue[];
  localFileHref?: string;
}

export interface InlineUiValidationResult {
  ok: boolean;
  blockCount: number;
  errorCount: number;
  warningCount: number;
  blocks: InlineUiBlockReport[];
}

export type LocalFileCheckResult =
  | { exists: boolean; checkedPath: string }
  | { unavailable: string };

const KNOWN_KIND_MAP: ReadonlyMap<string, InlineUiBlockKind> = new Map(
  INLINE_UI_BLOCK_KINDS.map((kind) => [kind, kind]),
);

const DIRECTIVE_TYPO_MAP: ReadonlyMap<string, InlineUiBlockKind> = new Map([
  ["status_table", "status-table"],
  ["statustable", "status-table"],
  ["file_card", "file-card"],
  ["filecard", "file-card"],
  ["metric_row", "metric-row"],
  ["metricrow", "metric-row"],
  ["metrics", "metric-row"],
  ["mini_chart", "mini-chart"],
  ["minichart", "mini-chart"],
  ["comparison_bars", "comparison-bars"],
  ["comparisonbars", "comparison-bars"],
  ["ordered_steps", "ordered-steps"],
  ["orderedsteps", "ordered-steps"],
  ["steps", "ordered-steps"],
  ["inline_badge", "inline-badge"],
  ["inlinebadge", "inline-badge"],
  ["badge", "inline-badge"],
]);

export const ALLOWED_ATTRIBUTES: ReadonlyMap<InlineUiBlockKind, ReadonlySet<string>> = new Map([
  [
    "status-table",
    new Set(["label", "columns", "labels", "values", "tones", "details", "note", "rows"]),
  ],
  ["file-card", new Set(["title", "href", "path", "meta", "kind"])],
  ["metric-row", new Set(["labels", "values", "details"])],
  ["mini-chart", new Set(["label", "values", "labels", "kind", "tone", "unit", "note"])],
  [
    "comparison-bars",
    new Set(["label", "labels", "values", "unit", "note", "series", "values2", "series2"]),
  ],
  ["ordered-steps", new Set(["label", "labels", "details", "states", "asof", "note", "refs"])],
  ["callout", new Set(["title", "text", "tone"])],
  ["inline-badge", new Set(["text", "tone"])],
  ["progress", new Set(["label", "value", "max", "note"])],
]);

const NON_PLAIN_TEXT_ATTRIBUTES: ReadonlySet<string> = new Set([
  "href",
  "path",
  "kind",
  "tone",
  "tones",
  "states",
  "value",
  "max",
]);

const BACKTICK_CODE_SPAN = /`[^`\n]+`/u;

const MARKDOWN_LINK = /\[[^\]\n]+\]\((?:https?:\/\/|file:\/\/|\/|\.\.?\/)[^)\s]+\)/u;

const MARKDOWN_BOLD = /\*\*[^*\n]+\*\*/u;

const THREAD_MENTION = /@thread:[A-Za-z0-9_-]+/u;

const WINDOWS_PATH_PREFIX = /^(?:[A-Za-z]:[\\/]|\\\\)/u;

const ABSOLUTE_LOCAL_PATH = /^(?:\/|[A-Za-z]:[\\/])/u;

const FILE_LINE_SUFFIX = /(?::([1-9][0-9]*)|#L([1-9][0-9]*)(?:-L?([1-9][0-9]*))?)$/u;

const INDENTED_CODE_LINE = /^(?: {4}|\t)/u;

const BLOCK_PREFIX = /^ {0,3}(?:(?:>[ \t]?)+|(?:[-*+]|\d{1,9}[.)])[ \t]+)?/u;

const BACKTICK_FENCE_OPEN = /^ {0,3}(`{3,})([^`\r\n]*)$/u;

const TILDE_FENCE_OPEN = /^ {0,3}(~{3,})([^\r\n]*)$/u;

const FENCE_CLOSE = /^ {0,3}([`~]+)[ \t]*$/u;

const ATX_HEADING = /^#{1,6}(?:[ \t]|$)/u;

const DIRECTIVE_NAME_AT_START = /^::([A-Za-z][\w-]*)/u;

const CONTAINER_NAME_AT_START = /^:::([A-Za-z][\w-]*)/u;

const INLINE_DIRECTIVE_TOKEN = /::([A-Za-z][\w-]*)(?:\{|\[)/gu;

const NEXT_ATTRIBUTE_START = /^[ \t]+[A-Za-z_:][\w:.-]*[ \t]*=/u;

const PIPE_DELIMITER_ESCAPE_CHECK = /^[ \t]*(?:\}|\]|$)/u;

const FILE_KINDS = new Set(["file", "download", "link"]);

interface ResolvedDirectiveName {
  kind: InlineUiBlockKind | null;
  typoOf: InlineUiBlockKind | null;
}

function asKnownKind(name: string): InlineUiBlockKind | null {
  return KNOWN_KIND_MAP.get(name) ?? null;
}

function resolveCanonicalOrTypo(name: string): ResolvedDirectiveName {
  const known = asKnownKind(name);

  if (known !== null) return { kind: known, typoOf: null };

  const typoOf = DIRECTIVE_TYPO_MAP.get(name.toLowerCase()) ?? null;

  return { kind: null, typoOf };
}

function addError(report: InlineUiBlockReport, code: string, message: string): void {
  report.errors.push({ severity: "error", code, message });
  report.ok = false;
}

function addWarning(report: InlineUiBlockReport, code: string, message: string): void {
  report.warnings.push({ severity: "warning", code, message });
}

function isPlainTextAttribute(kind: InlineUiBlockKind, key: string): boolean {
  if (NON_PLAIN_TEXT_ATTRIBUTES.has(key)) return false;

  if (
    (key === "values" || key === "values2") &&
    (kind === "mini-chart" || kind === "comparison-bars")
  ) {
    return false;
  }

  return true;
}

function checkMarkdownInPlainText(
  kind: InlineUiBlockKind,
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  for (const [key, rawValue] of Object.entries(attributes)) {
    if (!isPlainTextAttribute(kind, key)) continue;

    if (BACKTICK_CODE_SPAN.test(rawValue)) {
      addError(
        report,
        "markdown_in_plain_text",
        `Attribute "${key}" contains backticks, which Inline UI prints literally; remove backticks or use a standard Markdown table.`,
      );
    }

    if (MARKDOWN_LINK.test(rawValue)) {
      addError(
        report,
        "markdown_link_in_plain_text",
        `Attribute "${key}" contains a Markdown link, which Inline UI prints literally; put links outside the block or use a standard Markdown table.`,
      );
    }

    if (MARKDOWN_BOLD.test(rawValue)) {
      addError(
        report,
        "markdown_bold_in_plain_text",
        `Attribute "${key}" contains bold **...** markers, which Inline UI prints literally.`,
      );
    }

    if (THREAD_MENTION.test(rawValue)) {
      addError(
        report,
        "thread_mention_in_plain_text",
        `Attribute "${key}" contains an @thread mention, which stays inert plain text inside Inline UI blocks; put mentions outside the block.`,
      );
    }
  }
}

function checkUnknownAttributes(
  kind: InlineUiBlockKind,
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  const allowed = ALLOWED_ATTRIBUTES.get(kind);

  if (!allowed) return;

  for (const key of Object.keys(attributes)) {
    if (allowed.has(key)) continue;

    if (kind === "ordered-steps" && (key === "items" || key === "steps")) {
      addError(report, "unknown_attribute", `Use "labels" instead of "${key}" on ::ordered-steps.`);
      continue;
    }

    if (
      kind === "file-card" &&
      (key === "summary" || key === "description" || key === "subtitle")
    ) {
      addError(
        report,
        "unknown_attribute",
        `Use "meta" instead of "${key}" on ::file-card directives.`,
      );
      continue;
    }

    const allowedList = [...allowed].join(", ");

    addError(
      report,
      "unknown_attribute",
      `Unknown attribute "${key}" on ::${kind}. Allowed attributes: ${allowedList}.`,
    );
  }
}

function checkTonesList(
  tonesValue: string | undefined,
  expectedCount: number,
  rowSourceName: string,
  report: InlineUiBlockReport,
): void {
  if (tonesValue === undefined) return;

  const tones = tonesValue.split("|");

  if (tones.length !== expectedCount) {
    addError(
      report,
      "tones_count_mismatch",
      `tones has ${tones.length} entries, expected ${expectedCount} to match ${rowSourceName}.`,
    );
  }

  for (const [index, tone] of tones.entries()) {
    if (!isDocumentedTone(tone)) {
      addError(
        report,
        "invalid_tone",
        `Tone ${index + 1} ("${tone.trim()}") is invalid; use neutral, info, positive, warning, negative, or muted (aliases: success, error, note).`,
      );
    }
  }
}

function validateStatusTableAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  const hasRows = attributes.rows !== undefined;
  const hasColumnLists = attributes.labels !== undefined || attributes.values !== undefined;

  if (hasRows && hasColumnLists) {
    addError(
      report,
      "mixed_status_table_modes",
      'Use either "labels" and "values" columns or "rows" on ::status-table, never both.',
    );

    return;
  }

  if (hasRows) {
    const parsed = parseStatusTable(attributes);

    if (!parsed.ok) {
      addError(report, "invalid_status_table", parsed.reason);

      return;
    }

    checkTonesList(attributes.tones, parsed.model.rows.length, "rows", report);

    if (attributes.columns !== undefined) {
      const columnCount = attributes.columns.split("|").length;

      if (columnCount !== parsed.model.columnCount) {
        addError(
          report,
          "invalid_columns",
          `columns has ${columnCount} headers, expected ${parsed.model.columnCount} to match rows.`,
        );
      }
    }

    return;
  }

  if (attributes.labels === undefined || attributes.values === undefined) {
    addError(
      report,
      "missing_required_attributes",
      "status-table requires both labels and values attributes.",
    );

    return;
  }

  const labelList = attributes.labels.split("|");
  const valueList = attributes.values.split("|");

  if (labelList.length !== valueList.length) {
    addError(
      report,
      "column_count_mismatch",
      `labels has ${labelList.length} entries while values has ${valueList.length}; each attribute is one whole column and "|" moves to the next row (do not pack multiple cells per row into labels).`,
    );

    return;
  }

  const rowCount = labelList.length;

  if (attributes.columns !== undefined) {
    const columnList = attributes.columns.split("|");

    if (columnList.length !== 2 && columnList.length !== 3) {
      addError(
        report,
        "invalid_columns",
        `status-table columns must have 2 or 3 headers (got ${columnList.length}).`,
      );
    } else if (columnList.length === 3 && attributes.details === undefined) {
      addWarning(
        report,
        "missing_details_for_third_column",
        "columns names 3 headers, but details was omitted.",
      );
    }
  }

  checkTonesList(attributes.tones, rowCount, "labels", report);

  let detailsMismatch = false;

  if (attributes.details !== undefined) {
    const detailList = attributes.details.split("|");

    if (detailList.length !== rowCount) {
      detailsMismatch = true;
      addError(
        report,
        "details_count_mismatch",
        `details has ${detailList.length} entries, expected ${rowCount} to match labels.`,
      );
    }
  }

  if (!detailsMismatch) {
    const parsed = parseStatusTable(attributes);

    if (!parsed.ok) {
      addError(report, "invalid_status_table", parsed.reason);
    }
  }
}

function validateFileCardAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
  allowOmittedTitle: boolean,
): void {
  const href = attributes.href?.trim();
  const path = attributes.path?.trim();

  if (href && path && href !== path) {
    addError(
      report,
      "conflicting_href_and_path",
      "href and path are both present with different destinations; supply only href or make both match.",
    );
  }

  if (attributes.kind !== undefined && !FILE_KINDS.has(attributes.kind.trim().toLowerCase())) {
    addError(
      report,
      "invalid_kind",
      `Unknown file-card kind "${attributes.kind}"; use file, download, or link.`,
    );
  }

  if (!allowOmittedTitle && !attributes.title?.trim()) {
    addError(report, "missing_title", "file-card requires a non-empty title.");
  }

  const parsed = parseFileCard(attributes);

  if (!parsed.ok) {
    addError(report, "invalid_file_card", parsed.reason);

    return;
  }

  const resolvedHref = parsed.attributes.href?.trim();

  if (resolvedHref && !webAddress.test(resolvedHref)) {
    report.localFileHref = resolvedHref;
  }
}

function validateMetricRowAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  const problem = metricRowProblem(attributes);

  if (problem !== null) {
    addError(report, "invalid_metric_row", problem);
  }
}

function validateMiniChartAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  if (attributes.kind !== undefined) {
    const normalizedKind = attributes.kind.trim().toLowerCase();

    if (normalizedKind !== "line" && normalizedKind !== "bar") {
      addError(
        report,
        "invalid_kind",
        `Unknown mini-chart kind "${attributes.kind}"; use line or bar.`,
      );
    }
  }

  if (attributes.tone !== undefined && !isDocumentedTone(attributes.tone)) {
    addError(
      report,
      "invalid_tone",
      `Tone "${attributes.tone.trim()}" is invalid; use neutral, info, positive, warning, negative, or muted.`,
    );
  }

  const parsed = parseMiniChart(attributes);

  if (!parsed.ok) {
    addError(report, "invalid_mini_chart", parsed.reason);
  }
}

function validateComparisonBarsAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  if (attributes.series2 !== undefined && attributes.values2 === undefined) {
    addError(report, "orphan_series2", "series2 requires values2.");
  }

  if (attributes.values2 !== undefined) {
    const first = attributes.series?.trim() ?? "";
    const second = attributes.series2?.trim() ?? "";

    if (!first || !second) {
      addError(
        report,
        "missing_paired_series_names",
        "Paired comparison-bars with values2 require explicit non-empty series and series2 names.",
      );
    } else if (first === second) {
      addError(
        report,
        "duplicate_series_names",
        `Paired comparison-bars require distinct series and series2 names (both were "${first}").`,
      );
    }
  }

  const parsed = parseComparison(attributes);

  if (!parsed.ok) {
    addError(report, "invalid_comparison_bars", parsed.reason);

    return;
  }

  if (parsed.data.labels.length > 12) {
    addWarning(
      report,
      "too_many_categories",
      `comparison-bars has ${parsed.data.labels.length} categories; documented skill limit is 1 to 12.`,
    );
  }
}

function validateOrderedStepsAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  const problem = stepsProblem(attributes);

  if (problem !== null) {
    addError(report, "invalid_ordered_steps", problem);
  }

  if (attributes.labels === undefined) return;

  const count = attributes.labels.split("|").length;

  for (const fieldName of ["details", "refs", "states"] as const) {
    const raw = attributes[fieldName];

    if (raw === undefined) continue;

    const parts = raw.split("|");

    if (parts.length !== count) {
      addError(
        report,
        "length_mismatch",
        `${fieldName} has ${parts.length} entries, expected ${count} to match labels.`,
      );
    }
  }

  if (attributes.states !== undefined) {
    const states = attributes.states.split("|");

    for (const [index, rawState] of states.entries()) {
      const normalized = rawState.trim().toLowerCase();

      if (!validStepStates.has(normalized)) {
        addError(
          report,
          "invalid_step_state",
          `Step state ${index + 1} ("${rawState.trim()}") is invalid; use pending, queued, running, done, waiting, blocked, failed, or unknown.`,
        );
      }
    }
  }
}

function validateCalloutAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  if (!attributes.text?.trim()) {
    addError(
      report,
      "missing_text",
      'callout requires its message inside text="…" on the same line.',
    );
  }

  if (attributes.tone !== undefined && !isDocumentedTone(attributes.tone)) {
    addError(
      report,
      "invalid_tone",
      `Tone "${attributes.tone.trim()}" is invalid; use neutral, info, positive, warning, negative, or muted.`,
    );
  }

  const problem = calloutProblem(attributes);

  if (problem !== null) {
    addError(report, "invalid_callout", problem);
  }
}

function validateInlineBadgeAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  if (attributes.tone !== undefined && !isDocumentedTone(attributes.tone)) {
    addError(
      report,
      "invalid_tone",
      `Tone "${attributes.tone.trim()}" is invalid; use neutral, info, positive, warning, negative, or muted.`,
    );
  }

  const problem = badgeProblem(attributes);

  if (problem !== null) {
    addError(report, "invalid_inline_badge", problem);
  }
}

function validateProgressAttributes(
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
): void {
  const problem = progressProblem(attributes);

  if (problem !== null) {
    addError(report, "invalid_progress", problem);
  }
}

function validateDirectiveAttributes(
  kind: InlineUiBlockKind,
  attributes: DirectiveAttributes,
  report: InlineUiBlockReport,
  options: { checkUnknown: boolean; allowOmittedFileTitle: boolean },
): void {
  if (options.checkUnknown) {
    checkUnknownAttributes(kind, attributes, report);
  }

  checkMarkdownInPlainText(kind, attributes, report);

  switch (kind) {
    case "status-table":
      validateStatusTableAttributes(attributes, report);
      break;
    case "file-card":
      validateFileCardAttributes(attributes, report, options.allowOmittedFileTitle);
      break;
    case "metric-row":
      validateMetricRowAttributes(attributes, report);
      break;
    case "mini-chart":
      validateMiniChartAttributes(attributes, report);
      break;
    case "comparison-bars":
      validateComparisonBarsAttributes(attributes, report);
      break;
    case "ordered-steps":
      validateOrderedStepsAttributes(attributes, report);
      break;
    case "callout":
      validateCalloutAttributes(attributes, report);
      break;
    case "inline-badge":
      validateInlineBadgeAttributes(attributes, report);
      break;
    case "progress":
      validateProgressAttributes(attributes, report);
      break;
  }
}

function findDirectiveDelimiterEnd(line: string, openIndex: number, openChar: "{" | "["): number {
  const closeChar = openChar === "{" ? "}" : "]";
  let quote: '"' | "'" | null = null;
  let index = openIndex + 1;

  while (index < line.length) {
    const character = line[index] ?? "";

    if (quote !== null) {
      if (character === "\\" && index + 1 < line.length) {
        index += 2;
        continue;
      }

      if (character === quote) {
        const rest = line.slice(index + 1);

        if (PIPE_DELIMITER_ESCAPE_CHECK.test(rest) || NEXT_ATTRIBUTE_START.test(rest)) {
          quote = null;
        }
      }

      index += 1;
      continue;
    }

    if (
      (character === '"' || character === "'") &&
      index > openIndex + 1 &&
      line[index - 1] === "="
    ) {
      quote = character;
      index += 1;
      continue;
    }

    if (character === closeChar) return index;

    index += 1;
  }

  return -1;
}

function findInlineCodeSpanEnd(line: string, startIndex: number): number {
  let markerLength = 0;

  while (startIndex + markerLength < line.length && line[startIndex + markerLength] === "`") {
    markerLength += 1;
  }

  const marker = "`".repeat(markerLength);
  let cursor = startIndex + markerLength;

  while (cursor < line.length) {
    const found = line.indexOf(marker, cursor);

    if (found === -1) return startIndex + markerLength;

    const after = found + markerLength;

    if (line[after] !== "`") return after;

    while (cursor < line.length && line[cursor] === "`") {
      cursor += 1;
    }

    cursor = Math.max(cursor, after);
  }

  return startIndex + markerLength;
}

function stripInlineCodeSpans(line: string): string {
  let result = "";
  let index = 0;

  while (index < line.length) {
    if (line[index] === "`") {
      const end = findInlineCodeSpanEnd(line, index);

      result += " ".repeat(end - index);
      index = end;
      continue;
    }

    result += line[index];
    index += 1;
  }

  return result;
}

function parseFenceOpen(
  line: string,
): { markerChar: "`" | "~"; length: number; language: string } | null {
  const backtick = BACKTICK_FENCE_OPEN.exec(line);

  if (backtick !== null) {
    const marker = backtick[1] ?? "```";
    const info = (backtick[2] ?? "").trim();
    const language = info.split(/\s+/u)[0] ?? "";

    return { markerChar: "`", length: marker.length, language };
  }

  const tilde = TILDE_FENCE_OPEN.exec(line);

  if (tilde !== null) {
    const marker = tilde[1] ?? "~~~";
    const info = (tilde[2] ?? "").trim();
    const language = info.split(/\s+/u)[0] ?? "";

    return { markerChar: "~", length: marker.length, language };
  }

  return null;
}

function isFenceClose(line: string, markerChar: "`" | "~", minLength: number): boolean {
  const match = FENCE_CLOSE.exec(line);

  if (match === null) return false;

  const marker = match[1] ?? "";

  return marker[0] === markerChar && marker.length >= minLength;
}

interface ParsedSingleDirective {
  attributes: DirectiveAttributes | null;
  delimiter: "{" | "[" | null;
  unclosed: boolean;
  trailingText: boolean;
}

function parseSingleDirectiveLine(trimmed: string): ParsedSingleDirective {
  const nameMatch = DIRECTIVE_NAME_AT_START.exec(trimmed);

  if (nameMatch === null) {
    return { attributes: null, delimiter: null, unclosed: false, trailingText: false };
  }

  const delimiterIndex = 2 + (nameMatch[1]?.length ?? 0);
  const opener = trimmed[delimiterIndex];

  if (opener !== "{" && opener !== "[") {
    return { attributes: null, delimiter: null, unclosed: false, trailingText: false };
  }

  const closeIndex = findDirectiveDelimiterEnd(trimmed, delimiterIndex, opener);

  if (closeIndex === -1) {
    return { attributes: null, delimiter: opener, unclosed: true, trailingText: false };
  }

  const trailingText = trimmed.slice(closeIndex + 1).trim().length > 0;
  const body = trimmed.slice(delimiterIndex + 1, closeIndex);
  const attributes = parseDirectiveAttributeBody(body, true);

  return { attributes, delimiter: opener, unclosed: false, trailingText };
}

function validateRecordFenceBlock(
  language: "status-table" | "file-card",
  bodyLines: readonly string[],
  report: InlineUiBlockReport,
): void {
  const body = bodyLines.join("\n");
  const nonEmptyLines: string[] = [];

  for (const line of bodyLines) {
    const trimmed = line.trim();

    if (trimmed.length > 0) nonEmptyLines.push(trimmed);
  }

  if (nonEmptyLines.length === 1 && nonEmptyLines[0]?.startsWith("::")) {
    const inner = nonEmptyLines[0];
    const nameMatch = DIRECTIVE_NAME_AT_START.exec(inner);

    if (nameMatch?.[1] === language) {
      const parsedInner = parseSingleDirectiveLine(inner);

      if (parsedInner.delimiter === null) {
        addError(report, "invalid_fence", `expected one ::${language}{…} line`);

        return;
      }

      if (parsedInner.unclosed || parsedInner.trailingText || parsedInner.attributes === null) {
        addError(
          report,
          "invalid_fence",
          'attributes must be written as name="value" inside matching braces',
        );

        return;
      }

      if (parsedInner.delimiter === "[") {
        addWarning(
          report,
          "bracket_syntax",
          `Prefer curly braces ::${language}{...} over square brackets ::${language}[...].`,
        );
      }

      validateDirectiveAttributes(language, parsedInner.attributes, report, {
        checkUnknown: true,
        allowOmittedFileTitle: false,
      });

      return;
    }
  }

  const parsed = parseRecordFence(language, body);

  if (!parsed.ok) {
    addError(report, "invalid_fence", parsed.reason);

    return;
  }

  if (parsed.attributes === null) {
    addError(report, "invalid_fence", "could not read fence attributes");

    return;
  }

  checkMarkdownInPlainText(language, parsed.attributes, report);

  if (language === "status-table") {
    checkTonesList(
      parsed.attributes.tones,
      parsed.attributes.labels?.split("|").length ?? 0,
      "labels",
      report,
    );

    return;
  }

  if (!parsed.attributes.title?.trim()) {
    addError(report, "missing_title", "file-card requires a non-empty title.");
  }

  const href = parsed.attributes.href?.trim();

  if (href && !webAddress.test(href)) {
    report.localFileHref = href;
  }
}

export function resolveLocalFileCardPath(
  workspaceRoot: string | null,
  href: string,
): string | null {
  const trimmed = href.trim();
  const suffix = FILE_LINE_SUFFIX.exec(trimmed);
  const withoutSuffix = (suffix ? trimmed.slice(0, suffix.index) : trimmed).replace(/^\.\//u, "");

  if (withoutSuffix.length === 0) return null;

  if (ABSOLUTE_LOCAL_PATH.test(withoutSuffix)) return withoutSuffix;

  if (workspaceRoot === null) return null;

  const separator = WINDOWS_PATH_PREFIX.test(workspaceRoot) ? "\\" : "/";
  const cleanRoot = workspaceRoot.replace(/[\\/]+$/u, "");

  return `${cleanRoot}${separator}${withoutSuffix}`;
}

export function validateInlineUiMarkdown(markdown: string): InlineUiValidationResult {
  const lines = markdown.split(/\r?\n/u);
  const blocks: InlineUiBlockReport[] = [];

  let activeFence: {
    markerChar: "`" | "~";
    length: number;
    language: string;
    openLine: number;
    bodyLines: string[];
  } | null = null;

  let lastDirectiveReport: InlineUiBlockReport | null = null;

  function pushBlock(
    line: number,
    kind: InlineUiBlockKind | "unknown",
    syntax: "directive" | "fence",
  ): InlineUiBlockReport {
    const report: InlineUiBlockReport = {
      index: blocks.length,
      line,
      kind,
      syntax,
      ok: true,
      errors: [],
      warnings: [],
    };

    blocks.push(report);

    return report;
  }

  for (let zeroLine = 0; zeroLine < lines.length; zeroLine += 1) {
    const lineNumber = zeroLine + 1;
    const rawLine = lines[zeroLine] ?? "";

    if (activeFence !== null) {
      if (isFenceClose(rawLine, activeFence.markerChar, activeFence.length)) {
        if (activeFence.language === "status-table" || activeFence.language === "file-card") {
          const report = pushBlock(activeFence.openLine, activeFence.language, "fence");

          validateRecordFenceBlock(activeFence.language, activeFence.bodyLines, report);
        }

        activeFence = null;
        continue;
      }

      activeFence.bodyLines.push(rawLine);
      continue;
    }

    const fenceOpen = parseFenceOpen(rawLine);

    if (fenceOpen !== null) {
      lastDirectiveReport = null;
      activeFence = {
        markerChar: fenceOpen.markerChar,
        length: fenceOpen.length,
        language: fenceOpen.language,
        openLine: lineNumber,
        bodyLines: [],
      };
      continue;
    }

    if (INDENTED_CODE_LINE.test(rawLine)) continue;

    const stripped = rawLine.replace(BLOCK_PREFIX, "").trimStart();
    const trimmed = stripped.trim();

    if (trimmed === "::" || trimmed === ":::") {
      if (lastDirectiveReport !== null) {
        addError(
          lastDirectiveReport,
          "closing_colons",
          "Inline UI directives have no body and no closing :: line; put all content inside attributes on one line.",
        );
        lastDirectiveReport = null;
      } else {
        const orphan = pushBlock(lineNumber, "unknown", "directive");

        addError(
          orphan,
          "closing_colons",
          `Unexpected standalone "${trimmed}" line; Inline UI directives stay on one line with no closing marker.`,
        );
      }

      continue;
    }

    if (ATX_HEADING.test(trimmed)) {
      lastDirectiveReport = null;
      continue;
    }

    const containerMatch = CONTAINER_NAME_AT_START.exec(trimmed);

    if (containerMatch !== null) {
      const containerName = containerMatch[1] ?? "";
      const resolved = resolveCanonicalOrTypo(containerName);
      const targetKind = resolved.kind ?? resolved.typoOf;

      if (targetKind !== null) {
        const report = pushBlock(lineNumber, targetKind, "directive");

        addError(
          report,
          "container_directive",
          `Use two colons (::${targetKind}{...}) on a single line, never container syntax (:::${containerName}) or a body.`,
        );
        lastDirectiveReport = report;
      }

      continue;
    }

    const startMatch = DIRECTIVE_NAME_AT_START.exec(trimmed);

    if (startMatch !== null) {
      const rawName = startMatch[1] ?? "";
      const afterName = trimmed[2 + rawName.length];

      const isDirectiveCall =
        afterName === undefined ||
        afterName === "{" ||
        afterName === "[" ||
        /[ \t]/u.test(afterName);

      if (isDirectiveCall) {
        const resolved = resolveCanonicalOrTypo(rawName);

        if (resolved.typoOf !== null) {
          const report = pushBlock(lineNumber, "unknown", "directive");

          addError(
            report,
            "unknown_directive_name",
            `Unknown directive "::${rawName}"; use "::${resolved.typoOf}".`,
          );
          lastDirectiveReport = report;
          continue;
        }

        if (resolved.kind !== null) {
          const report = pushBlock(lineNumber, resolved.kind, "directive");

          lastDirectiveReport = report;
          const parsedLine = parseSingleDirectiveLine(trimmed);

          if (parsedLine.delimiter === null) {
            addError(
              report,
              "missing_braces",
              `Directive ::${resolved.kind} must use curly braces on a single line: ::${resolved.kind}{...}.`,
            );
            continue;
          }

          if (parsedLine.unclosed) {
            addError(
              report,
              "unclosed_or_multiline",
              `Directive ::${resolved.kind} must be one complete single line ending with "${parsedLine.delimiter === "{" ? "}" : "]"}"; line breaks inside attributes render as raw source.`,
            );
            continue;
          }

          if (parsedLine.trailingText) {
            addError(
              report,
              "trailing_text",
              `Place ::${resolved.kind} on its own line with nothing after the closing "${parsedLine.delimiter === "{" ? "}" : "]"}".`,
            );
            continue;
          }

          if (parsedLine.attributes === null) {
            addError(
              report,
              "malformed_attributes",
              `Could not parse attributes on ::${resolved.kind}; write key="value" pairs inside {...}.`,
            );
            continue;
          }

          if (parsedLine.delimiter === "[") {
            addWarning(
              report,
              "bracket_syntax",
              `Prefer curly braces ::${resolved.kind}{...} over square brackets ::${resolved.kind}[...].`,
            );
          }

          validateDirectiveAttributes(resolved.kind, parsedLine.attributes, report, {
            checkUnknown: true,
            allowOmittedFileTitle: false,
          });
          continue;
        }
      }
    }

    const withoutCode = stripInlineCodeSpans(stripped);

    INLINE_DIRECTIVE_TOKEN.lastIndex = 0;
    let inlineMatch = INLINE_DIRECTIVE_TOKEN.exec(withoutCode);

    while (inlineMatch !== null) {
      const candidateName = inlineMatch[1] ?? "";
      const resolved = resolveCanonicalOrTypo(candidateName);
      const matchedKind = resolved.kind ?? resolved.typoOf;

      if (matchedKind !== null && inlineMatch.index > 0) {
        const report = pushBlock(lineNumber, resolved.kind ?? "unknown", "directive");

        addError(
          report,
          "inline_directive",
          `Put "::${matchedKind}" on its own line, not inline inside a sentence or paragraph.`,
        );
        lastDirectiveReport = null;
      }

      inlineMatch = INLINE_DIRECTIVE_TOKEN.exec(withoutCode);
    }
  }

  if (
    activeFence !== null &&
    (activeFence.language === "status-table" || activeFence.language === "file-card")
  ) {
    const report = pushBlock(activeFence.openLine, activeFence.language, "fence");

    addError(
      report,
      "unclosed_fence",
      `Code fence \`\`\`${activeFence.language} opened on line ${activeFence.openLine} is missing a closing fence.`,
    );
  }

  return summarizeBlocks(blocks);
}

function summarizeBlocks(blocks: InlineUiBlockReport[]): InlineUiValidationResult {
  let errorCount = 0;
  let warningCount = 0;

  for (const block of blocks) {
    errorCount += block.errors.length;
    warningCount += block.warnings.length;
  }

  return {
    ok: errorCount === 0,
    blockCount: blocks.length,
    errorCount,
    warningCount,
    blocks,
  };
}

export async function validateInlineUiWithHost(
  markdown: string,
  checkLocalPaths?: (
    hrefs: readonly string[],
  ) => Promise<ReadonlyMap<string, LocalFileCheckResult>>,
): Promise<InlineUiValidationResult> {
  const result = validateInlineUiMarkdown(markdown);

  if (checkLocalPaths === undefined) return result;

  const uniqueHrefs: string[] = [];
  const seen = new Set<string>();

  for (const block of result.blocks) {
    if (!block.localFileHref || seen.has(block.localFileHref)) continue;
    seen.add(block.localFileHref);
    uniqueHrefs.push(block.localFileHref);
  }

  if (uniqueHrefs.length === 0) return result;

  const pathResults = await checkLocalPaths(uniqueHrefs);

  for (const block of result.blocks) {
    if (!block.localFileHref) continue;
    const status = pathResults.get(block.localFileHref);

    if (status === undefined) continue;

    if ("unavailable" in status) {
      addWarning(block, "local_file_unchecked", status.unavailable);
      continue;
    }

    if (!status.exists) {
      addError(
        block,
        "missing_local_file",
        `Local file not found on this chat's machine: ${status.checkedPath}`,
      );
    }
  }

  return summarizeBlocks(result.blocks);
}

export function formatValidationReport(result: InlineUiValidationResult): string {
  if (result.blockCount === 0) {
    return "OK: No Inline UI blocks found (standard Markdown).";
  }

  if (result.ok && result.warningCount === 0) {
    return `OK: ${result.blockCount} Inline UI block${result.blockCount === 1 ? "" : "s"} validated with 0 errors.`;
  }

  const lines: string[] = [
    `${result.ok ? "OK (with warnings)" : "INVALID"}: ${result.blockCount} block${result.blockCount === 1 ? "" : "s"}, ${result.errorCount} error${result.errorCount === 1 ? "" : "s"}, ${result.warningCount} warning${result.warningCount === 1 ? "" : "s"}.`,
  ];

  for (const block of result.blocks) {
    for (const issue of block.errors) {
      lines.push(`  error [line ${block.line}, ${block.kind}, ${issue.code}]: ${issue.message}`);
    }

    for (const issue of block.warnings) {
      lines.push(`  warning [line ${block.line}, ${block.kind}, ${issue.code}]: ${issue.message}`);
    }
  }

  return lines.join("\n");
}
