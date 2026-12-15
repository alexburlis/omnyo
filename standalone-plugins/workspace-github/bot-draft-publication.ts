import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type Database from "better-sqlite3";
import type { ExperimentalPluginRpcHandlerContext as Context } from "@omnyo/plugin-sdk";
import {
  draftBinding,
  draftCommand,
  draftIntent,
  draftState,
  draftView,
  patchSchema,
  type DraftBinding,
  type DraftCommand,
  type DraftEffect,
  type DraftJob,
  type DraftReply,
  type DraftState,
  type DraftView,
  type TestedPatch,
} from "./bot-draft-contract.js";

type Target = Pick<DraftBinding, "repo" | "number">;

export interface DraftAuthority {
  list(target: Target, context: Context): Promise<string[]>;
  readRetained?(binding: DraftBinding, context: Context): Promise<string>;
  // Only return retained, readable patches for the current protected request and audience.
  resolve(requestId: string, context: Context): Promise<DraftBinding>;
  // Synchronous final fence against claim, assignment, policy, account and grant revocation.
  authorize(binding: DraftBinding, effect: DraftEffect, digest: string, context: Context): boolean;
  link(
    requestId: string,
    receipt: { digest: string; number: number; head: string },
    context: Context,
  ): Promise<void>;
}

export type DraftGate = () => Promise<void>;

interface DraftRoute {
  ready(): boolean;
  exportPatch(binding: DraftBinding, signal: AbortSignal): Promise<TestedPatch>;
  publish(job: DraftJob, gate: DraftGate, signal: AbortSignal): Promise<DraftReply>;
}

export const draftMigrations = [
  `CREATE TABLE IF NOT EXISTS github_bot_publications (
    request_id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE, intent TEXT NOT NULL,
    reader TEXT NOT NULL, state TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1
  )`,
];

type RecordView = DraftView & { revision: number; reader: string };

