import { createHmac, randomBytes } from "node:crypto";
import type {
  ExperimentalPluginRpcHandlerContext as Caller,
  PluginApi,
} from "@omnyo/plugin-sdk";
import type { Db } from "./data.js";
import {
  routingContract,
  type RouteScope,
  type RoutingChange,
  type RoutingAuthority,
  type RouteResult,
  type RouteView,
  type RoutingCommand,
} from "./luna-routing-contract.js";
import {
  chooseRoute,
  evidenceFor,
  recipient,
  type RoutingFrame,
} from "./luna-routing-policy.js";
import {
  bindRoute,
  digest,
  obligationKey,
  routeStore,
  terminal,
  type RouteBinding,
  type RouteReceipt,
  type RouteRow,
} from "./luna-routing-store.js";

export type RoutingTrigger = {
  origin: "event" | "scheduled";
  occurrenceId: string;
};

type Principal =
  | {
      origin: "interactive";
      workspaceId: string;
      ownerId: string;
      sessionId: string;
    }
  | RoutingTrigger;

export type Observation =
  | { state: "unknown" | "unclaimed" }
  | {
      state:
        | "reserved"
        | "running"
        | "stopping"
        | "completed"
        | "delivered"
        | "failed"
        | "timeout"
        | "stopped"
        | "declined"
        | "takeover";
      receipt: RouteReceipt;
      pendingOperations: string[];
    };

type Guard = () => boolean;

type InteractiveReview = {
  caller: Caller;
  review: Extract<RoutingCommand, { kind: "confirm" }>["review"];
};

export interface LunaRoutingPlatform {
  interactive?(
    caller: Caller,
    run: () => Promise<RouteView>,
  ): Promise<RouteView>;
  privateAnswer?(row: RouteRow): string | undefined;
  refresh?(row: RouteRow): boolean;
  deferredRecovery?(row: RouteRow): boolean;
  project(
    scope: RouteScope,
    principal: Principal,
  ): RoutingFrame | null | Promise<RoutingFrame | null>;
  previewCoverage(frame: RoutingFrame, change: RoutingChange): RoutingAuthority;
  applyCoverage(
    frame: RoutingFrame,
    authority: RoutingAuthority,
    caller: Caller,
  ): void | Promise<void>;
  mayProjectOccurrence(scope: RouteScope, trigger: RoutingTrigger): boolean;
  authorizedOccurrence(trigger: RoutingTrigger, binding: RouteBinding): boolean;
  /** Check Core's original approval receipt and expiry before resuming a reserved interactive operation. */
  authorizedReservation(row: RouteRow): boolean;
  closeSuggestion(frame: RoutingFrame): void;
  current(row: RouteRow): "current" | "revoked" | "unknown";
  forDispatch(row: RouteRow): RoutingFrame | null;
  /** Bind the receipt to this review in Core. Never persist a caller or session in routing storage. */
  reserveOnce(
    row: RouteRow,
    guard: Guard,
    approval: InteractiveReview | null,
  ): Promise<Observation>;
  lookup(row: RouteRow): Promise<Observation>;
  handoffOnce(
    row: RouteRow,
    request: {
      kind: "peer";
      target: string;
      purpose: string;
      selectionId: string;
    },
    limits: { actions: ["read"]; remaining: 0 },
    guard: Guard,
  ): Promise<Observation>;
  invokeRuleOnce(
    row: RouteRow,
    rule: NonNullable<RouteBinding["rule"]>,
    guard: Guard,
  ): Promise<Observation>;
  stopOnce(row: RouteRow): Promise<Observation>;
  withdrawOnce(row: RouteRow): Promise<void>;
  returnOnce(
    row: RouteRow,
    guard: Guard,
  ): Promise<"delivered" | "unknown" | "revoked">;
  subscribe(events: {
    updated?: (ownerId: string) => void;
    occurrence: (scope: RouteScope, trigger: RoutingTrigger) => Promise<void>;
    changed: (ownerId: string) => Promise<void>;
    reconcile: (operation: string) => Promise<void>;
  }): () => void;
}

