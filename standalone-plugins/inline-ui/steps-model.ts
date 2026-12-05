import type { DirectiveAttributes } from "./block-fields";
import { containsMarkup } from "./record-fields";

export const validStepStates: ReadonlySet<string> = new Set([
  "pending",
  "queued",
  "running",
  "done",
  "waiting",
  "blocked",
  "failed",
  "unknown",
]);

const controlCharacters = /\p{Cc}/u;

function plainText(value: string, maximum: number): boolean {
  return value.length <= maximum && !controlCharacters.test(value) && !containsMarkup(value);
}

function entriesProblem(
  name: string,
  values: string[] | undefined,
  count: number,
  maximum: number,
): string | null {
  if (values === undefined) return null;

  if (values.length > count) return `there are more ${name}s than steps`;

  return values.every((value) => plainText(value, maximum))
    ? null
    : `each ${name} must be at most ${maximum} characters without markup`;
}

export function stepLabels(attributes: DirectiveAttributes): string[] | undefined {
  return (attributes.labels ?? attributes.items ?? attributes.steps)?.split("|");
}

export function stepsProblem(attributes: DirectiveAttributes): string | null {
  const label = attributes.label ?? "Steps";
  const labels = stepLabels(attributes);

  if (!label.trim() || !plainText(label, 300)) {
    return "the label must be filled, at most 300 characters and free of markup";
  }

  if (!labels) return "it needs labels";

  if (labels.length > 40) return "a step list has at most 40 steps";

  if (labels.some((value) => !value.trim() || !plainText(value, 300))) {
    return "each step label must be filled, at most 300 characters and free of markup";
  }

  const entries =
    entriesProblem("detail", attributes.details?.split("|"), labels.length, 1200) ??
    entriesProblem("ref", attributes.refs?.split("|"), labels.length, 500) ??
    entriesProblem("state", attributes.states?.split("|"), labels.length, 40);

  if (entries) return entries;

  if (attributes.asof !== undefined && !plainText(attributes.asof, 120)) {
    return "asof must be at most 120 characters without markup";
  }

  if (attributes.note !== undefined && !plainText(attributes.note, 400)) {
    return "the note must be at most 400 characters without markup";
  }

  return null;
}
