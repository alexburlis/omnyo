import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { ExperimentalPluginRpcHandlerContext } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  IncompleteRead,
  readMentions,
  type MentionReaders,
  type MentionSource,
} from "./mention-source.js";

const key = z.string().min(1).max(256);

const positive = z.number().int().positive().safe();

const bindingSchema = z.object({
  workspaceId: key,
  connectionId: key,
  bindingRevision: key,
  accountRevision: key,
  profileId: key,
  roleRevision: key,
  handle: z.string().regex(/^[a-z0-9_-]{1,40}$/u),
  audience: key,
  principal: key,
  projectId: key,
  assignmentId: key,
  generation: positive,
  repository: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[\w.-]{1,100}$/iu),
  repositoryId: positive,
  objectId: key,
  kind: z.enum(["pr", "issue"]),
  number: positive,
  authorIds: z.array(key).min(1),
  identity: z.discriminatedUnion("mode", [
    z.object({
      mode: z.literal("app"),
      appId: z.string().regex(/^\d+$/u),
      installationId: positive,
    }),
    z.object({ mode: z.literal("personal"), viewerId: key }),
  ]),
});

export type MentionBinding = z.infer<typeof bindingSchema>;

export interface MentionAuthority {
  // Background calls resolve only enabled read rules. Client calls additionally require private visibility.
  resolve(context?: ExperimentalPluginRpcHandlerContext): Promise<MentionBinding[]>;
  // Only the existing watch owner may reconcile checks or claim an investigation.
  reconcileCheck(
    binding: MentionBinding,
    hint: { eventId: string; workflowRunId: number; runAttempt?: number },
  ): Promise<void>;
  // The connector owner deduplicates this exact event and returns the authorized private result.
  receive(input: {
    binding: MentionBinding;
    source: MentionSource;
    eventId: string;
    digest: string;
    conversation: string;
  }): Promise<{ privateResponse: string }>;
}

const cursorSchema = z.object({
  streamId: key,
  scopeId: key,
  after: z.number().int().nonnegative(),
  highWater: z.number().int().nonnegative(),
});

type Cursor = z.infer<typeof cursorSchema>;

export interface WakePage {
  streamId: string;
  scopeId: string;
  nextCursor: number;
  highWater: number;
  verifiedUntil: number;
  reconcileRequired: boolean;
  events: Array<{
    sequence: number;
    event: string;
    action?: string;
    repository: string | null;
    repositoryId?: number;
    number?: number;
    commentId?: number;
    reviewId?: number;
    workflowRunId?: number;
    runAttempt?: number;
  }>;
}

export type WakeReader = (cursor: Cursor | null) => Promise<WakePage>;

export const mentionMigrations = [
  `CREATE TABLE IF NOT EXISTS github_mention_checkpoint (
    route TEXT PRIMARY KEY, state TEXT NOT NULL, cursor TEXT, observed INTEGER, retry_at INTEGER, expires INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS github_mention_draft (
    route TEXT NOT NULL, source_id TEXT NOT NULL, revision TEXT NOT NULL, digest TEXT NOT NULL,
    draft_id TEXT NOT NULL UNIQUE, conversation TEXT NOT NULL, anchor TEXT NOT NULL,
    author TEXT NOT NULL, url TEXT NOT NULL, kind TEXT NOT NULL,
    state TEXT NOT NULL, previous_revision TEXT, body TEXT, version INTEGER NOT NULL DEFAULT 0,
    verified INTEGER NOT NULL, transport TEXT NOT NULL,
    PRIMARY KEY (route,source_id,revision)
  )`,
];

const checkpoint = z.object({
  state: z.enum(["current", "gap", "unavailable"]),
  cursor: z
    .string()
    .nullable()
    .transform((value) => (value ? cursorSchema.parse(JSON.parse(value)) : null)),
  observed: positive.nullable(),
  retryAt: positive.nullable(),
  expires: positive.nullable(),
});

export const mentionViewSchema = z.object({
  draftId: key,
  sourceId: key,
  conversation: key,
  anchor: key,
  author: key,
  url: z.url(),
  kind: z.enum(["comment", "review", "inline"]),
  revision: key,
  previousRevision: key.nullable(),
  verified: positive,
  transport: z.enum(["relay", "refresh", "both"]),
  state: z.enum(["ready", "saved"]),
  body: z.string().max(65536),
  version: z.number().int().nonnegative(),
});

