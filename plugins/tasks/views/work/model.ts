import { WORK_STAGES } from "../../work/stage";
import type { StatusTone } from "@/components/ui/status-row";
import type { WorkGrouping } from "./preferences";
import type { IconName } from "@/components/ui/icon";
import type { TaskPriority, TaskStatus } from "../../shared/contract";
import type {
  WorkItem,
  WorkStage,
  WorkSummary,
} from "../../shared/work-contract";
import {
  byAttention,
  checksFailing,
  workAttentionKind,
  type WorkAttentionKind,
} from "../../shared/work-order";
import { PRIORITY_LABELS } from "../list/lib";
import {
  WORK_COPY,
  WORK_EVIDENCE_COPY,
  WORK_STAGE_NAMES,
  checksFailedLabel,
  laneSignalLabel,
} from "./copy";

export const ACTIVE_STAGES: readonly WorkStage[] = [
  "in_progress",
  "in_review",
  "merged",
  "live",
];

export const EARLIER_STAGES: readonly WorkStage[] = ["backlog", "todo"];

export const ALL_STAGES: readonly WorkStage[] = WORK_STAGES;

export const MOVE_TARGETS: readonly WorkStage[] = [
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
];

/** Merged, Deployed and Done hold finished work: quiet rows, where the other stages hold cards. */
export function settledStage(stage: WorkStage): boolean {
  return stage === "merged" || stage === "live" || stage === "done";
}

const STAGE_STATUS: Record<WorkStage, TaskStatus | null> = {
  backlog: "backlog",
  todo: "todo",
  in_progress: "in_progress",
  in_review: "in_review",
  done: "done",
  merged: null,
  live: null,
};

const HAND_MARK_STAGES: readonly WorkStage[] = ACTIVE_STAGES;

export interface WorkLane {
  stage: WorkStage;
  items: WorkItem[];
}

export type WorkSort = "recent" | "priority";

export type WorkDensity = "comfortable" | "compact";

export type PaneMode = "wide" | "medium" | "narrow";

/** Container breakpoints on the Work pane: 1040 px docks the inspector, 640 px keeps every lane. */
export function paneMode(width: number): PaneMode {
  if (width === 0 || width >= 1040) return "wide";

  return width >= 640 ? "medium" : "narrow";
}

export const WORK_SIGNAL_FILTERS = [
  "needs_me",
  "failing_checks",
  "chat_running",
  "waiting_on_release",
] as const;

export type WorkSignalFilter = (typeof WORK_SIGNAL_FILTERS)[number];

export const NO_OWNER = "none";

export const NO_MILESTONE = "none";

export interface WorkFilters {
  owners: string[];
  priorities: TaskPriority[];
  signals: WorkSignalFilter[];
  /** Milestone ids, or `NO_MILESTONE` for items without one. */
  milestones: string[];
}

export const EMPTY_FILTERS: WorkFilters = {
  owners: [],
  priorities: [],
  signals: [],
  milestones: [],
};

/** The stages a Display preference hides, in board order. */
export function hiddenStages(shown: readonly WorkStage[]): WorkStage[] {
  return ALL_STAGES.filter((stage) => !shown.includes(stage));
}

export function groupLanes(
  stages: readonly WorkStage[],
  items: readonly WorkItem[],
): WorkLane[] {
  return stages.map((stage) => ({
    stage,
    items: items.filter((item) => item.stage === stage),
  }));
}

/** A milestone as the summary returns it, in milestone order. */
export interface WorkMilestoneInfo {
  id: string;
  name: string;
  projectId: string;
  targetDate: string | null;
  total: number;
  done: number;
}

export interface WorkGroup {
  /** Unique across groupings: `milestone:<id>`, `project:<id>`, `owner:<id>`, or `…:none`. */
  key: string;
  kind: Exclude<WorkGrouping, "none">;
  label: string;
  items: WorkItem[];
  /** The project's colour for project groups. */
  color: string | null;
  /** The owner for owner groups; null for "No owner" and other kinds. */
  owner: WorkItem["owner"];
  /** Progress and target date for milestone groups the summary knows. */
  milestone: WorkMilestoneInfo | null;
}

/** Every milestone in the summary, in its order: projects by name, then milestone position. */
export function summaryMilestones(
  summary: WorkSummary | undefined,
): WorkMilestoneInfo[] {
  return (
    summary?.projects.flatMap((project) =>
      project.milestones.map((milestone) => ({
        ...milestone,
        projectId: project.projectId,
      })),
    ) ?? []
  );
}

