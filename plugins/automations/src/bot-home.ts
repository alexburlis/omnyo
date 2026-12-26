import { createHash, randomUUID } from "node:crypto";
import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  ExperimentalPluginRpcHandlersWithContext,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  botHomeContract,
  homeAnswer,
  homeDependency,
  homeCheckpoint,
  type HomeCheckpoint,
  type HomeAnswer,
  type HomeDependency,
  type HomeDraft,
  type HomeInspection,
  type HomeSelection,
  type HomeTarget,
} from "./bot-home-contract.js";

export const botHomeMigration = `
CREATE TABLE bot_homes (
 id TEXT PRIMARY KEY, scope TEXT NOT NULL, thread_id TEXT UNIQUE,
 closed INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX bot_current_home ON bot_homes(scope) WHERE closed = 0;
CREATE TABLE bot_requests (
 position INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
 home_id TEXT NOT NULL REFERENCES bot_homes(id), owner TEXT NOT NULL,
 operation_key TEXT NOT NULL, intent TEXT NOT NULL, digest TEXT NOT NULL,
 phase TEXT NOT NULL CHECK (phase IN ('queued','submitting','unknown','accepted','running','held','completed','failed','cancelled','stopped')),
 snapshot TEXT NOT NULL, dependencies TEXT NOT NULL,
 cleanup_target TEXT, core_intent TEXT, core_id TEXT UNIQUE, core_digest TEXT, core_revision INTEGER NOT NULL DEFAULT 0,
 answer TEXT, checkpoint TEXT, placement TEXT, reason TEXT, receipt_revision INTEGER NOT NULL DEFAULT -1,
 UNIQUE(owner,operation_key)
);
CREATE INDEX bot_request_source ON bot_requests(owner,json_extract(snapshot,'$.draft.sourceThreadId'));
CREATE INDEX bot_request_order ON bot_requests(home_id,position);
CREATE TABLE bot_private_attempts (
 submission_id TEXT PRIMARY KEY REFERENCES bot_requests(id),request_id TEXT NOT NULL UNIQUE,
 receipt_digest TEXT NOT NULL,outcome TEXT NOT NULL,placement TEXT NOT NULL
);
`;

type Assignment = Pick<
  HomeInspection,
  | "profileId"
  | "name"
  | "project"
  | "role"
  | "roleRevision"
  | "usage"
  | "route"
  | "hold"
  | "paused"
> & {
  workspaceId: string;
  assignmentRevision?: number;
  audience: string;
  ownerId: string;
  target: HomeTarget;
  dependencies: HomeDependency[];
};

type Snapshot = {
  ownerId: string;
  workspaceId: string;
  audience: string;
  role: string;
  draft: HomeDraft;
  excerpt: string | null;
  dependencies: HomeDependency[];
};

type SubmissionKey = {
  submissionId: string;
  homeId: string;
  digest: string;
  ownerId: string;
};

export type HomeSubmission = SubmissionKey & {
  threadId: string | null;
  destination: { kind: "private-home"; homeId: string; audience: string };
  context: Snapshot;
  session: "fresh";
};

export type HomeReceipt = SubmissionKey & { revision: number } & (
    | { phase: "failed"; reason: string; threadId?: string; placement?: string }
    | { phase: "held"; reason: string }
    | ({
        threadId: string;
        placement: string;
        checkpoint?: HomeCheckpoint;
        dependencies: HomeDependency[];
      } & (
        | { phase: "accepted" | "running" | "stopped" }
        | { phase: "completed"; answer: HomeAnswer }
      ))
  );

type Source = {
  text: string;
  revision: string;
  dependencies: HomeDependency[];
} | null;

