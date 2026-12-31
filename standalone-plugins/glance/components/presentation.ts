import type { PluginSidebarThread } from "@omnyo/plugin-sdk/app";
import type { CardStatus } from "../contract";
import type { ServerView } from "./inbox-views";
import { cleanOverviewText, distinctOverviewText } from "./overview";

export type PresentationStatus =
  | CardStatus
  | "finished"
  | "unassessed"
  | "waiting"
  | "open"
  | "idle"
  | "failed"
  | "unknown";

type WorkSummary = NonNullable<PluginSidebarThread["experimental_work"]>;

type PresentationSource = {
  status: CardStatus;
  stale: boolean;
  headline: string;
  blocker?: string | null;
  next?: string | null;
};

export interface CardPresentation {
  status: PresentationStatus;
  headline: string;
  blocker: string | null;
  next: string | null;
  lastReported: { headline: string; next: string | null } | null;
}

const currentHeadlines: Record<PresentationStatus, string> = {
  "needs-you": "A question is open in this chat",
  blocked: "The task has an external blocker",
  working: "The agent is continuing this task",
  done: "The agent reported a completed result",
  finished: "The chat finished",
  unassessed: "Archive readiness has not been assessed",
  waiting: "The agent is waiting to continue",
  open: "Nothing is running in this chat",
  idle: "The agent is idle",
  unknown: "Current activity is unavailable",
  failed: "The chat has a failed operation",
};

export function isStatusOnly(status: PresentationStatus, text: string | null): boolean {
  if (status === "working" && text === "The agent is working.") return true;

  return status !== "needs-you" && status !== "unknown" && text === currentHeadlines[status];
}

function updatedStatus(source: PresentationSource, status: PresentationStatus): CardPresentation {
  return {
    status,
    headline: status === source.status ? source.headline : currentHeadlines[status],
    blocker: status === "blocked" ? (source.blocker ?? null) : null,
    next: status === source.status ? (source.next ?? null) : null,
    lastReported:
      status === source.status ? null : { headline: source.headline, next: source.next ?? null },
  };
}

function workStatus(work: WorkSummary, source?: PresentationSource): PresentationStatus {
  const label = work.primary.label;

  if (label === "ready-to-archive") return "done";

  if (label === "external") return "waiting";

  if (label !== "open") return label;

  const { code } = work.primary.reason;

  if (code.startsWith("assessment-") || code === "unverified-work") return "unassessed";

  if (source?.status === "blocked" && !source.stale && code !== "assessed-open") return "blocked";

  return "open";
}

export const unconfirmedActorLabel = "Next owner unconfirmed";

export function concreteNextActors(work: WorkSummary): string[] {
  return work.nextActors
    .map((actor) => actor.label)
    .filter((label) => label !== unconfirmedActorLabel);
}

export function formatNextActors(status: PresentationStatus, work: WorkSummary): string | null {
  const concrete = concreteNextActors(work);

  if (concrete.length > 0) return concrete.join(", ");

  if (status === "failed") return "You · Retry or dismiss";

  return null;
}

function openPresentation(
  source: PresentationSource,
  reason: string | null,
  work: WorkSummary | null,
): CardPresentation {
  const detail = distinctOverviewText(reason, "Open");
  const showResult = !detail && source.status === "done" && !source.stale;

  return {
    status: "open",
    headline: detail ?? (showResult ? source.headline : currentHeadlines.open),
    blocker: null,
    next: work && workStatus(work, source) === "open" ? formatNextActors("open", work) : null,
    lastReported: showResult ? null : { headline: source.headline, next: source.next ?? null },
  };
}

function workPresentation(source: PresentationSource, work: WorkSummary): CardPresentation {
  const status = workStatus(work, source);

  if (status === source.status) return updatedStatus(source, status);

  if (status === "open") return openPresentation(source, work.primary.reason.text, work);

  return {
    ...updatedStatus(source, status),
    headline: cleanOverviewText(work.primary.reason.text) ?? work.primary.reason.text,
    next: formatNextActors(status, work),
  };
}