const byName = (left: string, right: string) =>
  left.localeCompare(right, undefined, { sensitivity: "base" });

/**
 * Splits items into groups for the Group by setting. Only groups holding an
 * item exist; "No milestone" and "No owner" come last, milestones follow the
 * summary's order, projects and owners their names. Items keep their order.
 */
export function groupWorkItems(
  items: readonly WorkItem[],
  grouping: WorkGrouping,
  milestones: readonly WorkMilestoneInfo[],
  labels: { noMilestone: string; noOwner: string },
): WorkGroup[] | null {
  if (grouping === "none") return null;
  const groups = new Map<string, WorkGroup>();

  const add =
    (key: string, make: () => Omit<WorkGroup, "key" | "items">) =>
    (item: WorkItem) => {
      const group = groups.get(key) ?? { key, items: [], ...make() };
      group.items.push(item);
      groups.set(key, group);
    };

  const milestoneById = new Map(milestones.map((entry) => [entry.id, entry]));

  for (const item of items) {
    const base = { color: null, owner: null, milestone: null };

    if (grouping === "milestone") {
      const milestone = item.milestone;

      add(milestone ? `milestone:${milestone.id}` : "milestone:none", () => ({
        ...base,
        kind: "milestone",
        label: milestone?.name ?? labels.noMilestone,
        milestone: milestone ? (milestoneById.get(milestone.id) ?? null) : null,
      }))(item);
    } else if (grouping === "project") {
      add(`project:${item.projectId}`, () => ({
        ...base,
        kind: "project",
        label: item.projectName,
        color: item.projectColor,
      }))(item);
    } else {
      const owner = item.owner;

      add(owner ? `owner:${owner.userId}` : "owner:none", () => ({
        ...base,
        kind: "owner",
        label: owner?.displayName ?? labels.noOwner,
        owner,
      }))(item);
    }
  }

  const milestoneOrder = new Map(
    milestones.map((entry, index) => [entry.id, index]),
  );

  const rank = (group: WorkGroup) => {
    if (group.key.endsWith(":none")) return Number.MAX_SAFE_INTEGER;

    if (group.kind !== "milestone") return 0;

    return (
      milestoneOrder.get(group.key.slice("milestone:".length)) ??
      Number.MAX_SAFE_INTEGER - 1
    );
  };

  return [...groups.values()].sort(
    (left, right) =>
      rank(left) - rank(right) ||
      byName(left.label, right.label) ||
      left.key.localeCompare(right.key),
  );
}

function localDay(now: number): string {
  const date = new Date(now);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");

  return `${date.getFullYear()}-${month}-${day}`;
}

/** A target date before today on a milestone with unfinished items. */
export function milestoneOverdue(
  milestone: Pick<WorkMilestoneInfo, "targetDate" | "total" | "done">,
  now: number,
): boolean {
  return (
    milestone.targetDate !== null &&
    milestone.done < milestone.total &&
    milestone.targetDate < localDay(now)
  );
}

/** "Dec 20" for a `YYYY-MM-DD` target date, with the year when it is not this year's. */
export function shortTargetDate(targetDate: string, now: number): string {
  const [year, month, day] = targetDate.split("-").map(Number);

  if (!year || !month || !day) return targetDate;
  const date = new Date(year, month - 1, day);

  return date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(year === new Date(now).getFullYear() ? {} : { year: "numeric" }),
  });
}

/** What waits on a person comes first; "priority" otherwise keeps the ledger's order. */
export function sortWorkItems(
  items: readonly WorkItem[],
  sort: WorkSort,
): WorkItem[] {
  return [...items].sort(
    (left, right) =>
      byAttention(left, right) ||
      (sort === "priority"
        ? 0
        : (right.stageAt ?? right.updatedAt).localeCompare(
            left.stageAt ?? left.updatedAt,
          )),
  );
}

function checksPending(item: WorkItem): boolean {
  const pr = item.pullRequest;

  return (
    pr !== null &&
    pr.access === "approved" &&
    pr.fetchError === null &&
    pr.checks.state === "pending"
  );
}

export function statusUnreadable(item: WorkItem): boolean {
  const pr = item.pullRequest;

  return (
    (pr !== null && (pr.fetchError !== null || pr.access === "not_approved")) ||
    item.deploy.state === "unavailable" ||
    (item.chats.unknown && !item.chats.running)
  );
}

