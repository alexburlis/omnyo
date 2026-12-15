import {
  projectsInAppScope,
  tasksInAppScope,
} from "../../shell/project-scope.js";
import type { Project, Task } from "../../shared/contract.js";

export interface LinearSource {
  appProjectId: string;
  assignmentId: string;
  generation: number;
  audience: string;
  bindingRevision: string;
  organizationId: string;
  issueId: string;
  identifier: string;
  reference: string;
  fingerprint: string;
}

export type Directory = { projects: Project[]; tasks: Task[] };

export type Destination = { projectId: string; taskId: string | null };

export function linearChoices(directory: Directory, appProjectId: string) {
  return {
    projects: projectsInAppScope(directory.projects, appProjectId),
    tasks: tasksInAppScope(directory.tasks, directory.projects, appProjectId),
  };
}

type Reference = {
  kind: "linear";
  reference: string;
  request: string;
  fingerprint: string;
};

type Intent = {
  projectId: string;
  appProjectId: string;
  action:
    | { kind: "link"; taskId: string; source: Reference }
    | {
        kind: "create";
        title: string;
        summary: null;
        owner: null;
        milestone: null;
        proposal: null;
        source: Reference;
      };
};

type Preview = {
  request: string;
  project: string;
  key: string;
  audience: string[];
  assignee: string;
  fields: { label: string; before: string | null; after: string }[];
  hold: string | null;
  label: string;
};

type Result = { key: string; taskId: string; action: string };

export interface LinearWork {
  verify(reference: string): Promise<LinearSource | null>;
  directory(projectId: string): Promise<Directory>;
  call(method: "workReview", intent: Intent): Promise<Preview>;
  call(method: "workAccept", input: { request: string }): Promise<Result>;
  call(
    method: "workReceipt",
    input: { request: string },
  ): Promise<
    | { state: "complete"; result: Result }
    | { state: "draft" | "pending" | "review" }
  >;
}

function exact(source: LinearSource, live: LinearSource | null) {
  return (
    live !== null &&
    source.appProjectId === live.appProjectId &&
    source.assignmentId === live.assignmentId &&
    source.generation === live.generation &&
    source.audience === live.audience &&
    source.bindingRevision === live.bindingRevision &&
    source.organizationId === live.organizationId &&
    source.issueId === live.issueId &&
    source.identifier === live.identifier &&
    source.reference === live.reference &&
    source.fingerprint === live.fingerprint
  );
}

async function destination(
  client: LinearWork,
  source: LinearSource,
  target: Destination,
) {
  const [live, directory] = await Promise.all([
    client.verify(source.reference),
    client.directory(target.projectId),
  ]);

  if (!exact(source, live)) return null;
  const { projects, tasks } = linearChoices(directory, source.appProjectId);
  const project = projects.find((p) => p.id === target.projectId);

  const task = tasks.find(
    (t) => t.id === target.taskId && t.projectId === target.projectId,
  );

  if (!project || (target.taskId !== null && !task)) return null;

  return { project, task: task ? { ...task } : null };
}

export async function reviewLinearWork(
  client: LinearWork,
  source: LinearSource,
  target: Destination,
) {
  const snapshot = { ...source };
  const selected = { ...target };
  const before = await destination(client, snapshot, selected);

  if (!before) return null;

  const reference: Reference = {
    kind: "linear",
    request: snapshot.reference,
    fingerprint: snapshot.fingerprint,
    reference:
      "Linear · " +
      snapshot.identifier +
      " · " +
      snapshot.organizationId +
      "/" +
      snapshot.issueId,
  };

  const action: Intent["action"] = before.task
    ? { kind: "link", taskId: before.task.id, source: reference }
    : {
        kind: "create",
        title: "Triage " + snapshot.identifier,
        summary: null,
        owner: null,
        milestone: null,
        proposal: null,
        source: reference,
      };

  const preview = await client.call("workReview", {
    projectId: before.project.id,
    appProjectId: snapshot.appProjectId,
    action,
  });

  const { request } = preview;

  if (
    (before.task && preview.key !== before.task.key) ||
    !preview.fields.some(
      (row) => row.label === "Reference" && row.after === reference.reference,
    )
  )
    return null;

  function verified(result: Result) {
    if (
      result.action !== action.kind ||
      result.key !== preview.key ||
      (selected.taskId !== null && selected.taskId !== result.taskId)
    )
      throw new Error("Work receipt does not match the reviewed destination.");

    return result;
  }

  return {
    preview,
    kind: action.kind,
    async accept() {
      if (preview.hold) return null;
      const after = await destination(client, snapshot, selected);

      if (
        !after ||
        before.task?.updatedAt !== after.task?.updatedAt ||
        before.task?.key !== after.task?.key ||
        before.task?.ownerUserId !== after.task?.ownerUserId
      )
        return null;

      return verified(await client.call("workAccept", { request }));
    },
    async receipt() {
      const row = await client.call("workReceipt", { request });

      if (row.state === "complete") verified(row.result);

      return row;
    },
  };
}

export type LinearReview = NonNullable<
  Awaited<ReturnType<typeof reviewLinearWork>>
>;
