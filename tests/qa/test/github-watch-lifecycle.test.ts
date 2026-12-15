import { createBotSourceRegistry } from "../../../apps/server/src/services/plugins/bot-source-registry.js";
import { createBotAccess } from "../../../plugins/automations/src/bot-access.js";
import { requestedScope } from "../../../plugins/automations/src/bot-access-contract.js";
import { assignmentPolicy } from "../../../plugins/automations/src/bot-access-policy.js";
import { botAccessMigration } from "../../../plugins/automations/src/bot-access-store.js";
import { profileMigration } from "../../../plugins/automations/src/bot-profile-store.js";
import { emptyLocal } from "../../../plugins/automations/src/bot-profile-contract.js";
import {
  createPrWatches,
  watchAccess,
} from "../../../standalone-plugins/workspace-github/bot-watch.js";
import type { WatchCommand } from "../../../standalone-plugins/workspace-github/bot-watch-contract.js";
import { createHash } from "node:crypto";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { z } from "zod";
import {
  createFakePluginHost,
  type FakePluginHost,
} from "../../../standalone-plugins/workspace-github/testing/plugin-host.js";
import {
  fixture,
  grant,
  initial,
  owner,
  watch,
} from "../../../standalone-plugins/workspace-github/testing/watch.js";
import { WatchHold } from "../../../standalone-plugins/workspace-github/bot-checks.js";
import { LaunchCoordinator } from "../../../standalone-plugins/workspace-github/launch-coordinator.js";
import {
  launchMigrations,
  protectedCommand,
} from "../../../standalone-plugins/workspace-github/launch-claims.js";
import {
  bindReviewWatch,
  type ReviewAuthority,
} from "../../../standalone-plugins/workspace-github/review-watch.js";
import { readPrivateReview } from "../../../standalone-plugins/workspace-github/review-source.js";
import {
  createReviewFollowUp,
  followMigration,
  type FollowCommand,
  type FollowDetail,
} from "../../../standalone-plugins/workspace-github/review-follow-up.js";
import {
  investigationMigration,
  type InvestigationPorts,
} from "../../../apps/server/src/services/threads/pr-investigation.js";
import {
  hash,
  investigation,
  type Investigation,
  type Submission,
} from "../../../apps/server/src/services/threads/pr-investigation-contract.js";
import {
  investigationAdmission,
  registerInvestigations,
} from "../../../apps/server/src/services/threads/pr-investigation-runtime.js";
import { createMigratedConnection } from "../../../packages/db/test/helpers/migrated-connection.js";
import { createInvestigationReceipts } from "../../../apps/server/src/services/threads/pr-investigation-receipts.js";

const hosts: FakePluginHost[] = [];

const fixtures: ReturnType<typeof fixture>[] = [];

afterEach(async () => {
  for (const f of fixtures.splice(0)) if (f.db.open) f.db.close();

  for (const host of hosts.splice(0)) await host.harness.lifecycle.dispose();
});

const repo = "acme/web";

const pr = { repo, number: 84 };

const principal = "owner";

const digest = (array: readonly (string | number)[]) =>
  createHash("sha256").update(JSON.stringify(array)).digest("hex");

function installation(id: string) {
  return {
    id,
    sourceKind: "builtin" as const,
    sourceBuiltinName: id,
    rootDir: "/bundled/" + id,
    activeArtifactId: null,
    version: "1.0.0",
    enabled: true,
    removedAt: null,
    installedAt: 1,
  };
}