export function waitingOnRelease(item: WorkItem): boolean {
  return item.stage === "merged" && item.deploy.state === "not_released";
}

export interface SlipTone {
  tone: StatusTone;
  label: string;
}

export function slipTone(item: WorkItem): SlipTone {
  if (item.needsReview !== null)
    return { tone: "warning", label: WORK_COPY.needsYourReview };

  if (checksFailing(item))
    return { tone: "error", label: WORK_COPY.checksFailed };

  if (statusUnreadable(item))
    return { tone: "warning", label: WORK_COPY.statusUnreadable };

  if (item.chats.running)
    return { tone: "active", label: WORK_COPY.chatRunningState };

  if (item.stage === "done")
    return { tone: "success", label: WORK_STAGE_NAMES.done };

  if (item.stage === "live")
    return { tone: "result", label: WORK_STAGE_NAMES.live };

  if (checksPending(item))
    return { tone: "pending", label: WORK_COPY.checksRunning };

  if (item.stage === "merged")
    return { tone: "neutral", label: WORK_STAGE_NAMES.merged };

  return { tone: "pending", label: WORK_COPY.waiting };
}

export type LaneSignalKind =
  | "needs_you"
  | "failing"
  | "unreadable"
  | "running"
  | "not_released";

export interface LaneSignal {
  kind: LaneSignalKind;
  count: number;
  label: string;
}

const LANE_SIGNAL_TESTS: Array<[LaneSignalKind, (item: WorkItem) => boolean]> =
  [
    ["needs_you", (item) => item.needsReview !== null],
    ["failing", checksFailing],
    ["unreadable", statusUnreadable],
    ["running", (item) => item.chats.running],
    ["not_released", waitingOnRelease],
  ];

export const URGENT_LANE_SIGNALS: readonly LaneSignalKind[] = [
  "needs_you",
  "failing",
  "unreadable",
];

export interface LaneSummary {
  count: number;
  signals: LaneSignal[];
  top: LaneSignal | null;
}

export function laneSummary(items: readonly WorkItem[]): LaneSummary {
  const signals = LANE_SIGNAL_TESTS.flatMap(([kind, test]) => {
    const count = items.filter(test).length;

    return count > 0
      ? [{ kind, count, label: laneSignalLabel(kind, count) }]
      : [];
  });

  return { count: items.length, signals, top: signals[0] ?? null };
}

export type MoveDecision =
  | { kind: "move"; status: TaskStatus }
  | { kind: "noop" }
  | { kind: "rejected" };

export function moveDecision(item: WorkItem, target: WorkStage): MoveDecision {
  const status = STAGE_STATUS[target];

  if (status === null) return { kind: "rejected" };

  if (item.stage === target || item.status === status) return { kind: "noop" };

  return { kind: "move", status };
}

export function acceptsDrop(stage: WorkStage): boolean {
  return STAGE_STATUS[stage] !== null;
}

export function movedItem(
  item: WorkItem,
  stage: WorkStage,
  status: TaskStatus,
): WorkItem {
  return { ...item, stage, status, statusSource: "manual" };
}

