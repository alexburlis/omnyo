import type {
  ExperimentalPluginRpcHandlerContext,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { z } from "zod";
import {
  current,
  eligible,
  hash,
  investigation,
  launchResult,
  readable,
  reference,
  terminal,
  validateResult,
  type Investigation,
  type LaunchCommand,
  type LiveEvidence,
  type Reference,
  type Source,
  type Submission,
} from "./pr-investigation-contract.js";
import type { Completion } from "./pr-investigation-receipts.js";

export const tables = {
  automations: "bot_pr_investigations",
  tasks: "task_bot_investigations",
};

export { investigationMigration } from "@omnyo/plugin-sdk";

const id = z.string().min(1);

const persisted = z.discriminatedUnion("phase", [
  z.strictObject({ phase: z.enum(["pending", "busy", "declined"]) }),
  z.strictObject({
    phase: z.enum(["reserved", "dispatching", "nonstart"]),
    token: id,
  }),
  z.strictObject({ phase: z.literal("running"), token: id, worker: id }),
  z.strictObject({
    phase: z.enum(["settled", "delivering", "delivered"]),
    token: id,
    receipt: z.strictObject({
      kind: z.literal("terminal"),
      worker: id,
      receiptId: id,
      terminal,
    }),
  }),
]);

type State = z.infer<typeof persisted>;

type Row = { intent: string; digest: string; revision: number; state: string };

type Attempt = {
  operationId: string;
  intent: Investigation;
  intentDigest: string;
  revision: number;
  state: State;
};

type HumanContext = Pick<
  ExperimentalPluginRpcHandlerContext,
  | "experimental_caller"
  | "experimental_callerUser"
  | "experimental_humanActionContext"
  | "callerSurface"
  | "experimental_signal"
>;

export interface InvestigationPorts {
  inspect(intent: Investigation): Promise<LiveEvidence>;
  beforeDelivery?(
    intent: Investigation,
    input: Submission,
    worker: string,
  ): Promise<void>;
  approved(intent: Investigation, intentDigest: string): Promise<boolean>;
  launch(command: LaunchCommand): Promise<z.infer<typeof launchResult>>;
  submit(
    input: Submission,
    beforeDispatch: () => Promise<void>,
    context?: HumanContext,
  ): Promise<void | "verified-nonstart">;
  lookup(input: Submission): Promise<Completion | null>;
  deliverHome(input: {
    deliveryId: string;
    homeId: string;
    reference: Reference;
    receiptId: string;
    intentDigest: string;
    historical: boolean;
  }): Promise<string>;
}

export function githubLaunch(
  api: Pick<PluginApi, "sdk">,
): InvestigationPorts["launch"] {
  return (input) =>
    api.sdk.plugins.callRpc({
      pluginId: "workspace-github",
      method: "githubLaunch",
      input,
      outputSchema: launchResult,
    });
}

export function ownerSession(
  context: HumanContext,
  intent?: Pick<Investigation, "ownerId" | "workspaceId">,
) {
  const identity = context.experimental_humanActionContext;
  const user = context.experimental_callerUser;

  return (
    !context.experimental_signal.aborted &&
    context.experimental_caller.kind === "client" &&
    context.callerSurface === "app" &&
    user?.role === "owner" &&
    identity?.ownerInteractive === true &&
    !!identity.ownerKey &&
    (!intent ||
      (user.userId === intent.ownerId &&
        identity.ownerKey === intent.workspaceId)) &&
    identity.expiresAt > Date.now()
  );
}

function human(context: HumanContext, intent?: Investigation) {
  if (!ownerSession(context, intent))
    throw new Error("Review this action in the owner app.");
}

const unknown = {
  kind: "held",
  reason: "Confirm the original submission before retrying.",
} as const;

const changed = {
  kind: "held",
  reason: "Refresh the check and review access again.",
} as const;

const restricted = {
  kind: "held",
  reason: "Restore access to the private destination.",
} as const;

export function createInvestigationOwner(
  source: Source,
  db: Database.Database,
  ports: InvestigationPorts,
) {
  const table = tables[source];

  function key(ref: Reference) {
    const parsed = reference.parse(ref);

    if ((parsed.kind === "private") !== (source === "automations"))
      throw new Error("Incorrect investigation owner.");

    return hash([source, parsed]);
  }

  function read(ref: Reference): Attempt {
    const operationId = key(ref);

    const row = db
      .prepare<[string], Row>(
        `SELECT intent,digest,revision,state FROM ${table} WHERE operation_id=?`,
      )
      .get(operationId);

    if (!row) throw new Error("Unknown investigation.");
    const intent = investigation.parse(JSON.parse(row.intent));

    if (hash(intent) !== row.digest || key(intent.reference) !== operationId)
      throw new Error("Investigation identity changed.");

    return {
      operationId,
      intent,
      intentDigest: row.digest,
      state: persisted.parse(JSON.parse(row.state)),
      revision: row.revision,
    };
  }

  function move(attempt: Attempt, next: State) {
    if (
      !db
        .prepare(
          `UPDATE ${table} SET state=?,revision=revision+1 WHERE operation_id=? AND revision=?`,
        )
        .run(JSON.stringify(next), attempt.operationId, attempt.revision)
        .changes
    )
      return false;
    attempt.revision++;
    attempt.state = next;

    return true;
  }

  async function allowed(i: Investigation) {
    const [live, approved] = await Promise.all([
      ports.inspect(i),
      ports.approved(i, hash(i)),
    ]);

    return approved === true && eligible(i, live);
  }

  function submission(a: Attempt, token: string): Submission {
    return {
      operationId: a.operationId,
      intent: a.intent,
      intentDigest: a.intentDigest,
      token,
    };
  }

  async function verifyDispatch(input: Submission) {
    const a = read(input.intent.reference);

    if (
      (a.state.phase !== "dispatching" && a.state.phase !== "running") ||
      hash(submission(a, a.state.token)) !== hash(input) ||
      !(await allowed(a.intent))
    )
      throw new Error("The investigation is no longer approved.");
  }

  async function reconcile(
    ref: Reference,
    mode: "deliver" | "receipt" = "deliver",
  ) {
    const a = read(ref);
    const { intent, state } = a;

    if (state.phase === "busy") return { kind: "busy" } as const;

    if (state.phase === "declined") return changed;

    if (!("token" in state)) return unknown;
    const token = state.token;

    const settle = () =>
      ports.launch({ action: "settle", reference: ref, token });

    if (state.phase === "reserved") return unknown;

    if (state.phase === "nonstart") return reconcileNonstart();

    if (state.phase === "dispatching" || state.phase === "running") {
      const evidence = await ports.lookup(submission(a, token));

      if (!evidence) return unknown;

      if (evidence.kind === "verified-nonstart") {
        if (
          state.phase !== "dispatching" ||
          !move(a, { phase: "nonstart", token })
        )
          return unknown;

        return reconcileNonstart();
      }

      if (state.phase === "running" && state.worker !== evidence.worker)
        return unknown;

      if (state.phase === "dispatching") {
        if (
          (await ports.launch({ action: "attach", reference: ref, token }))
            .kind !== "recorded"
        )
          return unknown;

        if (!move(a, { phase: "running", token, worker: evidence.worker }))
          return unknown;
      }

      if (evidence.kind === "running") return { kind: "running" } as const;
      validateResult(intent, evidence.terminal);

      if (!move(a, { phase: "settled", token, receipt: evidence }))
        return unknown;
    }

    if (!("receipt" in a.state)) return unknown;
    const { receipt } = a.state;

    if (a.state.phase === "settled") {
      if ((await settle()).kind !== "recorded") return unknown;

      if (!move(a, { phase: "delivering", token, receipt })) return unknown;
    }

    if (mode === "receipt") return restricted;

    if (a.state.phase !== "delivered" && ports.beforeDelivery) {
      if (!readable(intent, await ports.inspect(intent))) return restricted;
      await ports.beforeDelivery(intent, submission(a, token), receipt.worker);
    }

    let live = await ports.inspect(intent);

    if (!readable(intent, live)) return restricted;

    if (a.state.phase !== "delivered") {
      if (intent.destination.kind === "home") {
        const deliveryId = hash([
          a.operationId,
          intent.destination,
          receipt.receiptId,
        ]);

        const recorded = await ports.deliverHome({
          deliveryId,
          homeId: intent.destination.id,
          reference: ref,
          receiptId: receipt.receiptId,
          intentDigest: a.intentDigest,
          historical: !current(intent, live),
        });

        if (recorded !== deliveryId) return unknown;
      }

      if (!move(a, { phase: "delivered", token, receipt })) return unknown;

      if (intent.destination.kind === "home") {
        live = await ports.inspect(intent);

        if (!readable(intent, live)) return restricted;
      }
    }

    return {
      kind: "delivered" as const,
      ...receipt.terminal,
      historical: !current(intent, live),
      head: intent.head,
      checks: intent.checks,
      reference: ref,
    };

    async function reconcileNonstart() {
      if ((await settle()).kind === "recorded") move(a, { phase: "declined" });

      return changed;
    }
  }

  function start(context: HumanContext, request: Investigation) {
    return admit(request, { kind: "manual", context });
  }

  async function admit(
    request: Investigation,
    approval:
      | { kind: "manual"; context: HumanContext }
      | { kind: "rule"; current: () => boolean },
  ) {
    const intent = investigation.parse(request);
    const ref = intent.reference;
    const context = approval.kind === "manual" ? approval.context : undefined;

    function authorized() {
      if (approval.kind === "manual") {
        human(approval.context, intent);

        return true;
      }

      return (
        ref.kind === "private" &&
        intent.destination.kind === "detail" &&
        intent.destination.id === ref.requestId &&
        intent.audience === "private" &&
        approval.current()
      );
    }

    if (!authorized()) return changed;
    const operationId = key(ref);
    const intentDigest = hash(intent);

    if (!(await allowed(intent))) return changed;

    if (!authorized()) return changed;
    db.prepare(`INSERT INTO ${table}(operation_id, intent, digest, decision_id, state)
      VALUES (?,?,?,?,?) ON CONFLICT(operation_id) DO NOTHING`).run(
      operationId,
      JSON.stringify(intent),
      intentDigest,
      intent.decisionId,
      JSON.stringify({ phase: "pending" }),
    );
    const attempt = read(ref);

    if (attempt.intentDigest !== intentDigest)
      throw new Error("Review the changed action separately.");
    const state = attempt.state;

    if (state.phase !== "pending" && state.phase !== "reserved")
      return context ? inspect(context, ref) : reconcile(ref);

    const claim =
      state.phase === "reserved"
        ? { kind: "reserved" as const, token: state.token }
        : await ports.launch({ action: "reserve", reference: ref });

    if (claim.kind === "busy" || claim.kind === "follow") {
      move(attempt, { phase: "busy" });

      if (claim.kind === "follow") return claim;

      return { kind: "busy" } as const;
    }

    if (claim.kind !== "reserved") return unknown;
    const { token } = claim;

    if (
      state.phase === "pending" &&
      !move(attempt, { phase: "reserved", token })
    )
      return unknown;

    if (!(await stillApproved())) return abandon();

    const issued = await ports.launch({
      action: "issue",
      reference: ref,
      token,
    });

    if (issued.kind === "held") return abandon();

    if (issued.kind !== "issued") return unknown;

    if (!move(attempt, { phase: "dispatching", token })) return unknown;
    const input = submission(attempt, token);

    if (!(await stillApproved())) return abandon();

    const dispatched = await ports.submit(
      input,
      () => verifyDispatch(input),
      context,
    );

    if (dispatched === "verified-nonstart") return abandon();
    const result = await reconcile(ref);

    if (!authorized()) return restricted;

    return result;

    async function stillApproved() {
      return (
        (await allowed(intent)) &&
        (context ? ownerSession(context, intent) : authorized())
      );
    }

    async function abandon() {
      if (!move(attempt, { phase: "nonstart", token })) return unknown;

      return reconcile(ref);
    }
  }

  async function recoverReceipts(head?: string) {
    const rows = db
      .prepare<
        [string | null, string | null],
        { operation_id: string; ref: string }
      >(
        `SELECT operation_id,json_extract(intent,'$.reference') AS ref FROM ${table}
        WHERE json_extract(state,'$.phase') IN ('dispatching','running','settled','nonstart')
        AND (? IS NULL OR json_extract(intent,'$.head')=?) ORDER BY rowid`,
      )
      .all(head ?? null, head ?? null);

    let held = 0;

    for (const row of rows) {
      try {
        const ref = reference.parse(JSON.parse(row.ref));

        if (key(ref) !== row.operation_id)
          throw new Error("Unmatched investigation.");
        const settled = await reconcile(ref, "receipt");
        const phase = read(ref).state.phase;

        if (
          settled === unknown ||
          phase === "dispatching" ||
          phase === "settled" ||
          phase === "nonstart"
        )
          held++;
      } catch {
        held++;
      }
    }

    return { held };
  }

  async function inspect(context: HumanContext, ref: Reference) {
    human(context);
    const { intent } = read(ref);
    human(context, intent);

    await reconcile(ref, "receipt");
    human(context, intent);

    if (!readable(intent, await ports.inspect(intent))) return restricted;
    const result = await reconcile(ref);
    human(context, intent);

    return result;
  }

  async function resolveGithubLaunchIntent(
    input: Pick<LaunchCommand, "action" | "reference">,
    context: Pick<HumanContext, "experimental_caller">,
  ) {
    const caller = context.experimental_caller;

    if (caller.kind !== "plugin" || caller.pluginId !== "workspace-github")
      throw new Error("Only Workspace GitHub may read launch authority.");
    const a = read(input.reference);
    const { intent: i, state } = a;
    const { repo, repositoryId, prNumber, head, projectId, connection } = i;

    const target = {
      repo,
      repositoryId,
      prNumber,
      head,
      projectId,
      connection,
      ownerId: i.ownerId,
      workspaceId: i.workspaceId,
      assignmentId: i.assignmentId,
      generation: i.generation,
      watchId: i.watchId,
      epoch: i.epoch,
      revisions: i.checks.map((c) => c.revision),
      intentDigest: a.intentDigest,
      destination: i.destination.id,
      mode: i.confinement.kind === "read-only" ? "diagnose" : "fix",
    };

    switch (input.action) {
      case "reserve":
      case "issue":
        if (
          state.phase ===
            (input.action === "reserve" ? "pending" : "reserved") &&
          (await allowed(i))
        )
          return { ...target, evidence: { kind: "eligible" } };
        break;
      case "attach":
        if (state.phase === "dispatching" || state.phase === "running") {
          const receipt = await ports.lookup(submission(a, state.token));

          if (receipt && receipt.kind !== "verified-nonstart")
            return {
              ...target,
              evidence: {
                kind: "accepted",
                homeId: i.destination.kind === "home" ? i.destination.id : null,
              },
            };
        }

        break;
      case "settle":
        if (state.phase === "nonstart")
          return { ...target, evidence: { kind: "verified-nonstart" } };

        if ("receipt" in state)
          return { ...target, evidence: { kind: "settled" } };
    }

    throw new Error("Investigation evidence is unavailable.");
  }

  return {
    read,
    start,
    startRule: (i: Investigation, current: () => boolean) =>
      admit(i, { kind: "rule", current }),
    inspect,
    recoverReceipts,
    reconcile,
    verifyDispatch,
    resolveGithubLaunchIntent,
  };
}