async function grantedWatch() {
  const fixtureProvider = fixture();
  fixtures.push(fixtureProvider);
  const { state, get } = fixtureProvider;
  const privateHost = createFakePluginHost({ pluginId: "automations" });
  hosts.push(privateHost);
  const db = privateHost.api.storage.database();
  db.exec(profileMigration);
  db.exec(botAccessMigration);
  db.exec(
    "INSERT INTO bot_profiles VALUES('review','workspace','active',1,1,'reviewer')",
  );
  db.prepare(
    "INSERT INTO bot_assignments VALUES ('assignment','review','web',1,1,'active',NULL,NULL,?)",
  ).run(JSON.stringify(emptyLocal()));

  const installed = new Map(
    ["workspace-github", "automations", "memory"].map((id) => [
      id,
      installation(id),
    ]),
  );

  const live = new Map<string, object>();
  const policy = { allowed: true };

  const registry = createBotSourceRegistry({
    catalog: [...installed.keys()].map((id) => ({ name: id, pluginId: id })),
    installed: (id) => installed.get(id),
    active: (id) => ({ handle: live.get(id), status: "running" }),
    checkScope: () => (policy.allowed ? "allowed" : "host-policy"),
    activeGrantSession: (user, session) =>
      !state.revoked && user === principal && session === "granted",
  });

  function candidate(id: string) {
    const row = installed.get(id)!;

    return registry.candidate(row, row);
  }

  expect(candidate("memory").directory.githubWatch).toBeUndefined();
  const admission = candidate("automations");
  const assignment = assignmentPolicy(db);

  const access = createBotAccess({
    db,
    policy: assignment,
    directory: admission.directory,
    now: () => state.now,
  });

  admission.directory.registerReader(access.reader, access.githubWatch);
  admission.bind(admission, "owner");
  live.set("automations", admission);

  function activate(artifact: string) {
    const issuer = candidate("workspace-github");
    const directory = issuer.directory;

    const service = createPrWatches({
      db: fixtureProvider.db,
      access: watchAccess(directory),
      now: () => state.now,
      signal: owner.experimental_signal,
      changed: fixtureProvider.notify,
      connect: async () => ({
        get: async (path) => z.json().parse(await get(path)),
        accountId: grant.scope.accountId,
        organizationId: "42",
        accountLabel: "App",
        connectionRevision: grant.connectionRevision,
      }),
    });

    directory.register(service.adapter);
    issuer.bind(issuer, artifact);
    live.set("workspace-github", issuer);

    return { service, directory };
  }

  let active = activate("artifact");
  const { scope } = grant;
  const { projectId, principalId, ...request } = scope;

  const admin = {
    ...owner,
    experimental_humanActionContext: {
      ...owner.experimental_humanActionContext!,
      ownerAdminInteractive: true,
    },
  };

  const { handlers } = access;

  const key = await handlers.bot_access_save(
    {
      projectId,
      operationId: "watch-request",
      revision: 1,
      required: true,
      scope: requestedScope.parse({ ...request, rule: null }),
    },
    admin,
  );

  const review = await handlers.bot_access_review(key, admin);
  expect(review.status).toBe("review");
  expect(active.directory.githubWatch!.grants(principalId, repo, 84)).toEqual(
    [],
  );
  const decision = { ...key, reviewId: review.connection!.reviewId };
  await expect(
    handlers.bot_access_allow(
      { ...decision, duration: "once", expiresAt: null },
      admin,
    ),
  ).rejects.toThrow();

  const approved = await handlers.bot_access_allow(
    { ...decision, duration: "project", expiresAt: state.now + 600000 },
    admin,
  );

  expect(approved.status).toBe("ready");
  const grantId = approved.grant!.id;
  const grantRevision = approved.grant!.revision;

  async function row(command: WatchCommand = { kind: "status" }) {
    const view = await active.service.privateChecks(
      { ...pr, projectId, command },
      owner,
    );

    return view.watches[0]!;
  }

  return {
    get db() {
      return fixtureProvider.db;
    },
    get service() {
      return active.service;
    },
    get directory() {
      return active.directory;
    },
    row,
    state,
    get,
    policy,
    assignment,
    grantId,
    grantRevision,
    restart(artifact = "artifact") {
      fixtureProvider.restart();
      active = activate(artifact);
    },
    revoke: () =>
      handlers.bot_access_revoke({ ...key, grantId, grantRevision }, admin),
    advanceAssignment() {
      db.exec("UPDATE bot_assignments SET revision=revision+1");
    },
    issued: () =>
      db
        .prepare(
          "SELECT operation_key AS operationKey,state FROM bot_grant_calls",
        )
        .all(),
  };
}