export const mentionGroupSchema = z.object({
  handle: key,
  mode: z.enum(["app", "personal"]),
  state: checkpoint.shape.state,
  observed: positive.nullable(),
  retryAt: positive.nullable(),
  expires: positive.nullable(),
  drafts: z.array(mentionViewSchema),
});

export type MentionGroup = z.infer<typeof mentionGroupSchema>;

export type MentionView = z.infer<typeof mentionViewSchema>;

type Transport = "relay" | "refresh";

function digest(
  value: MentionSource | MentionBinding | (string | number | MentionBinding["identity"])[],
) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function route(binding: MentionBinding) {
  const parsed = bindingSchema.parse(binding);

  return digest({
    ...parsed,
    repository: parsed.repository.toLowerCase(),
    authorIds: [...new Set(parsed.authorIds)].sort(),
  });
}

function uniqueBindings(input: MentionBinding[]) {
  const routes = new Map<string, MentionBinding | null>();

  for (const binding of z.array(bindingSchema).parse(input)) {
    const address = digest([
      binding.identity,
      binding.repositoryId,
      binding.objectId,
      binding.handle,
    ]);

    routes.set(address, routes.has(address) ? null : binding);
  }

  return [...routes.values()].filter((value) => value !== null);
}

const priorSchema = z.object({
  draft_id: key,
  digest: key,
  state: z.enum(["pending", "ready", "saved", "superseded", "withdrawn"]),
  revision: key,
});

const unavailable = () => new Error("GitHub mention unavailable. Refresh the source.");

function mentionOwner(context: ExperimentalPluginRpcHandlerContext) {
  const user = context.experimental_callerUser;
  const session = context.experimental_humanActionContext;
  const workspace = z.object({ ownerKey: key }).safeParse(session);

  if (
    !workspace.success ||
    context.experimental_signal.aborted ||
    context.callerSurface !== "app" ||
    context.experimental_caller.kind !== "client" ||
    user?.role !== "owner" ||
    !session?.ownerInteractive ||
    !(session.expiresAt > Date.now())
  )
    return null;

  return {
    workspaceId: workspace.data.ownerKey,
    principal: user.userId,
    sessionId: session.sessionId,
  };
}

export class GitHubMentions {
  private readonly pending = new Map<string, Promise<void>>();
  constructor(
    private readonly db: Database.Database,
    private readonly authority: MentionAuthority,
    private readonly readers: MentionReaders & { events?: WakeReader; ready?: () => boolean },
    private readonly propose: () => string = randomUUID,
  ) {}

  status(binding: MentionBinding) {
    const row = this.db
      .prepare(
        "SELECT state,cursor,observed,retry_at AS retryAt,expires FROM github_mention_checkpoint WHERE route=?",
      )
      .get(route(binding));

    const status = checkpoint.parse(
      row ?? { state: "gap", cursor: null, observed: null, retryAt: null, expires: null },
    );

    if (status.expires !== null && status.expires <= Date.now()) status.state = "unavailable";

    return status;
  }

  private mark(
    binding: MentionBinding,
    state: "unavailable" | "gap" | "current",
    page?: WakePage,
    retryAt?: number,
  ) {
    const cursor = page
      ? JSON.stringify({
          streamId: page.streamId,
          scopeId: page.scopeId,
          after: page.nextCursor,
          highWater: page.highWater,
        })
      : null;

    const observed = state === "current" ? Date.now() : null;
    this.db
      .prepare(`INSERT INTO github_mention_checkpoint(route,state,cursor,observed,retry_at,expires)
      VALUES (?,?,?,?,?,?) ON CONFLICT(route) DO UPDATE SET state=excluded.state,
      cursor=coalesce(excluded.cursor,cursor),observed=coalesce(excluded.observed,observed),
      retry_at=excluded.retry_at,expires=excluded.expires`)
      .run(route(binding), state, cursor, observed, retryAt ?? null, page?.verifiedUntil ?? null);
  }

