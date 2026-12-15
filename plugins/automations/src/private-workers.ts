import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
  BotSubmissionApi,
  PluginApi,
  PrivateWorkers,
  WorkerReview,
  WorkerRequest,
  WorkerReader,
  WorkerLookup,
  WorkerReceipt,
  ExperimentalPluginRpcHandlerContext as Caller,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import { privateOwner, type HomePorts } from "./bot-home.js";
import { homeDependency } from "./bot-home-contract.js";
import { createAccessStore, scopeFor } from "./bot-access-store.js";
import type { createBotAccess } from "./bot-access.js";

export const privateWorkerMigration = `
CREATE TABLE bot_selection_workers(
  reference TEXT PRIMARY KEY, source_position INTEGER NOT NULL REFERENCES bot_requests(position),
  review TEXT NOT NULL, digest TEXT NOT NULL, operation TEXT UNIQUE, intent TEXT,
  receipt TEXT UNIQUE, result TEXT, completion TEXT, transfer TEXT,
  cleanup TEXT
)`;

export const privateWorkerRepairMigration = `
ALTER TABLE bot_selection_workers ADD COLUMN attempt INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bot_selection_workers ADD COLUMN first_receipt TEXT;
ALTER TABLE bot_selection_workers ADD COLUMN question TEXT;
ALTER TABLE bot_selection_workers ADD COLUMN start INTEGER;
ALTER TABLE bot_selection_workers ADD COLUMN length INTEGER;
ALTER TABLE bot_selection_workers ADD COLUMN approval TEXT;
ALTER TABLE bot_selection_workers ADD COLUMN decision TEXT;
CREATE UNIQUE INDEX bot_selection_worker_approval ON bot_selection_workers(approval);
CREATE UNIQUE INDEX bot_selection_worker_decision ON bot_selection_workers(decision);
`;

type Intent = Parameters<BotSubmissionApi["lookupReceipt"]>[0];

type Submission = Parameters<PrivateWorkers["selection"]["submit"]>[1];

type Row = {
  reference: string;
  source_position: number;
  review: string;
  digest: string;
  operation: string | null;
  intent: string | null;
  receipt: string | null;
  result: string | null;
  completion: string | null;
  transfer: string | null;
  cleanup: string | null;
  attempt: number;
  first_receipt: string | null;
  question: string | null;
  start: number | null;
  length: number | null;
  approval: string | null;
  decision: string | null;
};

type Original = {
  thread: string;
  owner: string;
  answer: string;
  intent: string;
  request: string;
  dependencies: string;
  name: string;
  role: string;
};

const digest = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");

function selectionDigest(input: Submission) {
  return digest({
    sourceThreadId: input.sourceThreadId,
    sourceSeqEnd: input.sourceSeqEnd,
    projectId: input.projectId,
    workspaceId: input.workspaceId,
    assignmentId: input.assignmentId,
    roleRevision: input.roleRevision,
    revision: input.revision,
    operationKey: input.operationKey,
    audience: input.audience,
    generation: input.generation,
    grantRevision: input.grantRevision,
    recipient: input.recipient,
    destination: input.destination,
    excerpt: input.excerpt,
    session: input.session,
    question: input.question,
  });
}

function unavailable(): never {
  throw new Error(
    "This private worker is unavailable. Review the original reply and its access.",
  );
}