function session(caller: Caller, now: number, admin = false) {
  const human:
    | (NonNullable<Caller["experimental_humanActionContext"]> & {
        ownerKey?: string;
      })
    | null
    | undefined = caller.experimental_humanActionContext;

  const user = caller.experimental_callerUser;

  if (
    caller.callerSurface !== "app" ||
    caller.experimental_caller.kind !== "client" ||
    caller.experimental_signal.aborted ||
    user?.role !== "owner" ||
    !user.userId ||
    !human?.ownerInteractive ||
    !human.sessionId ||
    !human.ownerKey ||
    !(human.expiresAt > now) ||
    (admin && !human.ownerAdminInteractive)
  )
    return null;

  return {
    origin: "interactive" as const,
    workspaceId: human.ownerKey,
    ownerId: user.userId,
    sessionId: human.sessionId,
    admin: human.ownerAdminInteractive,
    expiresAt: human.expiresAt,
  };
}

function interactive(caller: Caller, now: number, admin = false) {
  const principal = session(caller, now, admin);

  if (!principal) throw new Error("Verify your owner session.");

  return principal;
}

function scopeOf({ projectId, reference }: RouteBinding) {
  return { projectId, reference };
}

export function createLunaRouting(
  db: Db,
  platform: LunaRoutingPlatform,
  now: () => number = Date.now,
  invalidate?: (ownerId: string) => void,
) {
  const store = routeStore(db, now);
  const key = randomBytes(32);

  function occurrenceCurrent(binding: RouteBinding) {
    const { origin, occurrenceId } = binding;

    if (origin === "interactive") return occurrenceId === null;

    if (!occurrenceId) return false;
    const trigger = { origin, occurrenceId };

    return (
      platform.mayProjectOccurrence(scopeOf(binding), trigger) &&
      platform.authorizedOccurrence(trigger, binding)
    );
  }

  function exact(
    row: RouteRow,
    phase: "reserving" | "submitting" | "running" | "returning",
  ) {
    if (
      store.read(row.operation).phase !== phase ||
      platform.current(row) !== "current" ||
      !occurrenceCurrent(row.binding)
    )
      return false;
    const frame = platform.forDispatch(row);

    if (!frame || obligationKey(frame) !== row.obligation) return false;

    const { origin, target, occurrenceId } = row.binding;
    const time = now();
    const sources = evidenceFor(frame, scopeOf(row.binding), origin, time);

    if (!sources.length) return false;

    if (phase === "returning" || phase === "running") {
      const peers = frame.peers.filter((peer) => peer.id === target);
      const peer = peers[0];

      if (!peer || peers.length !== 1) return false;

      const plan = {
        peer,
        rule: row.binding.rule ? frame.rule : null,
        deadline: row.binding.deadline,
      };

      return (
        digest(bindRoute(frame, sources, origin, plan, occurrenceId)) ===
        digest(row.binding)
      );
    }

    const plan = chooseRoute(frame, sources, target, time);

    return (
      plan.kind === "propose" &&
      digest(bindRoute(frame, sources, origin, plan, occurrenceId)) ===
        digest(row.binding)
    );
  }

  async function stop(row: RouteRow, revoked = false) {
    const stopping = store.move(row, "stopping");

    if (terminal(stopping)) return;

    const [outcome] = await Promise.all([
      platform.stopOnce(stopping),
      revoked && platform.withdrawOnce(stopping),
    ]);

    const final = revoked
      ? "revoked"
      : now() >= row.binding.deadline
        ? "timeout"
        : "stopped";

    if (outcome.state === "unclaimed") {
      store.move(stopping, final);
    } else if ("receipt" in outcome) {
      const done =
        !outcome.pendingOperations.length &&
        [
          "stopped",
          "completed",
          "failed",
          "timeout",
          "declined",
          "takeover",
          "delivered",
        ].includes(outcome.state);

      store.move(stopping, done ? final : "stopping", outcome.receipt);
    }
  }

  async function observe(
    row: RouteRow,
    obs: Observation,
    authorization: Guard | "recover" | null,
  ): Promise<void> {
    if (terminal(row)) return;

    const access = platform.current(row);

    if (access === "revoked" || row.phase === "stopping") {
      await stop(row, access === "revoked");

      return;
    }

    if (obs.state === "unclaimed") {
      if (!row.receipt) store.move(row, "denied");
      else store.move(row, "unknown");

      return;
    }

    if (!("receipt" in obs)) {
      store.move(row, "unknown");

      return;
    }

    const { receipt, state, pendingOperations } = obs;

    if (access !== "current") {
      store.move(row, "unknown", receipt);

      return;
    }

    if (
      pendingOperations.length ||
      state === "running" ||
      state === "stopping"
    ) {
      const active = store.move(
        row,
        state === "stopping" ? "stopping" : "running",
        receipt,
      );

      if (now() >= row.binding.deadline) await stop(active);
      else if (
        active.phase === "running" &&
        !exact(active, "running") &&
        platform.current(active) !== "unknown"
      )
        await stop(active, true);

      return;
    }

    if (state === "reserved") {
      if (
        row.issued ||
        authorization === null ||
        !["reserved", "reserving", "unknown"].includes(row.phase)
      ) {
        store.move(row, "unknown", receipt);

        return;
      }

      const reserved = store.move(row, "reserved", receipt);

      if (reserved.phase !== "reserved") return;
      const sending = store.claimSubmission(reserved);

      if (!sending) return;

      const guard = () =>
        exact(sending, "submitting") &&
        (authorization === "recover"
          ? sending.binding.origin !== "interactive" ||
            platform.authorizedReservation(sending)
          : authorization());

      if (!guard()) {
        await stop(
          sending,
          platform.current(sending) === "revoked" ||
            !occurrenceCurrent(sending.binding),
        );

        return;
      }

      const { target, selectionId, purpose, rule } = sending.binding;

      const result = rule
        ? await platform.invokeRuleOnce(sending, rule, guard)
        : await platform.handoffOnce(
            sending,
            {
              kind: "peer",
              target,
              selectionId,
              purpose,
            },
            { actions: ["read"], remaining: 0 },
            guard,
          );

      await observe(sending, result, null);

      return;
    }

    if (state !== "completed") {
      store.move(row, state, receipt);

      return;
    }

    if (now() >= row.binding.deadline) {
      store.move(row, "timeout", receipt);

      return;
    }

    const returning = store.move(row, "returning", receipt);

    if (returning.phase !== "returning") return;

    const guard = () =>
      now() < row.binding.deadline && exact(returning, "returning");

    if (!guard()) {
      if (
        store.read(row.operation).phase === "returning" &&
        platform.current(returning) !== "unknown"
      )
        await stop(returning, true);

      return;
    }

    const outcome = await platform.returnOnce(returning, guard);

    if (outcome === "revoked") await platform.withdrawOnce(returning);
    store.move(returning, outcome);
  }

  function uncertain(operation: string) {
    const latest = store.read(operation);

    if (!terminal(latest) && latest.phase !== "stopping")
      store.move(latest, "unknown");
  }

  async function reconcile(operation: string) {
    const row = store.read(operation);

    if (terminal(row)) return;

    try {
      const access = platform.current(row);

      if (access === "revoked" || row.phase === "stopping") {
        await stop(row, access === "revoked");

        return;
      }

      await observe(row, await platform.lookup(row), "recover");
    } catch (error) {
      uncertain(operation);
      throw error;
    } finally {
      if (store.read(operation).phase !== row.phase)
        invalidate?.(row.binding.ownerId);
    }
  }

  async function begin(
    frame: RoutingFrame,
    binding: RouteBinding,
    authorized: Guard,
    approval: InteractiveReview | null,
  ) {
    const row = store.claim(obligationKey(frame), binding);

    if (!row) return;

    try {
      const guard = () => authorized() && exact(row, "reserving");

      if (!guard()) {
        store.move(row, "denied");

        return;
      }

      await observe(
        row,
        await platform.reserveOnce(row, guard, approval),
        authorized,
      );
    } catch (error) {
      uncertain(row.operation);
      throw error;
    } finally {
      invalidate?.(binding.ownerId);
    }
  }

  async function projection(scope: RouteScope, principal: Principal) {
    const frame = await platform.project(scope, principal);

    if (
      !frame ||
      (principal.origin === "interactive" &&
        (principal.workspaceId !== frame.workspaceId ||
          principal.ownerId !== frame.ownerId))
    )
      throw new Error("Luna’s sources are unavailable. Recheck access.");

    const sources = evidenceFor(frame, scope, principal.origin, now());

    return { frame, sources, row: store.active(obligationKey(frame)) };
  }

  function progress(frame: RoutingFrame, row: RouteRow): RouteResult {
    const { binding } = row;

    if (
      binding.workspaceId !== frame.workspaceId ||
      binding.ownerId !== frame.ownerId ||
      binding.profileId !== frame.profileId ||
      binding.assignmentId !== frame.assignmentId ||
      binding.generation !== frame.generation ||
      binding.audienceId !== frame.audienceId ||
      binding.audienceEpoch !== frame.audienceEpoch ||
      platform.current(row) !== "current"
    )
      return {
        kind: "hold",
        reason:
          "The original request is protected. Check its owner and access.",
      };

    const peer = frame.authority.recipients.find(
      (item) => item.id === binding.target,
    );

    return {
      kind: "progress",
      operation: row.operation,
      state: row.phase,
      recipient: peer?.name ?? "Specialist",
      deadline: binding.deadline,
      charged: row.receipt?.charged ?? null,
      canStop:
        !terminal(row) && row.phase !== "stopping" && row.phase !== "returning",
      ...(row.phase === "delivered" &&
        platform.privateAnswer && {
          privateAnswer: platform.privateAnswer(row),
        }),
      next: frame.ownership.kind === "active" ? frame.ownership.path : null,
    };
  }

  async function route(
    { scope, command }: { scope: RouteScope; command: RoutingCommand },
    caller: Caller,
  ): Promise<RouteView> {
    const principal = interactive(
      caller,
      now(),
      command.kind === "save" || command.kind === "authority",
    );

    const projectionResult = await projection(scope, principal);
    const { frame, sources } = projectionResult;
    let { row } = projectionResult;

    if (row && !terminal(row) && platform.refresh?.(row)) {
      await reconcile(row.operation);
      row = store.read(row.operation);
    }

    function live(admin = false) {
      const current = session(caller, now(), admin);

      return current &&
        current.sessionId === principal.sessionId &&
        current.ownerId === principal.ownerId &&
        current.workspaceId === principal.workspaceId
        ? current
        : null;
    }

    if (!live(command.kind === "save" || command.kind === "authority"))
      throw new Error("Verify your owner session.");

    const expiresAt = Math.min(
      principal.expiresAt,
      frame.expiresAt,
      now() + 60_000,
      ...sources.map((source) => source.expiresAt),
    );

    const { authority } = frame;

    function view(result: RouteResult): RouteView {
      const current = live();

      if (!current || !(expiresAt > now()))
        throw new Error("Refresh Luna’s sources.");

      return routingContract.luna_route.output.parse({
        project: frame.project,
        expiresAt,
        authority,
        canEdit: current.admin,
        result,
        evidence: sources.map(({ label, path, claim }) => ({
          label: claim ? label + " · " + claim : label,
          path,
        })),
        question: sources.find((source) => source.question)?.question ?? null,
      });
    }

    function seal(value: unknown) {
      const review = "review" in command ? command.review : null;
      const expiry = review?.expiresAt ?? expiresAt;

      const digest = createHmac("sha256", key)
        .update(
          JSON.stringify([
            scope,
            principal.ownerId,
            principal.sessionId,
            frame.workspaceId,
            frame.coverageRevision,
            frame.mandateRevision,
            authority,
            expiry,
            value,
          ]),
        )
        .digest("hex");

      if (
        review &&
        (review.digest !== digest || expiry <= now() || expiry > expiresAt)
      )
        throw new Error("This review changed. Check the current details.");

      return { digest, expiresAt: expiry };
    }

    const refresh = () => route({ scope, command: { kind: "open" } }, caller);

    if (command.kind === "authority" || command.kind === "save") {
      const proposed = platform.previewCoverage(frame, command.change);

      if (
        proposed.level !== command.change.level ||
        proposed.preferred !== command.change.preferred ||
        (proposed.preferred !== null &&
          !proposed.recipients.some((p) => p.id === proposed.preferred)) ||
        (proposed.level === "act" && proposed.rule?.ceiling !== "investigate")
      )
        throw new Error("Review authorized specialists and rules first.");

      const review = seal([
        "coverage",
        proposed,
        frame.profileId,
        frame.assignmentId,
        frame.generation,
        frame.audienceId,
        frame.audienceEpoch,
        frame.grantId,
        frame.grantRevision,
        sources.map(({ ref, revision, grantRevision, source }) => [
          ref,
          revision,
          grantRevision,
          source,
        ]),
      ]);

      if (command.kind === "authority")
        return view({ kind: "authority", proposed, review });

      if (!live(true)) throw new Error("Verify your owner session.");
      await platform.applyCoverage(frame, proposed, caller);

      return refresh();
    }

    if (row) {
      const status = progress(frame, row);

      if (command.kind !== "stop") return view(status);

      if (
        status.kind !== "progress" ||
        !status.canStop ||
        row.operation !== command.operation
      )
        throw new Error("Only Luna’s current request can be stopped.");

      try {
        await stop(row);
      } finally {
        invalidate?.(row.binding.ownerId);
      }

      return refresh();
    }

    if (command.kind === "stop") throw new Error("No Luna request to stop.");

    const choice = chooseRoute(
      frame,
      sources,
      "target" in command ? command.target : null,
      now(),
    );

    if (choice.kind !== "propose") return view(choice);

    const binding = bindRoute(frame, sources, principal.origin, choice);

    const review = seal([
      "dispatch",
      binding,
      choice.peer.remaining,
      frame.root.remaining,
    ]);

    if (command.kind !== "confirm")
      return view({
        kind: "preview",
        target: recipient(choice.peer),
        excerpt: frame.selection.text,
        rule: choice.rule ? authority.rule : null,
        deadline: choice.deadline,
        remaining: choice.remaining,
        why: choice.rule
          ? "The approved rule and checks match this request."
          : "This specialist has verified read access and available capacity.",
        skipped: choice.skipped,
        review,
      });

    await begin(frame, binding, () => !!live() && review.expiresAt > now(), {
      caller,
      review,
    });

    return refresh();
  }

  async function occurrence(scope: RouteScope, trigger: RoutingTrigger) {
    if (!trigger.occurrenceId || !platform.mayProjectOccurrence(scope, trigger))
      return;
    const { frame, sources, row } = await projection(scope, trigger);

    if (row || !platform.mayProjectOccurrence(scope, trigger)) return;
    const plan = chooseRoute(frame, sources, null, now());

    if (plan.kind === "resolved") {
      platform.closeSuggestion(frame);

      return;
    }

    if (plan.kind !== "propose") return;

    const binding = bindRoute(
      frame,
      sources,
      trigger.origin,
      plan,
      trigger.occurrenceId,
    );

    const approved = () => platform.authorizedOccurrence(trigger, binding);

    if (approved()) await begin(frame, binding, approved, null);
  }

  async function recover(ownerId?: string) {
    const rows = store
      .pending()
      .filter((row) =>
        ownerId
          ? ownerId === row.binding.ownerId
          : !platform.deferredRecovery?.(row),
      );

    const errors: unknown[] = [];

    for (let index = 0; index < rows.length; index += 8) {
      const results = await Promise.allSettled(
        rows.slice(index, index + 8).map((row) => reconcile(row.operation)),
      );

      for (const result of results)
        if (result.status === "rejected") errors.push(result.reason);
    }

    if (errors.length)
      throw new AggregateError(
        errors,
        "Luna is waiting for receipt reconciliation.",
      );
  }

  return { route, occurrence, reconcile, recover };
}

export async function registerLunaRouting(
  api: PluginApi,
  db: Db,
  platform: LunaRoutingPlatform,
) {
  const notify = (ownerId: string) =>
    api.realtime.publish("luna-changed", null, { userIds: [ownerId] });

  const service = createLunaRouting(db, platform, Date.now, notify);

  api.rpc.register(
    routingContract,
    {
      luna_route: (input, caller) =>
        platform.interactive
          ? platform.interactive(caller, () => service.route(input, caller))
          : service.route(input, caller),
    },
    { experimental_discoverable: false },
  );
  api.onDispose(
    platform.subscribe({
      updated: notify,
      occurrence: service.occurrence,
      reconcile: service.reconcile,
      async changed(ownerId) {
        notify(ownerId);
        await service.recover(ownerId);
      },
    }),
  );
  await service.recover();
}
