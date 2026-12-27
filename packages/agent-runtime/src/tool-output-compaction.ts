import { createHash } from "node:crypto";

export const DEFAULT_TOOL_OUTPUT_COMPACTION_THRESHOLD_BYTES = 16 * 1024;

export const DEFAULT_TOOL_OUTPUT_HEAD_LINES = 40;

export const DEFAULT_TOOL_OUTPUT_TAIL_LINES = 40;

export const DEFAULT_TOOL_OUTPUT_MAX_LINE_BYTES = 512;

export const DEFAULT_TOOL_OUTPUT_MAX_COMPACTED_BYTES = 4 * 1024;

export type ToolOutputReference =
  | { kind: "file"; path: string }
  | { kind: "handle"; id: string }
  | { kind: "none" };

export interface ToolOutputCompactionOptions {
  /** UTF-8 byte threshold above which output is compacted. Defaults to 16 KiB. */
  thresholdBytes?: number;
  /** Number of leading lines to retain verbatim (capped by line/total budgets). */
  headLines?: number;
  /** Number of trailing lines to retain verbatim (capped by line/total budgets). */
  tailLines?: number;
  /** Maximum UTF-8 bytes retained from any single preview line. */
  maxLineBytes?: number;
  /** Maximum UTF-8 bytes retained across head and tail previews combined. */
  maxCompactedBytes?: number;
  /** Optional tool label included in the compaction summary header. */
  toolName?: string;
  /** Pointer to the full uncompacted output when persisted externally. */
  reference?: ToolOutputReference;
}

export interface ToolOutputPassthroughResult {
  status: "passthrough";
  text: string;
  originalBytes: number;
  originalLines: number;
  contentDigest: string;
}

export interface ToolOutputCompactedResult {
  status: "compacted";
  text: string;
  originalBytes: number;
  compactedBytes: number;
  originalLines: number;
  omittedLines: number;
  omittedBytes: number;
  headLines: number;
  tailLines: number;
  contentDigest: string;
  reference: ToolOutputReference;
}