export function registerPrivateWorkers(
  api: PluginApi,
  db: Db,
  ports: HomePorts,
  access: ReturnType<typeof createBotAccess>,
) {
  const registry = api.experimental_botSources?.workers;
  const core = api.experimental_botSubmissions;
  const home = core?.privateAsk;

  if (registry?.issuer !== "automations" || !home?.workerReceipt || !core)
    return;
  const grantStore = createAccessStore(db);
  const receipts = home.workerReceipt;

  const rows = db.prepare<[string], Row>(
    "SELECT * FROM bot_selection_workers WHERE reference=?",
  );

  const source = db.prepare<[number], Original>(`
    SELECT h.thread_id AS thread,r.owner,p.outcome AS answer,r.core_intent AS intent,r.core_id AS request,r.dependencies,
    json_extract(roles.role,'$.name') AS name,json_extract(r.snapshot,'$.role') AS role
    FROM bot_requests r JOIN bot_private_attempts p ON p.submission_id=r.id AND p.request_id=r.core_id AND p.receipt_digest=r.core_digest
    JOIN bot_homes h ON h.id=r.home_id AND h.closed=0
    JOIN bot_assignments a ON a.id=json_extract(r.core_intent,'$.assignmentId')
    JOIN bot_profiles b ON b.id=a.profile_id AND b.state='active' AND a.state='active'
    JOIN bot_roles roles ON roles.profile_id=b.id AND roles.revision=coalesce(a.pinned_revision,b.role_revision)
    WHERE r.position=? AND r.phase='completed' AND r.answer IS NOT NULL AND h.thread_id IS NOT NULL`);

  const active = new Map<string, { ctx: Caller; input: Submission }>();

  function evidence(position: number) {
    const original = source.get(position) ?? unavailable();
    const { owner, thread, request, answer, role, name } = original;
    const i: Intent = JSON.parse(original.intent);
    const grant = i.grants[0] ?? unavailable();
    const g = grantStore.get(grant.grantId);

    if (
      g.principal !== owner ||
      g.duration !== "project" ||
      g.state !== "active" ||
      g.revision !== grant.revision ||
      g.connectionRevision !== grant.connectionRevision ||
      g.issuer !== grant.issuer ||
      g.artifact !== grant.artifact ||
      g.request.scope.assignmentId !== i.assignmentId ||
      g.request.scope.assignmentRevision !== i.assignmentRevision ||
      g.request.scope.generation !== i.generation ||
      g.request.scope.workspaceId !== i.workspaceId ||
      g.request.scope.profileId !== i.botId ||
      g.request.scope.unattended ||
      g.request.projectId !== i.projectId ||
      g.request.scope.operation !== "private.ask" ||
      g.request.scope.hostId !== i.route.hostId
    )
      return unavailable();

    const dependencies = homeDependency
      .array()
      .parse(JSON.parse(original.dependencies));

    const sources = dependencies.filter((d) => d.kind === "source");
    const prior = receipts(owner, i, sources);

    if (
      !prior ||
      prior.requestId !== request ||
      prior.threadId !== thread ||
      prior.state.phase !== "terminal" ||
      prior.state.outcome !== "completed" ||
      !name ||
      !role ||
      !answer
    )
      return unavailable();
    access.verifyForExecution(
      grant.grantId,
      grant.revision,
      scopeFor(owner, g.request),
      "inspect",
      i.roleRevision,
      i.route,
    );

    const revision = digest([
      owner,
      thread,
      position,
      prior.digest,
      answer,
      role,
      dependencies,
    ]);

    return {
      i,
      owner,
      thread,
      role,
      grant,
      sources,
      dependencies,
      view: {
        workspaceId: i.workspaceId,
        projectId: i.projectId,
        assignmentId: i.assignmentId,
        generation: i.generation,
        roleRevision: i.roleRevision,
        grantRevision: grant.revision,
        recipient: name,
        destination: "Private Side Chat",
        audience: i.audience,
        revision,
        text: answer,
      },
    };
  }

  function interactive(ctx: Caller, thread: string, position: number) {
    const viewer = privateOwner(ctx);
    const e = evidence(position);
    const { i } = e;

    if (
      e.thread !== thread ||
      e.owner !== viewer.userId ||
      i.workspaceId !== viewer.workspaceId
    )
      return unavailable();

    const live = ports.resolve(
      e.owner,
      {
        projectId: i.projectId,
        assignmentId: i.assignmentId,
        generation: i.generation,
      },
      i.workspaceId,
    );

    if (
      !live ||
      live.hold ||
      live.paused ||
      live.role !== e.role ||
      live.profileId !== i.botId ||
      live.assignmentRevision !== i.assignmentRevision ||
      !ports.authorized(live, e.dependencies)
    )
      return unavailable();

    return e;
  }

  function reviewed(input: Submission, ctx: Caller): WorkerReview {
    const { view, i, owner, thread, grant } = interactive(
      ctx,
      input.sourceThreadId,
      input.sourceSeqEnd,
    );

    const start = view.text.indexOf(input.excerpt);

    if (
      !input.excerpt.trim() ||
      input.excerpt.length > 16000 ||
      start < 0 ||
      start !== view.text.lastIndexOf(input.excerpt) ||
      !input.question.trim() ||
      input.question.length > 4000 ||
      input.session !== "isolated" ||
      input.revision !== view.revision ||
      input.assignmentId !== view.assignmentId ||
      input.grantRevision !== view.grantRevision ||
      input.generation !== view.generation ||
      input.workspaceId !== view.workspaceId ||
      input.projectId !== view.projectId ||
      input.recipient !== view.recipient ||
      input.roleRevision !== view.roleRevision ||
      input.audience !== view.audience ||
      input.destination !== view.destination
    )
      return unavailable();
    const { hostId, model, providerId } = i.route;

    return {
      lineage: input.operationKey,
      machineId: i.botId,
      title: "Ask about selection",
      revision: i.assignmentRevision,
      scope: {
        workspaceId: i.workspaceId,
        projectId: i.projectId,
        originThreadId: thread,
        principalId: owner,
        audience: i.audience,
        assignment: {
          kind: "private",
          assignmentId: i.assignmentId,
          generation: i.generation,
        },
        grantId: grant.grantId,
        grantRevision: grant.revision,
        roleRevision: i.roleRevision,
        policyRevision: i.policyRevision,
        executionRevision: i.executionRevision,
        hostId,
        environmentId: "empty/" + input.operationKey,
        policyDigest: view.revision,
      },
      steps: [
        {
          title: "Private question",
          owner: view.recipient,
          provider: providerId,
          model,
          operation: "private.ask",
          input: selectionDigest(input),
          outputSchema: { type: "string", minLength: 1, maxLength: 32768 },
          dependsOn: [],
          effect: "One private reply using only the reviewed text",
          source: { kind: "bot" },
        },
      ],
    };
  }

  function verified(row: Row, reader?: WorkerReader | null) {
    const review: WorkerReview = JSON.parse(row.review);
    const { scope } = review;

    if (reader) {
      if (!("experimental_caller" in reader) || reader.callerSurface !== "app")
        return unavailable();
      interactive(reader, scope.originThreadId, row.source_position);
    }

    const e = evidence(row.source_position);

    if (
      e.view.revision !== scope.policyDigest ||
      e.owner !== scope.principalId ||
      e.thread !== scope.originThreadId ||
      review.lineage !== row.reference ||
      review.steps[0]?.input !== row.digest
    )
      return unavailable();

    return { e, review };
  }

  function requestRow(request: WorkerRequest) {
    const row = rows.get(request.lineage) ?? unavailable();
    const { review, e } = verified(row);

    if (
      !isDeepStrictEqual(request.scope, review.scope) ||
      !isDeepStrictEqual(request.step, review.steps[0]) ||
      request.revision !== review.revision ||
      request.inputs.length
    )
      return unavailable();

    const next = request.attempt === row.attempt + 1;

    if (next) {
      const previous = status(row);

      if (
        !request.repair ||
        row.approval !== request.repair.decisionId ||
        previous.phase !== "returned" ||
        previous.effects.state !== "settled" ||
        previous.threadId !== request.repair.threadId ||
        previous.result !== "" ||
        row.transfer ||
        row.completion
      )
        return unavailable();
    } else if (
      request.attempt !== row.attempt ||
      (row.decision ?? null) !== (request.repair?.decisionId ?? null) ||
      (row.operation && row.operation !== request.operationKey)
    )
      return unavailable();

    return { row, e, next };
  }

  function status(row: Row): WorkerLookup {
    const { e } = verified(row);

    if (!row.intent) return { phase: "absent" };
    const i: Intent = JSON.parse(row.intent);

    if (
      !row.operation ||
      i.operationKey !== (row.decision ?? row.reference) ||
      i.destination !== "side-chat/" + i.operationKey ||
      i.contextDigest !== row.digest ||
      i.assignmentId !== e.i.assignmentId ||
      i.generation !== e.i.generation ||
      i.assignmentRevision !== e.i.assignmentRevision ||
      i.roleRevision !== e.i.roleRevision ||
      i.workspaceId !== e.i.workspaceId ||
      !isDeepStrictEqual(i.grants, e.i.grants)
    )
      return unavailable();
    const result = receipts(e.owner, i, e.sources);

    if (
      !result?.threadId ||
      result.threadId === e.thread ||
      (row.receipt && result.requestId !== row.receipt)
    )
      return { phase: "unknown" };

    const common = {
      operationKey: row.operation,
      requestId: result.requestId,
      threadId: result.threadId,
      evidence: [result.digest],
    };

    if (result.state.phase !== "terminal")
      return { ...common, phase: "running", wait: null };
    const complete = result.state.outcome === "completed";

    if (complete && (row.result === null || row.receipt !== result.requestId))
      return { phase: "unknown" };

    return {
      ...common,
      phase: "returned",
      result: complete ? row.result : undefined,
      effects: {
        state: complete ? "settled" : "failed",
        requestId: result.requestId,
        operationIds: [result.requestId],
      },
    };
  }

  function retry(row: Row, reader?: WorkerReader) {
    if (
      !reader ||
      !("experimental_caller" in reader) ||
      !row.question ||
      row.start === null ||
      row.length === null ||
      row.cleanup
    )
      return unavailable();
    const { e } = verified(row, reader);
    const { text, ...fields } = e.view;

    const input: Submission = {
      sourceThreadId: e.thread,
      sourceSeqEnd: row.source_position,
      ...fields,
      operationKey: row.reference,
      excerpt: text.slice(row.start, row.start + row.length),
      session: "isolated",
      question: row.question,
    };

    if (selectionDigest(input) !== row.digest) return unavailable();

    return { ctx: reader, input };
  }

  async function send(
    request: WorkerRequest,
    reader?: WorkerReader,
  ): Promise<WorkerReceipt> {
    const { row, e, next } = requestRow(request);

    const { ctx, input } = request.repair
      ? retry(row, reader)
      : (active.get(row.reference) ?? unavailable());

    const operationKey = request.repair?.decisionId ?? row.reference;
    const threadId = request.repair?.threadId ?? null;

    const current = () => {
      try {
        return (
          isDeepStrictEqual(reviewed(input, ctx), JSON.parse(row.review)) &&
          rows.get(row.reference)?.transfer === null &&
          rows.get(row.reference)?.operation === request.operationKey
        );
      } catch {
        return false;
      }
    };

    if (
      (!next && row.intent) ||
      !core ||
      !home ||
      row.transfer ||
      !isDeepStrictEqual(reviewed(input, ctx), JSON.parse(row.review))
    )
      return unavailable();

    const text = JSON.stringify({
      role: e.role,
      question: input.question,
      excerpt: input.excerpt,
    });

    const { i } = e;
    const { hostId, model, reasoningLevel } = i.route;

    const claimed = next
      ? db
          .prepare(
            "UPDATE bot_selection_workers SET operation=?,attempt=attempt+1,decision=approval,approval=NULL,intent=NULL,receipt=NULL,result=NULL WHERE reference=? AND attempt=? AND approval=? AND receipt=? AND completion IS NULL AND transfer IS NULL AND cleanup IS NULL",
          )
          .run(
            request.operationKey,
            row.reference,
            row.attempt,
            operationKey,
            row.receipt,
          )
      : db
          .prepare(
            "UPDATE bot_selection_workers SET operation=? WHERE reference=? AND intent IS NULL AND transfer IS NULL AND (operation IS NULL OR operation=?)",
          )
          .run(request.operationKey, row.reference, request.operationKey);

    if (!claimed.changes || !reasoningLevel || !current()) return unavailable();

    const intent = await home.prepare(
      {
        operationKey,
        attemptId: operationKey,
        workspaceId: i.workspaceId,
        projectId: i.projectId,
        assignmentId: i.assignmentId,
        generation: i.generation,
        assignmentRevision: i.assignmentRevision,
        botId: i.botId,
        roleRevision: i.roleRevision,
        policyRevision: i.policyRevision,
        executionRevision: i.executionRevision,
        purpose: "private-ask",
        audience: "private",
        rule: null,
        rootId: null,
        parentId: null,
        mode: "interactive",
        kind: "turn",
        destination: "side-chat/" + operationKey,
        grants: i.grants,
        contextDigest: row.digest,
        operationDigest: digest({ text, threadId }),
      },
      {
        hostId,
        model,
        reasoningLevel,
        threadId,
        recordHost(hostIdentity) {
          if (!current() || hostIdentity !== i.route.hostIdentity)
            return unavailable();
          db.prepare(
            "UPDATE bot_selection_workers SET cleanup=? WHERE reference=?",
          ).run(
            JSON.stringify({
              operationKey,
              workspaceId: i.workspaceId,
              assignmentId: i.assignmentId,
              projectId: i.projectId,
              generation: i.generation,
              audience: i.audience,
              contextDigest: row.digest,
              route: { hostId, hostIdentity },
            }),
            row.reference,
          );
        },
      },
      current,
      (receipt, result) => {
        if (
          !current() ||
          !receipt.threadId ||
          receipt.threadId === e.thread ||
          (threadId && receipt.threadId !== threadId) ||
          !db
            .prepare(
              "UPDATE bot_selection_workers SET first_receipt=coalesce(first_receipt,?),receipt=?,result=?,question=?,start=?,length=? WHERE reference=? AND operation=? AND receipt IS NULL",
            )
            .run(
              receipt.requestId,
              receipt.requestId,
              result,
              result ? null : input.question,
              result ? null : e.view.text.indexOf(input.excerpt),
              result ? null : input.excerpt.length,
              row.reference,
              request.operationKey,
            ).changes
        )
          return unavailable();
      },
    );

    if (
      !current() ||
      !db
        .prepare(
          "UPDATE bot_selection_workers SET intent=? WHERE reference=? AND operation=? AND intent IS NULL",
        )
        .run(JSON.stringify(intent), row.reference, request.operationKey)
        .changes
    ) {
      await home.release(intent);

      return unavailable();
    }

    try {
      await core.submit({ intent, text, threadId });
    } catch (error) {
      if (!(await core.lookupReceipt(intent))) throw error;
    }

    const outcome = status(rows.get(row.reference) ?? unavailable());

    if (outcome.phase === "unknown" || outcome.phase === "absent")
      return unavailable();

    return outcome;
  }

  async function find(ctx: Caller, key: string) {
    let row = rows.get(key);

    if (!row) return "absent" as const;
    verified(row, ctx);
    let result = status(row);

    if (
      registry?.issuer === "automations" &&
      !row.cleanup &&
      ((row.approval && result.phase === "returned" && result.result === "") ||
        (row.decision && result.phase === "absent"))
    ) {
      await registry.open(key, ctx);
      row = rows.get(key) ?? unavailable();
      verified(row, ctx);
      result = status(row);
    }

    if (result.phase === "absent" || result.phase === "unknown")
      return result.phase;

    if (result.phase === "returned" && row.cleanup && row.intent && home) {
      await home.release(JSON.parse(row.intent));
      db.prepare(
        "UPDATE bot_selection_workers SET cleanup=NULL WHERE reference=? AND intent=?",
      ).run(key, row.intent);
      verified(row, ctx);
    }

    const base = {
      operationKey: key,
      requestId: row.first_receipt ?? result.requestId,
    };

    if (result.phase === "running")
      return { ...base, status: "pending" as const, result: null };

    if (result.effects.state !== "settled" || typeof result.result !== "string")
      return unavailable();

    if (result.result === "")
      return { ...base, status: "pending" as const, result: null };

    if (!row.completion) {
      if (registry?.issuer !== "automations") return unavailable();
      await registry.open(key, ctx);
      const refreshed = rows.get(key) ?? unavailable();
      verified(refreshed, ctx);

      if (!refreshed.completion) return "unknown" as const;
    }

    return { ...base, status: "complete" as const, result: result.result };
  }

  const owner: PrivateWorkers = {
    current(reference, threadId, requestId) {
      try {
        const row =
          rows.get(reference) ??
          db
            .prepare<[string], Row>(
              "SELECT * FROM bot_selection_workers WHERE decision=?",
            )
            .get(reference) ??
          unavailable();

        if ((row.decision ?? row.reference) !== reference) return false;
        const result = status(row);

        return (
          (result.phase === "running" ||
            (result.phase === "returned" &&
              result.effects.state === "settled")) &&
          result.threadId === threadId &&
          result.requestId === requestId
        );
      } catch {
        return false;
      }
    },
    selection: {
      async source(ctx, id, seq) {
        return interactive(ctx, id, seq).view;
      },
      lookup: find,
      async submit(ctx, input) {
        const reference = input.operationKey;
        const review = reviewed(input, ctx);

        if (active.has(reference)) return unavailable();
        db.prepare(
          "INSERT INTO bot_selection_workers(reference,source_position,review,digest) VALUES(?,?,?,?) ON CONFLICT(reference) DO NOTHING",
        ).run(
          reference,
          input.sourceSeqEnd,
          JSON.stringify(review),
          selectionDigest(input),
        );
        const row = rows.get(reference) ?? unavailable();

        if (!isDeepStrictEqual(verified(row, ctx).review, review))
          return unavailable();
        active.set(reference, { ctx, input });

        try {
          await registry.open(reference, ctx);
          const result = await find(ctx, reference);

          if (result === "absent" || result === "unknown") return unavailable();

          return result;
        } finally {
          active.delete(reference);
        }
      },
    },
    workers: {
      observed(reader, projectId, active) {
        return (
          api.experimental_investigations?.workerHistory?.(
            reader,
            projectId,
            active,
          ) ?? []
        );
      },
      review(reference, reader) {
        return verified(rows.get(reference) ?? unavailable(), reader).review;
      },
      permits(review, access, reader, position) {
        try {
          const row = rows.get(review.lineage);

          if (
            !row ||
            (position !== undefined && position !== 0) ||
            (access !== "execute" && !reader)
          )
            return false;

          return isDeepStrictEqual(verified(row, reader).review, review);
        } catch {
          return false;
        }
      },
      async lookupReceipt(request) {
        const { row, next } = requestRow(request);

        return next ? { phase: "absent" } : status(row);
      },
      submit: send,
      async acceptResult(request, id, result) {
        const outcome = status(requestRow(request).row);

        return (
          outcome.phase === "returned" &&
          outcome.requestId === id &&
          outcome.effects.state === "settled" &&
          result === outcome.result
        );
      },
      async complete(review, key, results) {
        const row = rows.get(review.lineage) ?? unavailable();
        const latest = status(row);

        return (
          isDeepStrictEqual(verified(row).review, review) &&
          latest.phase === "returned" &&
          latest.effects.state === "settled" &&
          results.length === 1 &&
          results[0] === latest.result &&
          !!db
            .prepare(
              "UPDATE bot_selection_workers SET completion=? WHERE reference=? AND transfer IS NULL AND (completion IS NULL OR completion=?)",
            )
            .run(key, row.reference, key).changes
        );
      },
      transferStatus(review, key) {
        const row = rows.get(review.lineage) ?? unavailable();
        const state = status(row);

        return row.transfer === key &&
          (state.phase === "returned" ||
            (state.phase === "absent" && !active.has(row.reference)))
          ? "confirmed"
          : "unknown";
      },
      async transfer(reader, review, _action, key) {
        const row = rows.get(review.lineage) ?? unavailable();

        if (!isDeepStrictEqual(verified(row, reader).review, review))
          return false;
        const state = status(row);

        if (
          !db
            .prepare(
              "UPDATE bot_selection_workers SET transfer=? WHERE reference=? AND completion IS NULL AND (transfer IS NULL OR transfer=?)",
            )
            .run(key, row.reference, key).changes
        )
          return false;

        if (state.phase === "running") {
          if (!api.experimental_botRuns) return unavailable();
          api.experimental_botRuns.pause(state.requestId);
        }

        return true;
      },

      approveRepair(reader, request, id) {
        const { row, next } = requestRow(request);
        const state = status(row);
        const review = verified(row, reader).review;

        if (
          next ||
          row.completion ||
          row.transfer ||
          row.receipt !== id ||
          state.phase !== "returned" ||
          state.effects.state !== "settled" ||
          state.result !== "" ||
          !isDeepStrictEqual(
            reviewed(retry(row, reader).input, reader as Caller),
            review,
          )
        )
          return unavailable();

        if (row.approval) return row.approval;
        const decision = randomUUID();

        if (
          !db
            .prepare(
              "UPDATE bot_selection_workers SET approval=? WHERE reference=? AND receipt=? AND approval IS NULL AND transfer IS NULL AND completion IS NULL",
            )
            .run(decision, row.reference, id).changes
        )
          return unavailable();

        return decision;
      },
      async remind() {
        return unavailable();
      },
      async recordResult() {
        return unavailable();
      },
    },
  };

  registry.register(owner);
}
