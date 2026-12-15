import { isDeepStrictEqual } from "node:util";
import type {
  PluginApi,
  ExperimentalPluginRpcHandlerContext as Caller,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  handoffAuthority,
  handoffRequest,
  workerReceipt,
  handoffCommand,
  type HandoffAuthority,
  type HandoffCommand,
  type HandoffPlan,
  type HandoffRequest,
  type HandoffResult,
  type HandoffView,
  type WorkerReceipt,
} from "./bot-handoff-contract.js";
import {
  changeHandoff,
  lineage,
  makeHandoffPlan,
  parentActive,
  readHandoff,
  reserveTransfers,
  saveReview,
  transfersLeft,
  type Handoff,
  type HandoffChild,
} from "./bot-handoff-store.js";

export interface HandoffTransfer {
  operationId: string;
  target: HandoffAuthority["source"];
  actions: string[];
  remaining: number;
}

export interface HandoffReservation {
  callbackId: string;
  lineage: HandoffPlan[];
  transfers: HandoffTransfer[];
}

type Access =
  | "requester"
  | "reviewer"
  | "requester-reviewer"
  | "read"
  | "denied";

function isRequester(access: Access) {
  return access === "requester" || access === "requester-reviewer";
}

function isReviewer(access: Access) {
  return access === "reviewer" || access === "requester-reviewer";
}

/** A matching identity establishes a current peer. Field transfer requires a separate policy check. */
export function peerBinding(peer: HandoffAuthority["source"]) {
  const {
    assignmentId,
    generation,
    assignmentRevision,
    roleRevision,
    botId,
    grantId,
    grantRevision,
    scope,
  } = peer;

  const { room } = scope;

  return {
    assignmentId,
    generation,
    assignmentRevision,
    roleRevision,
    botId,
    grantId,
    grantRevision,
    scope: {
      ...scope,
      room: room
        ? {
            channelId: room.channelId,
            generation: room.generation,
            membershipEpoch: room.membershipEpoch,
          }
        : null,
    },
  };
}

interface Submission {
  receipt: WorkerReceipt;
  actions: string[];
  purpose: string;
  excerpt: string;
  deadline: number;
}

/** Core rechecks the exact payload inside each write transaction after any awaits. */
interface CallbackAdmission {
  authorize(
    destination: string,
    rows: readonly { operationId: string; target: string }[],
  ): boolean;
}

export interface ProtectedHandoffs {
  handoffPeer(
    memberId: string,
    grantId: string,
    grantRevision: number,
  ): ReturnType<typeof peerBinding> | null;
  /** Check visibility, selected fields, actions, return route and results against each live directed policy. */
  allowsTransfer(lineage: HandoffPlan[], results: HandoffResult[]): boolean;
  eligible(threadId: string): boolean;
  resolve(
    threadId: string,
    request: HandoffRequest,
  ): Promise<HandoffAuthority | null>;
  current(lineage: HandoffPlan[]): Promise<"current" | "revoked" | "unknown">;
  access(plan: HandoffPlan, caller: Caller): Promise<Access>;
  requestDecisionOnce(input: {
    id: string;
    threadId: string;
    rendererId: "bot-handoff";
    deadline: number;
  }): Promise<void>;
  lookup(callbackId: string): Promise<WorkerReceipt[] | "absent" | "unknown">;
  reserveBatchOnce(
    input: HandoffReservation & CallbackAdmission,
  ): Promise<WorkerReceipt[]>;
  submitOnce(
    input: Submission & {
      authorize(submission: Submission): boolean;
      lineage: HandoffPlan[];
    },
  ): Promise<WorkerReceipt>;
  stopOnce(
    operationId: string,
    receipt: WorkerReceipt | null,
  ): Promise<"stopping" | "stopped" | "unknown">;
  callbackStatus(
    callbackId: string,
    destination: string,
  ): Promise<"absent" | "delivered" | "unknown" | "revoked">;
  withdrawOnce(callbackId: string, destination: string): Promise<void>;
  deliverOnce(
    input: CallbackAdmission & {
      callbackId: string;
      destination: string;
      lineage: HandoffPlan[];
      results: HandoffResult[];
    },
  ): Promise<"delivered" | "revoked" | "unknown">;
}

export function installedHandoffs(
  api: PluginApi,
): ProtectedHandoffs | undefined {
  const team = api.experimental_team;

  if (!team || !("protectedHandoffs" in team)) return;
  const port = team.protectedHandoffs;

  if (!isPort(port)) throw new Error("Protected handoff host is incomplete.");

  return port;
}