  views(binding: MentionBinding) {
    if (this.status(binding).state !== "current") return [];

    return z.array(mentionViewSchema).parse(
      this.db
        .prepare(`SELECT draft_id AS draftId, source_id AS sourceId, conversation,anchor, author,url,kind,
      revision,previous_revision AS previousRevision,verified,transport,state,body,version
      FROM github_mention_draft WHERE route=? AND state IN ('ready','saved') ORDER BY verified DESC,source_id`)
        .all(route(binding)),
    );
  }

  async bindings(context?: ExperimentalPluginRpcHandlerContext) {
    if (this.readers.ready?.() === false) return [];
    const owner = context && mentionOwner(context);

    if (owner === null) return [];
    const bindings = uniqueBindings(await this.authority.resolve(context));

    if (this.readers.ready?.() === false) return [];

    if (!context || !owner) return bindings;
    const current = mentionOwner(context);

    if (
      current?.sessionId !== owner.sessionId ||
      current.workspaceId !== owner.workspaceId ||
      current.principal !== owner.principal
    )
      return [];

    return bindings.filter(
      (binding) =>
        binding.workspaceId === owner.workspaceId && binding.principal === owner.principal,
    );
  }

  private async check(binding: MentionBinding, context?: ExperimentalPluginRpcHandlerContext) {
    const bindings = await this.bindings(context);

    if (!bindings.some((value) => route(value) === route(binding))) throw unavailable();
    context?.experimental_signal.throwIfAborted();
  }

  private stage(binding: MentionBinding, source: MentionSource, transport: Transport) {
    const proposed = this.propose();
    const owner = route(binding);
    const conversation = digest([owner, source.anchor, source.authorId]);
    const eventId = digest([conversation, source.kind, source.sourceId, source.revision]);
    const fingerprint = digest(source);

    const prior = priorSchema.optional().parse(
      this.db
        .prepare(`SELECT draft_id,digest,state,revision FROM github_mention_draft
      WHERE route=? AND source_id=? ORDER BY rowid DESC LIMIT 1`)
        .get(owner, source.sourceId),
    );

    if (prior) {
      const difference = Date.parse(source.revision) - Date.parse(prior.revision);

      if (difference < 0 || (difference === 0 && fingerprint !== prior.digest))
        throw new IncompleteRead();

      if (difference === 0) {
        this.db
          .prepare(`UPDATE github_mention_draft SET verified=?, transport=CASE WHEN transport=? THEN transport ELSE 'both' END
          WHERE draft_id=?`)
          .run(Date.now(), transport, prior.draft_id);

        if (prior.state !== "pending") return null;
      } else {
        this.db
          .prepare("UPDATE github_mention_draft SET state='superseded' WHERE draft_id=?")
          .run(prior.draft_id);
      }
    }

    this.db
      .prepare(`INSERT INTO github_mention_draft(route,source_id,revision,digest,draft_id,conversation,anchor,author,url,kind,state,previous_revision,verified,transport)
      VALUES (?,?,?,?,?,?,?,?,?,?,'pending',?,?,?) ON CONFLICT(route,source_id,revision) DO NOTHING`)
      .run(
        owner,
        source.sourceId,
        source.revision,
        fingerprint,
        proposed,
        conversation,
        source.anchor,
        source.author,
        source.url,
        source.kind,
        prior?.revision ?? null,
        Date.now(),
        transport,
      );

    return { binding, source, eventId, digest: fingerprint, conversation };
  }

  private async reconcile(binding: MentionBinding, transport: Transport, page?: WakePage) {
    const sources = await readMentions(binding, this.readers);
    await this.check(binding);
    const owner = route(binding);

    const tasks = this.db.transaction(() => {
      this.mark(binding, "gap");
      this.db
        .prepare(`UPDATE github_mention_draft SET state='withdrawn' WHERE route=? AND state IN ('ready','pending','saved')
        AND source_id NOT IN (SELECT value FROM json_each(?))`)
        .run(owner, JSON.stringify(sources.map((source) => source.sourceId)));

      return sources.map((source) => this.stage(binding, source, transport));
    })();

    for (const input of tasks) {
      if (!input) continue;
      await this.check(binding);

      if (page && page.verifiedUntil <= Date.now()) throw unavailable();

      const receipt = await this.authority.receive(input).catch((error) => {
        if (z.object({ retryAt: positive }).safeParse(error).success) throw error;
        throw new IncompleteRead();
      });

      const body = z.string().min(1).max(65536).parse(receipt.privateResponse);
      await this.check(binding);

      const updated = this.db
        .prepare(`UPDATE github_mention_draft SET state='ready',body=?
        WHERE route=? AND source_id=? AND revision=? AND digest=? AND state='pending'`)
        .run(body, owner, input.source.sourceId, input.source.revision, input.digest);

      if (updated.changes !== 1) throw new IncompleteRead();
    }
  }

