import type { DirectiveAttributes } from "./block-fields";
import { containsMarkup } from "./record-fields";

export interface ComparisonSeries {
  name: string;
  values: number[];
  valueTexts: string[];
}

export interface ComparisonData {
  label: string;
  labels: string[];
  unit: string;
  note: string;
  series: ComparisonSeries[];
}

const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

function validText(value: string, limit: number): boolean {
  return (
    value.length <= limit &&
    !containsMarkup(value) &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);

      return code < 32 || (code >= 127 && code <= 159);
    })
  );
}

function text(value: string, limit: number, required = false): string | null {
  if (!validText(value, limit)) return null;
  const trimmed = value.trim();

  return required && trimmed.length === 0 ? null : trimmed;
}

function values(source: string, count: number): string[] | null {
  const parts = source.split(source.includes(",") ? "," : "|");

  if (parts.length !== count) return null;
  const valueTexts = parts.map((part) => part.trim());

  if (
    parts.some((part) => part.length > 100) ||
    valueTexts.some((value) => {
      const number = Number(value);

      return (
        !decimal.test(value) ||
        !Number.isFinite(number) ||
        Math.abs(number) > 1e12 ||
        (number === 0 && /[1-9]/u.test(value.split(/[eE]/u)[0]))
      );
    })
  ) {
    return null;
  }

  return valueTexts;
}

export type ComparisonParseResult =
  | { ok: true; data: ComparisonData }
  | { ok: false; reason: string };

function failed(reason: string): ComparisonParseResult {
  return { ok: false, reason };
}

const valuesReason = "needs one finite decimal per category, within ±1e12";

export function parseComparison(attributes: DirectiveAttributes): ComparisonParseResult {
  if (attributes.labels === undefined || attributes.values === undefined) {
    return failed("it needs labels and values");
  }

  const labelParts = attributes.labels.split("|");

  if (labelParts.length > 30) return failed("a comparison has at most 30 categories");
  const labels: string[] = [];

  for (const [index, part] of labelParts.entries()) {
    const label = text(part, 120, true);

    if (label === null) {
      return failed(`category ${index + 1} must be filled, at most 120 characters`);
    }

    labels.push(label);
  }

  const label = text(attributes.label ?? "Comparison", 120, true);
  const unit = text(attributes.unit ?? "", 40);
  const note = text(attributes.note ?? "", 400);
  const firstName = text(attributes.series ?? "Values", 40, true);
  const firstValues = values(attributes.values, labels.length);

  if (label === null) return failed("the label must be filled, at most 120 characters");

  if (unit === null) return failed("the unit must be at most 40 characters");

  if (note === null) return failed("the note must be at most 400 characters");

  if (firstName === null) return failed("the series name must be filled, at most 40 characters");

  if (!firstValues) return failed(`values ${valuesReason}`);

  const series: ComparisonSeries[] = [
    { name: firstName, values: firstValues.map(Number), valueTexts: firstValues },
  ];

  if (attributes.values2 !== undefined) {
    const namedSecond = text(attributes.series2 ?? "Second", 40, true);
    const secondName = namedSecond === firstName ? `${namedSecond} (2)` : namedSecond;
    const secondValues = values(attributes.values2, labels.length);

    if (secondName === null) return failed("series2 must be filled, at most 40 characters");

    if (!secondValues) return failed(`values2 ${valuesReason}`);
    series.push({
      name: secondName,
      values: secondValues.map(Number),
      valueTexts: secondValues,
    });
  }

  return { ok: true, data: { label, labels, unit, note, series } };
}
