import type { CardDiff } from "../contract";
import { cleanOverviewText } from "./overview";
import type { LoadedCard, WorkCard } from "./chat-card";
import { isStatusOnly, type PresentationStatus } from "./presentation";
import { phaseLabels, readyLabel, statusLabels } from "./shared";

export type GlanceKind =
  | "failed"
  | "needs-you"
  | "blocked"
  | "working"
  | "waiting"
  | "ready-to-archive"
  | "done"
  | "idle";

export interface GlanceDisplay {
  kind: GlanceKind;
  statusWord: string;
  line: string;
  heading: string;
  headline: string | null;
  next: string | null;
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
    case "unassessed":
    case "open":
      return "idle";
    case "idle":
    case "unknown":
      return readyToArchive ? "ready-to-archive" : "idle";
  }
}

export function resolveGlanceDisplay(
  source: LoadedCard | WorkCard,
  readyToArchive = false,
): GlanceDisplay {
  const { status, headline: raw, next: action, lastReported } = source.presentation;
  const kind = resolveGlanceKind(status, readyToArchive);
  const card = source.kind === "card" ? source.view.card : null;
  const statusWord = kind === "ready-to-archive" ? readyLabel : statusLabels[status];

  const phase =
    kind === "working" &&
    card?.status === "working" &&
    source.kind === "card" &&
    !source.stale &&
    source.view.staleSince === null &&
    lastReported === null
      ? card.phase
      : null;

  const heading = phase && phase !== "done" ? phaseLabels[phase] : statusLabels[status];
  const text = cleanOverviewText(raw);

  const headline =
    text && text !== heading && text !== statusWord && !isStatusOnly(status, text) ? text : null;

  const next = action === raw || (kind === "working" && action === "Agent") ? null : action;

  const line =
    (status === "done" && !lastReported ? cleanOverviewText(card?.sidebarSummary) : null) ??
    headline ??
    source.presentation.blocker ??
    next ??
    heading;

  return { kind, statusWord, line, heading, headline, next };
}

export function describeStatus(status: string, line: string, detail?: string): string {
  return [status, line === status ? null : line, detail]
    .flatMap((text) => (text ? [/[.!?]$/u.test(text) ? text : text + "."] : []))
    .join(" ");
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
