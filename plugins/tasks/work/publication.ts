import type { WorkEvidenceIssuer } from "../access/bot-evidence";
import { createHash, randomUUID } from "node:crypto";
import type {
  PluginApi,
  BotSourceScope,
  InvestigationOwner,
  WorkPublicationSources as PublicationSources,
  WorkPublicationTarget,
} from "@omnyo/plugin-sdk";
import {
  registerGuardedRpc,
  requireInteractiveOwner,
  requireTeamMember,
  type GuardedHandlers,
  type WorkActor,
} from "../access";
import { PUBLICATION_ACCESS } from "../access/rules";
import { tasksAudience, publishTasksSignal } from "../access/audience";
import { publishTasksChanged, type TasksApiStore } from "../api";
import {
  publicationContract,
  linearReview,
  workIntent,
  workResult,
  type WorkIntent,
  type WorkFields,
  type WorkPreview,
  type WorkResult,
} from "../shared/publication";
import {
  assignment,
  bindPrivateAttempt,
  settlePrivateAttempt,
  currentAttempt,
  finishTransfer,
  inspectAssignment,
  reviewBlockers,
  reserveTransfer,
} from "./assignments";

interface Receipt {
  owner: string;
  intent: string;
  digest: string;
  expires: number;
  task_id: string | null;
  result: string | null;
}

function stale(): never {
  throw new Error(
    "The item, audience or source changed. Keep your draft and review the current values.",
  );
}

