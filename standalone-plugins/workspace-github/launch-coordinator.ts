import type { createPrWatches } from "./bot-watch.js";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  LaunchClaims,
  fingerprint,
  protectedIntent,
  type protectedCommand,
  type protectedResult,
  type Claim,
  type PullHead,
  type launchViewSchema,
} from "./launch-claims.js";
import { githubItemUrl, resolveAutoTarget, verifyHead } from "./launch-target.js";

const id = z.string().min(1).max(256);

export const machineStart = z.strictObject({
  machineId: id,
  versionId: id,
  environmentId: id,
  projectId: id,
  instanceId: id,
  requestId: id,
  home: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("new"), title: z.string().max(120).nullable() }),
    z.strictObject({ kind: z.literal("thread"), threadId: id }),
    z.strictObject({ kind: z.literal("none") }),
  ]),
  context: z.record(z.string(), z.json()),
});

type Start = z.infer<typeof machineStart>;

type Context = Start["context"];

type Read = (context: Context, endpoint: string) => Promise<z.infer<ReturnType<typeof z.json>>>;

type SmCall = <T>(method: string, input: Context, schema: z.ZodType<T>) => Promise<T>;

const receipt = z.object({
  instanceId: id,
  homeThreadId: id.nullable(),
  lifecycle: z.string(),
  stateId: id,
  unknownOutcomes: z.array(z.unknown()),
  steps: z.array(z.object({ status: z.string(), confirmedLive: z.boolean() })),
  context: z.array(z.object({ path: z.string(), display: z.string() })),
});

function startDigest(input: Omit<Start, "instanceId">) {
  const { machineId, versionId, environmentId, projectId, requestId, home, context } = input;

  return fingerprint({ machineId, versionId, environmentId, projectId, requestId, home, context });
}

function event(context: Context) {
  const { eventKey, eventKind, eventTitle, eventUrl } = context;

  return {
    repo: id.parse(context.githubRepository),
    eventKey: z.string().min(1).max(400).parse(eventKey),
    purpose: context.reactionMode === "investigate-only" ? ("diagnose" as const) : ("fix" as const),
    payload: JSON.stringify({
      eventKey,
      eventKind,
      eventTitle,
      eventUrl,
      lastOutcome: "investigating",
    }),
  };
}

export class LaunchCoordinator {
  readonly claims: LaunchClaims;
  constructor(
    private readonly db: Database.Database,
    private readonly api: PluginApi,
    private readonly verifyAttempts: ReturnType<typeof createPrWatches>["verifyAttempts"],
    private readonly read: Read,
    private readonly sm: SmCall,
  ) {
    this.claims = new LaunchClaims(db);
  }

  private async overlap(target: PullHead, excludeInstance: string | null, runId?: string) {
    const { repo, head, prNumber } = target;

    // A previous plugin version may have started work without creating a claim.
    const legacy = this.db
      .prepare(`SELECT json_extract(a.payload,'$.eventUrl') AS url FROM github_auto_attempts a WHERE a.state='active'
       AND a.repo=? COLLATE NOCASE AND a.id<>? AND NOT EXISTS (
         SELECT 1 FROM github_launch_claims c WHERE c.run_id=a.id OR c.watcher_run=a.id)
       AND COALESCE(json_extract(a.payload,'$.lastOutcome'),'')<>'event-found'
       AND (a.event_key NOT LIKE 'ci:%' OR a.event_key LIKE ?)`)
      .all(repo, runId ?? "", "%:" + head)
      .some((row) => {
        const { url } = z.object({ url: z.string().nullable() }).parse(row);
        const item = url && githubItemUrl.exec(url);

        // Only a positively identified different item rules out an overlap.
        return (
          !item || item[1]!.toLowerCase() !== repo.toLowerCase() || Number(item[3]) === prNumber
        );
      });

    const indexed = this.claims
      .pending()
      .flatMap((claim) =>
        claim.instance_id && claim.run_id
          ? [{ instanceId: claim.instance_id, runId: claim.run_id }]
          : [],
      );

    return (
      legacy ||
      this.sm("sm_github_overlap", { repo, head, prNumber, excludeInstance, indexed }, z.boolean())
    );
  }

