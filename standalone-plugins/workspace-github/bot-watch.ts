import type {
  BotSourceDirectory,
  InvestigationIssuer,
  WorkPublicationSources,
  ExperimentalPluginRpcHandlerContext as Context,
} from "@omnyo/plugin-sdk";
import type Database from "better-sqlite3";
import { z } from "zod";
import { assertSafeChangedFiles, assertSafeDiffContent } from "./git-auto-solve.js";
import { createReviewReads } from "./review-reads.js";
import { isDeepStrictEqual } from "node:util";
import { readReviewFiles } from "./bot-review-files.js";
import { readChecks, revision as checkRevision, WatchHold } from "./bot-checks.js";
import {
  draftAccess,
  targetFor,
  type Connect,
  type WatchAccess,
  type WatchCall,
  type WatchGrant,
  type WatchScope,
} from "./bot-watch-access.js";
import { callFor, createWatchStore, type Watch } from "./bot-watch-store.js";
import type { WatchInput, WatchView } from "./bot-watch-contract.js";

const accessHold = "Review the project assignment and GitHub check grant in Bots.";

const incomplete = "GitHub couldn’t verify every check. Review access and refresh.";

const backoff = "GitHub has paused reads. Wait until the retry time.";

interface Options {
  db: Database.Database;
  access?: WatchAccess;
  connect: Connect;
  signal: AbortSignal;
  changed: (principalId: string) => void;
  now?: () => number;
}

function owner(context: Context, now: number) {
  const user = context.experimental_callerUser;

  const session = context.experimental_humanActionContext;

  if (
    context.experimental_caller.kind !== "client" ||
    context.callerSurface !== "app" ||
    context.experimental_signal.aborted ||
    user?.role !== "owner" ||
    !session?.ownerInteractive ||
    !session.ownerKey ||
    session.expiresAt <= now
  )
    throw new Error("Open a verified owner app to view private checks.");

  return { principal: user.userId, workspaceId: session.ownerKey };
}