export type ToolOutputCompactionResult =
  | ToolOutputPassthroughResult
  | ToolOutputCompactedResult;

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${name} must be a positive integer (got ${value})`);
  }
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError(
      `${name} must be a non-negative integer (got ${value})`,
    );
  }
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, "utf8");
}

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) {
    return text;
  }

  if (maxBytes <= 0) {
    return "";
  }

  const marker = "…";
  const markerBytes = byteLength(marker);

  if (maxBytes <= markerBytes) {
    return "";
  }

  const budget = maxBytes - markerBytes;
  let used = 0;
  let endIndex = 0;

  for (const char of text) {
    const charBytes = byteLength(char);

    if (used + charBytes > budget) {
      break;
    }

    used += charBytes;
    endIndex += char.length;
  }

  return `${text.slice(0, endIndex)}${marker}`;
}

function truncateLine(line: string, maxLineBytes: number): string {
  return truncateUtf8(line, maxLineBytes);
}

function sanitizeSingleLine(value: string): string {
  return value.replaceAll(/[\r\n]+/gu, " ").trim();
}

function takeWithinBudget(
  lines: readonly string[],
  budgetBytes: number,
  maxLineBytes: number,
  fromEnd: boolean,
): string[] {
  if (budgetBytes <= 0 || lines.length === 0) {
    return [];
  }

  const ordered = fromEnd ? [...lines].reverse() : [...lines];
  const kept: string[] = [];
  let used = 0;

  for (const rawLine of ordered) {
    const line = truncateLine(rawLine, Math.min(maxLineBytes, budgetBytes));

    if (rawLine.length > 0 && line.length === 0) {
      break;
    }

    const cost = byteLength(line) + (kept.length > 0 ? 1 : 0);

    if (used + cost > budgetBytes) {
      break;
    }

    kept.push(line);
    used += cost;
  }

  return fromEnd ? kept.reverse() : kept;
}

function formatReferenceLine(reference: ToolOutputReference): string {
  switch (reference.kind) {
    case "file":
      return `Full output preserved at: ${sanitizeSingleLine(reference.path)}`;
    case "handle":
      return `Full output handle: ${sanitizeSingleLine(reference.id)}`;
    case "none":
      return "Full output reference: none provided (caller owns retention)";
    default: {
      const exhaustive: never = reference;
      throw new Error(`Unhandled tool output reference: ${String(exhaustive)}`);
    }
  }
}

/**
 * Compacts an oversized tool output for turn-boundary context injection while
 * preserving head/tail lines, a structured byte/line summary, SHA-256 digest,
 * and an explicit reference to the uncompacted payload.
 */
export function compactToolOutputForContext(
  output: string,
  options: ToolOutputCompactionOptions = {},
): ToolOutputCompactionResult {
  const thresholdBytes =
    options.thresholdBytes ?? DEFAULT_TOOL_OUTPUT_COMPACTION_THRESHOLD_BYTES;

  const headLineLimit = options.headLines ?? DEFAULT_TOOL_OUTPUT_HEAD_LINES;
  const tailLineLimit = options.tailLines ?? DEFAULT_TOOL_OUTPUT_TAIL_LINES;

  const maxLineBytes =
    options.maxLineBytes ?? DEFAULT_TOOL_OUTPUT_MAX_LINE_BYTES;

  const maxCompactedBytes =
    options.maxCompactedBytes ?? DEFAULT_TOOL_OUTPUT_MAX_COMPACTED_BYTES;

  const reference: ToolOutputReference = options.reference ?? { kind: "none" };

  assertPositiveInteger("thresholdBytes", thresholdBytes);
  assertNonNegativeInteger("headLines", headLineLimit);
  assertNonNegativeInteger("tailLines", tailLineLimit);
  assertPositiveInteger("maxLineBytes", maxLineBytes);
  assertPositiveInteger("maxCompactedBytes", maxCompactedBytes);

  const originalBytes = byteLength(output);
  const normalizedLines = output.length === 0 ? [] : output.split("\n");

  const lines =
    normalizedLines.length > 1 && normalizedLines.at(-1) === ""
      ? normalizedLines.slice(0, -1)
      : normalizedLines;

  const originalLines = lines.length;
  const contentDigest = sha256Hex(output);

  if (originalBytes <= thresholdBytes) {
    return {
      status: "passthrough",
      text: output,
      originalBytes,
      originalLines,
      contentDigest,
    };
  }

  const candidateHeadCount = Math.min(headLineLimit, originalLines);
  const remainingAfterHead = Math.max(0, originalLines - candidateHeadCount);
  const candidateTailCount = Math.min(tailLineLimit, remainingAfterHead);

  const headBudget =
    candidateTailCount === 0
      ? maxCompactedBytes
      : Math.floor(maxCompactedBytes / 2);

  const headPreview = takeWithinBudget(
    lines.slice(0, candidateHeadCount),
    headBudget,
    maxLineBytes,
    false,
  );

  const headBytesUsed = byteLength(headPreview.join("\n"));
  const tailBudget = Math.max(0, maxCompactedBytes - headBytesUsed);

  const tailCandidates =
    candidateTailCount > 0
      ? lines.slice(originalLines - candidateTailCount)
      : [];

  const tailPreview = takeWithinBudget(
    tailCandidates,
    tailBudget,
    maxLineBytes,
    true,
  );

  const keptLineCount = headPreview.length + tailPreview.length;
  const omittedLines = Math.max(0, originalLines - keptLineCount);

  const previewBytes =
    byteLength(headPreview.join("\n")) + byteLength(tailPreview.join("\n"));

  const omittedBytes = Math.max(0, originalBytes - previewBytes);

  const toolLabel = options.toolName
    ? sanitizeSingleLine(options.toolName)
    : "";

  const headerParts = [
    toolLabel
      ? `[tool output compacted: ${toolLabel}]`
      : "[tool output compacted]",
    `original=${originalBytes}B/${originalLines}L`,
    `kept=${headPreview.length}H+${tailPreview.length}T`,
    `omitted=${omittedBytes}B/${omittedLines}L`,
    `sha256=${contentDigest}`,
  ];

  const segments: string[] = [
    headerParts.join(" "),
    formatReferenceLine(reference),
  ];

  if (headPreview.length > 0) {
    segments.push("--- head ---", headPreview.join("\n"));
  }

  if (omittedLines > 0 || omittedBytes > 0) {
    segments.push(
      `... [${omittedLines} lines / ${omittedBytes} bytes omitted] ...`,
    );
  }

  if (tailPreview.length > 0) {
    segments.push("--- tail ---", tailPreview.join("\n"));
  }

  const text = segments.join("\n");

  return {
    status: "compacted",
    text,
    originalBytes,
    compactedBytes: byteLength(text),
    originalLines,
    omittedLines,
    omittedBytes,
    headLines: headPreview.length,
    tailLines: tailPreview.length,
    contentDigest,
    reference,
  };
}