  private async lookup(claim: Claim) {
    if (!claim.instance_id) return;

    const instance = await this.sm(
      "sm_instance_inspect",
      { instanceId: claim.instance_id },
      receipt,
    );

    if (instance.instanceId !== claim.instance_id)
      throw new Error("Unconfirmed Auto Solve instance");
    const run = instance.context.find((entry) => entry.path === "runId")?.display;

    const completedCycle =
      run !== undefined &&
      run !== JSON.stringify(claim.run_id) &&
      (claim.state === "active" || claim.state === "stopping") &&
      Boolean(
        this.db
          .prepare(
            "SELECT 1 FROM github_auto_attempts WHERE id=? AND state IN ('completed','skipped','failed')",
          )
          .get(claim.run_id),
      );

    if (!completedCycle && run !== JSON.stringify(claim.run_id))
      throw new Error("Unconfirmed Auto Solve run");
    this.db.transaction(() => {
      if (!completedCycle) this.attach(claim, instance.instanceId, instance.homeThreadId);

      if (!completedCycle && !["completed", "failed", "stopped"].includes(instance.lifecycle))
        return;

      if (
        instance.unknownOutcomes.length ||
        instance.steps.some(
          (s) =>
            s.confirmedLive ||
            !["succeeded", "failed", "cancelled", "timed-out"].includes(s.status),
        )
      )
        return;
      this.db
        .prepare(
          "UPDATE github_auto_attempts SET state=?,updated_at=? WHERE id=? AND state='active'",
        )
        .run(
          instance.lifecycle === "completed" ? "completed" : "cancelled",
          new Date().toISOString(),
          claim.run_id,
        );
      this.claims.settle(claim);
    })();
  }

  async reconcile() {
    for (const claim of this.claims.pending()) {
      try {
        await this.lookup(claim);
      } catch {
        /* Missing or unreadable receipts retain ownership, including after restart. */
      }
    }
  }

  attach(claim: Claim, instanceId: string, homeId: string | null) {
    this.db.transaction(() => {
      if (!this.claims.attach(claim, instanceId, homeId))
        throw new Error("Auto Solve start could not be confirmed.");
      const now = new Date().toISOString();
      this.db
        .prepare(`INSERT INTO github_auto_attempts
       (id, instance_id, project_id, repo, event_key, day, state, payload, created_at, updated_at)
       VALUES (?,?,?,?,?,?,'active',?,?,?) ON CONFLICT(id) DO NOTHING`)
        .run(
          claim.run_id,
          instanceId,
          claim.project_id,
          claim.repo,
          claim.event_key,
          now.slice(0, 10),
          claim.event_payload,
          now,
          now,
        );

      if (claim.watcher_run)
        this.db
          .prepare(`UPDATE github_auto_attempts SET state='completed',
        payload=json_set(payload,'$.lastOutcome','dispatched','$.dispatchedInstanceId',?,'$.dispatchedHomeThreadId',?),updated_at=?
        WHERE id=? AND event_key=? AND state='active'`)
          .run(instanceId, homeId ?? "", now, claim.watcher_run, claim.event_key);
    })();
  }

  async reserveReview(target: PullHead, projectId: string, operationId: string, workerId: string) {
    await this.reconcile();
    const overlap = await this.overlap(target, null);

    return this.claims.reserve(
      {
        operation: "review:" + operationId,
        source: "automations",
        target,
        repo: target.repo,
        projectId,
        purpose: "diagnose",
        intent: workerId,
      },
      overlap,
    );
  }

