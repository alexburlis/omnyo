import { parseDirectiveAttributeBody, type DirectiveAttributes } from "./block-fields.ts";

export type RecordAttributes = DirectiveAttributes;

export type FenceParseResult =
  | { ok: true; attributes: RecordAttributes }
  | { ok: false; reason: string; attributes: RecordAttributes | null };

export interface StatusTableRow {
  label: string;
  value: string;
  tone: string | undefined;
  extraCells: readonly string[];
}

export interface StatusTableModel {
  label: string | undefined;
  note: string | undefined;
  columns: readonly string[] | undefined;
  rows: readonly StatusTableRow[];
  columnCount: number;
}

export type StatusTableParseResult =
  | { ok: true; attributes: RecordAttributes; model: StatusTableModel }
  | { ok: false; reason: string; attributes: RecordAttributes | null };

export const recordFenceLanguages = ["status-table", "file-card"] as const;

export type RecordFenceLanguage = (typeof recordFenceLanguages)[number];

const fileKinds = new Set(["file", "download", "link"]);

const controlCharacters = /\p{Cc}/u;

const htmlMarkup = new RegExp(
  [
    String.raw`<!--`,
    String.raw`<![A-Za-z]`,
    String.raw`<\?[A-Za-z]`,
    String.raw`<\/[A-Za-z][A-Za-z0-9-]*\s*>`,
    String.raw`<[A-Za-z][A-Za-z0-9-]*\s[^<>]*=[^<>]*>`,
    String.raw`<[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/>`,
    String.raw`<(?:br|hr|img|wbr)(?:\s[^<>]*)?>`,
  ].join("|"),
  "iu",
);

