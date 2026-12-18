import { sliceUtf16Head } from "@omnyo/domain/text-utils";
import { plural } from "./format-helpers.js";
import {
  hasTimelineExplorationIntent,
  timelineRowActivityIntents,
} from "./timeline-activity-intents.js";
import { previewActivityDisplayUrl } from "./timeline-activity.js";
import { fileNameFromPath } from "./timeline-path-display.js";
import type {
  ThreadTimelineViewRow,
  TimelineWorkSummaryChild,
} from "./timeline-view.js";

const REASONING_PREVIEW_MAX_CHARS = 90;

const WORK_ITEM_PREVIEW_MAX_CHARS = 32;

const WORK_SUMMARY_PREVIEW_MAX_CHARS = 88;

function truncateWithEllipsis(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;

  return `${sliceUtf16Head(text, maxChars - 1).trimEnd()}…`;
}

function stripMarkdownLinkDestinations(text: string): string {
  const parts: string[] = [];
  let cursor = 0;
  let start = text.indexOf("[");

  while (start !== -1) {
    const labelEnd = text.indexOf("]", start + 1);

    if (labelEnd === -1) break;

    if (labelEnd > start + 1 && text[labelEnd + 1] === "(") {
      const linkEnd = text.indexOf(")", labelEnd + 2);

      if (linkEnd === -1) break;

      parts.push(text.slice(cursor, start), text.slice(start + 1, labelEnd));
      cursor = linkEnd + 1;
      start = text.indexOf("[", cursor);
    } else {
      start = text.indexOf("[", labelEnd + 1);
    }
  }

  return parts.length === 0 ? text : parts.join("") + text.slice(cursor);
}