  private async refresh(binding: MentionBinding, transport: Transport) {
    const status = this.status(binding);

    if (status.retryAt && status.retryAt > Date.now()) return;
    let page: WakePage | undefined;

    try {
      await this.check(binding);

      if (transport === "relay") {
        if (binding.identity.mode !== "app") return;

        if (!this.readers.events) throw unavailable();
        page = await this.readers.events(status.cursor);

        if (
          !page.streamId.startsWith(
            `${binding.identity.appId}:${binding.identity.installationId}:`,
          ) ||
          page.verifiedUntil <= Date.now()
        )
          throw unavailable();
      }

      const relevant =
        !page ||
        page.reconcileRequired ||
        !status.cursor ||
        status.state !== "current" ||
        page.streamId !== status.cursor.streamId ||
        page.scopeId !== status.cursor.scopeId ||
        page.events.some(
          (event) =>
            ["issue_comment", "pull_request_review", "pull_request_review_comment"].includes(
              event.event,
            ) &&
            event.repository?.toLowerCase() === binding.repository.toLowerCase() &&
            (!event.repositoryId || event.repositoryId === binding.repositoryId) &&
            (!event.number || event.number === binding.number),
        );

      if (relevant) await this.reconcile(binding, transport, page);

      if (page && binding.kind === "pr") {
        for (const hint of page.events) {
          if (
            hint.event !== "workflow_run" ||
            !hint.workflowRunId ||
            hint.repository?.toLowerCase() !== binding.repository.toLowerCase() ||
            (hint.repositoryId !== undefined && hint.repositoryId !== binding.repositoryId)
          )
            continue;
          await this.check(binding);

          if (page.verifiedUntil <= Date.now()) throw unavailable();
          await this.authority.reconcileCheck(binding, {
            eventId: digest([page.streamId, hint.sequence]),
            workflowRunId: hint.workflowRunId,
            runAttempt: hint.runAttempt,
          });
        }
      }

      await this.check(binding);

      if (page && page.verifiedUntil <= Date.now()) throw unavailable();
      this.mark(binding, "current", page);
    } catch (error) {
      if (this.readers.ready?.() === false) return;
      const rate = z.object({ retryAt: positive }).safeParse(error);
      this.mark(
        binding,
        error instanceof IncompleteRead ? "gap" : "unavailable",
        undefined,
        rate.success ? rate.data.retryAt : undefined,
      );
    }
  }

  private async serial(binding: MentionBinding, operation: () => Promise<void>) {
    const owner = route(binding);
    const previous = this.pending.get(owner);
    const next = previous ? previous.then(operation, operation) : operation();
    this.pending.set(owner, next);

    try {
      await next;
    } finally {
      if (this.pending.get(owner) === next) this.pending.delete(owner);
    }
  }

  async sync(transport: Transport | "poll") {
    for (const binding of await this.bindings()) {
      if (transport === "relay" && binding.identity.mode === "personal") continue;

      const route =
        transport === "poll" ? (binding.identity.mode === "app" ? "relay" : "refresh") : transport;

      await this.serial(binding, () => this.refresh(binding, route));
    }
  }

  async save(
    binding: MentionBinding,
    draftId: string,
    version: number,
    body: string,
    context: ExperimentalPluginRpcHandlerContext,
  ) {
    await this.serial(binding, async () => {
      await this.check(binding, context);
      await this.refresh(binding, "refresh");
      await this.check(binding, context);

      if (this.status(binding).state !== "current") throw unavailable();

      const updated = this.db
        .prepare(`UPDATE github_mention_draft SET body=?,state='saved',version=version+1
        WHERE draft_id=? AND route=? AND version=? AND state IN ('ready','saved')`)
        .run(z.string().min(1).max(65536).parse(body), draftId, route(binding), version);

      if (updated.changes !== 1) throw unavailable();
    });
  }
}