export function createPrWatches({ db, access, connect, changed, signal, now = Date.now }: Options) {
  const store = createWatchStore(db);
  const reading = new Map<string, AbortController>();
  const refreshing = new Map<string, Promise<void>>();

  function current(grant: WatchGrant) {
    return (
      !signal.aborted &&
      grant.scope.operation === "github.checks.read" &&
      grant.scope.unattended &&
      (grant.duration === "project" || (grant.duration === "rule" && !!grant.scope.rule)) &&
      access?.current(grant) === true
    );
  }

  function guard(w: Watch) {
    if (!current(w.grant) || store.get(w.id).state !== "watching") throw new WatchHold(accessHold);
    const until = store.retryAt(w.grant.scope.accountId);

    if (until && until > now()) throw new WatchHold(backoff, until);
  }

  function issued(call: WatchCall) {
    const row = store.receipt(call.operationKey);

    if (!row) return;
    const w = store.get(row.watchId);

    if (!isDeepStrictEqual(callFor({ ...w, pending: call.operationKey }), call))
      throw new WatchHold(accessHold);

    return { row, w };
  }

  function pause(scope: WatchScope, error: WatchHold) {
    if (error.retryAt) store.backoff(scope.accountId, error.retryAt);
  }

  async function connection(scope: WatchScope, abort: AbortSignal) {
    const target = targetFor(scope);
    const until = store.retryAt(scope.accountId);

    if (until && until > now()) throw new WatchHold(backoff, until);
    const source = await connect(scope, target, abort);

    if (source.accountId !== scope.accountId || source.organizationId !== scope.organizationId)
      throw new WatchHold(accessHold);

    return source;
  }

  const reviews = createReviewReads({
    db,
    access,
    connection,
    list: store.list,
    evidence: reviewEvidence,
    signal,
    now,
  });

  const adapter = {
    contract: "scoped-read-v1" as const,
    async describe(scope: WatchScope) {
      if (
        !draftAccess(scope) &&
        scope.operation !== "github.checks.read" &&
        scope.operation !== "github.reviews.read" &&
        scope.operation !== "github.events.receive" &&
        scope.operation !== "github.diff.read" &&
        scope.operation !== "github.logs.read"
      )
        return { kind: "denied" } as const;

      try {
        const source = await connection(scope, signal);
        const target = targetFor(scope);
        const validatedAt = now();

        return {
          kind: "connected",
          accountId: source.accountId,
          organizationId: source.organizationId,
          accountLabel: source.accountLabel,
          connectionRevision: source.connectionRevision,
          resourceId: scope.resourceId,
          resourceLabel: `${target.repo} #${target.number}`,
          operations: [scope.operation],
          validatedAt,
          validUntil: validatedAt + 60_000,
        } as const;
      } catch (error) {
        if (error instanceof WatchHold) pause(scope, error);

        return { kind: "unavailable" } as const;
      }
    },
    async test(scope: WatchScope, revision: string, authorize: () => void) {
      if (scope.operation === "github.events.receive" || draftAccess(scope))
        throw new WatchHold(accessHold);
      const source = await connection(scope, signal);

      if (revision !== source.connectionRevision) throw new WatchHold(accessHold);
      authorize();

      try {
        const target = targetFor(scope);

        if (scope.operation === "github.reviews.read") {
          if (!source.review) throw new WatchHold(accessHold);
          z.object({ number: z.literal(target.number) }).parse(
            await source.get("pulls/" + target.number),
          );
        } else if (scope.operation === "github.diff.read")
          z.array(z.object({ filename: z.string() })).parse(
            await source.get("pulls/" + target.number + "/files?per_page=1"),
          );
        else await readChecks(target, source.get);
      } catch (error) {
        if (error instanceof WatchHold) pause(scope, error);
        throw new WatchHold(incomplete);
      }
    },
    async reviewChanges(
      scope: WatchScope,
      revision: string,
      selected: { watchId: string; head: string; epoch: number; revision: string },
      recheck: () => void,
    ) {
      const ensureCurrent = () => {
        recheck();
        const watch = reviewEvidence(scope.principalId, selected.watchId);

        if (
          !watch?.ready ||
          watch.epoch !== selected.epoch ||
          watch.head !== selected.head ||
          watch.connectionRevision !== revision ||
          !watch.attempts.some((a) => a.check.revision === selected.revision) ||
          scope.operation !== "github.diff.read" ||
          scope.purpose !== "private-pr-review" ||
          scope.rule ||
          scope.unattended ||
          !isDeepStrictEqual(scope, {
            ...watch.scope,
            operation: "github.diff.read",
            purpose: "private-pr-review",
            unattended: false,
            rule: null,
          })
        )
          throw new WatchHold(accessHold);
      };

      ensureCurrent();
      const connectionForReview = await connection(scope, signal);

      if (connectionForReview.connectionRevision !== revision) throw new WatchHold(accessHold);

      try {
        return await readReviewFiles(
          targetFor(scope),
          selected.head,
          connectionForReview.get,
          ensureCurrent,
        );
      } catch (error) {
        if (error instanceof WatchHold) pause(scope, error);
        throw new WatchHold("Refresh the selected pull request and review access.");
      }
    },
    async read(call: WatchCall, authorize: () => void) {
      if (call.scope.operation === "github.reviews.read") return reviews.read(call, authorize);
      const prior = issued(call);

      if (!prior || prior.row.cancelled || reading.has(call.operationKey))
        throw new WatchHold(accessHold);
      const { w, row } = prior;
      guard(w);

      if (row.receiptId) {
        authorize();

        return { receiptId: row.receiptId };
      }

      const controller = new AbortController();
      reading.set(call.operationKey, controller);
      const abort = AbortSignal.any([controller.signal, signal]);

      try {
        guard(w);
        authorize();

        try {
          const source = await connection(call.scope, abort);

          if (source.connectionRevision !== call.connectionRevision)
            throw new WatchHold(accessHold);

          const snapshot = await readChecks(w, async (path) => {
            guard(w);
            abort.throwIfAborted();

            return source.get(path);
          });

          guard(w);
          abort.throwIfAborted();

          return store.stage(call.operationKey, { snapshot, observedAt: now() });
        } catch (error) {
          if (error instanceof WatchHold) pause(call.scope, error);

          return store.stage(call.operationKey, {
            error: error instanceof WatchHold ? error.message : incomplete,
          });
        }
      } finally {
        controller.abort();
        reading.delete(call.operationKey);
      }
    },
    async cancel(call: WatchCall) {
      if (call.scope.operation === "github.reviews.read") return reviews.cancel(call);
      const prior = issued(call);

      if (!prior) return;
      reading.get(call.operationKey)?.abort();
      store.cancel(call.operationKey);
    },
    async reconcile(call: WatchCall) {
      if (call.scope.operation === "github.reviews.read") return reviews.reconcile(call);
      const prior = issued(call);

      if (prior?.row.receiptId) return { receiptId: prior.row.receiptId };

      if (prior?.row.cancelled) return "cancelled" as const;

      // No response survived the restart. Complete this read with an explicit
      // interruption so the next refresh can use its own operation key.
      if (prior?.w.pending === call.operationKey && !reading.has(call.operationKey)) {
        return store.stage(call.operationKey, {
          error: "The last read was interrupted. Refresh to check the latest attempts.",
        });
      }

      return "unknown" as const;
    },
  };

  async function observe(w: Watch) {
    try {
      guard(w);

      if (!access) throw new WatchHold(accessHold);
      const pending = store.begin(w.id, now());
      const call = callFor(pending);
      const result = await access.read(call);

      if (result.state !== "completed" || !current(w.grant)) throw new WatchHold(accessHold);
      store.deliver(call.operationKey, result.receiptId);
    } catch (error) {
      if (signal.aborted) return;
      store.hold(w.id, error instanceof WatchHold ? error.message : accessHold, now());
    } finally {
      if (!signal.aborted) changed(w.grant.scope.principalId);
    }
  }

  function refresh(w: Watch) {
    const active = refreshing.get(w.id);

    if (active) return active;
    const task = observe(w).finally(() => refreshing.delete(w.id));
    refreshing.set(w.id, task);

    return task;
  }

  async function sync(abort: AbortSignal) {
    for (const w of store.active()) {
      if (abort.aborted || signal.aborted) return;
      await refresh(w);
    }
  }

  async function privateChecks(input: WatchInput, context: Context): Promise<WatchView> {
    const { principal, workspaceId } = owner(context, now());
    const { repo, number, projectId, command } = input;

    const matches = (grant: WatchGrant) => {
      const { scope } = grant;

      if (
        scope.principalId !== principal ||
        scope.workspaceId !== workspaceId ||
        (projectId !== null && scope.projectId !== projectId)
      )
        return false;
      const target = targetFor(scope);

      return target.repo.toLowerCase() === repo.toLowerCase() && target.number === number;
    };

    const rows = () => store.list(principal, repo, number).filter((w) => matches(w.grant));

    const grants = () =>
      access?.grants(principal, repo, number).filter((grant) => matches(grant) && current(grant)) ??
      [];

    if (command.kind === "watch") {
      const grant = grants().find(
        (g) =>
          g.grantId === command.grantId &&
          g.grantRevision === command.grantRevision &&
          g.scope.projectId === command.projectId,
      );

      if (!grant) throw new WatchHold(accessHold);
      await refresh(store.start(grant, targetFor(grant.scope)));
    } else if (command.kind !== "status") {
      const w = rows().find((item) => item.id === command.watchId);

      if (!w || w.state !== "watching") throw new WatchHold("This watch ended.");

      if (command.kind === "stop") {
        store.stop(w.id);

        if (w.pending) reading.get(w.pending)?.abort();
        changed(principal);
      } else if (command.kind === "refresh") {
        await refresh(w);
      } else {
        guard(w);

        if (w.hold || w.head !== command.head || w.epoch !== command.epoch)
          throw new WatchHold("Review the latest head before continuing.");

        if (command.kind === "review") store.review(w);
        else store.dismiss(w, command.revision);
        changed(principal);
      }
    }

    const after = owner(context, now());

    if (after.principal !== principal || after.workspaceId !== workspaceId)
      throw new WatchHold(accessHold);
    const watches = rows();

    const choices = grants()
      .filter(
        (g) =>
          !watches.some(
            (w) =>
              w.state === "watching" &&
              w.grant.scope.assignmentId === g.scope.assignmentId &&
              w.repositoryId === targetFor(g.scope).repositoryId,
          ),
      )
      .map((g) => ({
        grantId: g.grantId,
        grantRevision: g.grantRevision,
        projectId: g.scope.projectId,
        project: g.project,
        account: g.account,
        bot: g.bot,
      }));

    return {
      choices,
      watches: watches.map((w) => store.view(w, current(w.grant), now())),
      notice: !access
        ? "Bot access is unavailable. Check Automations in Plugins."
        : !choices.length && !watches.some((w) => w.state === "watching")
          ? accessHold
          : null,
    };
  }

  // INVARIANT: Investigation and review read the same grant and current provider attempts.
  function reviewEvidence(principal: string, id: string) {
    const w = store.find(id);

    if (!w || w.grant.scope.principalId !== principal || w.state === "stopped" || !current(w.grant))
      return null;
    const latest = store.snapshot(w.id, w.head);

    if (!latest || w.head !== latest.head) return null;
    const { scope, grantId, grantRevision, connectionRevision } = w.grant;
    const complete = !w.pending && !w.hold && (store.retryAt(scope.accountId) ?? 0) <= now();

    const ready =
      complete && w.state === "watching" && latest.state === "open" && w.reviewed === w.epoch;

    return {
      watchId: w.id,
      target: { repositoryId: w.repositoryId, repo: w.repo, number: w.number },
      scope,
      grantId,
      grantRevision,
      connectionRevision,
      head: latest.head,
      node: latest.node,
      state: latest.state,
      epoch: w.epoch,
      complete,
      ready,
      attempts: ready ? store.failures(w, latest) : [],
    };
  }

  async function verifyWatch(principal: string, id: string, head: string, epoch: number) {
    const w = store.get(id);

    if (w.grant.scope.principalId !== principal) throw new WatchHold(accessHold);
    guard(w);
    await refresh(w);

    if (w.pending) throw new WatchHold("Refresh the recovered checks before continuing.");
    const evidence = reviewEvidence(principal, id);

    if (!evidence?.ready || evidence.epoch !== epoch || evidence.head !== head)
      throw new WatchHold("Review the latest check attempts.");

    return evidence;
  }

  async function verifyAttempts(
    principal: string,
    id: string,
    head: string,
    epoch: number,
    revisions: readonly string[],
  ) {
    const selected = new Set(revisions);

    if (!selected.size || selected.size > 100 || selected.size !== revisions.length)
      throw new WatchHold("Review the selected check attempts.");
    const { attempts, ...watch } = await verifyWatch(principal, id, head, epoch);
    const checks = attempts.map((item) => item.check).filter((item) => selected.has(item.revision));

    if (checks.length !== selected.size) throw new WatchHold("Review the latest check attempts.");

    return { ...watch, checks };
  }

  const publication: Pick<WorkPublicationSources, "findings" | "verifyAttempts"> = {
    findings(target) {
      return store.active().flatMap((w) => {
        const { scope } = w.grant;

        if (
          scope.principalId !== target.owner ||
          scope.workspaceId !== target.workspaceId ||
          scope.projectId !== target.appProjectId ||
          !target.audience.includes(target.owner) ||
          !w.completeAt ||
          !store.snapshot(w.id, w.head)?.publicRepository
        )
          return [];
        const evidence = reviewEvidence(target.owner, w.id);

        if (!evidence?.ready || !evidence.attempts.length) return [];

        return [
          {
            ...target,
            issuer: "workspace-github" as const,
            consumer: "tasks" as const,
            pull: { repo: w.repo, number: w.number },
            watchId: w.id,
            head: evidence.head,
            epoch: evidence.epoch,
            assignmentId: scope.assignmentId,
            generation: scope.generation,
            expires: w.completeAt + 600_000,
            checks: evidence.attempts.map(({ check }) => ({
              revision: check.revision,
              url: check.url,
              label: (
                w.repo +
                " #" +
                w.number +
                " · " +
                check.name +
                " · attempt " +
                check.attempt
              ).slice(0, 256),
            })),
          },
        ];
      });
    },
    async verifyAttempts(target, watchId, head, epoch, revisions) {
      const eligible = () =>
        publication
          .findings(target)
          ?.find(
            (w) =>
              w.watchId === watchId &&
              w.head === head &&
              w.epoch === epoch &&
              revisions.every((id) => w.checks.some((c) => c.revision === id)),
          );

      if (!eligible()) throw new WatchHold(accessHold);
      await verifyAttempts(target.owner, watchId, head, epoch, revisions);
      const refreshed = eligible();

      if (!refreshed || refreshed.expires <= now())
        throw new WatchHold("Refresh the public check references before sharing.");
    },
  };

  const investigations: InvestigationIssuer = {
    watches(owner) {
      return store.active().flatMap((watch) => {
        if (watch.grant.scope.principalId !== owner) return [];
        const w = reviewEvidence(owner, watch.id);
        const snapshot = store.snapshot(watch.id, watch.head);

        if (!w || !snapshot) return [];

        return [
          {
            ...w,
            ...(watch.completeAt && { observedAt: watch.completeAt }),
            publicRepository: snapshot.publicRepository === true,
            checks: w.attempts.map((a) => a.check),
            streams: snapshot.checks.map((check) => ({
              name: check.name,
              provider: check.provider,
              key: check.stream,
              ...(w.ready && {
                latest: {
                  revision: checkRevision(w.head, check),
                  attempt: check.attempt,
                  pending: check.pending,
                  conclusion: check.conclusion,
                  ...(check.completedAt && { completedAt: check.completedAt }),
                },
              }),
            })),
            occurrences: w.attempts.flatMap((a) =>
              a.completedAt == null
                ? []
                : [{ revision: a.check.revision, key: a.sourceStream, completedAt: a.completedAt }],
            ),
          },
        ];
      });
    },
    inspect(owner, id) {
      const w = reviewEvidence(owner, id);

      return w && { ...w, checks: w.attempts.map((a) => a.check) };
    },
    async verify(owner, id, head, epoch, revisions) {
      await verifyAttempts(owner, id, head, epoch, revisions);
    },
    async read(owner, id, revision, kind, file) {
      const w = reviewEvidence(owner, id);
      const selected = w?.attempts.find((a) => a.check.revision === revision)?.check;

      if (!w?.ready || !selected) throw new WatchHold(accessHold);
      const watch = store.get(id);
      guard(watch);
      const source = await connection(w.scope, signal);

      if (source.connectionRevision !== w.connectionRevision) throw new WatchHold(accessHold);
      guard(watch);
      let text: string;

      if (kind === "diff") {
        if (!file) throw new WatchHold();
        assertSafeChangedFiles([file]);

        const files = z
          .array(z.object({ filename: z.string(), patch: z.string().optional() }))
          .parse(await source.get("pulls/" + w.target.number + "/files?per_page=100"));

        const patch = files.find((f) => f.filename === file)?.patch;

        if (!patch || patch.length > 6000)
          throw new WatchHold("Choose a small text change from the pull request.");
        text = JSON.stringify({ file, patch });
      } else {
        const { name, attempt, id: job, runId, conclusion, provider } = selected;
        const log = { name, attempt, job, runId, conclusion, provider };

        async function annotations(id: number) {
          const entries = z
            .array(
              z.object({
                annotation_level: z.string(),
                message: z.string(),
                path: z.string(),
                start_line: z.number(),
              }),
            )
            .parse(await source.get("check-runs/" + id + "/annotations?per_page=100"));

          return entries
            .filter((a) => a.annotation_level === "failure")
            .slice(0, 3)
            .map((a) => ({ ...a, message: a.message.slice(0, 720), path: a.path.slice(0, 240) }));
        }

        if (provider === "actions") {
          const jobs = z
            .object({
              jobs: z.array(
                z.object({
                  id: z.number(),
                  head_sha: z.string(),
                  run_attempt: z.number(),
                  check_run_url: z.string(),
                  conclusion: z.string().nullable(),
                  steps: z
                    .array(
                      z.object({
                        number: z.number(),
                        name: z.string(),
                        conclusion: z.string().nullable(),
                      }),
                    )
                    .optional(),
                }),
              ),
            })
            .parse(await source.get("actions/runs/" + runId + "/jobs?filter=all&per_page=100"));

          const match = jobs.jobs.find(
            (j) =>
              j.id === job &&
              j.head_sha === w.head &&
              j.run_attempt === attempt &&
              j.conclusion === conclusion,
          );

          if (!match) throw new WatchHold();
          const prefix = "https://api.github.com/repos/" + w.target.repo + "/check-runs/";
          const id = match.check_run_url.slice(prefix.length);

          if (
            !match.check_run_url.toLowerCase().startsWith(prefix.toLowerCase()) ||
            !/^[1-9]\d*$/.test(id)
          )
            throw new WatchHold();
          text = JSON.stringify({
            ...log,
            annotations: await annotations(z.int().positive().parse(Number(id))),
            failedSteps:
              match.steps?.filter(
                (s) => s.conclusion === "failure" || s.conclusion === "timed_out",
              ) ?? [],
          });
        } else if (provider === "check") {
          const page = z
            .object({
              check_runs: z.array(
                z.object({
                  id: z.number(),
                  head_sha: z.string(),
                  conclusion: z.string().nullable(),
                  output: z
                    .object({ title: z.string().nullish(), summary: z.string().nullish() })
                    .nullish(),
                }),
              ),
            })
            .parse(
              await source.get("commits/" + w.head + "/check-runs?filter=latest&per_page=100"),
            );

          const check = page.check_runs.find(
            (c) => c.id === job && c.head_sha === w.head && c.conclusion === conclusion,
          );

          if (!check) throw new WatchHold();
          text = JSON.stringify({
            ...log,
            annotations: await annotations(job),
            title: check.output?.title,
            summary: check.output?.summary?.slice(0, 4096),
          });
        } else text = JSON.stringify(log);
      }

      guard(watch);

      if (!reviewEvidence(owner, id)?.attempts.some((a) => a.check.revision === revision))
        throw new WatchHold();
      assertSafeDiffContent(text);

      return text;
    },
  };

  return {
    adapter,
    connection,
    prepareReview: reviews.prepare,
    privateChecks,
    sync,
    async wake(binding: import("./mentions.js").MentionBinding) {
      for (const w of store.active()) {
        const { scope, connectionRevision } = w.grant;

        if (
          w.repositoryId === binding.repositoryId &&
          w.repo.toLowerCase() === binding.repository.toLowerCase() &&
          w.number === binding.number &&
          connectionRevision === binding.accountRevision &&
          scope.assignmentId === binding.assignmentId &&
          scope.generation === binding.generation &&
          scope.projectId === binding.projectId &&
          scope.principalId === binding.principal &&
          scope.workspaceId === binding.workspaceId &&
          current(w.grant)
        )
          await refresh(w);
      }
    },
    reviewEvidence,
    verifyWatch,
    verifyAttempts,
    publication,
    investigations,
  };
}

export type WatchDirectory = Pick<BotSourceDirectory, "register" | "githubWatch" | "read">;

export function watchAccess(directory?: WatchDirectory): WatchAccess | undefined {
  const index = directory?.githubWatch;

  if (!directory || !index) return;

  return {
    grants: (...args) => index.grants(...args),
    current: (grant) => index.current(grant),
    read: ({ scope, operationKey, grantId, grantRevision }) =>
      directory.read({ scope, operationKey, grantId, grantRevision }),
  };
}