it("limits background checks to the authorized pull and revalidates grants across replacement and revocation", async () => {
  const f = await grantedWatch();
  const index = f.directory.githubWatch!;
  const [one] = index.grants("owner", repo, 84);
  expect(one).toMatchObject({
    grantId: f.grantId,
    grantRevision: 1,
    duration: "project",
  });
  expect(index.grants("other", repo, 84)).toEqual([]);
  expect(index.grants("owner", repo, 85)).toEqual([]);
  expect(index.grants("owner", "other/web", 84)).toEqual([]);
  expect(index.current({ ...one!, grantRevision: 2 })).toBe(false);
  expect(
    index.current({
      ...one!,
      scope: { ...one!.scope, resourceId: "github:37:acme/web#85" },
    }),
  ).toBe(false);
  expect(
    f.assignment.check(
      { ...one!.scope, operation: "github.logs.read" },
      "execute",
      "granted",
    ),
  ).toBe("action-ceiling");
  expect(
    f.assignment.check(
      { ...one!.scope, resourceId: "repo" },
      "execute",
      "granted",
    ),
  ).toBe("action-ceiling");
  expect(f.get).not.toHaveBeenCalled();
  const { watchId } = await f.row({ ...watch, grantId: f.grantId });
  expect(f.service.reviewEvidence("owner", watchId)?.attempts).toHaveLength(2);
  expect(f.issued()).toHaveLength(1);
  expect(f.issued()[0]).toMatchObject({ state: "completed" });
  f.restart();
  expect(index.current(one!)).toBe(false);
  expect(f.service.reviewEvidence("owner", watchId)).not.toBeNull();
  f.policy.allowed = false;
  expect(f.service.reviewEvidence("owner", watchId)).toBeNull();
  f.policy.allowed = true;
  f.restart("changed-artifact");
  expect(f.service.reviewEvidence("owner", watchId)).toBeNull();
  f.restart();
  expect((await f.row()).evidence).not.toBeNull();
  expect(await f.revoke()).toMatchObject({ state: "revoked" });
  expect(f.service.reviewEvidence("owner", watchId)).toBeNull();
  const calls = f.get.mock.calls.length;
  await f.service.sync(owner.experimental_signal);
  expect(f.get).toHaveBeenCalledTimes(calls);
  expect(f.issued()).toHaveLength(1);
});

it("drops a grant as soon as the assignment revision changes or it expires", async () => {
  const f = await grantedWatch();
  const index = f.directory.githubWatch!;
  const [one] = index.grants("owner", repo, 84);
  f.state.now += 600000;
  expect(index.current(one!)).toBe(false);
  const other = await grantedWatch();
  other.advanceAssignment();
  expect(other.directory.githubWatch!.grants("owner", repo, 84)).toEqual([]);
});

