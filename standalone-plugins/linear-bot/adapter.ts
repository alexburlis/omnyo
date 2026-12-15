import { z } from "zod";
import {
  active,
  digest,
  type Installation,
  type Issue,
  type Reader,
  type Reference,
} from "./model.js";
import type { LinearStore, Observation } from "./store.js";

const trigger = z.enum(["created", "assigned", "entered", "mentioned"]);

const held = z.object({
  state: z.enum(["unavailable", "frozen", "history", "actor", "unchanged"]),
});

const verified = z.object({
  state: z.literal("verified"),
  issueId: z.string(),
  identifier: z.string(),
  untrusted: z.object({ title: z.string(), description: z.string().nullable() }),
  url: z.string(),
  team: z.string(),
  teamId: z.string(),
  previous: z.string().nullable(),
  current: z.string(),
  assignee: z.string(),
  actor: z.string(),
  actorId: z.string(),
  kind: trigger,
  evidenceAt: z.string(),
  revision: z.string(),
  fingerprint: z.string(),
  comment: z.string().nullable(),
  objectId: z.string(),
});

export const inspection = z.union([held, verified]);

export const syncResult = z.object({
  state: z.enum([
    "unavailable",
    "baseline",
    "staged",
    "unchanged",
    "actor",
    "history",
    "frozen",
    "conflict",
  ]),
  count: z.int().nonnegative(),
});

type Verified = z.infer<typeof verified>;

type Result = z.infer<typeof inspection>;

type SyncResult = z.infer<typeof syncResult>;

type Evidence = {
  kind: Verified["kind"];
  actorId: string;
  objectId: string;
  revision: string;
  previous: string | null;
  comment: string | null;
};

function transition(
  config: Installation,
  issue: Issue,
  baseline: number,
  prior: Observation["prior"],
): Evidence | z.infer<typeof held> {
  const { triggers } = config;

  if (
    triggers.created &&
    issue.updatedAt === issue.createdAt &&
    Date.parse(issue.createdAt) > baseline
  ) {
    if (!issue.creator?.active || issue.creator.app) return { state: "actor" };

    return {
      kind: "created",
      actorId: issue.creator.id,
      objectId: issue.id,
      revision: issue.createdAt,
      previous: null,
      comment: null,
    };
  }

  const moving = triggers.entered.includes(issue.state.id);

  if (!moving && !triggers.assigned) return { state: "unchanged" };
  const entries = issue.history.nodes.filter((h) => h.updatedAt === issue.updatedAt);

  if (!entries.length && prior?.state === issue.state.id && prior.assignee === issue.assignee?.id)
    return { state: "unchanged" };

  if (entries.length !== 1) return { state: "history" };
  const entry = entries[0]!;

  if (Date.parse(entry.createdAt) <= baseline) return { state: "unchanged" };
  const changed = moving && entry.toState?.id === issue.state.id;

  if (changed && !entry.fromState) return { state: "history" };
  const entered = changed && entry.fromState?.id !== issue.state.id;

  const assigned =
    triggers.assigned &&
    entry.toAssigneeId === config.assigneeId &&
    entry.fromAssigneeId !== config.assigneeId;

  if (!entered && !assigned) return { state: "unchanged" };

  if (!entry.actor?.active || entry.actor.app) return { state: "actor" };

  return {
    kind: entered ? "entered" : "assigned",
    actorId: entry.actor.id,
    objectId: issue.id,
    revision: entry.id,
    previous: entry.fromState?.name ?? null,
    comment: null,
  };
}

async function mentionEvidence(
  config: Installation,
  ref: Reference,
  reader: Reader,
  baseline: number,
): Promise<Evidence | z.infer<typeof held>> {
  if (!config.triggers.mentioned) return { state: "unchanged" };
  const value = await reader.mention(ref);
  const { comment, actor } = value;

  if (
    value.id !== ref.id ||
    value.issueId !== ref.issueId ||
    value.updatedAt !== ref.updatedAt ||
    Date.parse(value.createdAt) <= baseline ||
    value.user.id !== config.appUserId ||
    !actor?.active ||
    actor.app
  )
    return { state: "frozen" };

  if (
    value.type === "issueCommentMention" &&
    (!comment ||
      comment.user?.id !== actor.id ||
      comment.archivedAt ||
      Date.parse(comment.createdAt) <= baseline ||
      comment.createdAt !== comment.updatedAt)
  )
    return { state: "frozen" };

  if (value.type === "issueMention" && comment) return { state: "frozen" };

  return {
    kind: "mentioned",
    actorId: actor.id,
    objectId: comment?.id ?? value.issueId,
    revision: comment?.id ?? value.id,
    previous: null,
    comment: comment?.body ?? null,
  };
}

