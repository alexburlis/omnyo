import { privateReviewWorker } from "./private-review-worker.js";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { dirname } from "node:path";
import type Database from "better-sqlite3";
import type {
  ExperimentalPluginRpcHandlerContext as Context,
  BotSourceDirectory,
  InvestigationApi,
  InvestigationRule,
  RuleResult,
  InvestigationUpdate,
  InvestigationOwner,
  InvestigationIssuer,
  InvestigationWatch,
  InvestigationAccess,
  InvestigationView,
  InvestigationAction,
  PluginApi,
} from "@omnyo/plugin-sdk";
import { botDigest, defaults, threadScope } from "./bot-ledger.js";
import {
  botReservations,
  listThreadQuestions,
  workAttemptThreads,
  getProject,
  getThread,
  isPrivateBotThread,
} from "@omnyo/db";
import type { LoggedPendingInteractionWorkSessionDeps as Deps } from "../../types.js";
import {
  hash,
  investigation,
  eligible,
  reference,
  readable,
  current as currentEvidence,
  type Investigation,
  type Source,
  type LiveEvidence,
} from "./pr-investigation-contract.js";
import { tables, ownerSession } from "./pr-investigation.js";
import { createInvestigationReceipts } from "./pr-investigation-receipts.js";
import {
  registerInvestigations,
  investigationHomeDelivery,
  investigationAdmission,
  workInvestigationFence,
} from "./pr-investigation-runtime.js";
import {
  editPlan,
  executeInvestigation,
  hold,
  hostCall,
  operation,
  type Runtime,
} from "./pr-investigation-execution.js";

type Store = Database.Database;

type Registration = {
  db: Store;
  owner: ReturnType<typeof registerInvestigations>;
  access: InvestigationOwner;
  live: () => void;
  inspect: (i: Investigation) => LiveEvidence;
};

type Caller = () => { userId: string; actor: string };

type Decision = {
  rule?: InvestigationRule;
  intent: Investigation;
  grants: InvestigationAccess["grants"];
  name: string;
  project: string;
};

type ReviewRow = { intent: string; expires: number; approved: number };

function authority(
  w: InvestigationWatch,
  a: InvestigationAccess,
  task: number | null,
) {
  return hash([
    w.grantId,
    w.grantRevision,
    w.connectionRevision,
    w.scope,
    w.epoch,
    { ...a, home: undefined },
    task,
  ]);
}

function held(reason: string): InvestigationView {
  return {
    kind: "held",
    reason,
    recovery:
      "Check the assignment, selected checks and private access, then refresh.",
  };
}

function details(i: Investigation, decision: Decision) {
  return {
    bot: decision.name,
    project: decision.project,
    repo: i.repo,
    prNumber: i.prNumber,
    head: i.head,
    checks: i.checks.map(({ name, url, revision, attempt }) => ({
      name,
      url,
      revision,
      attempt,
    })),
  };
}

function limits(i: Investigation) {
  return {
    decisionId: i.decisionId,
    host: i.hostId,
    model: i.model,
    reads: i.limits.reads,
    wallMs: i.limits.wallMs,
    destination:
      i.destination.kind === "home"
        ? "your private bot home"
        : "private attempt details",
  };
}

type Knowledge = NonNullable<BotSourceDirectory["knowledge"]>;

type Check = NonNullable<Knowledge["privateCheck"]>;

type Prepare = Parameters<Knowledge["registerPrivateRecall"]>[1];

function verifiedSyntax(path: string, argv: readonly string[]) {
  if (
    !/^[a-zA-Z0-9_][\w./-]{0,159}$/u.test(path) ||
    path.split("/").includes("..") ||
    argv.length !== 3 ||
    argv[2] !== path
  )
    return null;
  const [command, option] = argv;

  if (command === "/usr/bin/plutil" && option === "-lint")
    return "property list syntax";

  if (command && /^\/bin\/(?:ba|da|z)?sh$/u.test(command) && option === "-n")
    return command.slice(5) + " syntax";

  return null;
}