function isPort(port: unknown): port is ProtectedHandoffs {
  if (!port || typeof port !== "object") return false;

  const methods: Record<keyof ProtectedHandoffs, true> = {
    handoffPeer: true,
    allowsTransfer: true,
    eligible: true,
    resolve: true,
    current: true,
    access: true,
    requestDecisionOnce: true,
    lookup: true,
    reserveBatchOnce: true,
    submitOnce: true,
    stopOnce: true,
    callbackStatus: true,
    withdrawOnce: true,
    deliverOnce: true,
  };

  return Object.keys(methods).every(
    (key) => typeof Reflect.get(port, key) === "function",
  );
}

function terminal(row: HandoffChild) {
  switch (row.state) {
    case "completed":
      return row.receipt?.reply ?? { kind: "failed" as const };
    case "failed":
    case "stopped":
    case "unavailable":
      return { kind: row.state };
    default:
      return null;
  }
}

function closeIfReady(item: Handoff, now: number) {
  if (item.phase === "review" && now >= item.plan.deadline)
    item.phase = "expired";

  if (item.phase !== "active") return;

  if (now < item.plan.deadline && !item.children.every(terminal)) return;

  item.results = item.children.map((row) => ({
    operationId: row.operation,
    target: row.target,
    outcome: terminal(row) ?? { kind: "timeout" },
  }));
  item.phase = "returning";
}

function observe(row: HandoffChild, incoming: WorkerReceipt) {
  if (terminal(row)) return;

  const next = workerReceipt.parse(incoming);
  const old = row.receipt;

  if (
    next.operationId !== row.operation ||
    (old &&
      (old.invocationId !== next.invocationId ||
        old.submissionId !== next.submissionId ||
        old.workerId !== next.workerId))
  )
    throw new Error("Unrelated handoff receipt.");

  row.receipt = { ...next, reply: old?.reply ?? next.reply };

  if (next.pendingOperations.length > 0) {
    row.state =
      next.state === "unknown" || next.state === "stopping"
        ? next.state
        : "running";
  } else {
    row.state = next.state;
  }
}

function canReview(caller: Caller, now: number) {
  const proof = caller.experimental_humanActionContext;

  return (
    caller.experimental_caller.kind === "client" &&
    caller.callerSurface === "app" &&
    caller.experimental_callerUser?.role === "owner" &&
    proof?.ownerInteractive === true &&
    proof.expiresAt > now &&
    !caller.experimental_signal.aborted
  );
}

