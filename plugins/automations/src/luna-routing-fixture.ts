import type { ExperimentalPluginRpcHandlerContext as Caller } from "@omnyo/plugin-sdk";
import Database from "better-sqlite3";
import {
  createLunaRouting,
  type LunaRoutingPlatform,
  type Observation,
} from "./luna-routing.js";
import type {
  RoutingFrame,
  RoutingPeer,
  RoutingSource,
} from "./luna-routing-policy.js";
import type {
  RouteView,
  RoutingCommand,
  RoutingLevel,
} from "./luna-routing-contract.js";
import { routingMigration, type RouteRow } from "./luna-routing-store.js";

export function confirm(view: RouteView): RoutingCommand {
  if (view.result.kind !== "preview") throw new Error("Missing review.");

  return {
    kind: "confirm",
    target: view.result.target.id,
    review: view.result.review,
  };
}

export function routingFixture(
  level: RoutingLevel = "coordinate",
  time = 1000,
  projectId = "web",
) {
  const scope = { projectId, reference: "check-84" };

  const binding = {
    projectId: scope.projectId,
    assignmentId: "luna-web",
    generation: 1,
    audienceId: "private",
    audienceEpoch: 0,
    obligation: JSON.stringify(["check", "repo", 84, "abc", "web-test", 2]),
  };

  const expiresAt = time + 1_000_000;

  const session = {
    ownerKey: "workspace",
    sessionId: "tab",
    expiresAt,
    ownerInteractive: true as const,
    ownerAdminInteractive: true,
  };

  const caller: Caller = {
    experimental_caller: { kind: "client" },
    experimental_callerUser: { userId: "owner", role: "owner" },
    callerSurface: "app",
    experimental_humanActionContext: session,
    experimental_signal: new AbortController().signal,
  };

  const check: RoutingSource = {
    ...binding,
    ref: "github",
    revision: "attempt-2",
    grantRevision: "revision",
    expiresAt,
    source: { kind: "github" },
    label: "Test failed",
    path: "/plugins/github",
    link: "exact",
    claim: "not-ready",
  };

  const peer: RoutingPeer = {
    id: "triage",
    name: "Triage",
    hostId: "Mac",
    model: "local",
    projectId,
    generation: 1,
    assignmentRevision: 1,
    grantRevision: 1,
    expiresAt,
    audienceId: "private",
    audienceEpoch: 0,
    operation: "diagnose",
    actions: ["read"],
    available: true,
    verified: true,
    remaining: 1,
    maxCharacters: 4000,
    deadline: expiresAt,
  };

  const rule = {
    id: "ci",
    revision: 1,
    actionId: "diagnose",
    actionRevision: 1,
    ceiling: "investigate" as const,
  };

  const frame: RoutingFrame = {
    ...scope,
    ...binding,
    workspaceId: "workspace",
    ownerId: "owner",
    profileId: "luna",
    project: "Web",
    coverageRevision: 1,
    mandateRevision: "v1",
    grantId: "grant",
    grantRevision: 1,
    expiresAt,
    authority: {
      level,
      preferred: null,
      sources: ["GitHub"],
      recipients: [
        { id: peer.id, name: peer.name, hostId: "Mac", model: "local" },
      ],
      responsibility: "diagnose",
      destination: "Private brief",
      maxMinutes: 15,
      slot: "Manual",
      rule,
    },
    evidence: [check],
    requiredRefs: [check.ref],
    selection: {
      ...binding,
      ref: check.ref,
      revision: check.revision,
      id: "excerpt",
      text: "Read check attempt 2",
    },
    ownership: { kind: "free" },
    root: {
      kind: "root",
      correlation: "root",
      budgetId: "budget",
      startedAt: time,
      deadline: expiresAt,
      remaining: 1,
      privateDestination: "Private brief",
    },
    peers: [peer],
    rule: {
      ...rule,
      target: peer.id,
      generation: peer.generation,
      principal: "owner",
      audience: "private",
      privateThreadId: "Private brief",
      projectId,
      operation: "diagnose",
      approvalId: "approval",
      checks: "passed",
      expiresAt,
    },
  };

  const control = {
    time,
    access: "current" as ReturnType<LunaRoutingPlatform["current"]>,
    enabled: true,
    preapproved: false,
    lost: "none" as "none" | "reserve" | "submit" | "return",
    closed: 0,
  };

  const workers = new Map<string, Observation>();
  const charges = new Set<string>();
  const approvals = new Map<string, { sessionId: string; expiresAt: number }>();

  const sent: Array<{
    operation: string;
    target: string;
    selection: string;
    kind: string;
  }> = [];

  const deliveries = new Set<string>();
  const stops = new Set<string>();
  const withdrawals = new Set<string>();

  function start(
    row: RouteRow,
    kind: string,
    guard: () => boolean,
  ): Observation {
    const reserved = workers.get(row.operation);

    if (!reserved || reserved.state !== "reserved")
      throw new Error("Missing reservation.");

    if (!guard()) return { state: "unknown" };

    sent.push({
      operation: row.operation,
      target: row.binding.target,
      selection: row.binding.selectionId,
      kind,
    });
    const running: Observation = { ...reserved, state: "running" };

    workers.set(row.operation, running);

    if (control.lost === "submit") throw new Error("Lost submission response.");

    return running;
  }

  let events: Parameters<LunaRoutingPlatform["subscribe"]>[0] | undefined;

  const platform: LunaRoutingPlatform = {
    project: () =>
      control.enabled && control.access === "current" ? frame : null,
    previewCoverage: (snapshot, change) => ({
      ...snapshot.authority,
      ...change,
    }),
    applyCoverage: (_, authority) => {
      frame.authority = authority;
      frame.coverageRevision++;
    },
    mayProjectOccurrence: () => control.preapproved,
    authorizedOccurrence: () => control.preapproved,
    authorizedReservation(row) {
      const approval = approvals.get(row.operation);

      return (
        !!approval &&
        approval.expiresAt > control.time &&
        session.expiresAt > control.time &&
        approval.sessionId === session.sessionId &&
        session.ownerKey === row.binding.workspaceId
      );
    },
    closeSuggestion: () => {
      control.closed++;
    },
    current: () => control.access,
    forDispatch: () => frame,
    async reserveOnce(row, guard, approval) {
      if (!guard()) return { state: "unclaimed" };

      if (approval)
        approvals.set(row.operation, {
          sessionId: session.sessionId,
          expiresAt: approval.review.expiresAt,
        });
      charges.add(row.operation);

      const reserved: Observation = {
        state: "reserved",
        pendingOperations: [],
        receipt: {
          operation: row.operation,
          id: "receipt-" + row.operation,
          invocationId: "invoke-" + row.operation,
          charged: 1,
        },
      };

      workers.set(row.operation, reserved);

      if (control.lost === "reserve")
        throw new Error("Lost reservation response.");

      return reserved;
    },
    async lookup(row) {
      return workers.get(row.operation) ?? { state: "unknown" };
    },
    async handoffOnce(row, request, limits, guard) {
      if (
        limits.remaining !== 0 ||
        limits.actions.join() !== "read" ||
        Object.keys(request).length !== 4 ||
        request.kind !== "peer" ||
        (request.target !== peer.id && request.target !== "build") ||
        request.selectionId !== frame.selection.id
      )
        throw new Error("Unexpected request.");

      return start(row, "peer", guard);
    },
    async invokeRuleOnce(row, approved, guard) {
      return start(row, approved.id, guard);
    },
    async stopOnce(row) {
      stops.add(row.operation);
      const worker = workers.get(row.operation);

      if (!worker || !("receipt" in worker)) return { state: "unknown" };

      if (
        !worker.pendingOperations.length &&
        ["stopped", "completed", "failed"].includes(worker.state)
      )
        return worker;

      workers.set(row.operation, { ...worker, state: "stopping" });

      return { ...worker, state: "stopping" };
    },
    async withdrawOnce(row) {
      withdrawals.add(row.operation);
    },
    async returnOnce(row, guard) {
      if (!guard()) return "revoked";
      deliveries.add(row.operation);
      const worker = workers.get(row.operation);

      if (worker && "receipt" in worker)
        workers.set(row.operation, { ...worker, state: "delivered" });

      if (control.lost === "return") throw new Error("Lost return response.");

      return "delivered";
    },
    subscribe(next) {
      events = next;

      return () => {
        events = undefined;
      };
    },
  };

  let db = new Database(":memory:");
  db.exec(routingMigration);

  const service = () => createLunaRouting(db, platform, () => control.time);
  let router = service();

  function restart() {
    const data = db.serialize();
    db.close();
    db = new Database(data);
    router = service();
  }

  function finish(
    operation: string,
    pendingOperations: string[] = [],
    state: "completed" | "stopped" | "failed" = "completed",
  ) {
    const worker = workers.get(operation);

    if (!worker || !("receipt" in worker)) throw new Error("Unknown worker.");
    workers.set(operation, { ...worker, state, pendingOperations });
  }

  return {
    caller,
    session,
    scope,
    control,
    frame,
    check,
    peer,
    platform,
    workers,
    charges,
    sent,
    deliveries,
    stops,
    withdrawals,
    get events() {
      return events;
    },
    restart,
    finish,
    close: () => db.close(),
    get db() {
      return db;
    },
    get router() {
      return router;
    },
    call: (command: RoutingCommand = { kind: "open" }) =>
      router.route({ scope, command }, caller),
  };
}