async function scenario() {
  const f = await grantedWatch();
  f.db.exec(
    "CREATE TABLE github_auto_attempts(id TEXT PRIMARY KEY,repo TEXT,event_key TEXT,state TEXT,payload TEXT)",
  );

  for (const migration of [...launchMigrations, followMigration])
    f.db.exec(migration);
  const { watchId, epoch } = await f.row({ ...watch, grantId: f.grantId });

  const snapshot = () => f.service.reviewEvidence(principal, watchId)!;
  const a = snapshot().attempts.find(({ check }) => check.name === "A")!.check;
  const b = snapshot().attempts.find(({ check }) => check.name === "B")!.check;
  const { scope } = grant;

  const fence = () =>
    hash([
      watchId,
      snapshot().epoch,
      snapshot().grantId,
      snapshot().grantRevision,
      snapshot().connectionRevision,
      snapshot().scope,
      "separate-log-authority",
    ]);

  const decision = (check: typeof a, key: string): Investigation =>
    investigation.parse({
      repo,
      watchId,
      epoch,
      prNumber: 84,
      repositoryId: 37,
      head: initial,
      ownerId: principal,
      workspaceId: scope.workspaceId,
      projectId: scope.projectId,
      assignmentId: scope.assignmentId,
      assignmentRevision: scope.assignmentRevision,
      generation: scope.generation,
      audience: "private",
      reference: {
        kind: "private",
        assignmentId: scope.assignmentId,
        generation: scope.generation,
        requestId: key,
      },
      connection: "app",
      grantId: "log-grant",
      grantRevision: 1,
      authorityRevision: fence(),
      decisionId: key,
      destination: { kind: "detail", id: "private-detail" },
      checks: [check],
      slices: [
        {
          kind: "log",
          id: key,
          revision: hash(key),
          checkRevision: check.revision,
        },
      ],
      confinement: { kind: "read-only", checkout: null, tests: [] },
      hostId: scope.hostId,
      hostIdentity: "host-key",
      provider: "codex",
      model: "simulated",
      limits: { starts: 1, wallMs: 1000, reads: 1 },
    });

  const first = decision(a, "decision-a");
  const second = decision(b, "decision-b");
  const decisions = new Map([first, second].map((i) => [i.decisionId, i]));
  const starts: Submission[] = [];
  const flags = { withinLimits: true, lose: false };

  const submissions = vi.fn<ReviewAuthority["submit"]>(async (intent) => {
    if (flags.lose) throw new Error("Dropped reply");

    return { state: "admitted", id: intent.operationId };
  });

  const github = createFakePluginHost({
    pluginId: "workspace-github",
    sdk: {
      plugins: {
        async callRpc(request) {
          if (
            request.pluginId !== "automations" ||
            request.method !== "resolveGithubLaunchIntent"
          )
            throw new Error("No other owner");

          return automations.harness.behavior.callRpc(
            request.method,
            request.input,
            {
              experimental_caller: {
                kind: "plugin",
                pluginId: "workspace-github",
              },
            },
          );
        },
      },
    },
  });

  const coordinator = () =>
    new LaunchCoordinator(
      f.db,
      github.api,
      (...args) => f.service.verifyAttempts(...args),
      async (context, path) => {
        expect(context.githubConnection).toBe("app");
        expect(path).toBe("repos/acme/web/pulls/84");

        return z.json().parse(await f.get("pulls/84"));
      },
      async (method, input, schema) => {
        expect(method).toBe("sm_github_overlap");
        expect(input).toMatchObject({ repo, prNumber: 84, head: initial });

        return schema.parse(false);
      },
    );

  const automations: FakePluginHost = createFakePluginHost({
    pluginId: "automations",
    sdk: {
      plugins: {
        async callRpc(request) {
          if (
            request.pluginId !== "workspace-github" ||
            request.method !== "githubLaunch"
          )
            throw new Error("No other issuer");

          return coordinator().protectedLaunch(
            "automations",
            protectedCommand.parse(request.input),
            null,
          );
        },
      },
    },
  });

  hosts.push(github, automations);
  const privateDb = automations.api.storage.database();
  privateDb.exec(investigationMigration("automations"));
  const admissionDb = createMigratedConnection().$client;
  onTestFinished(() => {
    admissionDb.close();
  });
  const receipts = createInvestigationReceipts(admissionDb);

  const admission = investigationAdmission(admissionDb, {
    async submit(input, verify, bind) {
      await verify();
      admissionDb.transaction(() => bind("worker"))();
      expect(receipts.issueWorker(input, "worker")).toBe(true);
      starts.push(input);
    },
    verifiedNonstart: async () => false,
  });

  const inspect: InvestigationPorts["inspect"] = async (i) => {
    let verified;

    try {
      verified = await f.service.verifyAttempts(
        principal,
        watchId,
        i.head,
        epoch,
        i.checks.map((check) => check.revision),
      );
    } catch (error) {
      if (!(error instanceof WatchHold)) throw error;
    }

    const live = snapshot();

    return {
      ownerId: principal,
      workspaceId: scope.workspaceId,
      repo: live?.target.repo ?? repo,
      repositoryId: live?.target.repositoryId ?? 37,
      prNumber: live?.target.number ?? 84,
      head: live?.head ?? initial,
      checks: verified?.checks ?? [],
      authorityRevision: live ? fence() : "unavailable",
      grantRevision: 1,
      generation: scope.generation,
      assignmentRevision: scope.assignmentRevision,
      active: !!verified,
      canRead: !!live,
      destination: true,
      workGeneration: null,
      placement: null,
      hostIdentity: "host-key",
      confined: true,
      withinLimits: flags.withinLimits,
    };
  };

  const investigator = registerInvestigations(
    automations.api,
    "automations",
    privateDb,
    {
      ...admission,
      inspect,
      approved: async (i, digest) =>
        hash(decisions.get(i.decisionId)) === digest,
      deliverHome: async () => {
        throw new Error("No home");
      },
    },
  );

  const start = (i: Investigation) => investigator.start(owner, i);
  const refresh = async () => f.row({ kind: "refresh", watchId });
  const inspectFirst = () => investigator.inspect(owner, first.reference);

  const finish = () =>
    receipts.finish(starts[0]!, "worker", "terminal", {
      outcome: "completed",
      result: {
        kind: "report",
        observed: "A failed",
        likelyCause: "Configuration",
        uncertainty: "Only log",
        next: "Inspect",
        classification: "ci-configuration",
        reproduction: { kind: "skipped", reason: "Read only" },
      },
    });

  type Observation = ReturnType<ReviewAuthority["current"]>[number];

  async function reviewSnapshot(): Promise<Observation> {
    const evidence = snapshot();

    const target = {
      ...pr,
      repositoryId: 37,
      prNodeId: "node",
      head: evidence.head,
    };

    const review = await readPrivateReview(
      target,
      async (args) => {
        expect(args.slice(0, 2)).toEqual(["api", "graphql"]);

        return JSON.stringify({
          data: {
            repository: {
              databaseId: 37,
              nameWithOwner: repo,
              pullRequest: {
                id: "node",
                number: 84,
                headRefOid: target.head,
                baseRefOid: "c".repeat(40),
                mergeable: "MERGEABLE",
                updatedAt: new Date(f.state.now).toISOString(),
                state: "OPEN",
                isDraft: false,
                reviewDecision: "CHANGES_REQUESTED",
                mergedAt: null,
                mergeCommit: null,
                reviewThreads: {
                  pageInfo: { hasNextPage: false },
                  nodes: [
                    {
                      id: "thread",
                      isResolved: false,
                      isOutdated: false,
                      comments: {
                        pageInfo: { hasNextPage: false },
                        nodes: [
                          {
                            id: "comment",
                            author: { login: "maintainer" },
                            url: "https://github.com/acme/web/pull/84#discussion_r1",
                            updatedAt: new Date(f.state.now).toISOString(),
                            bodyText: "Check suite",
                            state: "SUBMITTED",
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          },
        });
      },
      owner.experimental_signal,
    );

    return {
      ...target,
      ...review,
      watchId,
      principalId: principal,
      workspaceId: scope.workspaceId,
      assignmentId: scope.assignmentId,
      generation: scope.generation,
      issuerRevision: 8,
      watchEpoch: evidence.epoch,
      project: grant.project,
      projectId: scope.projectId,
      assignmentRevision: scope.assignmentRevision,
      observedAt: f.state.now,
      freshUntil: f.state.now + 60000,
      work: null,
      deployment: null,
      history: [],
      obligations: [],
      workers: starts.map(() => ({ id: "worker", label: "Current worker" })),
      canTakeOver: false,
      canClose: false,
      selfLogins: ["reviewer"],
      limits: { comment: 10, cycles: 3, hold: null },
      failures: [
        {
          kind: "ci",
          id: "spoof",
          revision: a.revision,
          at: f.state.now,
          summary: "Forged",
          url: a.url,
        },
      ],
    };
  }

  let source = await reviewSnapshot();

  const authority: ReviewAuthority = {
    current: () => [source],
    submit: submissions,
    receipt: async (id) => ({ state: "admitted", id }),
  };

  const follow = async (command: FollowCommand = { kind: "status" }) =>
    (
      await createReviewFollowUp(
        f.db,
        bindReviewWatch(authority, f.service),
        () => f.state.now,
      )({ ...pr, command }, owner)
    ).rows;

  const status = async () => (await follow())[0]!;

  const wake = async (row: FollowDetail, batch: "ci" | "comment" = "ci") =>
    (
      await follow({
        kind: "continue",
        version: row.version,
        watchId,
        workerId: "worker",
        batch,
      })
    )[0]!;

  return {
    f,
    watchId,
    epoch,
    a,
    b,
    first,
    second,
    start,
    decisions,
    starts,
    finish,
    inspectFirst,
    submissions,
    refresh,
    flags,
    follow,
    status,
    wake,
    get source() {
      return source;
    },
    async review() {
      source = await reviewSnapshot();
    },
  };
}

it("binds protected decisions, immutable claims, and the worker receipt across a watch restart", async () => {
  const s = await scenario();
  const { f, first, second, starts } = s;
  s.flags.withinLimits = false;
  expect(await s.start(first)).toMatchObject({ kind: "held" });
  expect(
    f.db.prepare("SELECT count(*) FROM github_launch_claims").pluck().get(),
  ).toBe(0);
  s.flags.withinLimits = true;
  const forged = { ...first, checks: [{ ...s.a, id: 99, name: "renamed" }] };
  s.decisions.set(first.decisionId, forged);
  expect(await s.start(forged)).toMatchObject({ kind: "held" });
  s.decisions.set(first.decisionId, first);
  expect(await s.start(first)).toEqual({ kind: "running" });
  expect(starts).toHaveLength(1);
  expect(starts[0]!.operationId).toBe(hash(["automations", first.reference]));
  const operation = "automations:" + hash(first.reference);

  const claims = () =>
    f.db
      .prepare(
        "SELECT operation,repository_id,pr_number,head,state FROM github_launch_claims ORDER BY rowid",
      )
      .all();

  const identity = { repository_id: 37, pr_number: 84, head: initial };
  expect(claims()).toEqual([{ operation, ...identity, state: "active" }]);
  f.restart();
  expect(await s.start(first)).toEqual({ kind: "running" });
  expect(await s.start(second)).toEqual({ kind: "busy" });

  const declined = {
    operation: "automations:" + hash(second.reference),
    ...identity,
    state: "declined",
  };

  expect(claims()).toEqual([
    { operation, ...identity, state: "active" },
    declined,
  ]);
  s.finish();
  expect(await s.inspectFirst()).toMatchObject({
    kind: "delivered",
    historical: false,
  });
  expect(claims()).toEqual([
    { operation, ...identity, state: "settled" },
    declined,
  ]);
  expect(await s.start(second)).toEqual({ kind: "busy" });
  expect(starts).toHaveLength(1);
  expect(f.db.pragma("foreign_key_check")).toEqual([]);
});

it("expires A after a rerun while B remains independently launchable", async () => {
  const s = await scenario();
  s.f.state.attempt = 2;
  s.f.state.conclusion = null;
  expect(await s.start(s.first)).toMatchObject({ kind: "held" });
  expect(await s.start(s.second)).toEqual({ kind: "running" });
  expect(s.starts[0]?.intent.checks).toEqual([s.b]);
});

it("ignores forged failures, recovers one receipt and keeps the CI cycle count on the exact head", async () => {
  const s = await scenario();
  await s.start(s.first);
  await s.review();
  const { f, watchId } = s;
  const reviewed = await s.status();
  expect(reviewed.events.map((e) => e.kind).sort()).toEqual([
    "ci",
    "ci",
    "comment",
  ]);
  const ci = reviewed.events.filter((e) => e.kind === "ci");
  expect(ci.map((e) => e.id).sort()).toEqual([s.a.stream, s.b.stream].sort());
  expect(JSON.stringify(ci)).not.toContain("Forged");
  f.state.now += 1500;
  s.flags.lose = true;
  await expect(s.wake(reviewed)).rejects.toThrow("Dropped reply");
  f.restart();
  const pending = await s.status();
  expect(pending.held).toBe(s.submissions.mock.calls[0]![0].operationId);
  expect(pending.remaining.cycles).toBe(3);
  await expect(s.wake(pending)).rejects.toThrow();
  s.flags.lose = false;

  const [delivered] = await s.follow({
    kind: "reconcile",
    watchId,
    version: pending.version,
    operationId: pending.held!,
  });

  expect(delivered?.remaining.cycles).toBe(2);
  expect(delivered?.events.map((e) => e.kind)).toEqual(["comment"]);
  expect(s.submissions).toHaveBeenCalledTimes(1);
  const target = digest([37, "node", initial]);

  const scope = digest([
    "workspace",
    "owner",
    "assignment",
    1,
    watchId,
    37,
    "node",
  ]);

  expect(
    f.db
      .prepare("SELECT target,scope,kind,phase FROM github_review_operations")
      .all(),
  ).toEqual([{ target, scope, kind: "ci", phase: "admitted" }]);
  expect(
    f.db
      .prepare(
        "SELECT target,event,operation FROM github_review_events ORDER BY event",
      )
      .all(),
  ).toEqual(
    ci
      .map((event) => digest(["ci", event.id, event.revision]))
      .sort()
      .map((event) => ({ target, event, operation: pending.held })),
  );

  for (const attempt of [2, 3, 4]) {
    f.state.attempt = attempt;
    await s.refresh();
    const offer = await s.status();
    expect(offer.events.filter((e) => e.kind === "ci")).toHaveLength(1);

    if (attempt === 4) {
      expect(offer.remaining.cycles).toBe(0);
      await expect(s.wake(offer)).rejects.toThrow(/limit/);
    } else expect((await s.wake(offer)).remaining.cycles).toBe(3 - attempt);
  }

  expect(s.submissions).toHaveBeenCalledTimes(3);
  expect(f.db.pragma("foreign_key_check")).toEqual([]);
});

it("refreshes before a continuation and withholds old heads and stale epochs without spending", async () => {
  const s = await scenario();
  const { f, watchId } = s;
  await s.start(s.first);
  await s.review();
  const old = await s.status();
  f.state.head = "b".repeat(40);
  await expect(s.wake(old, "comment")).rejects.toThrow(WatchHold);
  expect(await s.follow()).toEqual([]);
  const latest = await f.row();
  expect(latest.reviewRequired).toBe(true);
  await f.row({
    kind: "review",
    watchId,
    head: f.state.head,
    epoch: latest.epoch,
  });
  await s.review();
  const next = await s.status();
  expect(next.canResume).toBe(true);
  await expect(s.wake(old)).rejects.toThrow();

  const [ready] = await s.follow({
    kind: "resume",
    watchId,
    version: next.version,
  });

  expect(ready?.hold).toBeNull();
  s.source.watchEpoch = s.epoch;
  expect(await s.follow()).toEqual([]);
  s.source.watchEpoch = latest.epoch;
  s.source.assignmentRevision++;
  expect(await s.follow()).toEqual([]);
  s.source.assignmentRevision--;
  s.source.workspaceId = "other-workspace";
  expect(await s.follow()).toEqual([]);
  s.source.workspaceId = grant.scope.workspaceId;
  f.state.revoked = true;
  expect(await s.follow()).toEqual([]);
  expect(s.submissions).not.toHaveBeenCalled();
  expect(
    f.db.prepare("SELECT count(*) FROM github_review_operations").pluck().get(),
  ).toBe(0);
  expect(await s.inspectFirst()).toMatchObject({ kind: "held" });
});