  private async reserveAuto(
    context: Context,
    projectId: string,
    runId: string,
    operation: string,
    input: { start: Omit<Start, "instanceId">; watcherRun?: string } | { instanceId: string },
  ) {
    const { repo, eventKey, purpose, payload } = event(context);
    const target = await resolveAutoTarget((path) => this.read(context, path), context);
    const start = "start" in input ? input.start : undefined;
    const watcherRun = "watcherRun" in input ? input.watcherRun : undefined;
    const exclude = "instanceId" in input ? input.instanceId : null;
    const contextDigest = start ? startDigest(start) : fingerprint(context);
    const intent = fingerprint({ projectId, contextDigest, target });
    await this.reconcile();
    const overlap = target ? await this.overlap(target, exclude, watcherRun ?? runId) : false;

    return this.db
      .transaction(() => {
        const old = this.db
          .prepare(`SELECT 1 FROM github_auto_attempts WHERE event_key=? AND id NOT IN (?,?)
        AND state IN ('active','completed','skipped')`)
          .get(eventKey, watcherRun ?? "", runId);

        return this.claims.reserve(
          {
            source: "auto",
            operation,
            intent,
            repo,
            target,
            purpose,
            projectId,
            auto: {
              eventKey,
              runId,
              watcherRun,
              machineId: start?.machineId,
              requestId: start?.requestId,
              contextDigest,
              payload,
            },
          },
          overlap || Boolean(old),
        );
      })
      .immediate();
  }

  async dispatch(start: Omit<Start, "instanceId">, watcherRun: string) {
    return this.reserveAuto(
      start.context,
      start.projectId,
      id.parse(start.context.runId),
      "watch:" + fingerprint(watcherRun),
      { start, watcherRun },
    );
  }

  // State Machines calls this exactly before preparing a home. A collision, including
  // a concurrent replay of the same request, has no authority to allocate a second home.
  async beforeHome(input: Start) {
    const { machineId, requestId, projectId, instanceId, context } = input;
    let claim = this.claims.start(machineId, requestId);

    if (!claim) {
      if (requestId.startsWith("gh-as-start-"))
        throw new Error("Missing GitHub watcher reservation");
      claim = await this.reserveAuto(
        context,
        projectId,
        "ghas_" + randomUUID(),
        "direct:" + fingerprint([machineId, requestId]),
        { start: input },
      );
    }

    if (claim.state === "reserved" && claim.repository_id && claim.pr_number && claim.head) {
      await verifyHead((path) => this.read(context, path), {
        repo: claim.repo,
        repositoryId: claim.repository_id,
        prNumber: claim.pr_number,
        head: claim.head,
      });
    }

    if (
      !claim.run_id ||
      claim.context_digest !== startDigest(input) ||
      claim.project_id !== projectId ||
      !this.claims.issue(claim, instanceId)
    )
      throw new Error("Work is already in progress. No second worker started.");

    return { runId: claim.run_id };
  }

  async prepare(context: Context, projectId: string, instanceId: string) {
    const runId = id.parse(context.runId);
    let claim = this.claims.worker(runId);

    if (!claim) {
      // A polling, project-scoped Auto Solve machine already has its own home.
      if (
        !this.db
          .prepare(
            "SELECT 1 FROM github_auto_attempts WHERE id=? AND instance_id=? AND event_key=? AND state='active'",
          )
          .get(runId, instanceId, context.eventKey)
      )
        throw new Error("Missing Auto Solve event reservation.");
      claim = await this.reserveAuto(context, projectId, runId, "poll:" + fingerprint(runId), {
        instanceId,
      });

      if (!this.claims.issue(claim, instanceId)) return false;
      claim = this.claims.worker(runId)!;
    }

    if (
      claim.instance_id !== instanceId ||
      claim.project_id !== projectId ||
      claim.event_key !== context.eventKey ||
      claim.purpose !== event(context).purpose ||
      !["uncertain", "active"].includes(claim.state)
    )
      return false;
    const target = await resolveAutoTarget((path) => this.read(context, path), context);

    if (
      (target?.repositoryId ?? null) !== claim.repository_id ||
      (target?.prNumber ?? null) !== claim.pr_number ||
      (target?.head ?? null) !== claim.head
    )
      throw new Error("The pull request changed. Refresh the check.");
    await this.lookup(claim);

    return this.claims.worker(runId)?.state === "active";
  }