async function verify(
  config: Installation,
  reader: Reader,
  ref: Reference,
  baseline: number,
  prior?: Observation["prior"],
): Promise<Result> {
  const issue = await reader.issue(ref.issueId);

  if (
    issue.id !== ref.issueId ||
    issue.archivedAt ||
    issue.trashed ||
    !config.teamIds.includes(issue.team.id) ||
    issue.assignee?.id !== config.assigneeId ||
    (ref.type === "issue" && (ref.id !== issue.id || ref.updatedAt !== issue.updatedAt)) ||
    (ref.type === "mention" &&
      issue.history.nodes.some(
        (entry) =>
          (entry.fromAssigneeId || entry.toAssigneeId) &&
          Date.parse(entry.updatedAt) > Date.parse(ref.updatedAt),
      ))
  )
    return { state: "frozen" };

  const evidence =
    ref.type === "mention"
      ? await mentionEvidence(config, ref, reader, baseline)
      : transition(config, issue, baseline, prior);

  if ("state" in evidence) return evidence;

  if (evidence.actorId === config.appUserId || !config.actorIds.includes(evidence.actorId))
    return { state: "actor" };
  const actor = await reader.actor(evidence.actorId, issue.team.id);

  if (!actor?.active || actor.app || actor.id !== evidence.actorId) return { state: "actor" };

  return {
    state: "verified",
    ...evidence,
    issueId: issue.id,
    identifier: issue.identifier,
    untrusted: { title: issue.title, description: issue.description },
    url: issue.url,
    team: issue.team.name,
    teamId: issue.team.id,
    current: issue.state.name,
    assignee: issue.assignee.name,
    actor: actor.name,
    evidenceAt: ref.updatedAt,
    fingerprint: digest(
      issue.id,
      issue.team.id,
      issue.title,
      issue.description,
      issue.identifier,
      issue.url,
      issue.updatedAt,
      issue.state.id,
      issue.assignee.id,
      evidence,
    ),
  };
}

function handoff(config: Installation, view: Verified) {
  const {
    organizationId,
    installationId,
    connectionId,
    assignmentId,
    generation,
    audience,
    bindingRevision,
    connectionRevision,
    appUserId,
    projectId,
  } = config;

  const { objectId, actorId, revision, kind, issueId, teamId } = view;
  const reference = digest(organizationId, installationId, objectId, kind, revision);

  return {
    assignmentId,
    generation,
    audience,
    bindingRevision,
    connectionRevision,
    appUserId,
    projectId,
    teamId,
    source: {
      connector: "linear" as const,
      installationId,
      connectionId,
      workspaceId: organizationId,
      objectId,
      actorId,
      revision,
      kind,
      eventId: reference,
      reference,
      conversation: issueId,
      digest: view.fingerprint,
      expiresAt: config.expiresAt,
    },
  };
}

export type Handoff = ReturnType<typeof handoff>;

type Stage = (item: Handoff) => Promise<"stored" | "conflict" | "unavailable">;

export class LinearAdapter {
  constructor(
    private readonly store: LinearStore,
    private readonly resolve: (connectionId: string) => Promise<Installation | null>,
    private readonly open: (config: Installation) => Promise<Reader>,
    private readonly stage: Stage,
    private readonly now: () => number,
  ) {}

  private async current(config: Installation) {
    const live = await this.resolve(config.connectionId);

    return active(live, this.now()) && digest(live) === digest(config);
  }

  async inspect(connectionId: string, key: string): Promise<Result> {
    try {
      const config = await this.resolve(connectionId);

      if (!active(config, this.now()) || config.connectionId !== connectionId)
        return { state: "unavailable" };
      const saved = this.store.lookup(config, key);

      if (!saved || this.store.removed(config, saved.ref.issueId)) return { state: "frozen" };
      const reader = await this.open(config);

      const view = await verify(
        config,
        reader,
        saved.ref,
        this.store.cursor(config)?.baseline ?? config.enabledAt,
      );

      if (view.state !== "verified") return view;

      if (view.fingerprint !== saved.fingerprint || handoff(config, view).source.reference !== key)
        return { state: "frozen" };

      return (await this.current(config)) && !this.store.removed(config, saved.ref.issueId)
        ? view
        : { state: "unavailable" };
    } catch {
      return { state: "unavailable" };
    }
  }

  private async reconcile(
    config: Installation,
    reader: Reader,
    item: Observation,
    baseline: number,
  ): Promise<SyncResult["state"]> {
    if (item.removed || this.store.removed(config, item.ref.issueId)) return "frozen";

    if (Date.parse(item.ref.updatedAt) <= baseline) return "unchanged";
    const view = await verify(config, reader, item.ref, baseline, item.prior);

    if (view.state !== "verified") return view.state;

    if (item.actorId !== null && item.actorId !== view.actorId) return "actor";
    const request = handoff(config, view);
    const key = request.source.reference;

    if (!(await this.current(config))) return "unavailable";

    if (this.store.removed(config, item.ref.issueId)) return "frozen";
    const existing = this.store.remember(config, key, item.ref, view.fingerprint);

    if (!existing || existing.fingerprint !== view.fingerprint) return "conflict";

    if (existing.staged) return "unchanged";
    const outcome = await this.stage(request);

    if (outcome !== "stored") return outcome;
    this.store.staged(config, key);

    return "staged";
  }

  async sync(connectionId: string): Promise<SyncResult> {
    let count = 0;

    try {
      const config = await this.resolve(connectionId);
      const through = this.now();

      if (
        !active(config, through) ||
        config.connectionId !== connectionId ||
        (!config.poll && !config.webhookId)
      )
        return { state: "unavailable", count };
      const reader = await this.open(config);
      const prior = this.store.cursor(config);

      if (config.poll) {
        const changes = await reader.changes(
          Math.max(config.enabledAt, (prior?.through ?? config.enabledAt) - 60000),
          through,
        );

        if (!(await this.current(config))) return { state: "unavailable", count };
        this.store.advance(config, prior, through, changes);

        if (!prior) return { state: "baseline", count };
      }

      let state: SyncResult["state"] = "unchanged";

      for (const item of this.store.pending(config)) {
        const result = await this.reconcile(
          config,
          reader,
          item,
          prior?.baseline ?? config.enabledAt,
        );

        if (result === "unavailable" || result === "conflict") return { state: result, count };
        this.store.settle(config, item.delivery, result === "history" ? "held" : "done");

        if (result === "staged") count++;

        if (result !== "unchanged" && state !== "history") state = result;
      }

      return { state, count };
    } catch {
      return { state: "unavailable", count };
    }
  }
}