export interface HomePorts {
  sourceProject(ownerId: string, threadId: string): Promise<string | null>;
  targets(
    ownerId: string,
    projectId: string,
    workspaceId: string,
  ): HomeTarget[];
  resolve(
    ownerId: string,
    target: HomeTarget,
    workspaceId: string,
  ): Assignment | null;
  readSelection(
    assignment: Assignment,
    selection: HomeSelection,
  ): Source | Promise<Source>;
  authorized(
    assignment: Assignment,
    dependencies: readonly HomeDependency[],
  ): boolean;
  pause(assignment: Assignment): void;
  scheduledReplies?(
    assignment: Assignment,
  ): NonNullable<HomeInspection["scheduledReplies"]>;
  investigationCallbacks?(
    thread: string,
  ): import("@omnyo/plugin-sdk").InvestigationUpdate[];
  reconcile?(ownerId: string, homeId: string): Promise<void>;
  obligations(assignment: Assignment, threadId: string): string[];
  submit(input: HomeSubmission, recheck: () => boolean): Promise<HomeReceipt>;
  lookupReceipt(input: SubmissionKey): Promise<HomeReceipt | null>;
}

type Home = { id: string; thread_id: string | null };

const owner = privateOwner;

type Row = SubmissionKey & {
  phase: Exclude<HomeInspection["requests"][number]["phase"], "restricted">;
  operation_key: string;
  replySequence: number;
  snapshot: string;
  dependencies: string;
  reason: string | null;
  placement: string | null;
  answer: string | null;
  checkpoint: string | null;
  receipt_revision: number;
};

const columns =
  "position AS replySequence,id AS submissionId,home_id AS homeId,owner AS ownerId,digest,phase,operation_key,snapshot,dependencies,reason,placement,answer,checkpoint,receipt_revision";

const terminal = new Set<Row["phase"]>([
  "completed",
  "failed",
  "cancelled",
  "stopped",
]);

const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");

const scope = (a: Assignment) =>
  JSON.stringify([
    a.workspaceId,
    a.ownerId,
    a.target.projectId,
    a.target.assignmentId,
    a.target.generation,
    a.audience,
  ]);

const snapshot = (r: Row): Snapshot => JSON.parse(r.snapshot);

const manifest = (r: Row): HomeDependency[] =>
  homeDependency.array().parse(JSON.parse(r.dependencies));

const unavailable =
  "Private conversation unavailable. Check your assignment and access.";

const revoked =
  "Context changed. Start a fresh question without the unavailable source.";

export function privateOwner(caller: Caller) {
  const user = currentPrivateOwner(caller);

  if (!user) throw new Error(unavailable);

  return user;
}

function currentPrivateOwner(caller: Caller) {
  const user = caller.experimental_callerUser;
  const action = caller.experimental_humanActionContext;

  if (
    caller.experimental_caller.kind !== "client" ||
    caller.callerSurface !== "app" ||
    user?.role !== "owner" ||
    action?.ownerInteractive !== true ||
    !action.sessionId ||
    !("ownerKey" in action) ||
    typeof action.ownerKey !== "string" ||
    !action.ownerKey ||
    !(action.expiresAt > Date.now()) ||
    caller.experimental_signal.aborted
  )
    return null;

  return {
    userId: user.userId,
    workspaceId: action.ownerKey,
    sessionId: action.sessionId,
  };
}

