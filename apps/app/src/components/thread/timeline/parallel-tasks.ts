import type { Thread, ThreadListEntry } from "@omnyo/domain";
import type { TimelineRow } from "@omnyo/server-contract";
import type { StatusTone } from "@omnyo/shared-ui/status-dot";
import type { TimelineViewDelegationWorkRow } from "@omnyo/thread-view";
import { getThreadDisplayTitle } from "@/lib/thread-title";

export function isManagedTask(child: Thread, parentId: string): boolean {
  return (
    child.parentThreadId === parentId &&
    child.id !== parentId &&
    child.originKind === null &&
    child.originPluginId === "omnyo-guide" &&
    child.lifecycleOwnerThreadId === parentId &&
    child.visibility === "visible" &&
    !child.pluginHome &&
    child.archivedAt === null &&
    child.deletedAt === null &&
    child.shelvedAt === null
  );
}

export function managedTaskKey(child: Thread): string {
  return JSON.stringify([
    child.parentThreadId,
    child.lifecycleOwnerThreadId,
    child.id,
    child.createdAt,
    child.providerId,
    child.projectId,
    child.environmentId,
  ]);
}

export interface ManagedTasks {
  children: readonly ThreadListEntry[];
  progress: ReadonlyMap<string, string>;
  writable: boolean;
}

export function splitDelegations(
  rows: readonly TimelineRow[],
  parentId: string,
) {
  type Delegation = Extract<TimelineRow, { workKind: "delegation" }>;

  const delegations: Delegation[] = [];
  let start = rows.length - 1;

  while (start >= 0 && rows[start]?.turnId === null) start--;
  const turn = rows[start]?.turnId;

  if (!turn) return { rows, delegations };

  while (start > 0 && rows[start - 1]?.turnId === turn) start--;

  const visit = (row: TimelineRow) => {
    if (row.threadId !== parentId || row.turnId !== turn) return;

    if (row.kind === "turn" && row.status === "pending") {
      row.children?.forEach(visit);
    } else if (row.kind === "work" && row.workKind === "delegation") {
      delegations.push(row);
    }
  };

  for (let i = start; i < rows.length; i++) visit(rows[i]!);

  if (!delegations.length) return { rows, delegations };

  const moved = new Set<TimelineRow>(delegations);

  const remaining = rows
    .filter((row) => !moved.has(row))
    .map((row) =>
      row.kind === "turn" && row.children?.some((child) => moved.has(child))
        ? {
            ...row,
            children: row.children.filter((child) => !moved.has(child)),
          }
        : row,
    );

  return { rows: remaining, delegations };
}

type TaskStatus = { label: string; tone: StatusTone };

export type ParallelTask = TaskStatus & {
  key: string;
  title: string;
  location: string;
  detail?: string;
} & (
    | { kind: "managed"; child: ThreadListEntry }
    | { kind: "native"; row: TimelineViewDelegationWorkRow }
  );

function childStatus(child: ThreadListEntry): TaskStatus {
  const work = child.work?.primary.label;
  const runtime = child.runtime.displayStatus;

  if (child.hasPendingInteraction || work === "needs-you")
    return { label: "Needs you", tone: "warning" };

  if (work === "failed" || runtime === "error" || child.queuedWork === "failed")
    return { label: "Failed", tone: "error" };

  if (work === "blocked") return { label: "Blocked", tone: "error" };

  if (runtime === "stopping") return { label: "Stopping", tone: "pending" };

  if (runtime === "waiting-for-host")
    return { label: "Waiting for host", tone: "pending" };

  if (work === "waiting" || work === "external")
    return { label: "Waiting", tone: "pending" };

  if (runtime === "starting" || runtime === "provisioning")
    return { label: "Starting", tone: "active" };

  if (runtime === "active") return { label: "Running", tone: "active" };

  if (
    child.queuedWork === "waiting" ||
    child.work?.activity[0]?.phase === "queued"
  )
    return { label: "Queued", tone: "pending" };

  if (work === "working") return { label: "Working", tone: "active" };

  if (work === "ready-to-archive") return { label: "Done", tone: "success" };

  return runtime === "pending"
    ? { label: "Pending", tone: "pending" }
    : { label: "Idle", tone: "neutral" };
}

export function managedTask(
  child: ThreadListEntry,
  progress?: string,
): ParallelTask {
  return {
    kind: "managed",
    child,
    key: managedTaskKey(child),
    title: getThreadDisplayTitle(child),
    location:
      child.environmentName ?? child.environmentBranchName ?? child.providerId,
    detail:
      progress ??
      child.work?.assessment.recap ??
      child.work?.primary.reason.text,
    ...childStatus(child),
  };
}

const nativeStatuses = {
  pending: { label: "Running", tone: "active" },
  completed: { label: "Done", tone: "success" },
  error: { label: "Failed", tone: "error" },
  interrupted: { label: "Stopped", tone: "neutral" },
} satisfies Record<TimelineViewDelegationWorkRow["status"], TaskStatus>;

export function nativeTask(row: TimelineViewDelegationWorkRow): ParallelTask {
  return {
    kind: "native",
    row,
    key: JSON.stringify([
      row.threadId,
      row.turnId,
      row.callId,
      row.childRef,
      row.id,
    ]),
    title: row.description?.trim() || row.subagentType || row.toolName,
    location: row.subagentType ?? row.toolName,
    ...nativeStatuses[row.status],
  };
}

export function taskGroups(tasks: readonly ParallelTask[], selected?: string) {
  const finished = tasks.filter(
    (task) => task.tone === "success" || task.tone === "neutral",
  );

  const open = tasks.filter(
    (task) => task.tone !== "success" && task.tone !== "neutral",
  );

  const attention = open.filter(
    (task) => task.tone === "warning" || task.tone === "error",
  );

  const active = open.filter((task) => task.tone === "active");

  const first =
    attention.find((task) => task.tone === "warning") ?? attention[0];

  const ordered = [
    ...new Set([...(first ? [first] : []), ...active, ...attention, ...open]),
  ];

  const shown = ordered.slice(0, 5);
  const pinned = open.find((task) => task.key === selected);

  if (pinned && !shown.includes(pinned)) {
    shown[shown.length - 1] = pinned;
  }

  const more = ordered.filter((task) => !shown.includes(task));
  const done = finished.filter((task) => task.tone === "success").length;
  const waiting = open.length - active.length - attention.length;

  const counts = [
    active.length && `${active.length} active`,
    attention.length && `${attention.length} to review`,
    waiting && `${waiting} waiting`,
    done && `${done} done`,
    finished.length > done && `${finished.length - done} inactive`,
  ]
    .filter(Boolean)
    .join(" · ");

  return { shown, more, finished, counts };
}