function hash(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// Schema parsing fixes key order and rejects unknown fields before hashing.
function fingerprint<T>(value: T) {
  return hash(JSON.stringify(value));
}

function audience(binding: DraftBinding) {
  const {
    requestId,
    workspaceId,
    projectId,
    assignmentId,
    generation,
    principalId,
    audience,
    repositoryId,
    number,
  } = binding;

  return fingerprint({
    requestId,
    workspaceId,
    projectId,
    assignmentId,
    generation,
    principalId,
    audience,
    repositoryId,
    number,
  });
}

function owner(ctx: Context) {
  const action = ctx?.experimental_humanActionContext;
  const scope = z.object({ ownerKey: z.string().min(1).max(256) }).safeParse(action);

  if (
    ctx?.callerSurface !== "app" ||
    ctx.experimental_caller?.kind !== "client" ||
    ctx.experimental_callerUser?.role !== "owner" ||
    !scope.success ||
    !action?.ownerInteractive ||
    !(action.expiresAt > Date.now()) ||
    ctx.experimental_signal.aborted
  )
    throw new Error("Open this review in a verified owner session.");

  return {
    id: ctx.experimental_callerUser.userId,
    workspaceId: scope.data.ownerKey,
    sessionId: action.sessionId,
    expiresAt: action.expiresAt,
  };
}

function eligible(binding: DraftBinding) {
  return (
    binding.expiresAt > Date.now() &&
    binding.pushGrant !== binding.draftGrant &&
    binding.checks.every(
      (check) => check.head === binding.head && check.patchDigest === binding.patchDigest,
    )
  );
}

function canRead(row: RecordView, binding: DraftBinding) {
  return row.reader === audience(binding) && row.intent.repo === binding.repo;
}

async function noEffect(): Promise<never> {
  throw new Error("This request is read-only.");
}

export class BotDrafts {
  constructor(
    private readonly db: Database.Database,
    private readonly authority: DraftAuthority,
    private readonly route: DraftRoute,
  ) {}

  async list(target: Target, ctx: Context) {
    const viewer = owner(ctx);

    if (!this.route.ready()) return [];
    const requests = await this.authority.list(target, ctx);
    await Promise.all(
      requests.map((requestId) => this.resolve({ ...target, requestId, action: "review" }, ctx)),
    );

    if (!this.route.ready() || fingerprint(viewer) !== fingerprint(owner(ctx)))
      throw new Error("The protected request is unavailable.");

    return requests;
  }

  private read(requestId: string): RecordView | undefined {
    const row = z
      .object({
        intent: z.string(),
        digest: z.string(),
        reader: z.string(),
        state: z.string(),
        revision: z.int().positive(),
      })
      .optional()
      .parse(
        this.db.prepare("SELECT * FROM github_bot_publications WHERE request_id=?").get(requestId),
      );

    if (!row) return;
    const intent = draftIntent.parse(JSON.parse(row.intent));

    if (intent.requestId !== requestId || fingerprint(intent) !== row.digest)
      throw new Error("The publication record cannot be verified.");

    return { ...row, intent, state: draftState.parse(JSON.parse(row.state)) };
  }

  private save(row: RecordView, state: DraftState) {
    const changed = this.db
      .prepare(
        "UPDATE github_bot_publications SET state=?,revision=revision+1 WHERE request_id=? AND digest=? AND revision=?",
      )
      .run(JSON.stringify(draftState.parse(state)), row.intent.requestId, row.digest, row.revision);

    if (changed.changes !== 1) throw new Error("This decision has changed.");

    return { ...row, state, revision: row.revision + 1 };
  }

  private async resolve(command: DraftCommand, ctx: Context) {
    const viewer = owner(ctx);
    const binding = draftBinding.parse(await this.authority.resolve(command.requestId, ctx));

    if (
      ("kind" in binding.source &&
        (binding.source.connection !== binding.identity.mode ||
          binding.head !== binding.baseSha)) ||
      binding.repo !== command.repo ||
      binding.number !== command.number ||
      binding.requestId !== command.requestId ||
      viewer.id !== binding.principalId ||
      viewer.workspaceId !== binding.workspaceId ||
      fingerprint(viewer) !== fingerprint(owner(ctx))
    )
      throw new Error("The protected request is unavailable.");

    return binding;
  }

  private async patch(binding: DraftBinding, ctx: Context) {
    const { source } = binding;
    let change: TestedPatch;

    if ("kind" in source) {
      if (!this.authority.readRetained) throw new Error("The retained artifact is unavailable.");
      const patch = await this.authority.readRetained(binding, ctx);
      change = patchSchema.parse({
        patch,
        subject: binding.title,
        timestamp: source.timestamp,
        retained: { tree: source.tree, files: source.files },
      });
    } else {
      change = patchSchema.parse(await this.route.exportPatch(binding, ctx.experimental_signal));

      if (!("commitObject" in change)) throw new Error("A reviewed commit is required.");
    }

    if (hash(change.patch) !== binding.patchDigest)
      throw new Error("The tested patch changed. Review a new result.");

    return change;
  }

  private async review(
    command: DraftCommand,
    binding: DraftBinding,
    row: RecordView | undefined,
    ctx: Context,
  ) {
    if (row?.state.phase === "private") {
      if (fingerprint(binding) !== row.intent.bindingDigest) return {};

      return { patch: (await this.patch(binding, ctx)).patch };
    }

    if (row && row.state.phase !== "stale" && row.state.phase !== "review") return {};

    if (!eligible(binding) || !this.route.ready())
      throw new Error("The patch needs current checks and both publication grants.");
    const change = await this.patch(binding, ctx);
    const bindingDigest = fingerprint(binding);
    const changeDigest = fingerprint(change);

    if (
      row?.state.phase === "review" &&
      row.intent.bindingDigest === bindingDigest &&
      row.intent.changeDigest === changeDigest
    )
      return { patch: change.patch };
    const runId = "bot-" + randomUUID();

    const {
      repo,
      number,
      requestId,
      repositoryId,
      baseBranch,
      baseSha,
      head,
      patchDigest,
      checks,
      identity,
      title,
      body,
      projectId,
    } = binding;

    const seed = {
      repo,
      number,
      requestId,
      repositoryId,
      baseBranch,
      baseSha,
      head,
      patchDigest,
      checks,
      identity,
      title,
      body,
      projectId,
      accountRevision: binding.accountRevision,
      connectionRevision: binding.connectionRevision,
      runId,
      branch: "github/auto-" + runId,
      bindingDigest,
      changeDigest,
      draft: true as const,
    };

    const preview = await this.route.publish(
      { kind: "preview", seed, change },
      noEffect,
      ctx.experimental_signal,
    );

    if (preview.kind !== "preview")
      throw new Error("GitHub could not verify the source or new branch. Check the original PR.");
    const intent = draftIntent.parse(preview.intent);

    const expected = draftIntent.parse({
      ...intent,
      ...seed,
      title: intent.title,
      body: intent.body,
    });

    if (
      fingerprint(intent) !== fingerprint(expected) ||
      fingerprint(await this.resolve(command, ctx)) !== bindingDigest
    )
      throw new Error("The review changed. Open the latest patch.");

    const changed = this.db
      .prepare(`INSERT INTO github_bot_publications(request_id,digest,intent,reader,state)
      VALUES (?,?,?,?,?) ON CONFLICT(request_id) DO UPDATE SET digest=excluded.digest,intent=excluded.intent,
      state=excluded.state,revision=revision+1 WHERE revision=? AND reader=excluded.reader`)
      .run(
        requestId,
        fingerprint(intent),
        JSON.stringify(intent),
        audience(binding),
        JSON.stringify({ phase: "review" }),
        row?.revision ?? 0,
      );

    return changed.changes === 1 ? { patch: change.patch } : {};
  }

  private async settle(
    row: RecordView,
    reply: DraftReply,
    ctx: Context,
  ): Promise<DraftView["problem"]> {
    if (reply.kind === "missing") return "unavailable";

    if (
      reply.kind === "preview" ||
      reply.kind === "conflict" ||
      reply.head !== row.intent.publishedHead
    )
      return "conflict";

    if (row.state.phase === "pushing" && reply.kind === "push") {
      this.save(row, { ...row.state, phase: "branch" });

      return;
    }

    if (row.state.phase === "drafting" && reply.kind === "draft") {
      const verified = this.save(row, { ...row.state, phase: "verified", number: reply.number });
      await this.link(verified, ctx);

      return;
    }

    return "conflict";
  }

  private async link(row: RecordView, ctx: Context) {
    if (row.state.phase !== "verified") return;
    const { number } = row.state;
    const { repo, requestId, number: source } = row.intent;

    const binding = await this.resolve(
      { repo, number: source, requestId, action: "check", digest: row.digest },
      ctx,
    );

    if (
      !this.route.ready() ||
      !canRead(row, binding) ||
      fingerprint(binding) !== row.intent.bindingDigest ||
      !eligible(binding)
    )
      throw new Error("The protected request changed.");
    await this.authority.link(
      row.intent.requestId,
      { digest: row.digest, number, head: row.intent.publishedHead },
      ctx,
    );
    this.save(row, { ...row.state, phase: "delivered" });
  }

  private async send(
    command: DraftCommand,
    row: RecordView,
    ctx: Context,
  ): Promise<DraftView["problem"]> {
    const { state, intent, digest } = row;

    if (state.phase !== "review" && state.phase !== "branch") return;

    if (state.phase === "branch" && state.blocked) return state.blocked;
    const effect = state.phase === "review" ? "push" : "draft";

    const current = async () => {
      const binding = await this.resolve(command, ctx);

      if (
        !eligible(binding) ||
        fingerprint(binding) !== intent.bindingDigest ||
        !this.route.ready() ||
        (state.phase === "branch" &&
          (state.expiresAt <= Date.now() || state.owner !== owner(ctx).id))
      )
        throw new Error("Publication approval is no longer current.");

      return binding;
    };

    let issued: RecordView | undefined;
    let problem: "access" | "changed" | "conflict" = "changed";

    try {
      const binding = await current();
      const change = await this.patch(binding, ctx);

      if (fingerprint(change) !== intent.changeDigest) throw new Error("The patch has changed.");
      problem = "conflict";

      const job: DraftJob =
        effect === "push" ? { kind: "push", intent, change } : { kind: "draft", intent };

      const reply = await this.route.publish(
        job,
        async () => {
          problem = "access";
          const fresh = await current();
          const actor = owner(ctx);

          if (issued || this.authority.authorize(fresh, effect, digest, ctx) !== true)
            throw new Error("Publication authorization changed.");
          issued = this.save(
            row,
            state.phase === "review"
              ? {
                  phase: "pushing",
                  pushAttempt: randomUUID(),
                  approvedAt: Date.now(),
                  owner: actor.id,
                  expiresAt: Math.min(fresh.expiresAt, actor.expiresAt),
                }
              : { ...state, phase: "drafting", draftAttempt: randomUUID() },
          );
        },
        ctx.experimental_signal,
      );

      if (!issued) {
        problem = "conflict";
        throw new Error("The publication was not handed off.");
      }

      const issue = await this.settle(issued, reply, ctx);

      if (issue || effect !== "push") return issue;
      const branch = this.read(command.requestId);

      if (branch?.state.phase === "branch") return this.send(command, branch, ctx);

      return;
    } catch {
      const actual = this.read(command.requestId);

      if (!issued && actual?.revision === row.revision) {
        if (state.phase === "review") this.save(row, { phase: "stale" });
        else if (this.route.ready()) this.save(row, { ...state, blocked: problem });
      }

      if (issued) return "unavailable";

      return actual && actual.revision !== row.revision ? undefined : problem;
    }
  }

  async run(input: DraftCommand, ctx: Context): Promise<DraftView> {
    const command = draftCommand.parse(input);
    const binding = await this.resolve(command, ctx);
    const row = this.read(command.requestId);

    if (row && !canRead(row, binding)) throw new Error("This publication is private.");
    let patch: string | undefined;
    let problem: DraftView["problem"];

    if (command.action === "review") {
      try {
        ({ patch } = await this.review(command, binding, row, ctx));
      } catch {
        if (!row)
          throw new Error(
            "Cannot verify this patch. Check the repository, tests and publication access.",
          );
        problem = "changed";
      }
    } else {
      if (!row || row.digest !== command.digest)
        throw new Error("Review the current publication first.");

      switch (command.action) {
        case "decline":
          if (row.state.phase === "review") this.save(row, { phase: "private" });
          break;
        case "approve":
          if (row.state.phase === "review") problem = await this.send(command, row, ctx);
          break;
        case "continue":
          if (row.state.phase === "branch") problem = await this.send(command, row, ctx);
          break;
        case "check":
          if (row.state.phase === "pushing" || row.state.phase === "drafting") {
            if (
              !this.route.ready() ||
              !eligible(binding) ||
              binding.accountRevision !== row.intent.accountRevision ||
              binding.connectionRevision !== row.intent.connectionRevision ||
              fingerprint(binding.identity) !== fingerprint(row.intent.identity)
            ) {
              problem = "access";
              break;
            }

            try {
              const reply = await this.route.publish(
                {
                  kind: "read",
                  intent: row.intent,
                  effect: row.state.phase === "pushing" ? "push" : "draft",
                },
                noEffect,
                ctx.experimental_signal,
              );

              problem = await this.settle(row, reply, ctx);
            } catch {
              problem = "unavailable";
            }
          } else if (row.state.phase === "verified") {
            try {
              await this.link(row, ctx);
            } catch {
              problem = "unavailable";
            }
          }

          break;
      }
    }

    const visible = await this.resolve(command, ctx);
    const current = this.read(command.requestId);

    if (!current || !canRead(current, visible)) throw new Error("This publication is private.");

    if (current.state.phase === "branch") {
      problem ??= current.state.blocked;

      if (current.state.expiresAt <= Date.now() || !this.route.ready()) problem = "access";
    }

    if (current.intent.bindingDigest !== fingerprint(visible) || !eligible(visible))
      problem = "changed";

    const view: DraftView = {
      intent: current.intent,
      digest: current.digest,
      state: current.state,
    };

    if (problem) view.problem = problem;

    if (patch && hash(patch) === current.intent.patchDigest) view.patch = patch;

    return draftView.parse(view);
  }
}