const codeSpan = /`[^`]*`/gu;

export function containsMarkup(value: string): boolean {
  return htmlMarkup.test(value.replace(codeSpan, ""));
}

export const webAddress = /^https?:\/\/[^\s<>]+$/u;

const localPath = /^(?![A-Za-z][A-Za-z0-9+.-]+:)[^<>]+$/u;

function plainText(value: string, maximum: number): boolean {
  return value.length <= maximum && !controlCharacters.test(value) && !containsMarkup(value);
}

function filled(value: string, maximum: number): boolean {
  return value.trim().length > 0 && plainText(value, maximum);
}

function listProblem(
  name: string,
  values: string[],
  maximum: number,
  required: boolean,
): string | null {
  const index = values.findIndex((value) =>
    required ? !filled(value, maximum) : !plainText(value, maximum),
  );

  if (index === -1) return null;

  return values[index].length > maximum
    ? `${name} ${index + 1} is longer than ${maximum} characters`
    : `${name} ${index + 1} is empty or contains markup`;
}

function statusTableProblem(attributes: RecordAttributes): string | null {
  const { label, note } = attributes;
  const columns = attributes.columns?.split("|");
  const labels = attributes.labels?.split("|");
  const values = attributes.values?.split("|");
  const details = attributes.details?.split("|");

  if (label !== undefined && !filled(label, 120)) return "the label is empty or too long";

  if (columns) {
    const problem = listProblem("Column", columns, 60, false);

    if (problem) return problem;
  }

  if (!labels || !values) return "rows need labels and values";

  if (labels.length > 60) return "a status table has at most 60 rows";

  if (values.length !== labels.length) return "each row needs exactly one value";

  if ([...labels, ...values].every((cell) => cell.trim().length === 0)) {
    return "every row is empty";
  }

  const problem =
    listProblem("Row", labels, 160, false) ?? listProblem("Value", values, 1200, false);

  if (problem) return problem;

  if (details && details.length !== labels.length) return "each row needs exactly one detail";

  if (details) {
    const detailProblem = listProblem("Detail", details, 500, false);

    if (detailProblem) return detailProblem;
  }

  if (note !== undefined && !plainText(note, 400)) return "the note is too long or contains markup";

  return null;
}

function rowsFromReadingOrder(attributes: RecordAttributes): RecordAttributes {
  const labels = attributes.labels?.split("|");
  const values = attributes.values?.split("|");

  if (!labels || !values || labels.length % values.length !== 0) return attributes;
  const width = labels.length / values.length;

  if (width !== 2 && width !== 3) return attributes;
  const details = attributes.details?.split("|");
  const rows = values.map((_, row) => labels.slice(row * width, (row + 1) * width));

  const proven = rows.every(
    ([, value, detail], row) =>
      value.trim() === values[row].trim() &&
      (detail === undefined || details === undefined || detail.trim() === details[row]?.trim()),
  );

  if (!proven) return attributes;
  const rowLabels = rows.map(([label]) => label).join("|");

  return width === 3 && details === undefined
    ? { ...attributes, labels: rowLabels, details: rows.map(([, , detail]) => detail).join("|") }
    : { ...attributes, labels: rowLabels };
}

function tolerateStatusTable(attributes: RecordAttributes): RecordAttributes {
  const rowCount = attributes.labels?.split("|").length;

  if (rowCount === undefined) return attributes;
  const { tones, columns, details, ...rest } = attributes;
  const table = Object.entries(rest);
  const columnCount = columns?.split("|").length;
  const detailList = details?.split("|");

  if (tones !== undefined && tones.split("|").length === rowCount) table.push(["tones", tones]);

  if (columns !== undefined && (columnCount === 2 || columnCount === 3)) {
    table.push(["columns", columns]);
  }

  if (detailList !== undefined) {
    const padding = Array<string>(Math.max(0, rowCount - detailList.length)).fill("");

    table.push(["details", [...detailList, ...padding].join("|")]);
  }

  return Object.fromEntries(table);
}

function splitRowCells(segment: string): string[] {
  const trimmed = segment.trim();

  if (trimmed.startsWith("|") && trimmed.endsWith("|") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).split("|");
  }

  return segment.split("|");
}

function parseRowsField(rowsValue: string, expectedColumnCount: number | null): string[][] {
  const multiline = rowsValue.includes("\n");
  const rawSegments = multiline ? rowsValue.split(/\r?\n/u) : rowsValue.split(";");
  const segments: string[] = [];

  for (const segment of rawSegments) {
    if (segment.trim().length > 0) segments.push(segment);
  }

  const parsedRows: string[][] = [];

  for (const segment of segments) {
    const cells = splitRowCells(segment);
    const previous = parsedRows.at(-1);

    const shouldMerge =
      !multiline &&
      previous !== undefined &&
      (cells.length === 1 ||
        (expectedColumnCount !== null &&
          previous.length < expectedColumnCount &&
          previous.length + cells.length - 1 <= expectedColumnCount));

    if (shouldMerge && previous !== undefined) {
      previous[previous.length - 1] = `${previous[previous.length - 1]};${cells[0] ?? ""}`;
      previous.push(...cells.slice(1));
      continue;
    }

    parsedRows.push([...cells]);
  }

  return parsedRows.map((row) => row.map((cell) => cell.trim()));
}

function parseRowOrientedStatusTable(attributes: RecordAttributes): StatusTableParseResult {
  const { label, note, rows: rowsValue } = attributes;

  if (label !== undefined && !filled(label, 120)) {
    return { ok: false, reason: "the label is empty or too long", attributes };
  }

  if (note !== undefined && !plainText(note, 400)) {
    return { ok: false, reason: "the note is too long or contains markup", attributes };
  }

  const rawColumns = attributes.columns?.split("|").map((column) => column.trim());

  const expectedColumnCount =
    rawColumns !== undefined && rawColumns.length >= 2 && rawColumns.length <= 8
      ? rawColumns.length
      : null;

  const rawRows = parseRowsField(rowsValue ?? "", expectedColumnCount);

  if (rawRows.length === 0) {
    return { ok: false, reason: "the table has no rows", attributes };
  }

  if (rawRows.length > 60) {
    return { ok: false, reason: "a status table has at most 60 rows", attributes };
  }

  const width = Math.max(...rawRows.map((row) => row.length));

  if (width < 2) {
    return { ok: false, reason: "rows need labels and values", attributes };
  }

  if (width > 8) {
    return { ok: false, reason: "a status table has at most 8 columns", attributes };
  }

  const columns = rawColumns !== undefined && rawColumns.length === width ? rawColumns : undefined;

  if (columns !== undefined) {
    const columnProblem = listProblem("Column", columns, 60, false);

    if (columnProblem) return { ok: false, reason: columnProblem, attributes };
  }

  const paddedRows = rawRows.map((row) =>
    row.length >= width ? row : [...row, ...Array<string>(width - row.length).fill("")],
  );

  if (paddedRows.every((row) => row.every((cell) => cell.length === 0))) {
    return { ok: false, reason: "every row is empty", attributes };
  }

  const explicitTones = attributes.tones?.split("|").map((tone) => tone.trim());

  const hasExplicitTones =
    explicitTones !== undefined && explicitTones.length === paddedRows.length;

  const splitValues = paddedRows.map((row) => splitTone(row[1] ?? ""));

  const hasSplitTones = !hasExplicitTones && splitValues.some(([, tone]) => tone !== "neutral");

  const rowLabels = paddedRows.map((row) => row[0] ?? "");
  const rowValues = splitValues.map(([value]) => value);

  const rowProblem =
    listProblem("Row", rowLabels, 160, false) ?? listProblem("Value", rowValues, 1200, false);

  if (rowProblem) return { ok: false, reason: rowProblem, attributes };

  for (let colIndex = 2; colIndex < width; colIndex += 1) {
    const extraProblem = listProblem(
      "Detail",
      paddedRows.map((row) => row[colIndex] ?? ""),
      500,
      false,
    );

    if (extraProblem) return { ok: false, reason: extraProblem, attributes };
  }

  const tones = hasExplicitTones
    ? explicitTones
    : hasSplitTones
      ? splitValues.map(([, tone]) => tone)
      : undefined;

  const normalized: Record<string, string> = {};

  if (label !== undefined) normalized.label = label;

  if (columns !== undefined) normalized.columns = columns.join("|");

  if (width <= 3) {
    normalized.labels = rowLabels.join("|");
    normalized.values = rowValues.join("|");

    if (width === 3) {
      normalized.details = paddedRows.map((row) => row[2] ?? "").join("|");
    }
  } else if (rowsValue !== undefined) {
    normalized.rows = rowsValue;
  }

  if (tones !== undefined) normalized.tones = tones.join("|");

  if (note !== undefined) normalized.note = note;

  const rows: StatusTableRow[] = paddedRows.map((row, index) => ({
    label: rowLabels[index] ?? "",
    value: rowValues[index] ?? "",
    tone: tones?.[index],
    extraCells: row.slice(2),
  }));

  return {
    ok: true,
    attributes: normalized,
    model: {
      label: label?.trim() || undefined,
      note: note?.trim() || undefined,
      columns,
      rows,
      columnCount: width,
    },
  };
}

export function parseStatusTable(attributes: RecordAttributes): StatusTableParseResult {
  if (
    attributes.labels === undefined &&
    attributes.values === undefined &&
    attributes.rows !== undefined
  ) {
    return parseRowOrientedStatusTable(attributes);
  }

  const table = tolerateStatusTable(rowsFromReadingOrder(attributes));
  const problem = statusTableProblem(table);

  if (problem) return { ok: false, reason: problem, attributes: table };

  const labels = table.labels?.split("|") ?? [];
  const values = table.values?.split("|") ?? [];
  const tones = table.tones?.split("|");
  const details = table.details?.split("|");
  const columns = table.columns?.split("|").map((column) => column.trim());
  const columnCount = columns?.length === 3 ? 3 : 2;

  const rows: StatusTableRow[] = labels.map((rowLabel, index) => ({
    label: rowLabel.trim(),
    value: (values[index] ?? "").trim(),
    tone: tones?.[index],
    extraCells: details !== undefined ? [(details[index] ?? "").trim()] : [],
  }));

  return {
    ok: true,
    attributes: table,
    model: {
      label: table.label?.trim() || undefined,
      note: table.note?.trim() || undefined,
      columns,
      rows,
      columnCount,
    },
  };
}

export function readStatusTable(attributes: RecordAttributes): FenceParseResult {
  const parsed = parseStatusTable(attributes);

  return parsed.ok
    ? { ok: true, attributes: parsed.attributes }
    : { ok: false, reason: parsed.reason, attributes: parsed.attributes };
}

function fileName(href: string): string {
  const name = href
    .replace(/[?#].*$/u, "")
    .replace(/\/+$/u, "")
    .split("/")
    .pop();

  return name?.trim() || href;
}

function tolerateFileCard(attributes: RecordAttributes): RecordAttributes {
  const href = attributes.href?.trim();
  const kind = attributes.kind?.trim().toLowerCase();
  const card = Object.entries(attributes);

  if (href && !attributes.title?.trim()) card.push(["title", fileName(href)]);

  if (kind !== undefined) card.push(["kind", fileKinds.has(kind) ? kind : "file"]);

  return Object.fromEntries(card);
}

function fileCardProblem(attributes: RecordAttributes): string | null {
  const { title, meta } = attributes;
  const href = attributes.href?.trim();
  const kind = attributes.kind ?? "file";

  if (title === undefined || !filled(title, 160) || /[<>]/u.test(title)) {
    return "the title is missing, too long or contains markup";
  }

  if (!href) return "the path or link is missing";

  if (
    href.length > 2000 ||
    controlCharacters.test(href) ||
    !(webAddress.test(href) || localPath.test(href))
  ) {
    return "the path or link is not a file path or web address";
  }

  if (meta !== undefined && !plainText(meta, 400))
    return "the meta line is too long or contains markup";

  if (!fileKinds.has(kind)) return `unknown kind "${kind}"`;

  return null;
}

export function parseFileCard(attributes: RecordAttributes): FenceParseResult {
  const { path, summary, description, subtitle, ...canonical } = attributes;
  const entries = Object.entries(canonical);

  if (path !== undefined && !canonical.href?.trim()) entries.push(["href", path]);

  const aliasMeta = summary ?? description ?? subtitle;

  if (aliasMeta !== undefined && !canonical.meta?.trim()) entries.push(["meta", aliasMeta]);

  const normalized = tolerateFileCard(Object.fromEntries(entries));
  const problem = fileCardProblem(normalized);

  return problem
    ? { ok: false, reason: problem, attributes: normalized }
    : { ok: true, attributes: normalized };
}

const directiveLine = /^::([a-z][a-z-]*)(?:\{(.*)\}|\[(.*)\])$/u;

const fieldLine = /^([A-Za-z][\w-]*)\s*:\s*(.*)$/u;

function unquote(value: string): string {
  return value.length >= 2 && value.startsWith('"') && value.endsWith('"')
    ? value.slice(1, -1)
    : value;
}

function parseFieldLines(lines: string[]): FenceParseResult {
  const attributes: Record<string, string> = {};

  for (const line of lines) {
    const match = fieldLine.exec(line);

    if (!match) return rejected(`"${line}" is not a "field: value" line`);
    attributes[match[1]] = unquote(match[2].trim());
  }

  return { ok: true, attributes };
}

const toneMarks: ReadonlyArray<readonly [string, string]> = [
  ["✅", "positive"],
  ["✔️", "positive"],
  ["❌", "negative"],
  ["⚠️", "warning"],
  ["⚠", "warning"],
];

function tableCells(line: string): string[] | null {
  if (!line.startsWith("|") || !line.endsWith("|") || line.length < 2) return null;

  return line
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function splitTone(value: string): [string, string] {
  const mark = toneMarks.find(([symbol]) => value.startsWith(symbol));

  return mark ? [value.slice(mark[0].length).trim(), mark[1]] : [value, "neutral"];
}

type StatusTableFields = {
  columns?: string;
  labels: string;
  values: string;
  tones?: string;
  details?: string;
};

function rejected(reason: string): FenceParseResult {
  return { ok: false, reason, attributes: null };
}

const dividerCell = /^:?-+:?$/u;

function threeCells(cells: string[]): [string, string, string] {
  return [cells[0] ?? "", cells[1] ?? "", cells.slice(2).filter(Boolean).join(" · ")];
}

function parsePipeTable(lines: string[]): FenceParseResult {
  const rows: string[][] = [];

  for (const line of lines) {
    const cells = tableCells(line);

    if (!cells) return rejected(`"${line}" is not a table row`);
    rows.push(cells);
  }

  const headed = rows.length > 1 && rows[1].every((cell) => dividerCell.test(cell));
  const header = headed ? threeCells(rows[0]) : null;
  const body = (headed ? rows.slice(2) : rows).map(threeCells);

  if (body.length === 0) return rejected("the table has no rows");
  const hasDetails = (header !== null && header[2] !== "") || body.some(([, , detail]) => detail);
  const values = body.map((row) => splitTone(row[1]));
  const labels = body.map((row) => row[0]).join("|");
  const joinedValues = values.map(([value]) => value).join("|");
  const attributes: StatusTableFields = { labels, values: joinedValues };

  if (header) attributes.columns = (hasDetails ? header : header.slice(0, 2)).join("|");

  if (values.some(([, tone]) => tone !== "neutral")) {
    attributes.tones = values.map(([, tone]) => tone).join("|");
  }

  if (hasDetails) attributes.details = body.map((row) => row[2]).join("|");

  return { ok: true, attributes };
}

function parseFenceAttributes(language: RecordFenceLanguage, code: string): FenceParseResult {
  const lines = code
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return rejected("the block is empty");

  if (lines[0].startsWith("::")) {
    const match = lines.length === 1 ? directiveLine.exec(lines[0]) : null;

    if (!match) return rejected(`expected one ::${language}{…} line`);

    if (match[1] !== language) return rejected(`found ::${match[1]} inside a ${language} block`);
    const isBracket = match[2] === undefined;
    const body = match[2] ?? match[3] ?? "";
    const attributes = parseDirectiveAttributeBody(body, isBracket);

    return attributes
      ? { ok: true, attributes }
      : rejected('attributes must be written as name="value"');
  }

  if (lines[0].startsWith("|")) {
    return language === "status-table"
      ? parsePipeTable(lines)
      : rejected("a file card is written as field: value lines");
  }

  return parseFieldLines(lines);
}

export function parseRecordFence(language: RecordFenceLanguage, code: string): FenceParseResult {
  const parsed = parseFenceAttributes(language, code);

  if (!parsed.ok) return parsed;

  return language === "file-card"
    ? parseFileCard(parsed.attributes)
    : readStatusTable(parsed.attributes);
}