function cleanSingleLine(text: string): string {
  return stripMarkdownLinkDestinations(text)
    .replace(/[`*_]+/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
}

export function buildReasoningPreviewSnippet(
  detail: string | null | undefined,
): string | null {
  if (detail === null || detail === undefined) return null;

  for (const rawLine of detail.split(/\r?\n/u)) {
    const cleaned = cleanSingleLine(
      rawLine.replace(/^\s*(?:#+|>+|[-*+]|\d+\.)\s+/u, ""),
    );

    if (cleaned.length > 0) {
      return truncateWithEllipsis(cleaned, REASONING_PREVIEW_MAX_CHARS);
    }
  }

  return null;
}

function commandPreviewLabel(command: string, title?: string | null): string {
  const cleaned = cleanSingleLine(command);

  if (cleaned.length > 0) {
    return truncateWithEllipsis(cleaned, WORK_ITEM_PREVIEW_MAX_CHARS);
  }

  const fallback = title ? cleanSingleLine(title) : "";

  return fallback.length > 0
    ? truncateWithEllipsis(fallback, WORK_ITEM_PREVIEW_MAX_CHARS)
    : "command";
}

function workChildPreviewEntries(child: TimelineWorkSummaryChild): {
  labels: string[];
  fileOnly: boolean;
} {
  if (child.kind === "system") {
    return { labels: [], fileOnly: true };
  }

  switch (child.workKind) {
    case "file-read":
    case "image-view":
      return { labels: [fileNameFromPath(child.path)], fileOnly: true };
    case "file-change":
      return {
        labels: [fileNameFromPath(child.change.movePath ?? child.change.path)],
        fileOnly: true,
      };
    case "command": {
      if (hasTimelineExplorationIntent(child)) {
        const intentLabels: string[] = [];

        for (const intent of timelineRowActivityIntents(child)) {
          switch (intent.type) {
            case "read":
              if (intent.path) {
                intentLabels.push(fileNameFromPath(intent.path));
              }

              break;
            case "list_files":
              intentLabels.push(
                intent.path ? fileNameFromPath(intent.path) : "files",
              );
              break;
            case "search":
              if (intent.query) {
                intentLabels.push(
                  truncateWithEllipsis(
                    cleanSingleLine(intent.query),
                    WORK_ITEM_PREVIEW_MAX_CHARS,
                  ),
                );
              }

              break;
            case "unknown":
              break;
          }
        }

        const nonEmpty = intentLabels.filter((value) => value.length > 0);

        if (nonEmpty.length > 0) {
          return { labels: nonEmpty, fileOnly: true };
        }
      }

      return {
        labels: [commandPreviewLabel(child.command, child.presentation?.title)],
        fileOnly: false,
      };
    }

    case "search": {
      const cleaned = cleanSingleLine(child.query);

      return {
        labels: cleaned.length > 0 ? [truncateWithEllipsis(cleaned, 32)] : [],
        fileOnly: false,
      };
    }

    case "web-search": {
      const first = child.queries[0] ? cleanSingleLine(child.queries[0]) : "";

      return {
        labels: first.length > 0 ? [truncateWithEllipsis(first, 32)] : [],
        fileOnly: false,
      };
    }

    case "web-fetch":
      return {
        labels: [
          truncateWithEllipsis(previewActivityDisplayUrl(child.url), 36),
        ],
        fileOnly: false,
      };
    case "tool": {
      const raw = cleanSingleLine(child.presentation?.title ?? child.toolName);

      return {
        labels: raw.length > 0 ? [truncateWithEllipsis(raw, 32)] : [],
        fileOnly: false,
      };
    }

    case "delegation": {
      const raw = cleanSingleLine(
        child.description ?? child.subagentType ?? "subagent",
      );

      return {
        labels: raw.length > 0 ? [truncateWithEllipsis(raw, 32)] : [],
        fileOnly: false,
      };
    }

    case "image-generation": {
      const raw = child.prompt ? cleanSingleLine(child.prompt) : "";

      return {
        labels: raw.length > 0 ? [truncateWithEllipsis(raw, 32)] : [],
        fileOnly: false,
      };
    }

    case "plan-steps":
    case "extension": {
      const raw = child.presentation?.title
        ? cleanSingleLine(child.presentation.title)
        : "";

      return {
        labels: raw.length > 0 ? [truncateWithEllipsis(raw, 32)] : [],
        fileOnly: false,
      };
    }

    case "workflow":
    case "approval":
    case "question":
    case "form":
      return { labels: [], fileOnly: false };
  }
}

export function buildWorkSummaryPreview(
  children: readonly TimelineWorkSummaryChild[],
): string | null {
  const uniqueLabels: string[] = [];
  const seen = new Set<string>();
  let allFiles = true;

  for (const child of children) {
    const { labels, fileOnly } = workChildPreviewEntries(child);

    if (labels.length === 0) continue;

    if (!fileOnly) allFiles = false;

    for (const label of labels) {
      if (label.length === 0 || seen.has(label)) continue;
      seen.add(label);
      uniqueLabels.push(label);
    }
  }

  if (uniqueLabels.length === 0) return null;

  const separator = allFiles ? ", " : " · ";
  const head = uniqueLabels.slice(0, 3).join(separator);

  const summary =
    uniqueLabels.length > 3 ? `${head} +${uniqueLabels.length - 3}` : head;

  return truncateWithEllipsis(summary, WORK_SUMMARY_PREVIEW_MAX_CHARS);
}

export interface MiddleFoldSummary {
  count: number;
  breakdown: string;
  label: string;
}

export function summarizeMiddleFoldedRows(
  rows: readonly ThreadTimelineViewRow[],
): MiddleFoldSummary {
  const counts = {
    reads: 0,
    searches: 0,
    edits: 0,
    commands: 0,
    thoughts: 0,
    tasks: 0,
  };

  function tallyRow(row: ThreadTimelineViewRow | TimelineWorkSummaryChild) {
    switch (row.kind) {
      case "bundle-summary":
      case "step-summary":
        for (const child of row.children) {
          tallyRow(child);
        }

        return;
      case "system":
        if (
          row.systemKind === "operation" &&
          row.operationKind === "reasoning"
        ) {
          counts.thoughts += 1;
        } else {
          counts.tasks += 1;
        }

        return;
      case "work":
        switch (row.workKind) {
          case "file-read":
          case "image-view":
            counts.reads += 1;

            return;
          case "search":
          case "web-search":
          case "web-fetch":
            counts.searches += 1;

            return;
          case "file-change":
            counts.edits += 1;

            return;
          case "command":
            if (hasTimelineExplorationIntent(row)) {
              const hasSearch = timelineRowActivityIntents(row).some(
                (intent) => intent.type === "search",
              );

              if (hasSearch) {
                counts.searches += 1;
              } else {
                counts.reads += 1;
              }
            } else {
              counts.commands += 1;
            }

            return;
          case "tool":
          case "delegation":
          case "extension":
          case "plan-steps":
          case "workflow":
          case "approval":
          case "question":
          case "form":
          case "image-generation":
            counts.tasks += 1;

            return;
        }

      case "conversation":
      case "turn":
        return;
    }
  }

  for (const row of rows) {
    tallyRow(row);
  }

  const total =
    counts.reads +
    counts.searches +
    counts.edits +
    counts.commands +
    counts.thoughts +
    counts.tasks;

  const count = total > 0 ? total : rows.length;

  const parts: string[] = [];

  if (counts.reads > 0) parts.push(plural(counts.reads, "read"));

  if (counts.searches > 0) {
    parts.push(plural(counts.searches, "search", "searches"));
  }

  if (counts.edits > 0) parts.push(plural(counts.edits, "edit"));

  if (counts.commands > 0) parts.push(plural(counts.commands, "command"));

  if (counts.thoughts > 0) parts.push(plural(counts.thoughts, "thought"));

  if (counts.tasks > 0) parts.push(plural(counts.tasks, "task"));

  const breakdown = parts.join(", ");

  return {
    count,
    breakdown,
    label:
      breakdown.length > 0
        ? `… ${count} more actions (${breakdown}) …`
        : `… ${count} more actions …`,
  };
}