export function matchesSearch(item: WorkItem, query: string): boolean {
  const needle = query.trim().toLowerCase();

  if (needle === "") return true;
  const number = needle.replace(/^#/, "");

  return (
    item.key.toLowerCase().includes(needle) ||
    item.title.toLowerCase().includes(needle) ||
    (item.owner?.displayName.toLowerCase().includes(needle) ?? false) ||
    (item.pullRequest !== null &&
      /^\d+$/.test(number) &&
      String(item.pullRequest.number).includes(number))
  );
}

const SIGNAL_FILTER_TESTS: Record<
  WorkSignalFilter,
  (item: WorkItem) => boolean
> = {
  needs_me: (item) => item.needsReview !== null,
  failing_checks: checksFailing,
  chat_running: (item) => item.chats.running,
  waiting_on_release: waitingOnRelease,
};

export function matchesFilters(item: WorkItem, filters: WorkFilters): boolean {
  return (
    (filters.owners.length === 0 ||
      filters.owners.includes(item.owner?.userId ?? NO_OWNER)) &&
    (filters.priorities.length === 0 ||
      filters.priorities.includes(item.priority)) &&
    (filters.signals.length === 0 ||
      filters.signals.some((signal) => SIGNAL_FILTER_TESTS[signal](item))) &&
    (filters.milestones.length === 0 ||
      filters.milestones.includes(item.milestone?.id ?? NO_MILESTONE))
  );
}

export function activeFilterCount(filters: WorkFilters): number {
  return (
    filters.owners.length +
    filters.priorities.length +
    filters.signals.length +
    filters.milestones.length
  );
}

export function toggleValue<T>(values: readonly T[], value: T): T[] {
  return values.includes(value)
    ? values.filter((entry) => entry !== value)
    : [...values, value];
}

type Elapsed = { unit: "minute" | "hour" | "day"; count: number } | "now";

function elapsed(iso: string, now: number): Elapsed | null {
  const then = Date.parse(iso);

  if (Number.isNaN(then)) return null;
  const minutes = Math.max(0, Math.round((now - then) / 60_000));

  if (minutes < 1) return "now";

  if (minutes < 60) return { unit: "minute", count: minutes };
  const hours = Math.round(minutes / 60);

  if (hours < 24) return { unit: "hour", count: hours };

  return { unit: "day", count: Math.round(hours / 24) };
}

/** The long age for accessible names and the inspector: "40 minutes ago". */
export function spokenAge(iso: string, now: number): string {
  const age = elapsed(iso, now);

  if (age === null) return "";

  if (age === "now") return "just now";

  return `${age.count} ${age.unit}${age.count === 1 ? "" : "s"} ago`;
}

/** The short age printed on slips and list rows: "40m", "4h", "1d". */
export function shortAge(iso: string, now: number): string {
  const age = elapsed(iso, now);

  if (age === null) return "";

  if (age === "now") return "just now";

  return `${age.count}${age.unit.charAt(0)}`;
}

export interface SlipFact {
  /** Set when a person has to act on it. */
  attention: WorkAttentionKind | null;
  /** Null when the state mark already draws the shape. */
  icon: IconName | null;
  text: string;
}

/** The one fact worth printing on a slip: an exception, never the usual state of its stage. */
export function slipFact(item: WorkItem, now: number): SlipFact | null {
  const pr = item.pullRequest;
  const attention = workAttentionKind(item);

  switch (attention) {
    case "review": {
      const at = item.needsReview?.requestedAt ?? null;
      const age = at === null ? "" : spokenAge(at, now);

      return {
        attention,
        icon: "Eye",
        text: age
          ? `${WORK_COPY.reviewRequested} ${age}`
          : WORK_COPY.reviewRequested,
      };
    }

    case "failing": {
      const checks = pr?.checks;

      return {
        attention,
        icon: null,
        text:
          checks === undefined || checks.failed === null
            ? WORK_COPY.checksFailed
            : checksFailedLabel(checks.failed, checks.total),
      };
    }

    case "repository":
      return {
        attention,
        icon: "Unavailable",
        text: WORK_COPY.repositoryNotConnected,
      };
    case null:
      break;
  }

  if (pr?.fetchError)
    return { attention, icon: "AlertCircle", text: WORK_COPY.prUnavailable };

  if (item.chats.unknown && !item.chats.running)
    return { attention, icon: "CircleQuestion", text: WORK_COPY.chatUnknown };

  if (item.stage === "merged" && item.deploy.state === "no_source")
    return { attention, icon: "CloudOff", text: WORK_COPY.noDeploySignal };

  if (item.deploy.state === "unavailable")
    return {
      attention,
      icon: "AlertCircle",
      text: WORK_COPY.deployUnavailable,
    };

  return null;
}

interface EvidenceSegment {
  text: string;
  /** Set when the slip's own fact can carry the same news instead. */
  attention?: WorkAttentionKind;
}

const segment = (
  text: string,
  attention?: WorkAttentionKind,
): EvidenceSegment => (attention ? { text, attention } : { text });

function aged(label: string, at: string | null, now: number): string {
  const age = at ? shortAge(at, now) : "";

  return age ? `${label} · ${age}` : label;
}

const RELEASE_EVIDENCE: Partial<Record<WorkItem["deploy"]["state"], string>> = {
  no_source: WORK_EVIDENCE_COPY.noDeploySignal,
  unavailable: WORK_EVIDENCE_COPY.deployUnavailable,
  not_released: WORK_EVIDENCE_COPY.notReleased,
};

function stageEvidence(item: WorkItem, now: number): EvidenceSegment[] {
  const pr = item.pullRequest;

  if (pr?.access === "not_approved")
    return [
      segment(`PR #${pr.number}`),
      segment(WORK_EVIDENCE_COPY.repositoryNotConnected, "repository"),
    ];

  switch (item.stage) {
    case "in_progress":
      if (item.chats.running) return [segment(WORK_EVIDENCE_COPY.chatRunning)];

      if (item.chats.unknown) return [segment(WORK_EVIDENCE_COPY.chatUnknown)];

      if (pr?.state === "draft") return [segment(`Draft PR #${pr.number}`)];

      return item.branch
        ? [segment(aged(item.branch.name, item.branch.seenAt, now))]
        : [];
    case "in_review": {
      if (!pr) return [];
      const pull = segment(`PR #${pr.number}`);

      if (pr.fetchError)
        return [pull, segment(WORK_EVIDENCE_COPY.prUnavailable)];

      switch (pr.checks.state) {
        case "passing":
          return [pull, segment(WORK_EVIDENCE_COPY.checksPassing)];
        case "failing":
          return [
            pull,
            segment(
              pr.checks.failed === null
                ? WORK_EVIDENCE_COPY.checksFailed
                : checksFailedLabel(pr.checks.failed),
              "failing",
            ),
          ];
        case "pending":
          return [pull, segment(WORK_EVIDENCE_COPY.checksRunning)];
        default:
          return [pull];
      }
    }

    case "done":
      return [segment(WORK_EVIDENCE_COPY.markedDone)];
    case "merged": {
      const merge =
        pr?.state === "merged"
          ? aged(pr.baseRef ?? WORK_EVIDENCE_COPY.merged, pr.mergedAt, now)
          : WORK_EVIDENCE_COPY.markedDone;

      const release = RELEASE_EVIDENCE[item.deploy.state];

      // INVARIANT: the release state leads so truncation drops the merge detail first.
      return release ? [segment(release), segment(merge)] : [segment(merge)];
    }

    case "live":
      return [
        segment(
          aged(
            item.deploy.label ??
              item.deploy.environment ??
              WORK_EVIDENCE_COPY.live,
            item.deploy.liveAt,
            now,
          ),
        ),
      ];
    case "backlog":
    case "todo":
      return pr ? [segment(`PR #${pr.number}`)] : [];
  }
}

/**
 * The evidence fragments on a list row, as running text. Facts the row's own
 * attention line already states are left out, and hand-set status is marked.
 */
export function slipEvidence(
  item: WorkItem,
  now: number,
  attention: WorkAttentionKind | null,
): string[] {
  const texts = stageEvidence(item, now)
    .filter(
      (entry) => entry.attention === undefined || entry.attention !== attention,
    )
    .map((entry) => entry.text);

  if (item.statusSource === "manual" && HAND_MARK_STAGES.includes(item.stage))
    texts.push(WORK_EVIDENCE_COPY.setByHand);

  return texts;
}

/** Key, title and stage, then only what adds to them: a state, a fact and urgency. */
export function slipAccessibleName(item: WorkItem, now: number): string {
  const stage = WORK_STAGE_NAMES[item.stage];
  const state = slipTone(item).label;
  const fact = slipFact(item, now)?.text;

  return [
    item.key,
    item.title,
    stage,
    ...(state === stage ? [] : [state]),
    ...(fact === undefined || fact === state ? [] : [fact]),
    ...(item.priority === "urgent" ? [PRIORITY_LABELS.urgent] : []),
  ].join(", ");
}

export interface LaneEntries {
  slips: number;
  trailing: number;
}

export interface FocusPosition {
  lane: number;
  index: number;
}

export type FocusKey = "up" | "down" | "left" | "right" | "home" | "end";

const total = (lane: LaneEntries) => lane.slips + lane.trailing;

export function firstFocus(
  lanes: readonly LaneEntries[],
): FocusPosition | null {
  const withSlips = lanes.findIndex((lane) => lane.slips > 0);

  if (withSlips !== -1) return { lane: withSlips, index: 0 };
  const withEntries = lanes.findIndex((lane) => total(lane) > 0);

  return withEntries === -1 ? null : { lane: withEntries, index: 0 };
}

export function moveFocus(
  lanes: readonly LaneEntries[],
  from: FocusPosition,
  key: FocusKey,
): FocusPosition {
  const lane = lanes[from.lane];

  if (lane === undefined) return from;
  const last = total(lane) - 1;

  switch (key) {
    case "up":
      return { lane: from.lane, index: Math.max(0, from.index - 1) };
    case "down":
      return { lane: from.lane, index: Math.min(last, from.index + 1) };
    case "home":
      return { lane: from.lane, index: 0 };
    case "end":
      return {
        lane: from.lane,
        index: lane.slips > 0 ? lane.slips - 1 : Math.max(0, last),
      };
    case "left":
    case "right": {
      const step = key === "left" ? -1 : 1;

      for (
        let index = from.lane + step;
        index >= 0 && index < lanes.length;
        index += step
      ) {
        const target = lanes[index];

        if (target === undefined || total(target) === 0) continue;

        return {
          lane: index,
          index: target.slips > 0 ? Math.min(from.index, target.slips - 1) : 0,
        };
      }

      return from;
    }
  }
}

export interface GroupedFocusPosition extends FocusPosition {
  group: number;
}

function lastEntry(lane: LaneEntries): number {
  return lane.slips > 0 ? lane.slips - 1 : Math.max(0, total(lane) - 1);
}

/**
 * Arrow keys on a grouped board: left and right stay in the group, up and
 * down leave a lane's ends for the same stage in the next group that has
 * entries there.
 */
export function moveGroupedFocus(
  groups: ReadonlyArray<readonly LaneEntries[]>,
  from: GroupedFocusPosition,
  key: FocusKey,
): GroupedFocusPosition {
  const lanes = groups[from.group];
  const lane = lanes?.[from.lane];

  if (lanes === undefined || lane === undefined) return from;
  const atTop = from.index === 0;
  const atBottom = from.index >= total(lane) - 1;

  if ((key === "up" && atTop) || (key === "down" && atBottom)) {
    const step = key === "up" ? -1 : 1;

    for (
      let group = from.group + step;
      group >= 0 && group < groups.length;
      group += step
    ) {
      const target = groups[group]?.[from.lane];

      if (target === undefined || total(target) === 0) continue;

      return {
        group,
        lane: from.lane,
        index: key === "up" ? lastEntry(target) : 0,
      };
    }

    return from;
  }

  return { group: from.group, ...moveFocus(lanes, from, key) };
}

/**
 * Arrow keys in the single-stage grid. Slips wrap in rows of `columns`; the
 * lane's trailing controls ("Show 40 more", Connect) follow the last slip.
 */
export function moveGridFocus(
  lane: LaneEntries,
  index: number,
  key: FocusKey,
  columns: number,
): number {
  const lastSlip = lane.slips - 1;
  const last = total(lane) - 1;

  if (lane.slips === 0 || index > lastSlip) {
    switch (key) {
      case "up":
        return Math.max(0, index - 1);
      case "down":
        return Math.min(last, index + 1);
      case "home":
        return 0;
      case "end":
        return Math.max(0, lastSlip);
      default:
        return index;
    }
  }

  const width = Math.max(1, columns);

  switch (key) {
    case "left":
      return Math.max(0, index - 1);
    case "right":
      return Math.min(lastSlip, index + 1);
    case "up":
      return index - width >= 0 ? index - width : index;
    case "down": {
      if (index + width <= lastSlip) return index + width;
      const lastRowStart = lastSlip - (lastSlip % width);

      if (index < lastRowStart) return lastSlip;

      return lane.trailing > 0 ? lane.slips : index;
    }

    case "home":
      return 0;
    case "end":
      return lastSlip;
  }
}

export function neighbourAfterRemoval(
  previousIds: readonly string[],
  removedId: string,
  present: ReadonlySet<string>,
): string | null {
  const at = previousIds.indexOf(removedId);

  if (at === -1) return null;

  for (let index = at + 1; index < previousIds.length; index++) {
    const id = previousIds[index];

    if (id !== undefined && present.has(id)) return id;
  }

  for (let index = at - 1; index >= 0; index--) {
    const id = previousIds[index];

    if (id !== undefined && present.has(id)) return id;
  }

  return null;
}

export function initialNarrowStage(
  lanes: readonly WorkLane[],
  openKey: string | null,
  focusedId: string | null,
): WorkStage | null {
  const holding = (match: (item: WorkItem) => boolean) =>
    lanes.find((lane) => lane.items.some(match))?.stage;

  return (
    (openKey === null ? undefined : holding((item) => item.key === openKey)) ??
    (focusedId === null
      ? undefined
      : holding((item) => item.id === focusedId)) ??
    lanes.find((lane) => lane.items.length > 0)?.stage ??
    lanes[0]?.stage ??
    null
  );
}

/**
 * The longest search Work accepts. The search is saved whole with the view
 * position, so Back and Forward restore the query that was on screen.
 */
export const WORK_SEARCH_LIMIT = 500;