export function createInvestigationService(
  deps: Deps,
  runtime: Runtime,
  memory?: () => Prepare,
) {
  const { db } = deps;
  const receipts = createInvestigationReceipts(db.$client);
  const owners = new Map<Source, Registration>();

  let source:
    | { issuer: InvestigationIssuer; live: () => void; caller: Caller }
    | undefined;

  function github() {
    const current = source ?? hold();
    current.live();

    return current;
  }

  function registered(key: Source) {
    const r = owners.get(key) ?? hold();
    r.live();

    return r;
  }

  async function recover(key: Source, head?: string) {
    const registration = owners.get(key);

    if (!registration || !source) return;

    try {
      github();
      registration.live();
      const { held } = await registration.owner.recoverReceipts(head);

      if (held)
        deps.logger.warn(
          { owner: key, held },
          "Investigation receipts still awaiting confirmation",
        );
    } catch {
      deps.logger.warn(
        { owner: key },
        "Investigation owner unavailable during receipt recovery",
      );
    }
  }

  function access<K extends Source>(key: K) {
    return registered(key).access as Extract<InvestigationOwner, { kind: K }>;
  }

  function homeThread(id: string, scope: InvestigationWatch["scope"]) {
    const t = getThread(db, id);

    return (
      !!t &&
      t.projectId === scope.projectId &&
      t.ownerUserId === scope.principalId &&
      t.archivedAt === null &&
      t.deletedAt === null &&
      isPrivateBotThread(db, id)
    );
  }

  function attach(
    api: PluginApi,
    store: Store,
    plugin: InvestigationOwner,
    live: () => void,
  ) {
    const key = plugin.kind;
    const table = tables[key];

    function decision(id: string) {
      const row =
        store
          .prepare<[string], ReviewRow>(
            "SELECT * FROM " + table + "_reviews WHERE decision_id=?",
          )
          .get(id) ?? hold();

      const saved: Decision = JSON.parse(row.intent);

      return {
        ...saved,
        intent: investigation.parse(saved.intent),
        expires: row.expires,
        approved: row.approved,
      };
    }

    function inspect(i: Investigation): LiveEvidence {
      live();
      const w = github().issuer.inspect(i.ownerId, i.watchId) ?? hold();
      const s = w.scope;
      const saved = decision(i.decisionId);
      const profile = access("automations");
      const ref = i.reference;

      const task =
        ref.kind === "work"
          ? access("tasks").assignment(ref.taskId, s, i.checks[0]!.url)
          : null;

      const home = i.destination.kind === "home" ? i.destination.id : null;
      const homeDb = registered("automations").db;

      const destination =
        !home ||
        (!!homeDb
          .prepare(
            "SELECT 1 FROM bot_homes WHERE thread_id=? AND scope=? AND closed=0",
          )
          .get(
            home,
            JSON.stringify([
              s.workspaceId,
              s.principalId,
              s.projectId,
              s.assignmentId,
              s.generation,
              s.audience,
            ]),
          ) &&
          homeThread(home, s));

      const canRead =
        s.assignmentId === i.assignmentId &&
        s.projectId === i.projectId &&
        s.audience === i.audience &&
        s.principalId === i.ownerId &&
        s.hostId === i.hostId &&
        profile.readable(saved.grants, s);

      const identity = runtime.hostIdentity(i.hostId);

      const a =
        canRead && w.ready
          ? profile.access(
              s,
              i.confinement.kind === "approved-edit",
              i.checks[0]?.provider !== "status",
              w.connectionRevision,
              !!saved.rule,
            )
          : null;

      return {
        repo: w.target.repo,
        repositoryId: w.target.repositoryId,
        prNumber: w.target.number,
        head: w.head,
        checks: w.ready && w.epoch === i.epoch ? w.checks : [],
        ownerId: s.principalId,
        workspaceId: s.workspaceId,
        generation: s.generation,
        assignmentRevision: s.assignmentRevision,
        workGeneration: task,
        grantRevision: w.grantRevision,
        hostIdentity: identity ?? "",
        confined: !!identity && i.provider === "codex",
        authorityRevision: a ? authority(w, a, task) : "",
        active:
          !!a &&
          w.ready &&
          (!saved.rule || sameRule(saved.rule)) &&
          saved.approved === 1 &&
          saved.expires > Date.now(),
        canRead,
        destination,
        withinLimits: i.limits.starts === 1,
        placement: i.confinement.checkout,
      };
    }

    const owner = registerInvestigations(api, key, store, {
      async inspect(i) {
        return inspect(i);
      },
      async beforeDelivery(i, input, worker) {
        if (plugin.kind === "tasks" && i.reference.kind === "work") {
          const w = github().issuer.inspect(i.ownerId, i.watchId) ?? hold();

          if (
            plugin.assignment(i.reference.taskId, w.scope, i.checks[0]!.url) !==
            i.reference.generation
          )
            hold();
          workInvestigationFence(
            input,
            worker,
            w.scope.profileId,
            plugin,
          ).settle(receipts);
        }

        try {
          await github().issuer.verify(
            i.ownerId,
            i.watchId,
            i.head,
            i.epoch,
            i.checks.map((c) => c.revision),
          );
        } catch (error) {
          if (currentEvidence(i, inspect(i))) throw error;
        }
      },
      async approved(i, digest) {
        const saved = decision(i.decisionId);

        return (
          saved.approved === 1 &&
          saved.expires > Date.now() &&
          hash(saved.intent) === digest
        );
      },
      async submit(input, verify, context) {
        const i = input.intent;
        const original = github();
        const issuer = original.issuer;
        const w = issuer.inspect(i.ownerId, i.watchId) ?? hold();
        const profile = access("automations");
        const rule = decision(i.decisionId).rule;

        const a =
          profile.access(
            w.scope,
            i.confinement.kind === "approved-edit",
            i.checks[0]?.provider !== "status",
            w.connectionRevision,
            !!rule,
          ) ?? hold();

        const current = () =>
          (rule
            ? !context && sameRule(rule)
            : !!context && ownerSession(context, i)) &&
          original === github() &&
          registered(key).owner === owner &&
          eligible(i, inspect(i));

        const admission = investigationAdmission(db.$client, {
          async submit(submission, recheck, bind) {
            if (!current()) hold();
            await executeInvestigation(
              deps,
              runtime,
              submission,
              recheck,
              bind,
              {
                ...(rule && {
                  rule: { id: "event-" + rule.id, revision: rule.revision },
                }),
                caller: rule
                  ? () => {
                      if (
                        !current() ||
                        !a.grantSession ||
                        !api.experimental_botSources?.activeGrantSession(
                          i.ownerId,
                          a.grantSession,
                        )
                      )
                        hold();

                      return {
                        userId: i.ownerId,
                        actor: JSON.stringify([
                          "automations",
                          "event",
                          i.ownerId,
                          a.grantSession,
                          rule.id,
                          rule.revision,
                        ]),
                      };
                    }
                  : original.caller,
                access: a,
                watch: w,
                current,
                issuer,
                tasks: plugin.kind === "tasks" ? plugin : undefined,
                consume: () => profile.consume(a.grants),
              },
            );
          },
          async verifiedNonstart({ intent }) {
            return !db.$client
              .prepare("SELECT 1 FROM bot_reservations WHERE operation_key=?")
              .get(operation(intent));
          },
        });

        try {
          await admission.submit(input, verify, context);
        } catch (error) {
          if ((await admission.lookup(input))?.kind === "verified-nonstart")
            return "verified-nonstart" as const;
          throw error;
        }
      },
      async lookup(input) {
        return receipts.lookup(input);
      },
      async deliverHome(callback) {
        const { intent } = owner.read(callback.reference);
        const homes = registered("automations").db;

        const deliver = investigationHomeDelivery(
          homes,
          () => {
            const proof = inspect(intent);

            return (
              readable(intent, proof) &&
              intent.destination.id === callback.homeId &&
              hash(intent) === callback.intentDigest
            );
          },
          (item) => {
            homes
              .prepare(
                "UPDATE bot_investigation_callbacks SET reference=?,receipt_id=? WHERE delivery_id=?",
              )
              .run(
                JSON.stringify(item.reference),
                item.receiptId,
                item.deliveryId,
              );

            return true;
          },
        );

        return deliver(callback);
      },
    });

    return { db: store, owner, access: plugin, live, inspect };
  }

  function sameRule(rule: InvestigationRule) {
    const current = access("automations").event?.(rule.requestId);

    return !!current && hash(current) === hash(rule);
  }

  async function prepare(
    input: InvestigationAction,
    w: InvestigationWatch,
    ctx?: Context,
    rule?: InvestigationRule,
  ) {
    const { watchId, head, epoch, revision, taskId, action } = input;
    const s = w.scope;

    const ownerId = s.principalId,
      workspaceId = s.workspaceId;

    const { issuer } = github();
    const profile = access("automations");
    const key = taskId ? "tasks" : "automations";
    const table = tables[key];
    const store = registered(key).db;
    const edit = action.kind === "prepare-edit";

    if (!w.ready || w.head !== head || w.epoch !== epoch)
      return held("This check is no longer current.");
    const selected = w.checks.find((c) => c.revision === revision) ?? hold();

    const task = taskId
      ? access("tasks").assignment(taskId, s, selected.url)
      : null;

    if (taskId && task === null)
      return held("This check is not assigned to the selected Work item.");

    const a = profile.access(
      s,
      edit,
      selected.provider !== "status",
      w.connectionRevision,
      !!rule,
    );

    if (!a)
      return held(
        edit
          ? "Review private Ask and GitHub changes access for this project."
          : "Enable the assignment and review private Ask and GitHub log access.",
      );
    const hostIdentity = runtime.hostIdentity(s.hostId);

    if (!hostIdentity)
      return held(
        "Cannot verify read-only access. Reconnect the reviewed Mac and included Codex account.",
      );

    if (edit && !rule)
      await issuer.verify(ownerId, watchId, head, epoch, [revision]);
    const project = getProject(db, s.projectId) ?? hold();

    if (project.ownerUserId !== ownerId || project.deletedAt !== null) hold();

    if (input.home && (!a.home || !homeThread(a.home, s)))
      return held(
        "Open a verified private home first or choose private details.",
      );
    const requestId = rule?.requestId ?? randomUUID();
    const decisionId = randomUUID();

    const confinement = await (async (): Promise<
      Investigation["confinement"]
    > => {
      if (action.kind !== "prepare-edit")
        return { kind: "read-only", checkout: null, tests: [] };

      if (rule && !sameRule(rule)) hold();
      const plan = editPlan(deps, w, requestId, action.file);

      const planned = await hostCall(
        deps,
        "planPrivateEdit",
        plan,
        ctx?.experimental_signal,
      );

      return {
        kind: "approved-edit",
        checkout: { ...planned, head, placementId: requestId },
        files: [action.file],
        tests: [action.test],
        retain: dirname(planned.path),
      };
    })();

    const kinds: ("log" | "diff")[] = edit ? ["log", "diff"] : ["log"];

    const slices = await Promise.all(
      kinds.map(async (kind) => {
        if (rule && !sameRule(rule)) hold();

        const text = await issuer.read(
          ownerId,
          watchId,
          revision,
          kind,
          action.kind === "prepare-edit" ? action.file : undefined,
        );

        return {
          id: kind + "-" + revision,
          revision: hash(text),
          kind,
          checkRevision: revision,
        };
      }),
    );

    const i = investigation.parse({
      ownerId,
      workspaceId,
      projectId: s.projectId,
      assignmentId: s.assignmentId,
      assignmentRevision: s.assignmentRevision,
      generation: s.generation,
      reference: taskId
        ? { kind: "work", taskId, generation: task, attemptId: requestId }
        : {
            kind: "private",
            assignmentId: s.assignmentId,
            generation: s.generation,
            requestId,
          },
      provider: "codex",
      model: a.model,
      hostId: s.hostId,
      hostIdentity,
      repo: w.target.repo,
      repositoryId: w.target.repositoryId,
      prNumber: w.target.number,
      head,
      epoch,
      watchId,
      grantId: w.grantId,
      grantRevision: w.grantRevision,
      authorityRevision: authority(w, a, task),
      decisionId,
      connection: s.accountId.split(":")[0],
      audience: s.audience,
      checks: [selected],
      slices,
      confinement,
      limits: { starts: 1, reads: slices.length, wallMs: 120000 },
      destination: input.home
        ? { kind: "home", id: a.home }
        : { kind: "detail", id: requestId },
    });

    if (rule) {
      if (
        !sameRule(rule) ||
        rule.ownerId !== ownerId ||
        rule.expires <= Date.now()
      )
        hold();
    } else if (!ctx || !ownerSession(ctx, i)) hold();

    const saved: Decision = {
      intent: i,
      ...(rule && { rule }),
      grants: a.grants,
      name: a.name,
      project: project.name,
    };

    store
      .prepare(
        "INSERT INTO " +
          table +
          "_reviews(decision_id,intent,expires,approved) VALUES (?,?,?,?)",
      )
      .run(
        decisionId,
        JSON.stringify(saved),
        rule?.expires ?? Date.now() + 600000,
        rule ? 1 : 0,
      );

    return { saved, selected };
  }

  function eventDecision(store: Store, requestId: string) {
    const previous = store
      .prepare<[string], { intent: string }>(
        "SELECT intent FROM bot_pr_investigations_reviews WHERE json_extract(intent,'$.rule.requestId')=?",
      )
      .get(requestId);

    return previous ? (JSON.parse(previous.intent) as Decision) : null;
  }

  async function runEvent(
    requestId: string,
    lookup: boolean,
  ): Promise<RuleResult> {
    const { owner, db: store } = registered("automations");

    const previous = eventDecision(store, requestId);

    let saved: Decision;

    if (previous) saved = previous;
    else {
      const rule = access("automations").event?.(requestId);

      if (!rule || lookup)
        return {
          kind: "held",
          reason: "No submission recorded. Review a new event.",
        };
      const { watchId, head, epoch, check, ownerId, edit } = rule;
      const issuer = github().issuer;
      await issuer.verify(ownerId, watchId, head, epoch, [check]);

      if (!sameRule(rule))
        return { kind: "held", reason: "The rule or check changed." };
      const watch = issuer.inspect(ownerId, watchId) ?? hold();

      const built = await prepare(
        {
          watchId,
          head,
          epoch,
          revision: check,
          action: edit ? { kind: "prepare-edit", ...edit } : { kind: "review" },
        },
        watch,
        undefined,
        rule,
      );

      if ("kind" in built) return built.kind === "held" ? built : hold();
      saved = built.saved;
    }

    const i = investigation.parse(saved.intent);
    const rule = saved.rule ?? hold();

    if (
      i.reference.kind !== "private" ||
      i.reference.requestId !== requestId ||
      rule.requestId !== requestId
    )
      hold();
    const current = () => sameRule(rule);

    const existing = store
      .prepare("SELECT 1 FROM bot_pr_investigations WHERE decision_id=?")
      .get(i.decisionId);

    const result = existing
      ? await owner.reconcile(i.reference)
      : await owner.startRule(i, current);

    if (result.kind === "busy" || result.kind === "follow")
      return { kind: "follow" };

    if (result.kind === "running") return { kind: "active" };

    if (result.kind === "held") {
      if (
        store
          .prepare(
            "SELECT 1 FROM bot_pr_investigations WHERE decision_id=? AND json_extract(state,'$.phase') NOT IN ('declined','delivered')",
          )
          .get(i.decisionId)
      )
        return { kind: "unknown" };

      return result;
    }

    const value = result.result;

    if (!value || result.outcome !== "completed")
      return {
        kind: "failed",
        reason:
          value?.kind === "patch"
            ? "The local test did not pass. Inspect the retained patch in private details."
            : "Private investigation " + result.outcome + ".",
      };

    return value.kind === "patch"
      ? {
          kind: "patch",
          patchDigest: value.diffDigest,
          testReceipt: hash(value.tests),
          retained: value.retained,
        }
      : { kind: "report", reportId: requestId, summary: value.observed };
  }

  const privateCheck: Check = (key) => {
    const registration = owners.get("automations");

    if (!source || !registration) return null;
    registration.live();
    const { assignmentId, generation, requestId } = key;

    const {
      intent: i,
      operationId,
      intentDigest,
      state,
    } = registration.owner.read({
      kind: "private",
      assignmentId,
      generation,
      requestId,
    });

    if (
      i.reference.kind !== "private" ||
      i.audience !== "private" ||
      i.workspaceId !== key.workspaceId ||
      i.ownerId !== key.ownerUserId ||
      i.projectId !== key.projectId ||
      i.assignmentRevision !== key.assignmentRevision ||
      i.confinement.kind !== "approved-edit" ||
      state.phase !== "delivered"
    )
      return null;
    const watch = github().issuer.inspect(i.ownerId, i.watchId);

    if (watch?.scope.profileId !== key.botId) return null;
    const live = registration.inspect(i);

    if (
      !readable(i, live) ||
      !currentEvidence(i, live) ||
      live.assignmentRevision !== i.assignmentRevision ||
      live.authorityRevision !== i.authorityRevision ||
      live.grantRevision !== i.grantRevision ||
      live.hostIdentity !== i.hostIdentity ||
      !live.confined
    )
      return null;

    const receipt = receipts.lookup({
      intent: i,
      operationId,
      intentDigest,
      token: state.token,
    });

    if (
      receipt?.kind !== "terminal" ||
      hash(receipt) !== hash(state.receipt) ||
      receipt.terminal.outcome !== "completed"
    )
      return null;
    const patch = receipt.terminal.result;

    if (
      patch?.kind !== "patch" ||
      patch.tests.length !== 1 ||
      patch.files.length !== 1
    )
      return null;
    const anchor = patch.files[0]!;
    const test = patch.tests[0]!;
    const check = verifiedSyntax(anchor, test.argv);

    if (
      !check ||
      !i.confinement.files.includes(anchor) ||
      test.outcome !== "passed" ||
      patch.tree !== test.tree ||
      hash([test.argv]) !== hash(i.confinement.tests)
    )
      return null;

    return {
      resource: "github:" + i.repositoryId,
      revision: i.head,
      anchor,
      check,
      step: test.argv.join(" "),
      worker: receipt.worker,
      receipt: receipt.receiptId,
      inputDigest: intentDigest,
      digest: hash([intentDigest, receipt]),
    };
  };

  async function review(
    input: InvestigationAction,
    ctx: Context,
  ): Promise<InvestigationView> {
    if (!ownerSession(ctx)) hold();
    const { watchId, head, epoch, revision, taskId, action } = input;
    const { issuer, caller } = github();
    const ownerId = caller().userId;
    const w = issuer.inspect(ownerId, watchId) ?? hold();
    const s = w.scope;
    const workspaceId = s.workspaceId;

    if (!ownerSession(ctx, { ownerId, workspaceId })) hold();
    const key = taskId ? "tasks" : "automations";
    const table = tables[key];
    const r = registered(key);
    const { owner, db: store } = r;

    const previous = store
      .prepare<[string, string, string, string, string], { intent: string }>(
        "SELECT intent FROM " +
          table +
          " WHERE json_extract(intent,'$.watchId')=? AND json_extract(intent,'$.head')=? AND json_extract(intent,'$.checks[0].revision')=? AND json_extract(intent,'$.ownerId')=? AND coalesce(json_extract(intent,'$.reference.taskId'),'')=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(watchId, head, revision, ownerId, taskId ?? "");

    const prior = previous && investigation.parse(JSON.parse(previous.intent));
    const edit = action.kind === "prepare-edit";

    if (action.kind === "status" && !prior)
      return held("No private result is recorded for this selection.");

    if (action.kind === "diagnose" || action.kind === "fix") {
      const row =
        store
          .prepare<[string], ReviewRow>(
            "SELECT * FROM " + table + "_reviews WHERE decision_id=?",
          )
          .get(action.decisionId) ?? hold();

      if (JSON.parse(row.intent).rule) hold();
      const i = investigation.parse(JSON.parse(row.intent).intent);

      if (
        !ownerSession(ctx, i) ||
        i.head !== head ||
        i.epoch !== epoch ||
        i.watchId !== watchId ||
        i.checks[0]?.revision !== revision ||
        (i.reference.kind === "work" ? i.reference.taskId : undefined) !==
          taskId ||
        (i.destination.kind === "home") !== !!input.home ||
        (action.kind === "fix") !== (i.confinement.kind === "approved-edit")
      )
        hold();

      const prepare = memory?.();
      let save: (() => void) | null = null;

      if (!row.approved) {
        if (row.expires <= Date.now()) hold();

        try {
          await issuer.verify(ownerId, watchId, head, epoch, [revision]);
        } catch {
          return held(
            "The selected failure could not be verified. No investigation started.",
          );
        }

        if (!ownerSession(ctx, i)) hold();

        const approved = store
          .prepare(
            "UPDATE " +
              table +
              "_reviews SET approved=1 WHERE decision_id=? AND approved=0",
          )
          .run(i.decisionId);

        if (
          approved.changes === 1 &&
          i.reference.kind === "private" &&
          i.audience === "private" &&
          i.confinement.kind === "approved-edit" &&
          prepare &&
          prepare === memory?.()
        ) {
          save = prepare({
            requestId: i.reference.requestId,
            ownerUserId: i.ownerId,
            workspaceId: i.workspaceId,
            botId: s.profileId,
            generation: i.generation,
            assignmentId: i.assignmentId,
            assignmentRevision: i.assignmentRevision,
            projectId: i.projectId,
          });
        }
      }

      const view = present(i, await owner.start(ctx, i));

      if (
        save &&
        view.kind === "patch" &&
        !view.historical &&
        view.outcome === "completed" &&
        prepare === memory?.()
      )
        save();

      return view;
    }

    if (prior) {
      const result = await owner.inspect(ctx, prior.reference);

      if (action.kind !== "retry" && !edit) return present(prior, result);

      if (result.kind !== "delivered" && result.kind !== "busy")
        return present(prior, result);

      if (
        edit &&
        (result.kind !== "delivered" ||
          result.historical ||
          result.result?.kind !== "report" ||
          result.outcome !== "completed")
      )
        hold();
    } else if (edit) hold();

    const built = await prepare(input, w, ctx);

    if ("kind" in built) return built;
    const { saved, selected } = built;
    const i = saved.intent;
    const { confinement } = i;

    if (confinement.kind === "approved-edit" && prior) {
      const report = present(prior, await owner.inspect(ctx, prior.reference));

      if (report.kind !== "report" || report.historical) hold();

      return {
        ...report,
        edit: {
          ...limits(i),
          checkout: confinement.checkout.path,
          files: confinement.files,
          tests: confinement.tests,
          retain: confinement.retain,
        },
      };
    }

    return {
      kind: "finding",
      ...details(i, saved),
      review: limits(i),
      checkout: null,
      evidence: [
        selected.provider === "status"
          ? "Selected commit status only"
          : selected.provider === "actions"
            ? "Selected failing steps and failure annotations"
            : "Selected check summary and failure annotations",
      ],
    };

    function present(
      i: Investigation,
      result: Awaited<ReturnType<typeof owner.start>>,
    ): InvestigationView {
      if (result.kind === "held") return held(result.reason);

      if (result.kind === "busy" || result.kind === "follow")
        return held(
          "Work is already in progress. No second request was queued.",
        );

      const row =
        store
          .prepare<[string], ReviewRow>(
            "SELECT * FROM " + table + "_reviews WHERE decision_id=?",
          )
          .get(i.decisionId) ?? hold();

      const meta = details(i, JSON.parse(row.intent));

      if (result.kind === "running")
        return {
          kind: "running",
          ...meta,
          mode: i.confinement.kind === "read-only" ? "diagnose" : "fix",
          destination: limits(i).destination,
        };

      if (!result.result)
        return held("The attempt ended without a verified result.");

      if (result.result.kind === "patch") {
        const publication =
          i.reference.kind === "private" &&
          registered("automations")
            .db.prepare<[string], { number: number; head: string }>(
              "SELECT p.number,p.head FROM bot_investigation_publications p JOIN bot_pr_investigations t ON p.operation_id=t.operation_id WHERE t.decision_id=? AND p.receipt=json_extract(t.state,'$.receipt.receiptId')",
            )
            .get(i.decisionId);

        return {
          ...meta,
          ...result.result,
          ...(publication && { publication }),
          historical: result.historical,
          outcome: result.outcome,
        };
      }

      return {
        kind: "report",
        ...meta,
        report: result.result,
        historical: result.historical,
        edit: null,
        canShare: owners.has("tasks") && result.outcome === "completed",
      };
    }
  }

  function patches(
    caller: Caller,
    target: { requestId: string } | { repo: string; number: number },
    ctx: Context,
  ): ReturnType<NonNullable<InvestigationApi["privatePatches"]>> {
    const source = github();

    if (source.caller !== caller || !ownerSession(ctx)) hold();
    const r = registered("automations");
    const owner = caller().userId;

    const records = r.db
      .prepare<
        [string, string, string | null, string | null, number | null],
        { ref: string; expires: number; decision: string }
      >(`
     SELECT json_extract(t.intent,'$.reference') AS ref,d.expires,d.intent AS decision FROM bot_pr_investigations t
     JOIN bot_pr_investigations_reviews d ON d.decision_id=t.decision_id AND d.approved=1
     WHERE json_extract(t.intent,'$.ownerId')=? AND json_extract(t.intent,'$.workspaceId')=?
       AND json_extract(t.intent,'$.reference.kind')='private'
       AND json_extract(t.intent,'$.confinement.kind')='approved-edit'
       AND json_extract(t.state,'$.phase') IN ('settled','delivered')
       AND (json_extract(t.intent,'$.reference.requestId')=? OR
         (json_extract(t.intent,'$.repo')=? COLLATE NOCASE AND json_extract(t.intent,'$.prNumber')=?))
     ORDER BY t.rowid DESC`)
      .all(
        owner,
        ctx.experimental_humanActionContext!.ownerKey!,
        "requestId" in target ? target.requestId : null,
        "repo" in target ? target.repo : null,
        "number" in target ? target.number : null,
      );

    return records.flatMap(({ ref, expires, decision }) => {
      const {
        intent: i,
        operationId,
        intentDigest,
        state,
      } = r.owner.read(reference.parse(JSON.parse(ref)));

      if (
        (state.phase !== "settled" && state.phase !== "delivered") ||
        state.receipt.terminal.result?.kind !== "patch" ||
        state.receipt.terminal.outcome !== "completed" ||
        !ownerSession(ctx, i) ||
        i.reference.kind !== "private" ||
        i.ownerId !== owner ||
        i.audience !== "private"
      )
        return [];
      const w = source.issuer.inspect(owner, i.watchId);

      if (
        !w ||
        w.grantId !== i.grantId ||
        w.target.repositoryId !== i.repositoryId ||
        w.target.repo !== i.repo ||
        w.target.number !== i.prNumber ||
        w.scope.assignmentId !== i.assignmentId
      )
        return [];
      const evidence = r.inspect(i);

      if (!readable(i, evidence)) return [];

      const authorized =
        w.ready &&
        w.epoch === i.epoch &&
        eligible(i, evidence) &&
        expires > Date.now();

      const saved: Decision = JSON.parse(decision);

      if (hash(saved.intent) !== intentDigest) hold();

      const a = access("automations").access(
        w.scope,
        true,
        i.checks[0]?.provider !== "status",
        w.connectionRevision,
        !!saved.rule,
      );

      if (!a) return [];

      const proof = receipts.retainedSummary(
        { intent: i, operationId, intentDigest, token: state.token },
        evidence,
      );

      if (proof.source.receiptId !== state.receipt.receiptId) hold();

      const settled = db.$client
        .prepare<
          [string, string],
          { at: number }
        >(`SELECT settled_at at FROM bot_reservations
        WHERE operation_key=? AND thread_id=? AND json_extract(state,'$.phase')='terminal' AND json_extract(state,'$.outcome')='completed'`)
        .get(proof.requestId, state.receipt.worker);

      if (!settled?.at) return [];

      return [
        {
          patch: {
            ...proof,
            source: {
              ...proof.source,
              reference: hash(proof.source.reference),
              timestamp: new Date(settled.at).toISOString(),
            },
          },
          scope: structuredClone(w.scope),
          roleRevision: a.roleRevision,
          ruleRevision: saved.rule?.revision ?? i.epoch,
          expiresAt: authorized ? expires : 1,
          claimId: state.token,
          connectionRevision: w.connectionRevision,
          evidenceRevision: intentDigest,
        },
      ];
    });
  }

  return {
    privateCheck,
    bind(
      id: string,
      api: () => PluginApi,
      live: () => void,
      caller: Caller,
      activate: (fn: () => void) => void,
    ): InvestigationApi {
      function reviewWatch(watchId: string, head: string, ctx: Context) {
        const issuer = github();

        if (
          id !== "workspace-github" ||
          issuer.caller !== caller ||
          !ownerSession(ctx)
        )
          hold();
        const ownerId = caller().userId;
        const watch = issuer.issuer.inspect(ownerId, watchId);

        if (
          !watch ||
          watch.head !== head ||
          watch.scope.principalId !== ownerId ||
          watch.scope.operation !== "github.checks.read" ||
          watch.scope.audience !== "private" ||
          !ownerSession(ctx, { ownerId, workspaceId: watch.scope.workspaceId })
        )
          return null;

        return watch;
      }

      return {
        reviewWork(watchId, head, ctx) {
          const watch = reviewWatch(watchId, head, ctx);

          if (!watch || !owners.has("tasks")) return null;

          return (
            access("tasks").reviewWork?.(watch.scope, watchId, head) ?? null
          );
        },
        reviewDeployment(request, ctx) {
          const { watchId, head, epoch } = request;
          const watch = reviewWatch(watchId, head, ctx);
          const tasks = owners.get("tasks");
          const original = github();

          if (!watch || !tasks || watch.epoch !== epoch) return null;

          const current = () => {
            if (
              owners.get("tasks") !== tasks ||
              github() !== original ||
              !request.current()
            )
              return false;
            tasks.live();
            const latest = reviewWatch(watchId, head, ctx);

            return (
              !!latest &&
              latest.epoch === epoch &&
              latest.grantId === watch.grantId &&
              latest.grantRevision === watch.grantRevision &&
              latest.connectionRevision === watch.connectionRevision &&
              hash(latest.scope) === hash(watch.scope)
            );
          };

          return current()
            ? (access("tasks").reviewDeployment?.(
                { ...request, current },
                watch,
                ctx.experimental_signal,
              ) ?? null)
            : null;
        },
        privatePatches(target, ctx) {
          if (id !== "workspace-github") hold();

          return patches(caller, target, ctx);
        },
        async readPrivatePatch(requestId, patchDigest, ctx) {
          if (id !== "workspace-github") hold();
          const item = patches(caller, { requestId }, ctx)[0] ?? hold();

          const {
            workspaceId,
            projectId,
            assignmentId,
            generation,
            audience,
            source,
          } = item.patch;

          if (
            item.expiresAt <= Date.now() ||
            item.patch.patchDigest !== patchDigest
          )
            hold();

          const patch = await hostCall(
            deps,
            "readPrivatePatch",
            {
              key: {
                operationId: requestId,
                hostId: source.hostId,
                workspaceId,
                projectId,
                assignmentId,
                generation,
                audience,
              },
              patchDigest,
            },
            ctx.experimental_signal,
          );

          if (
            item.expiresAt <= Date.now() ||
            hash(patches(caller, { requestId }, ctx)[0] ?? hold()) !==
              hash(item)
          )
            hold();

          return patch;
        },
        linkDraft(requestId, receipt, ctx) {
          if (id !== "workspace-github") hold();

          const {
            patch: { source },
            expiresAt,
          } = patches(caller, { requestId }, ctx)[0] ?? hold();

          const store = registered("automations").db;

          if (
            expiresAt <= Date.now() ||
            !/^[a-f0-9]{64}$/u.test(receipt.digest) ||
            !/^[a-f0-9]{40}$/u.test(receipt.head) ||
            !Number.isSafeInteger(receipt.number) ||
            receipt.number < 1
          )
            hold();

          if (
            !store
              .prepare(`INSERT INTO bot_investigation_publications VALUES(?,?,?,?,?)
            ON CONFLICT(operation_id) DO UPDATE SET receipt=excluded.receipt WHERE receipt=excluded.receipt AND digest=excluded.digest
            AND number=excluded.number AND head=excluded.head`)
              .run(
                source.operationId,
                source.receiptId,
                receipt.digest,
                receipt.number,
                receipt.head,
              ).changes
          )
            hold();
        },
        reviewWorkers(request, ctx) {
          const { watchId, head, epoch } = request;
          const watch = reviewWatch(watchId, head, ctx);
          const registration = owners.get("automations");

          if (
            !registration ||
            !watch?.ready ||
            watch.epoch !== epoch ||
            !request.current()
          )
            return [];
          const original = github();
          const profile = access("automations");

          const approved = profile.access(
            watch.scope,
            false,
            false,
            watch.connectionRevision,
          );

          if (!approved) return [];
          const { workspaceId, principalId } = watch.scope;

          const rows = registration.db
            .prepare<[string, string, string, string], { ref: string }>(`
            SELECT json_extract(t.intent,'$.reference') AS ref FROM bot_pr_investigations t
            JOIN bot_pr_investigations_reviews d ON d.decision_id=t.decision_id
            WHERE d.approved=1 AND json_extract(d.intent,'$.rule') IS NULL
              AND json_extract(t.intent,'$.watchId')=? AND json_extract(t.intent,'$.head')=?
              AND json_extract(t.intent,'$.workspaceId')=? AND json_extract(t.intent,'$.ownerId')=?
              AND json_extract(t.intent,'$.reference.kind')='private'
              AND json_extract(t.intent,'$.confinement.kind')='read-only'
              AND json_extract(t.state,'$.phase') IN ('settled','delivered')
            ORDER BY t.rowid DESC`)
            .all(watchId, head, workspaceId, principalId);

          return rows.flatMap(({ ref }) => {
            const { intent, operationId, intentDigest, state } =
              registration.owner.read(reference.parse(JSON.parse(ref)));

            if (
              (state.phase !== "settled" && state.phase !== "delivered") ||
              intent.epoch !== epoch ||
              intent.head !== head ||
              intent.watchId !== watchId ||
              intent.assignmentId !== watch.scope.assignmentId ||
              intent.grantId !== watch.grantId ||
              intent.reference.kind !== "private" ||
              intent.confinement.kind !== "read-only"
            )
              return [];

            const proof = receipts.lookup({
              operationId,
              intent,
              intentDigest,
              token: state.token,
            });

            if (
              proof?.kind !== "terminal" ||
              proof.receiptId !== state.receipt.receiptId ||
              proof.worker !== state.receipt.worker ||
              proof.terminal.outcome !== "completed" ||
              proof.terminal.result?.kind !== "report"
            )
              return [];
            const threadId = proof.worker;

            const current = () => {
              if (
                !ownerSession(ctx, intent) ||
                !request.current() ||
                github() !== original ||
                owners.get("automations") !== registration ||
                caller().userId !== principalId ||
                !homeThread(threadId, watch.scope)
              )
                return false;
              const latest = registration.inspect(intent);

              return (
                readable(intent, latest) &&
                latest.head === head &&
                latest.repositoryId === intent.repositoryId &&
                latest.repo === intent.repo &&
                latest.prNumber === intent.prNumber &&
                latest.grantRevision === intent.grantRevision &&
                latest.authorityRevision === intent.authorityRevision &&
                latest.hostIdentity === intent.hostIdentity &&
                latest.assignmentRevision === intent.assignmentRevision &&
                latest.confined &&
                latest.withinLimits
              );
            };

            if (!current()) return [];

            return [
              privateReviewWorker({
                db,
                runtime,
                caller,
                access: approved,
                root: intent,
                threadId,
                current,
                verify: request.verify,
                consume: () => profile.consume(approved.grants),
                id: hash([
                  request.grantId,
                  request.issuerRevision,
                  threadId,
                  proof.receiptId,
                  intent.authorityRevision,
                ]),
              }),
            ];
          });
        },
        ...(id === "automations" && {
          workerHistory(reader, projectId, active) {
            if (
              !("experimental_caller" in reader) ||
              !ownerSession(reader) ||
              !source
            )
              return [];
            live();
            const user = caller().userId;

            if (user !== reader.experimental_callerUser?.userId) return [];

            const observed: ReturnType<
              NonNullable<InvestigationApi["workerHistory"]>
            > = [];

            for (const [key, registration] of owners) {
              const { owner, db: store } = registration;

              const records = store
                .prepare<[string, string | null, number], { ref: string }>(
                  "SELECT json_extract(intent,'$.reference') AS ref FROM " +
                    tables[key] +
                    " WHERE json_extract(intent,'$.ownerId')=? AND json_extract(intent,'$.projectId')=coalesce(?,json_extract(intent,'$.projectId')) AND (?=0 OR json_extract(state,'$.phase') NOT IN ('delivered','declined','nonstart')) ORDER BY rowid DESC",
                )
                .all(user, projectId ?? null, Number(!!active));

              for (const record of records) {
                try {
                  registration.live();

                  const {
                    intent: i,
                    operationId,
                    intentDigest,
                    state,
                    revision,
                  } = owner.read(reference.parse(JSON.parse(record.ref)));

                  if (
                    !("token" in state) ||
                    !ownerSession(reader, i) ||
                    i.audience !== "private"
                  )
                    continue;
                  const evidence = registration.inspect(i);

                  if (
                    !readable(i, evidence) ||
                    !currentEvidence(i, evidence) ||
                    evidence.grantRevision !== i.grantRevision ||
                    evidence.assignmentRevision !== i.assignmentRevision ||
                    evidence.hostIdentity !== i.hostIdentity
                  )
                    continue;

                  const found = receipts.lookup({
                    intent: i,
                    operationId,
                    intentDigest,
                    token: state.token,
                  });

                  if (
                    !found ||
                    found.kind === "verified-nonstart" ||
                    ("worker" in state && state.worker !== found.worker) ||
                    ("receipt" in state && hash(state.receipt) !== hash(found))
                  )
                    continue;
                  const thread = getThread(db, found.worker);

                  const reservation = db
                    .select()
                    .from(botReservations)
                    .where(
                      and(
                        eq(botReservations.operationKey, operation(i)),
                        eq(botReservations.threadId, found.worker),
                      ),
                    )
                    .get();

                  if (
                    !thread ||
                    thread.archivedAt !== null ||
                    thread.deletedAt !== null ||
                    thread.ownerUserId !== user ||
                    thread.projectId !== i.projectId ||
                    !reservation ||
                    reservation.digest !== botDigest(reservation.intent)
                  )
                    continue;
                  const request = reservation.intent;

                  if (
                    request.contextDigest !== intentDigest ||
                    request.assignmentId !== i.assignmentId ||
                    request.generation !== i.generation ||
                    request.workspaceId !== i.workspaceId ||
                    request.assignmentRevision !== i.assignmentRevision ||
                    thread.protectionDigest !==
                      botDigest(threadScope(request)) ||
                    thread.protectionScopeJson !==
                      JSON.stringify(threadScope(request))
                  )
                    continue;
                  let taskKey: string | null = null;

                  if (i.reference.kind === "work") {
                    const binding = db
                      .select()
                      .from(workAttemptThreads)
                      .where(eq(workAttemptThreads.threadId, thread.id))
                      .get();

                    if (
                      !binding ||
                      binding.taskId !== i.reference.taskId ||
                      binding.generation !== i.reference.generation ||
                      binding.attemptId !== i.reference.attemptId
                    )
                      continue;
                    taskKey = access("tasks").taskKey?.(binding.taskId) ?? null;

                    if (!taskKey) continue;
                  }

                  const review = store
                    .prepare<[string], { intent: string }>(
                      "SELECT intent FROM " +
                        tables[key] +
                        "_reviews WHERE approved=1 AND decision_id=?",
                    )
                    .get(i.decisionId);

                  if (!review) continue;
                  const saved: Decision = JSON.parse(review.intent);

                  if (hash(saved.intent) !== intentDigest) continue;

                  const delivered =
                    found.kind === "terminal" && state.phase === "delivered";

                  const terminal = delivered ? found.terminal : null;
                  const outcome = terminal?.result;
                  const question = listThreadQuestions(db, thread.id)[0];

                  const mode =
                    i.confinement.kind === "approved-edit" ? "fix" : "diagnose";

                  observed.push({
                    id: "wfr_" + operationId,
                    revision,
                    threadId: thread.id,
                    owner: saved.name,
                    machineId: request.botId,
                    projectId: i.projectId,
                    originThreadId:
                      i.destination.kind === "home"
                        ? i.destination.id
                        : thread.id,
                    createdAt: reservation.reservedAt,
                    provider: i.provider,
                    model: i.model,
                    host: i.hostId,
                    taskKey,
                    title:
                      i.repo + " #" + i.prNumber + " · " + i.checks[0]!.name,
                    operation: mode,
                    effect:
                      mode === "fix"
                        ? "Retain a tested patch"
                        : "Investigate a failed check",
                    status: terminal
                      ? terminal.outcome === "completed"
                        ? "complete"
                        : "failed"
                      : found.kind === "running"
                        ? "running"
                        : "held",
                    evidence: [
                      i.head,
                      ...i.checks.map((c) => c.url),
                      ...(delivered ? [found.receiptId] : []),
                    ],
                    attempt: i.checks[0]!.attempt,
                    result:
                      outcome?.kind === "report"
                        ? outcome.observed
                        : outcome?.kind === "patch"
                          ? outcome.diffDigest
                          : null,
                    wait: question
                      ? {
                          episode: question.id,
                          kind: "question",
                          reason: question.question.prompt,
                        }
                      : null,
                  });
                } catch {
                  continue;
                }
              }
            }

            return observed;
          },
          watches(owner: string) {
            live();

            return github().issuer.watches?.(owner) ?? hold();
          },
          eventAccess(
            w: import("@omnyo/plugin-sdk").RuleWatch,
            edit: boolean,
            logs: boolean,
          ) {
            live();

            const a = access("automations").access(
              w.scope,
              edit,
              logs,
              w.connectionRevision,
              true,
            );

            const identity = runtime.hostIdentity(w.scope.hostId);

            if (!a || !identity || !a.grantSession) return null;

            return {
              access: a,
              hostIdentity: identity,
              assignment: defaults.assignment,
              workspace: defaults.workspace,
            };
          },
          stopInvalidEvent(requestId: string) {
            live();

            const saved = eventDecision(
              registered("automations").db,
              requestId,
            );

            const rule = saved?.rule;

            if (
              !saved ||
              !rule ||
              rule.requestId !== requestId ||
              sameRule(rule)
            )
              return;
            const i = investigation.parse(saved.intent);

            if (
              i.reference.kind !== "private" ||
              i.reference.requestId !== requestId ||
              i.ownerId !== rule.ownerId
            )
              return;

            const running = db
              .select()
              .from(botReservations)
              .where(eq(botReservations.operationKey, requestId))
              .get();

            if (
              running &&
              running.settledAt === null &&
              running.intent.mode === "unattended" &&
              running.intent.contextDigest === hash(i) &&
              running.intent.rule?.id === "event-" + rule.id &&
              running.intent.rule.revision === rule.revision
            )
              runtime.stop(running.id);
          },
          async runEvent(requestId: string, lookup: boolean) {
            live();

            return runEvent(requestId, lookup);
          },
        }),
        callbacks(thread) {
          if (id !== "automations" || !source) return [];
          const user = caller().userId;
          const homes = registered("automations").db;
          const updates: InvestigationUpdate[] = [];

          const items = homes
            .prepare<
              [string],
              { reference: string; receipt_id: string; binding: string }
            >(
              "SELECT reference,receipt_id,binding FROM bot_investigation_callbacks WHERE home_id=? ORDER BY rowid DESC",
            )
            .all(thread);

          for (const item of items) {
            const ref = reference.parse(JSON.parse(item.reference));

            const owner = owners.get(
              ref.kind === "private" ? "automations" : "tasks",
            );

            if (!owner) continue;
            const { intent: i, state, intentDigest } = owner.owner.read(ref);

            if (
              i.ownerId !== user ||
              i.destination.kind !== "home" ||
              i.destination.id !== thread ||
              state.phase !== "delivered" ||
              state.receipt.receiptId !== item.receipt_id ||
              item.binding !==
                hash([thread, ref, item.receipt_id, intentDigest])
            )
              continue;

            if (!github().issuer.inspect(user, i.watchId)) continue;
            const live = owner.inspect(i);

            if (!readable(i, live)) continue;
            const { result, outcome } = state.receipt.terminal;
            const check = i.checks[0]!;

            const summary =
              result?.kind === "report"
                ? result.observed
                : result?.kind === "patch"
                  ? "Local patch · " + outcome
                  : "No verified result · " + outcome;

            updates.push({
              repo: i.repo,
              prNumber: i.prNumber,
              head: i.head,
              check: check.name,
              url: check.url,
              historical: !currentEvidence(i, live),
              summary,
            });
          }

          return updates;
        },
        registerOwner(store, plugin) {
          if (plugin.kind !== id) hold();
          const registration = attach(api(), store, plugin, live);
          api().onDispose(() => {
            if (owners.get(plugin.kind) === registration)
              owners.delete(plugin.kind);
          });
          activate(() => {
            owners.set(plugin.kind, registration);

            if (source) queueMicrotask(() => void recover(plugin.kind));
          });
        },
        registerIssuer(issuer) {
          if (id !== "workspace-github") hold();
          api().onDispose(() => {
            if (source?.issuer === issuer) source = undefined;
          });
          activate(() => {
            source = { issuer, live, caller };

            for (const key of owners.keys())
              queueMicrotask(() => void recover(key));
          });
        },
        async review(input, ctx) {
          if (
            id !== "workspace-github" ||
            github().caller !== caller ||
            !ownerSession(ctx)
          )
            hold();

          if (input.action.kind === "review" || input.action.kind === "retry") {
            await Promise.all(
              [...owners.keys()].map((key) => recover(key, input.head)),
            );

            if (!ownerSession(ctx) || github().caller !== caller) hold();
          }

          const view = await review(input, ctx);

          if (!ownerSession(ctx) || github().caller !== caller) hold();

          return view;
        },
      };
    },
  };
}