export function serverStatus(view: ServerView, work?: WorkSummary | null): PresentationStatus {
  switch (view.state) {
    case "member":
      if (view.stale || !work) return "unassessed";

      return work.primary.label === "ready-to-archive" ? "finished" : workStatus(work);
    case "failed":
      return "failed";
    case "blocked":
      return "blocked";
    case "needs-you":
      return "needs-you";
    case "finished":
      if (view.stale || view.reason.kind === "unassessed") return "unassessed";

      return view.archiveReady ? "finished" : "open";
    case "archive":
      return "done";
    case "waiting":
      return "waiting";
    case "working":
      return "working";
    case "resting":
      return "open";
  }
}

export function currentWorkPresentation(
  work: WorkSummary,
  view: ServerView | null,
): CardPresentation {
  if (work.primary.reason.code.startsWith("delegated-")) view = null;
  const status = view === null ? workStatus(work) : serverStatus(view, work);

  return {
    status,
    headline:
      cleanOverviewText(view?.reason.text) ??
      cleanOverviewText(work.primary.reason.text) ??
      work.primary.reason.text,
    blocker: null,
    next: formatNextActors(status, work),
    lastReported: null,
  };
}

export function cardPresentation(
  source: PresentationSource,
  thread: PluginSidebarThread | undefined,
  work: WorkSummary | null = thread?.experimental_work ?? null,
  view: ServerView | null = null,
): CardPresentation {
  if (work?.primary.reason.code.startsWith("delegated-"))
    return { ...workPresentation(source, work), headline: work.primary.reason.text, next: null };

  if (view !== null) {
    const cleanedViewReason = cleanOverviewText(
      view.state === "member"
        ? (work?.primary.reason.text ?? currentHeadlines.unassessed)
        : view.reason.text,
    );

    const cleanedSourceHeadline = cleanOverviewText(source.headline);

    const status = serverStatus(view, work);

    if (status === "open") return openPresentation(source, cleanedViewReason, work);

    const previous =
      status !== source.status && !(status === "finished" && source.status === "done");

    const keepWorkingUpdate =
      status === "working" &&
      source.status === "working" &&
      !source.stale &&
      isStatusOnly(status, cleanedViewReason);

    return {
      status,
      headline: keepWorkingUpdate
        ? (cleanedSourceHeadline ?? cleanedViewReason ?? source.headline)
        : (cleanedViewReason ?? cleanedSourceHeadline ?? source.headline),
      blocker: status === "blocked" ? (source.blocker ?? null) : null,
      next: previous
        ? work && workStatus(work, source) === status
          ? formatNextActors(status, work)
          : null
        : (source.next ?? null),
      lastReported: previous ? { headline: source.headline, next: source.next ?? null } : null,
    };
  }

  if (work !== null) return workPresentation(source, work);

  if (thread === undefined)
    return updatedStatus(source, source.status === "working" ? "unknown" : source.status);
  const attention = thread.experimental_attention;

  if (
    thread.queuedWork === "failed" ||
    thread.runtimeStatus === "error" ||
    thread.status === "error"
  )
    return updatedStatus(source, "failed");

  if (
    thread.hasPendingInteraction ||
    attention?.kind === "required-answer" ||
    attention?.kind === "optional-input" ||
    (attention?.requiredCount ?? 0) > 0 ||
    (attention?.optionalCount ?? 0) > 0
  )
    return {
      ...updatedStatus(source, "needs-you"),
      headline: currentHeadlines["needs-you"],
      next: null,
    };

  if (
    thread.runtimeStatus === "active" ||
    thread.runtimeStatus === "starting" ||
    thread.runtimeStatus === "stopping" ||
    thread.runtimeStatus === "provisioning" ||
    (thread.runtimeStatus !== "waiting-for-host" &&
      (thread.status === "active" || thread.status === "starting" || thread.status === "stopping"))
  )
    return { ...updatedStatus(source, "working"), next: null };

  if (
    thread.queuedWork === "waiting" ||
    thread.runtimeStatus === "pending" ||
    thread.runtimeStatus === "waiting-for-host" ||
    attention?.kind === "callback-waiting" ||
    attention?.kind === "dependency-failed"
  )
    return updatedStatus(source, "waiting");

  if (
    [
      thread.activity.workflows,
      thread.activity.backgroundAgents,
      thread.activity.backgroundCommands,
    ].some((count) => count > 0)
  )
    return { ...updatedStatus(source, "working"), next: null };

  if (
    source.status === "working" ||
    source.status === "needs-you" ||
    (source.status === "blocked" && source.stale)
  )
    return updatedStatus(source, "idle");

  return updatedStatus(source, source.status);
}
