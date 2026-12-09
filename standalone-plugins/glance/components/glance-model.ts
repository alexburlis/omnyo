import type { CardDiff, CardPhase } from "../contract";
import { cleanOverviewText } from "./overview";
import type { PresentationStatus } from "./presentation";
import { statusLabels } from "./shared";

export type GlanceKind =
  | "failed"
  | "needs-you"
  | "blocked"
  | "working"
  | "waiting"
  | "ready-to-archive"
  | "done"
  | "idle";

export type GlanceStep = 1 | 2 | 3 | 4;

export interface GlanceDisplay {
  kind: GlanceKind;
  statusWord: string;
  line: string;
  step: GlanceStep | null;
  phaseLabel: string | null;
  complete: boolean;
}

export interface GlanceDisplayInput {
  status: PresentationStatus;
  phase: CardPhase | null;
  headline: string;
  sidebarSummary: string | null;
  goal: string | null;
  blocker: string | null;
  next: string | null;
  workReason: string | null;
  threadTitle: string | null;
  readyToArchive: boolean;
}

export function resolveGlanceKind(status: PresentationStatus, readyToArchive: boolean): GlanceKind {
  switch (status) {
    case "failed":
      return "failed";
    case "needs-you":
      return "needs-you";
    case "blocked":
      return "blocked";
    case "working":
      return "working";
    case "waiting":
      return "waiting";
    case "done":
    case "finished":
      return readyToArchive ? "ready-to-archive" : "done";
    case "open":
    case "idle":
    case "unknown":
      return readyToArchive ? "ready-to-archive" : "idle";
  }
}

export interface PhaseProgress {
  step: GlanceStep | null;
  phaseLabel: string | null;
  complete: boolean;
}

export function phaseStep(phase: CardPhase | null): PhaseProgress {
  switch (phase) {
    case "investigate":
      return { step: 1, phaseLabel: "Investigate", complete: false };
    case "build":
      return { step: 2, phaseLabel: "Build", complete: false };
    case "test":
      return { step: 3, phaseLabel: "Test", complete: false };
    case "ship":
      return { step: 4, phaseLabel: "Ship", complete: false };
    case "done":
      return { step: 4, phaseLabel: "Done", complete: true };
    case null:
      return { step: null, phaseLabel: null, complete: false };
  }
}

function firstNonEmpty(...values: Array<string | null | undefined>): string | null {
  for (const value of values) {
    const cleaned = cleanOverviewText(value);

    if (cleaned !== null) return cleaned;
  }

  return null;
}

export function resolveGlanceDisplay(input: GlanceDisplayInput): GlanceDisplay {
  const kind = resolveGlanceKind(input.status, input.readyToArchive);
  const progress = phaseStep(input.phase);

  const line =
    kind === "done" || kind === "ready-to-archive"
      ? (firstNonEmpty(input.sidebarSummary, input.headline, input.goal, input.threadTitle) ??
        statusLabels[input.status])
      : kind === "failed"
        ? (firstNonEmpty(input.headline, input.workReason, input.goal, input.threadTitle) ??
          statusLabels[input.status])
        : (firstNonEmpty(
            input.headline,
            input.blocker,
            input.next,
            input.goal,
            input.threadTitle,
          ) ?? statusLabels[input.status]);

  return {
    kind,
    statusWord: kind === "ready-to-archive" ? "Ready to archive" : statusLabels[input.status],
    line,
    step: progress.step,
    phaseLabel: progress.phaseLabel,
    complete: progress.complete,
  };
}

const METRIC_VALUE_PATTERN =
  /^[+\-\u2212~<>≈$€£¥]?\s*\d[\d,.]*(?:\s*(?:%|s|ms|min|h|d|x|×|k|m|b|kb|mb|gb|px|pt|fps))?(?:\s*\/\s*\d[\d,.]*)?$/iu;

export function isWideFactValue(value: string): boolean {
  const trimmed = value.trim();

  if (trimmed.length > 12) return true;

  if (METRIC_VALUE_PATTERN.test(trimmed)) return false;

  return /[,.;:]/u.test(trimmed);
}

export function changedFields(diff: CardDiff | null): ReadonlySet<string> {
  if (diff === null || diff.changes.length === 0) return new Set();

  const fields = new Set<string>();

  for (const change of diff.changes) {
    fields.add(change.field);
  }

  return fields;
}

export type DeliverableIconName = "GitPullRequest" | "Images" | "Code" | "FileText" | "Globe";

const PR_URL_PATTERN = /(?:\/pull\/\d+|\/merge_requests\/\d+)/iu;

const IMAGE_EXT_PATTERN = /\.(?:png|jpe?g|gif|webp|svg|avif|ico|heic)(?:[?#].*)?$/iu;

const CODE_EXT_PATTERN =
  /\.(?:ts|tsx|js|jsx|mjs|cjs|py|rs|go|swift|kt|java|c|cpp|h|hpp|css|scss|html|json|yaml|yml|toml|sh|sql)(?:[?#].*)?$/iu;

const HTTP_URL_PATTERN = /^https?:\/\//iu;

export function deliverableIconName(href: string): DeliverableIconName {
  if (PR_URL_PATTERN.test(href)) return "GitPullRequest";

  if (IMAGE_EXT_PATTERN.test(href)) return "Images";

  if (CODE_EXT_PATTERN.test(href)) return "Code";

  if (HTTP_URL_PATTERN.test(href)) return "Globe";

  return "FileText";
}