  async view(
    claim: Claim,
    reader: PluginApi["sdk"] | null,
  ): Promise<z.infer<typeof launchViewSchema>> {
    if (
      reader &&
      claim.home_id &&
      claim.head &&
      (claim.state === "active" || claim.state === "stopping")
    ) {
      let thread;

      try {
        thread = await reader.threads.get({ threadId: claim.home_id });
      } catch {
        return { kind: "busy" };
      }

      const current = this.claims.operation(claim.operation);

      if (
        current?.token === claim.token &&
        current.home_id === claim.home_id &&
        (current.state === "active" || current.state === "stopping") &&
        thread.id === claim.home_id &&
        thread.projectId === claim.project_id &&
        thread.archivedAt === null &&
        thread.deletedAt === null
      )
        return {
          kind: "follow",
          source: claim.source,
          purpose: claim.purpose,
          head: claim.head,
          threadId: claim.home_id,
          state: current.state,
        };
    }

    return { kind: "busy" };
  }

  async protectedLaunch(
    source: "automations" | "tasks",
    command: z.infer<typeof protectedCommand>,
    reader: PluginApi["sdk"] | null,
  ): Promise<z.infer<typeof protectedResult>> {
    const { action, reference } = command;

    if ((reference.kind === "private") !== (source === "automations"))
      throw new Error("Wrong protected launch owner.");
    const operation = source + ":" + fingerprint(reference);
    const previous = this.claims.operation(operation);

    if (action !== "reserve" && (!previous || previous.token !== command.token))
      throw new Error("Wrong launch owner.");

    const { evidence, ...intent } = protectedIntent.parse(
      await this.api.sdk.plugins.callRpc({
        pluginId: source,
        method: "resolveGithubLaunchIntent",
        input: { reference, action },
        outputSchema: protectedIntent,
      }),
    );

    const digest = fingerprint(intent);

    if (previous && previous.intent !== digest)
      throw new Error("Launch intent changed. Review the current request.");

    if (action === "reserve" || action === "issue") {
      if (evidence.kind !== "eligible") return { kind: "held" };
      await this.reconcile();
      const overlap = action === "reserve" && (await this.overlap(intent, null));

      // Use the watch's scoped reader. An Auto Solve connection cannot stand in for its grant.
      const { scope, target } = await this.verifyAttempts(
        intent.ownerId,
        intent.watchId,
        intent.head,
        intent.epoch,
        intent.revisions,
      );

      if (
        target.repositoryId !== intent.repositoryId ||
        target.repo.toLowerCase() !== intent.repo.toLowerCase() ||
        target.number !== intent.prNumber ||
        scope.principalId !== intent.ownerId ||
        scope.workspaceId !== intent.workspaceId ||
        scope.projectId !== intent.projectId ||
        scope.assignmentId !== intent.assignmentId ||
        scope.generation !== intent.generation ||
        !scope.accountId.startsWith(intent.connection + ":") ||
        (reference.kind === "private" &&
          (reference.assignmentId !== scope.assignmentId ||
            reference.generation !== scope.generation))
      )
        throw new Error("Review the current assignment and selected checks.");

      if (action === "issue") {
        if (!previous || previous.state === "declined") return { kind: "held" };

        return { kind: this.claims.issue(previous, null) ? "issued" : "consumed" };
      }

      const claim = this.claims.reserve(
        {
          operation,
          source,
          repo: intent.repo,
          target: intent,
          intent: digest,
          projectId: intent.projectId,
          purpose: intent.mode,
        },
        overlap,
      );

      if (claim.state === "reserved") return { kind: "reserved", token: claim.token };

      if (claim.state === "declined") {
        const winner = this.claims.owner(intent);

        return winner ? this.view(winner, reader) : { kind: "busy" };
      }

      return { kind: "consumed" };
    }

    if (!previous || previous.state === "declined") return { kind: "held" };

    switch (action) {
      case "attach":
        if (evidence.kind !== "accepted" || !this.claims.attach(previous, null, evidence.homeId))
          return { kind: "held" };
        break;
      case "stop":
        if (evidence.kind !== "stop-requested") return { kind: "held" };
        this.claims.stop(previous);
        break;
      case "settle":
        if (evidence.kind !== "settled" && evidence.kind !== "verified-nonstart")
          return { kind: "held" };

        if (!this.claims.settle(previous, evidence.kind)) return { kind: "held" };
        break;
    }

    return { kind: "recorded" };
  }
}