function sessionFor(
  actor: WorkActor,
  ctx: Parameters<typeof requireInteractiveOwner>[1],
) {
  const { ownerKey } = requireInteractiveOwner(actor, ctx);

  if (!ownerKey) stale();

  return {
    workspaceId: ownerKey,
    identity: digest([actor.userId, ownerKey]),
    recheck() {
      const current = requireInteractiveOwner(actor, ctx);

      if (current.ownerKey !== ownerKey) stale();

      return current;
    },
  };
}

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function publicationHandlers(
  api: PluginApi,
  store: TasksApiStore,
  sources?: PublicationSources,
  evidence?: { verify: WorkEvidenceIssuer },
): GuardedHandlers<typeof publicationContract> {
  const db = store.database;
  const core = api.experimental_team?.workAssignments;

  async function projectName(appProjectId: string) {
    const projects = await api.sdk.projects.list({ includePersonal: true });

    return projects.find((p) => p.id === appProjectId)?.name ?? stale();
  }

  function targetFor(
    intent: Pick<WorkIntent, "projectId" | "appProjectId">,
    actor: WorkActor,
    workspaceId: string,
  ): WorkPublicationTarget {
    return {
      workspaceId,
      owner: actor.userId,
      projectId: intent.projectId,
      appProjectId: intent.appProjectId,
      audience: tasksAudience(api).sort(),
    };
  }

  const verification = new Map<string, Promise<void>>();

  async function linear(
    request: string,
    actor: WorkActor,
    workspaceId: string,
  ) {
    const owner = () =>
      api.experimental_botSources?.inspect("automations", "0.1.0");

    const before = owner();

    if (before?.kind !== "active" || before.pluginId !== "automations")
      return null;

    const value = await api.sdk.plugins.callRpc({
      pluginId: "automations",
      method: "botConnectors.linear.review",
      input: { request, workspaceId, principalId: actor.userId },
      outputSchema: linearReview,
      signal: AbortSignal.timeout(18000),
    });

    const after = owner();

    return after?.kind === "active" &&
      after.registrationId === before.registrationId &&
      value?.request === request
      ? value
      : null;
  }

  async function context(
    intent: WorkIntent,
    actor: WorkActor,
    workspaceId: string,
  ) {
    const { action } = intent;

    if (!("source" in action) || action.source.kind === "manual")
      return {
        app: await projectName(intent.appProjectId),
        verified: null,
        workspaceId,
      };

    if (action.source.kind === "linear") {
      const { request, fingerprint, reference } = action.source;

      const [app, issue] = await Promise.all([
        projectName(intent.appProjectId),
        linear(request, actor, workspaceId),
      ]);

      if (
        !issue ||
        issue.appProjectId !== intent.appProjectId ||
        issue.fingerprint !== fingerprint ||
        reference !==
          "Linear · " +
            issue.evidence.identifier +
            " · " +
            issue.organizationId +
            "/" +
            issue.issueId ||
        (action.kind !== "link" &&
          (action.kind !== "create" ||
            action.title !== "Triage " + issue.evidence.identifier ||
            action.summary !== null ||
            action.owner !== null ||
            action.milestone !== null ||
            action.proposal !== null))
      )
        stale();

      return { app, verified: null, workspaceId };
    }

    if (!sources)
      throw new Error(
        "Check evidence unavailable. Refresh the private finding.",
      );
    const { watchId, head, epoch, selected } = action.source;

    const target = targetFor(intent, actor, workspaceId);

    if (
      store.tasks.getProject(intent.projectId)?.linkedAppProjectId !==
      intent.appProjectId
    )
      stale();

    const key = digest([target, watchId, head, epoch, selected]);
    let read = verification.get(key);

    if (!read) {
      read = sources
        .verifyAttempts(target, watchId, head, epoch, selected)
        .finally(() => verification.delete(key));
      verification.set(key, read);
    }

    const [app] = await Promise.all([projectName(intent.appProjectId), read]);

    return { app, verified: target, workspaceId };
  }

  function profileFor(id: string, appProjectId: string, workspaceId: string) {
    return (
      sources
        ?.profiles(workspaceId, appProjectId)
        ?.find((p) => p.id === id && p.appProjectId === appProjectId) ?? null
    );
  }

  function resolveDestination(
    intent: WorkIntent,
    actor: WorkActor,
    app: string,
  ) {
    const { action, projectId, appProjectId } = intent;
    const project = store.tasks.getProject(projectId);

    if (!project || project.linkedAppProjectId !== appProjectId) stale();
    const roster = api.experimental_team?.listMembers();

    if (!roster) stale();

    const task =
      action.kind === "create"
        ? null
        : (store.tasks.getTask(action.taskId) ?? stale());

    if (task && task.projectId !== projectId) stale();

    const revision = (id: string) =>
      db
        .prepare<[string], { revision: number }>(
          "SELECT revision FROM work_target_revisions WHERE id=?",
        )
        .get(id)?.revision ?? 0;

    const destination = digest([
      app,
      actor.userId,
      actor.displayName,
      roster.map((m) => [
        m.userId,
        m.membershipGeneration,
        m.displayName,
        m.handle,
      ]),
      projectId,
      appProjectId,
      revision(projectId),
      task && revision(task.id),
      task?.key,
      task?.milestone,
    ]);

    return { task, project, roster, destination };
  }

  function compare(
    intent: WorkIntent,
    actor: WorkActor,
    { app, verified, workspaceId }: Awaited<ReturnType<typeof context>>,
    request: string,
    ctx: Parameters<typeof requireInteractiveOwner>[1],
  ) {
    const { appProjectId, projectId, action } = intent;

    const { task, project, roster, destination } = resolveDestination(
      intent,
      actor,
      app,
    );

    const audience = tasksAudience(api).sort();

    function person(id: string | null) {
      if (id === null) return "Unassigned";

      const member = roster.find((m) => m.userId === id);

      return member
        ? `${member.displayName} (@${member.handle})`
        : id === actor.userId
          ? actor.displayName
          : stale();
    }

    const owner =
      action.kind === "create"
        ? requireTeamMember(api, action.owner)
        : (task?.ownerUserId ?? null);

    const assignee = person(owner);
    const assigned = task ? assignment(store, task.id) : undefined;

    if (assigned?.pending)
      throw new Error("A transfer is pending. Resume it in Work.");
    const generation = assigned?.generation ?? 0;
    const fields: WorkFields = [];

    function field(label: string, after: string, before: string | null = null) {
      fields.push({ label, before, after });
    }

    const key = task?.key ?? project.prefix + "-" + project.nextTaskNumber;

    const profileId =
      action.kind === "assign"
        ? action.profileId
        : action.kind === "create"
          ? action.proposal
          : null;

    const profile = profileId
      ? profileFor(profileId, appProjectId, workspaceId)
      : null;

    if (
      profileId &&
      (!profile ||
        profile.id !== profileId ||
        profile.appProjectId !== appProjectId)
    )
      throw new Error(
        "Bot assignment unavailable. Review the project in Bots.",
      );
    let acceptanceKey: string | undefined;
    let reference = "";
    let sourceRevision: [string, number] | undefined;

    if ("source" in action) {
      const source = action.source;

      if (source.kind !== "finding") {
        reference = source.reference;

        if (source.kind === "linear")
          acceptanceKey = digest(["linear", workspaceId, source.request]);
      } else {
        const target = targetFor(intent, actor, workspaceId);

        if (!verified || digest(verified) !== digest(target)) stale();

        const proof = sources
          ?.findings(target)
          ?.find((f) => f.watchId === source.watchId);

        if (
          !proof ||
          proof.issuer !== "workspace-github" ||
          proof.consumer !== "tasks" ||
          proof.appProjectId !== appProjectId ||
          proof.projectId !== projectId ||
          proof.owner !== actor.userId ||
          proof.workspaceId !== workspaceId ||
          digest([...proof.audience].sort()) !== digest(audience) ||
          proof.head !== source.head ||
          proof.epoch !== source.epoch ||
          !(proof.expires > Date.now()) ||
          !source.selected.length
        )
          stale();
        sourceRevision = [proof.assignmentId, proof.generation];

        if (source.suggestion) {
          if (action.kind !== "create" || !ctx || source.selected.length !== 1)
            stale();
          const { target: selection, pin, work } = source.suggestion;

          const owner =
            api.experimental_botSources?.evidence?.suggestions() ?? stale();

          const { scope } = owner.resolve(selection, ctx) ?? stale();

          if (
            scope.projectId !== appProjectId ||
            scope.assignmentId !== proof.assignmentId ||
            scope.generation !== proof.generation ||
            !evidence
              ?.verify(scope, work, ctx)
              ?.destinations.some((d) => d.id === projectId)
          )
            stale();
          acceptanceKey = owner.verify(
            {
              target: selection,
              pin,
              watchId: source.watchId,
              head: source.head,
              epoch: source.epoch,
              revision: source.selected[0]!,
            },
            ctx,
          );
        }

        reference = source.selected
          .map(
            (id) => proof.checks.find((c) => c.revision === id)?.url ?? stale(),
          )
          .join("\n");
      }

      if (!reference.trim() || /thr_|omnyo:\/\//i.test(reference)) stale();
      field("Reference", reference);
    }

    let label: string;
    let hold: string | null = null;

    const status =
      assigned && task && core
        ? inspectAssignment(store, core, task.id, generation)
        : null;

    const { questions = 0, running = 0, attempts = [] } = status ?? {};

    switch (action.kind) {
      case "create": {
        field("Title", action.title);

        if (action.summary) field("Summary", action.summary);
        field("Assignee", assignee);

        if (action.milestone) {
          const milestone = store.tasks.getMilestone(action.milestone);

          if (!milestone || milestone.projectId !== projectId) stale();
          field("Milestone", milestone.name);
        }

        if (profile) field("Proposed bot", profile.name);
        label = "Create Work item";
        break;
      }

      case "link":
        label = "Link to " + key;
        break;
      case "takeover":
      case "assign": {
        if (!assigned || !task || assigned.app_project !== appProjectId)
          stale();

        if (!status)
          throw new Error("Reconnect Tasks before changing responsibility.");

        if (status.uncertain)
          hold =
            "Work cannot verify an attempt. Reconcile it before transferring.";
        field(
          "Responsibility",
          profile?.name ?? actor.displayName,
          assigned.profile_name ?? assigned.responsible_name ?? assignee,
        );
        label = (profile ? "Reassign " : "Take over ") + key;
        break;
      }

      case "followup": {
        const comment = store.tasks.getComment(action.commentId);

        if (!assigned || !comment || comment.taskId !== task?.id) stale();
        field("Comment", comment.body);
        label = "Review follow-up";
        hold = "Draft only. A verified worker destination is required.";
        break;
      }
    }

    const preview: WorkPreview = {
      key,
      label,
      request,
      assignee,
      bot: assigned?.profile_name ?? null,
      project: app + " / " + project.name,
      audience: audience.map(person),
      generation,
      fields,
      hold,
      running,
      questions,
    };

    const hash = digest([
      preview,
      sourceRevision,
      intent,
      actor.userId,
      actor.displayName,
      profile,
      audience,
      destination,
      attempts,
    ]);

    return { preview, hash, reference, profile, destination, acceptanceKey };
  }

  function receipt(request: string, identity: string) {
    return (
      db
        .prepare<[string, string], Receipt>(
          "SELECT * FROM work_reviews WHERE request=? AND owner=?",
        )
        .get(request, identity) ?? stale()
    );
  }

  const accepting = new Map<string, number>();

  async function accept(...args: Parameters<typeof commitReview>) {
    const [request] = args;
    accepting.set(request, (accepting.get(request) ?? 0) + 1);

    try {
      return await commitReview(...args);
    } finally {
      const remaining = accepting.get(request)! - 1;

      if (remaining) accepting.set(request, remaining);
      else accepting.delete(request);
    }
  }

  async function commitReview(
    request: string,
    actor: WorkActor,
    ctx: Parameters<typeof requireInteractiveOwner>[1],
    resume?: string,
  ) {
    const {
      workspaceId,
      identity,
      recheck: authorize,
    } = sessionFor(actor, ctx);

    const read = () => receipt(request, identity);
    const original = read();

    if (resume && original.task_id !== resume) stale();

    if (!original.task_id && original.expires <= Date.now()) stale();

    if (original.result) return workResult.parse(JSON.parse(original.result));

    const { intent, fields, profile, generation, destination } = JSON.parse(
      original.intent,
    ) as {
      intent: WorkIntent;
      fields: WorkFields;
      profile: { id: string; name: string; revision: string } | null;
      generation: number;
      destination: string;
    };

    const { action, projectId, appProjectId } = workIntent.parse(intent);
    const app = await context(intent, actor, workspaceId);
    authorize();
    const row = read();

    if (row.result) return workResult.parse(JSON.parse(row.result));

    function validate() {
      authorize();

      if (row.expires <= Date.now()) stale();
      const next = compare(intent, actor, app, request, ctx);

      if (!next.acceptanceKey && next.hash !== row.digest) stale();

      if (next.preview.hold) throw new Error(next.preview.hold);

      return next;
    }

    function record(taskId: string): WorkResult {
      const task = store.tasks.getTask(taskId) ?? stale();

      if (
        task.projectId !== projectId ||
        store.tasks.getProject(projectId)?.linkedAppProjectId !== appProjectId
      )
        stale();

      const result = {
        key: task.key,
        taskId,
        action: action.kind,
        generation: assignment(store, taskId)?.generation ?? 0,
      };

      db.prepare(
        "INSERT INTO work_publications(request,task_id,actor,action,fields,at) VALUES (?,?,?,?,?,?)",
      ).run(
        request,
        taskId,
        actor.displayName,
        action.kind,
        JSON.stringify(fields),
        new Date().toISOString(),
      );
      db.prepare(
        "UPDATE work_reviews SET task_id=?,result=? WHERE request=?",
      ).run(taskId, JSON.stringify(result), request);

      if ("source" in action && action.source.kind === "finding")
        store.work.bindReview(taskId, request);

      return result;
    }

    let result: WorkResult;

    if (action.kind === "assign" || action.kind === "takeover") {
      if (!core) throw new Error("Reconnect Tasks to resume the transfer.");

      if (
        row.task_id &&
        resolveDestination(intent, actor, app.app).destination !== destination
      )
        throw new Error(
          "The item or audience changed. Transfer held for reconciliation.",
        );

      if (
        row.task_id &&
        profile &&
        digest(profileFor(profile.id, appProjectId, workspaceId) ?? null) !==
          digest(profile)
      )
        throw new Error("The bot changed. Transfer held for reconciliation.");

      const transfer = {
        taskId: action.taskId,
        generation,
        transferId: request,
      };

      if (!row.task_id) reserveTransfer(store, core, transfer, validate);
      result = finishTransfer(
        store,
        core,
        transfer,
        profile
          ? {
              profileId: profile.id,
              name: profile.name,
              revision: profile.revision,
              workspaceId,
            }
          : { userId: actor.userId, name: actor.displayName },
        () => record(action.taskId),
      );
    } else {
      if (action.kind === "followup")
        throw new Error(
          "Draft only. A verified worker destination is required.",
        );
      result = store.transaction(() => {
        const { reference, acceptanceKey, hash } = validate();

        if (acceptanceKey) {
          const reserved = db
            .prepare(
              "INSERT INTO work_suggestion_acceptances(key,request) VALUES(?,?) ON CONFLICT(key) DO NOTHING",
            )
            .run(acceptanceKey, request);

          if (!reserved.changes) {
            const prior =
              db
                .prepare<[string], { request: string }>(
                  "SELECT request FROM work_suggestion_acceptances WHERE key=?",
                )
                .get(acceptanceKey) ?? stale();

            const saved = receipt(prior.request, identity);

            if (!saved.result || saved.intent !== original.intent) stale();
            db.prepare(
              "UPDATE work_reviews SET task_id=?,result=? WHERE request=?",
            ).run(saved.task_id, saved.result, request);

            return workResult.parse(JSON.parse(saved.result));
          }

          if (hash !== row.digest) stale();
        }

        const taskId =
          action.kind === "create"
            ? store.tasks.createTask({
                projectId,
                title: action.title,
                description: action.summary ?? "",
                ownerUserId: action.owner,
                creatorUserId: actor.userId,
                milestoneId: action.milestone,
              }).id
            : action.taskId;

        db.prepare(`INSERT INTO task_bot_assignments(task_id,reference,app_project,proposal,proposal_id) VALUES(?,?,?,?,?)
 ON CONFLICT(task_id) DO UPDATE SET reference=excluded.reference,app_project=excluded.app_project WHERE profile_id IS NULL`).run(
          taskId,
          reference,
          appProjectId,
          profile?.name ?? null,
          profile?.id ?? null,
        );

        return record(taskId);
      });
    }

    publishTasksChanged(api, result.taskId, projectId);
    publishTasksSignal(api, "work:changed", { taskIds: [result.taskId] });

    return result;
  }

  async function restoreReview(
    request: string,
    row: Receipt,
    actor: WorkActor,
    session: ReturnType<typeof sessionFor>,
    ctx: Parameters<typeof requireInteractiveOwner>[1],
  ) {
    if (row.expires <= Date.now()) stale();
    const intent = workIntent.parse(JSON.parse(row.intent).intent);
    const app = await context(intent, actor, session.workspaceId);
    session.recheck();

    return store.transaction(() => {
      const current = receipt(request, session.identity);

      if (
        current.result ||
        current.task_id ||
        accepting.has(request) ||
        current.expires <= Date.now()
      )
        stale();
      const { preview, hash } = compare(intent, actor, app, request, ctx);

      if (hash !== current.digest) stale();

      return { state: "review" as const, intent, preview };
    });
  }

  return {
    async workLinear({ request }, actor, ctx) {
      const session = sessionFor(actor, ctx);
      const review = await linear(request, actor, session.workspaceId);
      session.recheck();

      return review;
    },
    async workChoices({ appProjectId, projectId, taskId }, actor, ctx) {
      const session = sessionFor(actor, ctx);

      await projectName(appProjectId);
      session.recheck();

      if (
        store.tasks.getProject(projectId)?.linkedAppProjectId !== appProjectId
      )
        stale();

      const profiles = sources?.profiles(session.workspaceId, appProjectId);

      const bindings = taskId ? assignment(store, taskId) : null;

      if (
        taskId &&
        (!bindings ||
          bindings.pending ||
          !bindings.profile_id ||
          bindings.profile_workspace !== session.workspaceId ||
          bindings.app_project !== appProjectId ||
          store.tasks.getTask(taskId)?.projectId !== projectId)
      )
        stale();
      const references = bindings?.reference.split("\n");

      const findings = sources?.findings(
        targetFor({ projectId, appProjectId }, actor, session.workspaceId),
      );

      return {
        profiles: (profiles ?? []).map(({ id, name }) => ({ id, name })),
        findings: (findings ?? []).flatMap(
          ({ watchId, head, epoch, checks, pull }) => {
            const selected = references
              ? checks.filter((c) => references.includes(c.url))
              : checks;

            if (!selected.length) return [];

            return [
              {
                watchId,
                head,
                epoch,
                ...(bindings && pull && { pull }),
                checks: selected.map(({ revision, label }) => ({
                  revision,
                  label,
                })),
              },
            ];
          },
        ),
        unavailable: [
          ...(!profiles ? ["Automations"] : []),
          ...(!findings ? ["Workspace GitHub"] : []),
        ],
      };
    },
    async workReview(raw, actor, ctx) {
      const session = sessionFor(actor, ctx);
      const intent = workIntent.parse(raw);
      const app = await context(intent, actor, session.workspaceId);
      const live = session.recheck();

      return store.transaction(() => {
        const request = randomUUID();

        const { preview, hash, profile, destination } = compare(
          intent,
          actor,
          app,
          request,
          ctx,
        );

        db.prepare(
          "INSERT INTO work_reviews(request,owner,intent,digest,expires) VALUES (?,?,?,?,?)",
        ).run(
          request,
          session.identity,
          JSON.stringify({
            intent,
            fields: preview.fields,
            destination,
            profile,
            generation: preview.generation,
          }),
          hash,
          Math.min(live.expiresAt, Date.now() + 600000),
        );

        return preview;
      });
    },
    workReceipt: ({ request, restore }, actor, ctx) => {
      const session = sessionFor(actor, ctx);
      const row = receipt(request, session.identity);

      if (row.result)
        return {
          state: "complete",
          result: workResult.parse(JSON.parse(row.result)),
        };

      if (accepting.has(request))
        throw new Error("Still checking Work. Reconcile this request again.");

      if (row.task_id) return { state: "pending", taskId: row.task_id };

      if (restore) return restoreReview(request, row, actor, session, ctx);

      return { state: "draft" };
    },
    workAccept: ({ request }, actor, ctx) => accept(request, actor, ctx),
    workResume: ({ request, taskId }, actor, ctx) =>
      accept(request, actor, ctx, taskId),
  };
}

export function registerPublication(
  api: PluginApi,
  store: TasksApiStore,
  sources?: PublicationSources,
  evidence?: { verify: WorkEvidenceIssuer },
  reviewDeployment?: Extract<
    InvestigationOwner,
    { kind: "tasks" }
  >["reviewDeployment"],
) {
  const core = api.experimental_team?.workAssignments;

  function currentAssignment(taskId: string, scope: BotSourceScope) {
    const row = assignment(store, taskId);

    if (
      !row ||
      row.pending ||
      row.profile_workspace !== scope.workspaceId ||
      row.profile_id !== scope.profileId ||
      row.app_project !== scope.projectId ||
      !sources
        ?.profiles(scope.workspaceId, scope.projectId)
        ?.some(
          (p) =>
            p.id === scope.profileId && p.revision === row.profile_revision,
        )
    )
      return null;

    return row;
  }

  if (core)
    api.experimental_investigations?.registerOwner(store.database, {
      kind: "tasks",
      taskKey(taskId) {
        return store.tasks.getTask(taskId)?.key ?? null;
      },
      ...(reviewDeployment && { reviewDeployment }),
      reviewWork(scope, watchId, head) {
        if (!tasksAudience(api).includes(scope.principalId)) return null;

        const matches = store.database
          .prepare<[string, string, string, string], { id: string }>(`
          SELECT DISTINCT t.id FROM work_bot_review_links l JOIN work_reviews r ON r.request=l.review_id AND r.task_id=l.task_id
          JOIN tasks t ON t.id=l.task_id JOIN projects p ON t.project_id=p.id
          WHERE r.owner=? AND r.result IS NOT NULL AND p.linked_app_project_id=?
            AND json_extract(r.intent,'$.intent.action.source.kind')='finding'
            AND json_extract(r.intent,'$.intent.action.source.watchId')=?
            AND json_extract(r.intent,'$.intent.action.source.head')=?
            AND json_extract(r.intent,'$.intent.projectId')=p.id LIMIT 2`)
          .all(
            digest([scope.principalId, scope.workspaceId]),
            scope.projectId,
            watchId,
            head,
          );

        if (matches.length !== 1) return null;
        const task = store.tasks.getTask(matches[0]!.id);

        if (!task || !currentAssignment(task.id, scope)) return null;

        return {
          key: task.key,
          stage: task.status,
          at: task.statusChangedAt ?? task.createdAt,
          blockers: reviewBlockers(
            store,
            core,
            task.id,
            (threadId) =>
              api.experimental_team?.getThreadOwnerUserId(threadId) ===
              scope.principalId,
          ),
        };
      },
      assignment(taskId, s, checkUrl) {
        const row = currentAssignment(taskId, s);

        return row?.reference.split("\n").includes(checkUrl)
          ? row.generation
          : null;
      },
      bindPrivateAttempt: (b, details) =>
        bindPrivateAttempt(store, core, b, details),
      assertAttempt: (b) => core.assertAttempt(b),
      settlePrivateAttempt(b) {
        const row = store.database
          .prepare(
            "SELECT 1 FROM task_bot_attempts WHERE task_id=? AND generation=? AND thread_id=? AND attempt_id=? AND state='settled'",
          )
          .get(b.taskId, b.generation, b.threadId, b.attemptId);

        if (!row) settlePrivateAttempt(store, core, b);
      },
    });

  if (core)
    api.onDispose(
      core.register((b, phase) => {
        if (!currentAttempt(store, b, phase)) return false;
        const owner = assignment(store, b.taskId);

        if (!owner?.profile_workspace || !owner.profile_revision) return false;

        return (
          sources
            ?.profiles(owner.profile_workspace, owner.app_project)
            ?.some(
              (profile) =>
                profile.id === owner.profile_id &&
                profile.appProjectId === owner.app_project &&
                profile.revision === owner.profile_revision,
            ) === true
        );
      }),
    );
  registerGuardedRpc(
    api,
    publicationContract,
    PUBLICATION_ACCESS,
    publicationHandlers(api, store, sources, evidence),
  );
}