export function createBotHandoffs(
  db: Db,
  core: ProtectedHandoffs,
  clock = Date.now,
  changed?: () => void,
) {
  const pending = new Map<string, Promise<void>>();

  function view(
    item: Handoff,
    canDecide: boolean,
    canStop: boolean,
  ): HandoffView {
    const { plan, phase, id } = item;
    const { source, destination, selection, recipients } = plan.authority;
    const room = source.scope.room;

    return {
      id,
      phase,
      blocked: item.blocked,
      projectId: source.scope.projectId,
      audience: room ? `Room · ${room.name}` : "Personal",
      requester: source.name,
      destination,
      purpose: plan.request.purpose,
      excerpt: selection.text,
      deadline: plan.deadline,
      allowance: plan.allowance,
      remaining: transfersLeft(db, plan),
      canDecide: canDecide && phase === "review" && clock() < plan.deadline,
      canStop: canStop && phase === "active",
      recipients: recipients.map(({ peer }, index) => {
        const row = item.children[index];

        const result =
          item.results[index]?.outcome ?? (row ? terminal(row) : null);

        return {
          name: peer.name,
          hostId: peer.hostId,
          model: peer.model,
          actions: plan.permissions[index]!,
          state: row?.state ?? "pending",
          pendingOperations: row?.receipt?.pendingOperations.length ?? 0,
          result,
          late:
            result?.kind === "timeout" && row?.state === "completed"
              ? (row.receipt?.reply ?? null)
              : null,
        };
      }),
    };
  }

  function permitted(plan: HandoffPlan, results: HandoffResult[] = []) {
    const chain = lineage(db, plan);

    for (const {
      authority: { source, recipients },
    } of chain) {
      for (const peer of [source, ...recipients.map(({ peer }) => peer)]) {
        const live = core.handoffPeer(
          source.scope.principalId,
          peer.grantId,
          peer.grantRevision,
        );

        if (!isDeepStrictEqual(live, peerBinding(peer))) return false;
      }
    }

    return core.allowsTransfer(chain, results) === true;
  }

  function admitted(item: Handoff, phase: "active" | "returning") {
    return (
      item.phase === phase &&
      (phase === "returning" || clock() < item.plan.deadline) &&
      parentActive(db, item.plan) &&
      permitted(item.plan, item.results)
    );
  }

  function callbackAdmission(
    id: string,
    phase: "active" | "returning",
  ): CallbackAdmission["authorize"] {
    return (destination, payload) => {
      const item = readHandoff(db, id);

      const rows =
        phase === "active"
          ? item.children.map((row) => ({
              operationId: row.operation,
              target: row.target,
            }))
          : item.results;

      return (
        destination === item.plan.authority.destination &&
        isDeepStrictEqual(rows, payload) &&
        admitted(item, phase)
      );
    };
  }

  function submissionAdmission(id: string, ordinal: number) {
    return ({ receipt, actions, excerpt, purpose, deadline }: Submission) => {
      const item = readHandoff(db, id);
      const row = item.children[ordinal];

      return (
        row?.state === "reserved" &&
        isDeepStrictEqual(row.receipt, receipt) &&
        isDeepStrictEqual(item.plan.permissions[ordinal], actions) &&
        excerpt === item.plan.authority.selection.text &&
        purpose === item.plan.request.purpose &&
        deadline === item.plan.deadline &&
        admitted(item, "active")
      );
    };
  }

  async function check(id: string) {
    const plan = readHandoff(db, id).plan;
    const status = await core.current(lineage(db, plan));
    const allowed = permitted(plan, readHandoff(db, id).results);

    const item = changeHandoff(db, id, (current) => {
      if (
        (current.phase === "active" ||
          current.phase === "returning" ||
          current.phase === "review") &&
        (status === "revoked" ||
          (status === "current" && !allowed) ||
          !parentActive(db, plan))
      )
        current.phase = "revoked";
      closeIfReady(current, clock());
    });

    return { item, authorized: status === "current" && allowed };
  }

  function storeObservations(id: string, values: WorkerReceipt[] | "unknown") {
    return changeHandoff(db, id, (item) => {
      closeIfReady(item, clock());

      if (values === "unknown") {
        for (const row of item.children)
          if (!terminal(row)) row.state = "unknown";

        return;
      }

      if (
        values.length !== item.children.length ||
        new Set(values.map((value) => value.submissionId)).size !==
          values.length ||
        new Set(values.map((value) => value.invocationId)).size !==
          values.length
      )
        throw new Error("Incomplete handoff reservation.");

      for (const row of item.children) {
        const receipt = values.find(
          (value) => value.operationId === row.operation,
        );

        if (!receipt) throw new Error("Missing handoff operation.");

        observe(row, receipt);
      }

      closeIfReady(item, clock());
    });
  }

  async function start(id: string, row: HandoffChild) {
    const { item, authorized } = await check(id);
    const current = item.children[row.ordinal]!;

    if (
      !authorized ||
      item.phase !== "active" ||
      current.state !== "reserved" ||
      !current.receipt
    )
      return;

    const { plan } = item;

    try {
      const authorize = submissionAdmission(id, row.ordinal);

      const submission = {
        receipt: current.receipt,
        actions: plan.permissions[row.ordinal]!,
        purpose: plan.request.purpose,
        excerpt: plan.authority.selection.text,
        deadline: plan.deadline,
      };

      if (!authorize(submission)) return;

      const receipt = await core.submitOnce({
        ...submission,
        authorize,
        lineage: lineage(db, plan),
      });

      changeHandoff(db, id, (next) => {
        closeIfReady(next, clock());
        observe(next.children[row.ordinal]!, receipt);
        closeIfReady(next, clock());
      });
    } catch (error) {
      const stopped = changeHandoff(db, id, (next) => {
        const child = next.children[row.ordinal]!;

        if (!terminal(child)) child.state = "unknown";
      });

      if (stopped.phase !== "cancelled" && stopped.phase !== "revoked")
        throw error;
    }
  }

  async function dispatch(item: Handoff) {
    const { id, plan } = item;
    let receipts = await core.lookup(id);

    if (receipts === "absent") {
      const fresh = await check(id);

      if (!fresh.authorized || fresh.item.phase !== "active") return;

      if (item.children.some((row) => row.receipt)) {
        storeObservations(id, "unknown");

        return;
      }

      try {
        if (!admitted(readHandoff(db, id), "active")) return;
        receipts = await core.reserveBatchOnce({
          authorize: callbackAdmission(id, "active"),
          callbackId: id,
          lineage: lineage(db, plan),
          transfers: item.children.map((row) => ({
            operationId: row.operation,
            target: plan.authority.recipients[row.ordinal]!.peer,
            actions: plan.permissions[row.ordinal]!,
            remaining: transfersLeft(db, plan),
          })),
        });
      } catch (error) {
        storeObservations(id, "unknown");
        throw error;
      }
    }

    const updated = storeObservations(id, receipts);

    if (updated.phase !== "active") return;

    const launches = await Promise.allSettled(
      updated.children
        .filter((row) => row.state === "reserved")
        .map((row) => start(id, row)),
    );

    for (const result of launches)
      if (result.status === "rejected") throw result.reason;
  }

  async function stopUnsettled(item: Handoff) {
    if (item.children.every(terminal)) return;

    const receipts = await core.lookup(item.id).catch(() => "unknown" as const);

    if (receipts !== "absent") item = storeObservations(item.id, receipts);

    const live = item.children.filter((row) => !terminal(row));
    await Promise.all(
      live.map(async (row) => {
        const status = await core
          .stopOnce(row.operation, row.receipt)
          .catch(() => "unknown" as const);

        changeHandoff(db, item.id, (current) => {
          const child = current.children[row.ordinal]!;

          if (terminal(child)) return;

          child.state =
            status === "stopped" && child.receipt?.pendingOperations.length
              ? "stopping"
              : status;
        });
      }),
    );
  }

  async function deliver(id: string) {
    const existing = await core.callbackStatus(
      id,
      readHandoff(db, id).plan.authority.destination,
    );

    if (existing === "unknown") return;

    const { item, authorized } = await check(id);

    if (!authorized || item.phase !== "returning") return;

    if (!admitted(readHandoff(db, id), "returning")) return;

    const result =
      existing !== "absent"
        ? existing
        : await core.deliverOnce({
            authorize: callbackAdmission(id, "returning"),
            callbackId: id,
            destination: item.plan.authority.destination,
            lineage: lineage(db, item.plan),
            results: item.results,
          });

    if (result === "unknown") return;

    changeHandoff(db, id, (current) => {
      if (current.phase === "returning") current.phase = result;
    });
  }

  async function advance(id: string) {
    const checked = await check(id);

    if (checked.item.phase === "review" && checked.authorized) {
      await core.requestDecisionOnce({
        id,
        threadId: checked.item.plan.threadId,
        rendererId: "bot-handoff",
        deadline: checked.item.plan.deadline,
      });

      return;
    }

    if (checked.item.phase === "active" && checked.authorized)
      await dispatch(checked.item);

    const { item, authorized } = await check(id);

    if (item.phase === "active" || item.phase === "review") return;

    const effects = await Promise.allSettled([
      stopUnsettled(item),
      item.withdrawal === "pending"
        ? core.withdrawOnce(id, item.plan.authority.destination).then(() =>
            changeHandoff(db, id, (current) => {
              current.withdrawal = "confirmed";
            }),
          )
        : undefined,
      item.phase === "returning" && authorized ? deliver(id) : undefined,
    ]);

    for (const result of effects)
      if (result.status === "rejected") throw result.reason;
  }

  function reconcile(id: string) {
    const running = pending.get(id);

    if (running) return running;
    const before = readHandoff(db, id);

    const work = advance(id).finally(() => {
      pending.delete(id);

      if (
        changed &&
        JSON.stringify(before) !== JSON.stringify(readHandoff(db, id))
      )
        changed();
    });

    pending.set(id, work);

    return work;
  }

  async function recover() {
    const ids = db
      .prepare("SELECT id FROM bot_handoffs WHERE settlement = 'pending'")
      .pluck()
      .all();

    const results = await Promise.allSettled(
      ids.map((id) => reconcile(String(id))),
    );

    for (const result of results)
      if (result.status === "rejected") throw result.reason;
  }

  async function request(threadId: string, input: HandoffRequest) {
    const req = handoffRequest.parse(input);

    if (!core.eligible(threadId)) throw new Error("Handoffs are disabled.");
    const authority = handoffAuthority.parse(await core.resolve(threadId, req));

    if (
      authority.origin.kind === "root" &&
      authority.origin.startedAt > clock()
    )
      throw new Error("Invalid root deadline.");
    const plan = makeHandoffPlan(db, threadId, req, authority);

    if (
      (await core.current(lineage(db, plan))) !== "current" ||
      !permitted(plan)
    )
      throw new Error("Handoff access unavailable.");

    const item = db
      .transaction(() => {
        const review = saveReview(db, plan);

        if (review.phase !== "review") return review;

        if (!parentActive(db, plan) || clock() >= plan.deadline)
          throw new Error("Request is no longer active.");

        if (transfersLeft(db, plan) < authority.recipients.length)
          throw new Error("Insufficient transfers.");

        if (
          req.kind === "peer" &&
          authority.recipients[0]!.edge.approval === "preapproved"
        )
          reserveTransfers(db, review.id, clock());

        return review;
      })
      .immediate();

    await reconcile(item.id);

    return { id: item.id, phase: readHandoff(db, item.id).phase };
  }

  async function command(input: HandoffCommand, caller: Caller) {
    const { id, action } = handoffCommand.parse(input);
    const { plan } = readHandoff(db, id);
    const initial = await core.access(plan, caller);

    if (initial === "denied" || !canRead(initial, caller, plan, clock()))
      throw new Error("Handoff unavailable.");

    const checked = await check(id);
    const access = await core.access(plan, caller);
    const item = readHandoff(db, id);

    if (access === "denied" || !canRead(access, caller, plan, clock()))
      throw new Error("Handoff unavailable.");

    if (
      !checked.authorized ||
      item.phase === "revoked" ||
      !permitted(plan, item.results)
    )
      throw new Error("Handoff access changed.");

    if (action === "send" || action === "decline") {
      if (!isReviewer(access) || !canReview(caller, clock()))
        throw new Error("Owner review required.");

      if (item.phase === "review") {
        if (action === "send") reserveTransfers(db, id, clock());
        else
          changeHandoff(db, id, (current) => {
            if (current.phase === "review") current.phase = "declined";
          });
      }
    } else if (action === "stop") {
      if (!isRequester(access))
        throw new Error("Only the requester can stop a handoff.");
      changeHandoff(db, id, (current) => {
        if (current.phase === "active") current.phase = "cancelled";
      });
    }

    if (action !== "read") {
      if (action === "stop" && pending.has(id)) {
        const active = readHandoff(db, id);

        if (active.phase === "cancelled")
          await Promise.all(
            active.children
              .filter((row) => !terminal(row))
              .map((row) => core.stopOnce(row.operation, row.receipt)),
          );
      }

      await reconcile(id);

      if (action === "stop") {
        const descendants = db
          .prepare(`SELECT DISTINCT c.batch FROM bot_handoff_children c
          JOIN bot_handoff_children p ON p.operation=c.parent WHERE p.batch=?`)
          .pluck()
          .all(id);

        await Promise.all(descendants.map((child) => reconcile(String(child))));
      }

      changed?.();
    }

    const scope = await core.current(lineage(db, plan));
    const permission = await core.access(plan, caller);
    const latest = readHandoff(db, id);

    if (
      permission === "denied" ||
      !canRead(permission, caller, plan, clock()) ||
      scope !== "current" ||
      latest.phase === "revoked" ||
      !permitted(plan, latest.results)
    )
      throw new Error("Handoff unavailable.");

    // SAFETY: Partial or late replies can contain fields absent from the returned aggregate.
    const observed = latest.children.flatMap((row) => {
      const outcome = terminal(row);

      return outcome
        ? [{ operationId: row.operation, target: row.target, outcome }]
        : [];
    });

    if (observed.length && !permitted(plan, observed))
      throw new Error("Handoff unavailable.");

    const details = view(
      latest,
      isReviewer(permission) && canReview(caller, clock()),
      isRequester(permission),
    );

    if (plan.threadId.startsWith("team:") && permission === "reviewer")
      for (const row of details.recipients) {
        row.result = null;
        row.late = null;
      }

    return details;
  }

  return { request, command, recover, reconcile };
}

function canRead(
  access: Access,
  caller: Caller,
  plan: HandoffPlan,
  now: number,
) {
  return (
    !caller.experimental_signal.aborted &&
    caller.callerSurface === "app" &&
    caller.experimental_caller.kind === "client" &&
    (!isReviewer(access) || canReview(caller, now)) &&
    (access === "reviewer" ||
      caller.experimental_callerUser?.userId ===
        plan.authority.source.scope.principalId)
  );
}
