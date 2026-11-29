import {
  isMarkdownFenceClose,
  type MarkdownFence,
  parseMarkdownFenceStart,
  trimMarkdownLineCarriageReturn,
} from "./markdown-prompt-blockquote-boundaries.js";

const DIRECTIVE_LINE_PATTERN =
  /^( {0,3}(?:(?:>[ \t]?)+|(?:[-*+]|\d{1,9}[.)])[ \t]+)?::)([A-Za-z][\w-]*)\{(.*)\}([ \t]*)$/u;

const ATTRIBUTE_KEY_PATTERN = /^[A-Za-z_:][\w:.-]*/u;

const DIRECTIVE_NAME_PATTERN = /^[A-Za-z][\w-]*/u;

const INDENTED_CODE_PATTERN = /^(?: {4}|\t)/u;

const UNQUOTED_VALUE_PATTERN = /^[^\s"'<=>`}]+/u;

const UNQUOTED_BRACKET_VALUE_PATTERN = /^[^\s"'<=>`\]]+/u;

const WHITESPACE_PATTERN = /^[ \t]*/u;

const NEXT_ATTRIBUTE_PATTERN = /^[ \t]+[A-Za-z_:][\w:.-]*[ \t]*=/u;

const STRAY_CLOSE_PATTERN = /^\}["']?(?=[ \t]+[A-Za-z_:][\w:.-]*[ \t]*=)/u;

const STRAY_BRACKET_CLOSE_PATTERN =
  /^\]["']?(?=[ \t]+[A-Za-z_:][\w:.-]*[ \t]*=)/u;

const PHRASING_OPENER_CHARACTERS = new Set(["*", "_", "[", "`"]);

const QUOTE_REFERENCES: Record<string, string> = {
  '"': "&quot;",
  "'": "&#39;",
};

function closesQuotedValue(rest: string): boolean {
  return /^[ \t]*$/u.test(rest) || NEXT_ATTRIBUTE_PATTERN.test(rest);
}

function scanAttributes(
  body: string,
  lenient: boolean,
  requireAssignments = false,
  closeDelimiter: "}" | "]" = "}",
): string | null {
  let output = "";
  let index = 0;
  let repaired = false;
  let attributeCount = 0;

  const unquotedPattern =
    closeDelimiter === "]"
      ? UNQUOTED_BRACKET_VALUE_PATTERN
      : UNQUOTED_VALUE_PATTERN;

  const strayPattern =
    closeDelimiter === "]" ? STRAY_BRACKET_CLOSE_PATTERN : STRAY_CLOSE_PATTERN;

  while (index < body.length) {
    const whitespace = WHITESPACE_PATTERN.exec(body.slice(index))![0];
    output += whitespace;
    index += whitespace.length;

    if (index >= body.length) break;

    const key = ATTRIBUTE_KEY_PATTERN.exec(body.slice(index))?.[0];

    if (key === undefined) return null;
    output += key;
    index += key.length;

    if (body[index] !== "=") {
      if (requireAssignments) return null;

      if (index < body.length && !/[ \t]/u.test(body[index]!)) return null;
      attributeCount += 1;
      continue;
    }

    output += "=";
    index += 1;
    const marker = body[index];

    if (marker !== '"' && marker !== "'") {
      const value = unquotedPattern.exec(body.slice(index))?.[0];

      if (value === undefined) return null;
      output += value;
      index += value.length;
      attributeCount += 1;
      continue;
    }

    index += 1;
    let value = "";
    let closed = false;

    while (index < body.length) {
      const character = body[index]!;

      if (
        character !== marker &&
        !(character === "\\" && body[index + 1] === marker)
      ) {
        value += character;
        index += 1;
        continue;
      }

      if (!lenient) {
        if (character !== marker) {
          value += character;
          index += 1;
          continue;
        }

        index += 1;
        closed = index >= body.length || /[ \t]/u.test(body[index]!);

        if (!closed) return null;
        break;
      }

      if (character === "\\") {
        value += QUOTE_REFERENCES[marker];
        index += 2;
        repaired = true;
        continue;
      }

      const rest = body.slice(index + 1);

      if (closesQuotedValue(rest)) {
        index += 1;
        closed = true;
        break;
      }

      const stray = strayPattern.exec(rest)?.[0];

      if (stray !== undefined) {
        index += 1 + stray.length;
        closed = true;
        repaired = true;
        break;
      }

      value += QUOTE_REFERENCES[marker];
      index += 1;
      repaired = true;
    }

    if (!closed) {
      if (!lenient) return null;
      repaired = true;
    }

    output += `${marker}${value}${marker}`;
    attributeCount += 1;
  }

  if (requireAssignments && attributeCount === 0) return null;

  if (!lenient) return output;

  return repaired ? output : null;
}

function countBackticks(line: string, startIndex: number): number {
  let count = 0;

  while (startIndex + count < line.length && line[startIndex + count] === "`") {
    count += 1;
  }

  return count;
}

function findInlineCodeSpanEnd(line: string, openingIndex: number): number {
  const markerLength = countBackticks(line, openingIndex);
  const closingMarker = "`".repeat(markerLength);
  const closingIndex = line.indexOf(closingMarker, openingIndex + markerLength);

  return closingIndex === -1
    ? openingIndex + markerLength
    : closingIndex + markerLength;
}

function isPrecededByUnescaped(
  line: string,
  index: number,
  target: string,
): boolean {
  let count = 0;

  for (
    let cursor = index - 1;
    cursor >= 0 && line[cursor] === target;
    cursor -= 1
  ) {
    count += 1;
  }

  return count % 2 === 1;
}

function findBracketDirectiveClose(
  line: string,
  openBracketIndex: number,
): number {
  let quote: '"' | "'" | null = null;
  let index = openBracketIndex + 1;

  while (index < line.length) {
    const character = line[index]!;

    if (quote !== null) {
      if (character === "\\" && index + 1 < line.length) {
        index += 2;
        continue;
      }

      if (character === quote) {
        const rest = line.slice(index + 1);

        if (/^[ \t]*\]/u.test(rest) || NEXT_ATTRIBUTE_PATTERN.test(rest)) {
          quote = null;
        }
      }

      index += 1;
      continue;
    }

    if (
      (character === '"' || character === "'") &&
      index > openBracketIndex + 1 &&
      line[index - 1] === "="
    ) {
      quote = character;
      index += 1;
      continue;
    }

    if (character === "]") {
      return index;
    }

    index += 1;
  }

  return -1;
}

function repairBracketDirectivesInLine(
  line: string,
  names: ReadonlySet<string>,
): string | null {
  if (INDENTED_CODE_PATTERN.test(line)) return null;

  let output = "";
  let lastCopiedIndex = 0;
  let index = 0;

  while (index < line.length) {
    const character = line[index]!;

    if (character === "`") {
      index = findInlineCodeSpanEnd(line, index);
      continue;
    }

    if (character !== ":" || line[index + 1] !== ":") {
      index += 1;
      continue;
    }

    if (
      line[index + 2] === ":" ||
      (index > 0 && line[index - 1] === ":") ||
      isPrecededByUnescaped(line, index, "\\") ||
      (index > 0 && PHRASING_OPENER_CHARACTERS.has(line[index - 1]!))
    ) {
      index += 2;
      continue;
    }

    const name = DIRECTIVE_NAME_PATTERN.exec(line.slice(index + 2))?.[0];

    if (name === undefined || !names.has(name)) {
      index += 2;
      continue;
    }

    const openBracket = index + 2 + name.length;

    if (line[openBracket] !== "[") {
      index = openBracket;
      continue;
    }

    const closeIndex = findBracketDirectiveClose(line, openBracket);

    if (closeIndex === -1) {
      index = openBracket + 1;
      continue;
    }

    const afterClose = line[closeIndex + 1];

    if (afterClose === "{" || afterClose === "(") {
      index = closeIndex + 1;
      continue;
    }

    const body = line.slice(openBracket + 1, closeIndex);

    const repairedBody =
      scanAttributes(body, false, true, "]") ??
      scanAttributes(body, true, true, "]");

    if (repairedBody === null) {
      index = closeIndex + 1;
      continue;
    }

    output += line.slice(lastCopiedIndex, openBracket);
    output += `{${repairedBody}}`;
    lastCopiedIndex = closeIndex + 1;
    index = closeIndex + 1;
  }

  if (lastCopiedIndex === 0) return null;

  return output + line.slice(lastCopiedIndex);
}

function repairDirectiveLine(
  line: string,
  names: ReadonlySet<string>,
): string | null {
  const match = DIRECTIVE_LINE_PATTERN.exec(line);

  if (match !== null) {
    const [, prefix, name, body, trailing] = match;

    if (names.has(name!) && scanAttributes(body!, false) === null) {
      const repaired = scanAttributes(body!, true);

      if (repaired !== null) {
        return `${prefix}${name}{${repaired}}${trailing}`;
      }
    }
  }

  return repairBracketDirectivesInLine(line, names);
}

export function repairMessageDirectiveLines(
  markdown: string,
  names: ReadonlySet<string>,
): string {
  if (names.size === 0 || !markdown.includes("::")) {
    return markdown;
  }

  const lines = markdown.split("\n");
  let activeFence: MarkdownFence | null = null;
  let changed = false;

  for (let index = 0; index < lines.length; index += 1) {
    const rawLine = lines[index]!;
    const line = trimMarkdownLineCarriageReturn(rawLine);

    if (activeFence !== null) {
      if (isMarkdownFenceClose(line, activeFence)) activeFence = null;
      continue;
    }

    activeFence = parseMarkdownFenceStart(line);

    if (activeFence !== null) continue;
    const repaired = repairDirectiveLine(line, names);

    if (repaired === null) continue;
    lines[index] = `${repaired}${rawLine.slice(line.length)}`;
    changed = true;
  }

  return changed ? lines.join("\n") : markdown;
}
