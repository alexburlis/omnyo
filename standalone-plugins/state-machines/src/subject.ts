import { z } from "zod";
import { isJsonObject, type JsonObject } from "./contracts/definition.js";

/** Semantic subject identity extracted from an invocation context. */
export interface InvocationSubject {
  key: string;
  label: string;
  title: string | null;
}

const nonEmptyTextSchema = z.string().trim().min(1);

const positiveIntSchema = z.number().int().positive();

function readText(object: JsonObject | null, key: string): string | null {
  if (!object) return null;

  const parsed = nonEmptyTextSchema.safeParse(object[key]);

  return parsed.success ? parsed.data : null;
}

function readObject(object: JsonObject, key: string): JsonObject | null {
  const value = object[key];

  return isJsonObject(value) ? value : null;
}

function readPrLabel(context: JsonObject, nestedPr: JsonObject | null): string | null {
  const raw = context.prNumber ?? nestedPr?.number;
  const num = positiveIntSchema.safeParse(raw);

  if (num.success) return `#${num.data}`;

  const text = nonEmptyTextSchema.safeParse(raw);

  if (text.success) {
    const cleaned = text.data.replace(/^#/, "");

    if (/^\d+$/.test(cleaned) && Number(cleaned) > 0) return `#${cleaned}`;
  }

  return null;
}

function singleLine(text: string | null, max = 140): string | null {
  if (!text) return null;

  const normalized = text.replace(/\s+/g, " ").trim();

  if (!normalized) return null;

  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized;
}

/** Extracts a semantic issue/PR/task subject from invocation context, if present. */
export function extractContextSubject(context: JsonObject): InvocationSubject | null {
  const nestedIssue = readObject(context, "issue");
  const nestedPr = readObject(context, "pr");
  const nestedTask = readObject(context, "task");
  const nestedEvent = readObject(context, "event");

  const shortId =
    readText(context, "shortId") ??
    readText(nestedIssue, "shortId") ??
    readText(nestedTask, "shortId") ??
    readText(context, "taskKey");

  const prLabel = readPrLabel(context, nestedPr);

  const issueKey =
    readText(context, "issueKey") ?? readText(nestedIssue, "key") ?? readText(nestedTask, "key");

  const directSubject =
    readText(context, "subject") ?? readText(context, "target") ?? readText(nestedEvent, "subject");

  const title = singleLine(
    readText(context, "issueTitle") ??
      readText(nestedIssue, "title") ??
      readText(context, "prTitle") ??
      readText(nestedPr, "title") ??
      readText(context, "eventTitle") ??
      readText(nestedEvent, "title") ??
      readText(context, "title") ??
      readText(context, "summary"),
  );

  const repo = readText(context, "githubRepository");
  const runId = readText(context, "runId");

  const label = shortId ?? prLabel ?? issueKey ?? directSubject ?? title ?? repo ?? runId ?? null;

  if (!label) return null;

  const key = runId ?? shortId ?? prLabel ?? issueKey ?? directSubject ?? title ?? label;

  return {
    key,
    label,
    title: title && title !== label ? title : null,
  };
}

/** Extracts a cycle grouping subject, falling back to the entry id when unkeyed. */
export function extractInvocationSubject(
  context: JsonObject,
  fallbackEntryId: string,
): InvocationSubject {
  return (
    extractContextSubject(context) ?? {
      key: fallbackEntryId,
      label: fallbackEntryId,
      title: null,
    }
  );
}

/** Formats a step chat title with semantic subject and attempt number when retried. */
export function formatStepThreadTitle(
  stateTitle: string,
  subject: Pick<InvocationSubject, "label"> | null,
  attempt: number,
  fallbackSuffix?: string,
): string {
  const base = subject?.label
    ? `${subject.label} · ${stateTitle}`
    : fallbackSuffix
      ? `${stateTitle} · ${fallbackSuffix}`
      : stateTitle;

  return attempt > 1 && subject !== null
    ? `${base} · try ${attempt}`
    : attempt > 1 && !fallbackSuffix
      ? `${base} · try ${attempt}`
      : base;
}