export function createBotHomes(db: Db, ports: HomePorts | null) {
  function assignment(user: ReturnType<typeof owner>, target: HomeTarget) {
    const a = ports?.resolve(user.userId, target, user.workspaceId);

    if (
      !a ||
      a.ownerId !== user.userId ||
      a.workspaceId !== user.workspaceId ||
      !a.audience ||
      a.target.projectId !== target.projectId ||
      a.target.assignmentId !== target.assignmentId ||
      a.target.generation !== target.generation
    )
      throw new Error(unavailable);

    return a;
  }

  function current(a: Assignment) {
    return db
      .prepare<[string], Home>(
        "SELECT id,thread_id FROM bot_homes WHERE scope=? AND closed=0",
      )
      .get(scope(a));
  }

  function rows(home: Home) {
    return db
      .prepare<[string], Row>(
        `SELECT ${columns} FROM bot_requests WHERE home_id=? ORDER BY position`,
      )
      .all(home.id);
  }

  function excerpt(a: Assignment, selection: HomeSelection, source: Source) {
    if (
      !source ||
      source.revision !== selection.revision ||
      selection.start >= selection.end ||
      selection.end > source.text.length ||
      selection.end - selection.start > 16384 ||
      !ports?.authorized(a, source.dependencies)
    )
      throw new Error(revoked);
    const text = source.text.slice(selection.start, selection.end);

    if (digest(text) !== selection.digest || /[\uD800-\uDFFF]/u.test(text))
      throw new Error(revoked);

    return {
      text,
      dependencies: [
        ...source.dependencies,
        {
          kind: "excerpt" as const,
          id: selection.digest,
          revision: selection.revision,
        },
      ],
    };
  }

  function visible(a: Assignment, row: Row) {
    return ports?.authorized(a, manifest(row)) === true;
  }

  function obligations(a: Assignment, home: Home) {
    if (!ports) throw new Error(unavailable);

    const open = home.thread_id ? ports.obligations(a, home.thread_id) : [];

    if (
      db
        .prepare(
          "SELECT 1 FROM bot_requests WHERE home_id=? AND cleanup_target IS NOT NULL AND phase IN ('failed','completed','stopped') LIMIT 1",
        )
        .get(home.id)
    )
      open.push(
        "Workspace cleanup pending. Reconnect the original host and inspect again.",
      );

    return open;
  }

  function inspect(caller: Caller, target: HomeTarget): HomeInspection {
    const a = assignment(owner(caller), target);
    const home = current(a);
    const requests = home ? rows(home) : [];
    let queued = 0;

    return {
      target,
      ...(a.profileId && { profileId: a.profileId }),
      name: a.name,
      project: a.project,
      role: a.role,
      roleRevision: a.roleRevision,
      skills: a.dependencies.filter((d) => d.kind === "skill").map((d) => d.id),
      route: a.route,
      usage: a.usage,
      hold: a.hold,
      paused: a.paused,
      homeId: home?.id ?? null,
      scheduledReplies: ports?.scheduledReplies?.(a),
      investigationCallbacks:
        home?.thread_id && ports?.investigationCallbacks
          ? ports.investigationCallbacks(home.thread_id)
          : [],
      active: requests.some((r) => !terminal.has(r.phase)),
      obligations: home ? obligations(a, home) : [],
      requests: requests.map((r) => {
        const allowed = visible(a, r);
        const context = allowed ? snapshot(r) : null;

        return {
          id: r.submissionId,
          ...(allowed &&
            r.phase === "completed" &&
            r.answer && { replySequence: r.replySequence }),
          requestKey: r.operation_key,
          position: r.phase === "queued" ? ++queued : 0,
          phase: allowed ? r.phase : "restricted",
          question: context?.draft.question ?? null,
          excerpt: context?.excerpt ?? null,
          ...(context?.draft.selection && {
            evidenceThreadId: context.draft.selection.threadId,
          }),
          placement: allowed ? r.placement : null,
          checkpoint:
            allowed && r.checkpoint
              ? homeCheckpoint.parse(JSON.parse(r.checkpoint))
              : null,
          reason: allowed ? r.reason : revoked,
          answer:
            allowed && r.answer ? homeAnswer.parse(JSON.parse(r.answer)) : null,
          threadId:
            allowed && r.receipt_revision >= 0
              ? (home?.thread_id ?? null)
              : null,
        };
      }),
    };
  }

  const reserve = db.transaction(
    (
      caller: Caller,
      draft: HomeDraft,
      source: Source,
      initialScope: string,
    ) => {
      const a = assignment(owner(caller), draft.target);
      const intent = digest(JSON.stringify([scope(a), draft]));

      const replay = db
        .prepare<[string, string], { intent: string }>(
          "SELECT intent FROM bot_requests WHERE owner=? AND operation_key=?",
        )
        .get(a.ownerId, draft.operationKey);

      if (replay) {
        if (replay.intent !== intent)
          throw new Error("Request changed. Review it as a new question.");

        return false;
      }

      if (
        initialScope !== scope(a) ||
        a.paused ||
        a.hold ||
        a.roleRevision !== draft.roleRevision
      )
        throw new Error("Review the current role and access before asking.");

      const selected = draft.selection
        ? excerpt(a, draft.selection, source)
        : null;

      const dependencies = homeDependency.array().parse([
        ...a.dependencies.filter((d) => d.kind !== "role"),
        {
          kind: "role",
          id: draft.target.assignmentId,
          revision: a.roleRevision,
        },
        ...(selected?.dependencies ?? []),
      ]);

      if (!ports?.authorized(a, dependencies)) throw new Error(revoked);

      const context: Snapshot = {
        ownerId: a.ownerId,
        workspaceId: a.workspaceId,
        audience: a.audience,
        role: a.role,
        draft,
        excerpt: selected?.text ?? null,
        dependencies,
      };

      let home = current(a);

      if (!home) {
        home = { id: randomUUID(), thread_id: null };
        db.prepare("INSERT INTO bot_homes(id,scope) VALUES(?,?)").run(
          home.id,
          scope(a),
        );
      }

      const frozen = JSON.stringify(context);
      db.prepare(`INSERT INTO bot_requests(id,home_id,owner,operation_key,intent,digest,phase,snapshot,dependencies)
     VALUES(?,?,?,?,?,?,'queued',?,?)`).run(
        randomUUID(),
        home.id,
        a.ownerId,
        draft.operationKey,
        intent,
        digest(JSON.stringify([home.id, frozen])),
        frozen,
        JSON.stringify(dependencies),
      );

      return true;
    },
  );

  function settle(key: SubmissionKey, receipt: HomeReceipt) {
    db.transaction(() => {
      if (
        receipt.submissionId !== key.submissionId ||
        receipt.digest !== key.digest ||
        receipt.homeId !== key.homeId ||
        receipt.ownerId !== key.ownerId ||
        !Number.isSafeInteger(receipt.revision) ||
        receipt.revision < 0
      )
        throw new Error("Unmatched receipt");

      const row = db
        .prepare<[string], Row>(
          `SELECT ${columns} FROM bot_requests WHERE id=?`,
        )
        .get(key.submissionId);

      if (
        !row ||
        row.ownerId !== key.ownerId ||
        row.phase === "queued" ||
        row.homeId !== key.homeId ||
        row.digest !== key.digest ||
        terminal.has(row.phase) ||
        (row.receipt_revision >= receipt.revision &&
          !(
            row.phase === "unknown" && row.receipt_revision === receipt.revision
          ))
      )
        return;
      const dependencies = manifest(row);

      if ("threadId" in receipt && receipt.threadId) {
        if (
          !receipt.threadId ||
          !db
            .prepare(`UPDATE bot_homes SET thread_id=? WHERE id=? AND closed=0
           AND (thread_id IS NULL OR thread_id=?)`)
            .run(receipt.threadId, row.homeId, receipt.threadId).changes
        )
          throw new Error("Private destination changed");

        for (const dep of homeDependency
          .array()
          .parse("dependencies" in receipt ? receipt.dependencies : [])) {
          if (
            !dependencies.some(
              (d) =>
                d.kind === dep.kind &&
                d.id === dep.id &&
                d.revision === dep.revision,
            )
          )
            dependencies.push(dep);
        }
      }

      const checkpoint =
        "checkpoint" in receipt && receipt.checkpoint
          ? homeCheckpoint.parse(receipt.checkpoint)
          : null;

      for (const file of checkpoint?.artifacts ?? []) {
        if (
          file.owner !== row.ownerId ||
          !dependencies.some(
            (d) =>
              d.kind === "artifact" &&
              d.id === file.reference &&
              d.revision === file.revision,
          )
        )
          throw new Error("Unverified private artifact.");
      }

      db.prepare(`UPDATE bot_requests SET receipt_revision=?,phase=?,answer=?,reason=?,checkpoint=coalesce(?,checkpoint),
        placement=coalesce(?,placement),dependencies=? WHERE id=?`).run(
        receipt.revision,
        receipt.phase,
        receipt.phase === "completed"
          ? JSON.stringify(homeAnswer.parse(receipt.answer))
          : null,
        "reason" in receipt ? receipt.reason : null,
        checkpoint ? JSON.stringify(checkpoint) : null,
        "placement" in receipt ? receipt.placement : null,
        JSON.stringify(dependencies),
        row.submissionId,
      );
    }).immediate();
  }

  const claim = db.transaction((a: Assignment, allowLookup: boolean) => {
    const home = current(a);

    if (!home) return;

    const row = rows(home).find((r) => {
      if (terminal.has(r.phase)) return false;

      if (
        r.phase !== "queued" ||
        (visible(a, r) && snapshot(r).draft.roleRevision === a.roleRevision)
      )
        return true;
      db.prepare(
        "UPDATE bot_requests SET phase='failed', reason=? WHERE id=? AND phase='queued'",
      ).run(revoked, r.submissionId);

      return false;
    });

    if (!row) return;
    const { submissionId, homeId, ownerId, digest } = row;
    const key = { submissionId, homeId, ownerId, digest };

    if (row.phase !== "queued")
      return allowLookup
        ? { key, submission: null, revision: row.receipt_revision }
        : undefined;

    if (a.paused || a.hold) return;
    const context = snapshot(row);

    db.prepare("UPDATE bot_requests SET phase='submitting' WHERE id=?").run(
      submissionId,
    );

    const submission: HomeSubmission = {
      ...key,
      threadId: home.thread_id,
      context,
      destination: { kind: "private-home", homeId, audience: a.audience },
      session: "fresh",
    };

    return { key, submission, revision: row.receipt_revision };
  });

  async function advance(caller: Caller, target: HomeTarget, lookup: boolean) {
    if (!ports) throw new Error(unavailable);
    const a = assignment(owner(caller), target);
    const work = claim.immediate(a, lookup);

    if (!work) return;
    const { key, submission } = work;

    let result: HomeReceipt | null;

    try {
      result = submission
        ? await ports.submit(submission, () => {
            const fresh = assignment(owner(caller), target);

            return (
              scope(fresh) === scope(a) &&
              current(fresh)?.id === key.homeId &&
              !fresh.paused &&
              !fresh.hold &&
              fresh.roleRevision === submission.context.draft.roleRevision &&
              ports.authorized(fresh, submission.context.dependencies)
            );
          })
        : await ports.lookupReceipt(key);
    } catch {
      result = null;
    }

    if (!result) {
      db.prepare(`UPDATE bot_requests SET phase='unknown',reason='Check the original receipt before continuing.'
      WHERE id=? AND phase IN ('submitting','accepted','running','held') AND receipt_revision=?
        AND (? = 1 OR phase <> 'submitting' OR core_intent IS NOT NULL)`).run(
        key.submissionId,
        work.revision,
        Number(submission !== null),
      );

      return;
    }

    settle(key, result);

    if (terminal.has(result.phase)) await advance(caller, target, false);
  }

  const handlers: ExperimentalPluginRpcHandlersWithContext<
    typeof botHomeContract
  > = {
    async bot_home_targets({ threadId, statusOnly }, caller) {
      if (!ports) throw new Error(unavailable);
      const user = currentPrivateOwner(caller);

      if (!user) {
        if (statusOnly) return [];
        throw new Error(unavailable);
      }

      if (
        statusOnly &&
        !db
          .prepare(
            "SELECT 1 FROM bot_requests WHERE owner=? AND json_extract(snapshot,'$.draft.sourceThreadId')=? LIMIT 1",
          )
          .get(user.userId, threadId)
      )
        return [];
      const projectId = await ports.sourceProject(user.userId, threadId);
      const currentOwner = currentPrivateOwner(caller);

      if (
        !projectId ||
        !currentOwner ||
        currentOwner.userId !== user.userId ||
        currentOwner.workspaceId !== user.workspaceId ||
        currentOwner.sessionId !== user.sessionId
      ) {
        if (statusOnly) return [];
        throw new Error(unavailable);
      }

      return ports
        .targets(user.userId, projectId, user.workspaceId)
        .map((target) => {
          if (target.projectId !== projectId) throw new Error(unavailable);
          const a = assignment(user, target);
          const home = current(a);

          return {
            target,
            name: a.name,
            project: a.project,
            hasConversation:
              !!home &&
              rows(home).some((row) => {
                const { draft } = snapshot(row);

                return (
                  (draft.sourceThreadId ?? draft.selection?.threadId) ===
                    threadId && visible(a, row)
                );
              }),
          };
        })
        .filter((item) => !statusOnly || item.hasConversation);
    },
    bot_home_inspect(target, caller) {
      return inspect(caller, target);
    },
    async bot_home_preview({ target, selection }, caller) {
      const a = assignment(owner(caller), target);
      const source = await ports?.readSelection(a, selection);
      const live = assignment(owner(caller), target);

      if (scope(live) !== scope(a)) throw new Error(revoked);

      return { excerpt: excerpt(live, selection, source ?? null).text };
    },
    async bot_home_ask(input, caller) {
      const draft = structuredClone(input);
      const a = assignment(owner(caller), draft.target);

      const replay = db
        .prepare("SELECT 1 FROM bot_requests WHERE owner=? AND operation_key=?")
        .get(a.ownerId, draft.operationKey);

      if (
        !replay &&
        draft.sourceThreadId &&
        (draft.selection
          ? draft.selection.threadId !== draft.sourceThreadId
          : (await ports?.sourceProject(a.ownerId, draft.sourceThreadId)) !==
            draft.target.projectId)
      )
        throw new Error(unavailable);

      const source = await (draft.selection && !replay
        ? ports?.readSelection(a, draft.selection)
        : null);

      if (reserve.immediate(caller, draft, source ?? null, scope(a)))
        await advance(caller, draft.target, false);

      return inspect(caller, draft.target);
    },
    async bot_home_refresh(target, caller) {
      const a = assignment(owner(caller), target);
      const home = current(a);

      if (home && ports?.reconcile) await ports.reconcile(a.ownerId, home.id);
      await advance(caller, target, true);

      return inspect(caller, target);
    },
    bot_home_pause(target, caller) {
      const a = assignment(owner(caller), target);

      if (!ports) throw new Error(unavailable);
      ports.pause(a);

      return inspect(caller, target);
    },
    bot_home_cancel({ target, requestId }, caller) {
      const a = assignment(owner(caller), target);
      const home = current(a);

      if (
        !home ||
        !db
          .prepare(`UPDATE bot_requests SET phase='cancelled' WHERE id=? AND home_id=?
         AND phase IN ('queued','cancelled')`)
          .run(requestId, home.id).changes
      )
        throw new Error("Cannot cancel after submission.");

      return inspect(caller, target);
    },
    bot_home_close({ target, homeId, transfer }, caller) {
      db.transaction(() => {
        const a = assignment(owner(caller), target);
        const home = current(a);

        if (!home || home.id !== homeId) throw new Error(unavailable);
        const open = rows(home).filter((r) => !terminal.has(r.phase));

        if (
          obligations(a, home).length ||
          open.length !== transfer.length ||
          open.some(
            (r) =>
              r.phase !== "queued" ||
              !visible(a, r) ||
              !transfer.includes(r.submissionId),
          )
        )
          throw new Error(
            "Resolve active replies and questions. Select each queued request to move.",
          );
        db.prepare("UPDATE bot_homes SET closed=1 WHERE id=?").run(home.id);

        if (!open.length) return;
        const next = randomUUID();
        db.prepare("INSERT INTO bot_homes(id,scope) VALUES(?,?)").run(
          next,
          scope(a),
        );

        for (const row of open) {
          db.prepare(
            "UPDATE bot_requests SET home_id=?,digest=? WHERE id=?",
          ).run(
            next,
            digest(JSON.stringify([next, row.snapshot])),
            row.submissionId,
          );
        }
      }).immediate();

      return inspect(caller, target);
    },
  };

  return { handlers, advance, settle };
}
