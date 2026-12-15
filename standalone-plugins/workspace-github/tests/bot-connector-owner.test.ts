import { expect, it, onTestFinished, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { createBotSourceRegistry } from "../../../apps/server/src/services/plugins/bot-source-registry.js";
import type { registerConnectorRuntime } from "../../../plugins/automations/src/connector-runtime.js";
import { installAutomations } from "../../../plugins/automations/src/server.js";
import { accessView } from "../../../plugins/automations/src/bot-access-contract.js";
import { eventRpc } from "../../../plugins/automations/src/bot-event-contract.js";
import { reviewed } from "../../../plugins/automations/src/bot-event-fixture.js";
import { mapping, botOperations } from "../../../plugins/automations/src/bot-operation-catalog.js";
import { eventRequest } from "../../../plugins/automations/src/bot-event-investigation.js";
import { fixture, grant, watch, owner, initial } from "../testing/watch.js";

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

it("resolves connector grants without turning them into model reads", () => {
  for (const [operation, issuer] of Object.entries({
    "github.events.receive": "workspace-github",
    "linear.events.receive": "omnyo--linear-bot",
    "slack.events.receive": "omnyo--slack-bot",
    "slack.replies.send": "omnyo--slack-bot",
    "webhook.events.receive": "automations",
  })) {
    expect(mapping(operation)?.pluginId).toBe(issuer);
    expect(Object.hasOwn(botOperations, operation)).toBe(false);
  }

  expect(mapping("github.replies.send")).toBeNull();
});

async function setup(observeBeforeGrant = false) {
  const github = fixture();
  const host = createFakePluginHost({ pluginId: "automations" });
  onTestFinished(async () => {
    github.db.close();
    await host.harness.dispose();
  });
  const time = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => github.state.now);
  onTestFinished(() => {
    clock.mockRestore();
  });
  github.state.now = time;
  const { watchId, epoch } = await github.row(watch);

  const auth = {
    ...owner,
    experimental_humanActionContext: {
      ...owner.experimental_humanActionContext!,
      ownerAdminInteractive: true,
    },
  };

  const app = installation("automations"),
    provider = installation("workspace-github");

  const rows = [app, provider];
  const active = new Map<string, object>();
  const state = { session: true, ready: true, policy: true, lateRevoke: false };

  const registry = createBotSourceRegistry({
    catalog: rows.map((row) => ({ name: row.id, pluginId: row.id })),
    installed: (id) => rows.find((r) => r.id === id),
    active: (id) => ({ handle: active.get(id), status: "running" }),
    activeGrantSession: (p, s) => p === "owner" && s === "granted" && state.session,
    checkScope: (scope) => (state.policy && scope.hostId === "host" ? "allowed" : "host-policy"),
  });

  const candidate = registry.candidate(app, app);
  const source = registry.candidate(provider, provider);
  source.directory.register(github.service.adapter);
  source.bind(provider, "github-artifact");
  active.set(provider.id, provider);
  const target = { projectId: "web", triggerId: "ci", assignmentId: "assignment", generation: 1 };
  const starts = vi.fn();
  const now = () => github.state.now;

  let connectors: ReturnType<typeof registerConnectorRuntime> | undefined;
  await installAutomations(
    {
      ...host.api,
      experimental_botSources: candidate.directory,
      experimental_connectorReady: () => state.ready,
    },
    (current) => ({
      review: (_target, principal, level) => ({
        reason: null,
        policy: {
          ...reviewed(level),
          ...target,
          principal,
          expiresAt: time + 80000,
          sourceGrant: { id: grant.grantId, revision: 1 },
          accountRevision: grant.connectionRevision,
          filter: {
            kind: "github",
            repositoryId: 37,
            repo: "acme/web",
            prNumber: 84,
            head: initial,
            name: "A",
            watch: {
              watchId,
              epoch,
              node: "node",
              profileId: "review",
              hostId: "host",
              accountId: "app:1",
              organizationId: "42",
              ruleRevision: 1,
            },
          },
        },
      }),
      verify: () => (state.policy ? "current" : "revoked"),
      readable: () => true,
      observe: async (policy) => {
        const w = github.service.reviewEvidence(policy.principal, watchId);

        if (!w?.ready || w.epoch !== epoch || w.head !== initial) return { kind: "incomplete" };

        return {
          kind: "complete",
          events: w.attempts.map(({ check: c, observedAt }) => ({
            kind: "github",
            repo: w.target.repo,
            repositoryId: w.target.repositoryId,
            prNumber: w.target.number,
            head: w.head,
            name: c.name,
            provider: c.provider,
            runId: c.runId,
            attempt: c.attempt,
            checkId: c.id,
            revision: c.revision,
            conclusion: c.conclusion,
            occurredAt: observedAt,
            ready: true,
            connection: policy.connection,
            accountRevision: w.connectionRevision,
          })),
        };
      },
      async start(attempt, allowed) {
        if (state.lateRevoke) state.session = false;
        const request = eventRequest(current(attempt.reference.requestId));

        if (!allowed() || !request) return { kind: "held", reason: "Grant changed." };
        expect(request).toMatchObject({
          edit: null,
          head: initial,
          watchId,
          check: attempt.event.revision,
        });
        starts(attempt);

        return { kind: "report", reportId: "private-result" };
      },
      async lookup() {
        return { kind: "unknown" };
      },
    }),
    (access) => ({
      access,
      attach(runtime) {
        connectors = runtime;

        return () => {
          connectors = undefined;
        };
      },
    }),
  );

  candidate.bind(app, "automations-artifact");
  active.set(app.id, app);
  const db = host.api.storage.database();

  const local = {
    instructions: "",
    pinned: false,
    hostId: "host",
    providerId: null,
    model: null,
    reasoning: null,
    ceiling: "interactive",
    backgroundLimit: 0,
  };

  db.prepare("INSERT INTO bot_profiles VALUES('review','workspace','active',1,1,'reviewer')").run();
  db.prepare(
    "INSERT INTO bot_assignments VALUES ('assignment','review','web',1,1,'active',NULL,NULL,?)",
  ).run(JSON.stringify(local));
  const rpc = host.harness.callRpc.bind(host.harness);

  const view = eventRpc.bot_event_rule.output.parse(
    await rpc("bot_event_rule", { ...target, command: { kind: "view" } }, auth),
  );

  expect(candidate.directory.inspect("workspace-github", "0.2.3")).toMatchObject({
    kind: "active",
  });
  expect(github.service.reviewEvidence("owner", watchId)).toMatchObject({
    ready: true,
    complete: true,
  });
  const option = view.choices.find((c) => c.level === "investigate")!;
  expect(option.reason).toBeNull();
  const digest = option.digest;
  await rpc(
    "bot_event_rule",
    { ...target, command: { kind: "enable", level: "investigate", revision: 0, digest } },
    auth,
  );
  const { principalId, projectId, ...scope } = grant.scope;
  const key = { projectId, operationId: "intake", revision: 1 };

  const request = {
    ...key,
    required: true,
    scope: { ...scope, operation: "github.events.receive" },
  };

  await rpc("bot_access_save", request, auth);
  const review = async () => accessView.parse(await rpc("bot_access_review", key, auth));
  const before = await review();
  expect(before.status).toBe("review");

  const allow = {
    ...key,
    reviewId: before.connection!.reviewId,
    expiresAt: now() + 40000,
    duration: "rule",
  };

  await expect(rpc("bot_access_allow", { ...allow, duration: "once" }, auth)).rejects.toThrow();
  await expect(rpc("bot_access_allow", allow, owner)).rejects.toThrow();
  await expect(
    rpc("bot_access_allow", allow, {
      ...auth,
      experimental_humanActionContext: {
        ...auth.experimental_humanActionContext,
        ownerKey: "other",
      },
    }),
  ).rejects.toThrow();

  async function refresh(attempt: number) {
    github.state.now += 1500;
    github.state.attempt = attempt;
    await github.row({ kind: "refresh", watchId });
  }

  if (observeBeforeGrant) {
    await refresh(2);
    github.state.now++;
  }

  const current = accessView.parse(await rpc("bot_access_allow", allow, auth));
  expect(current.status).toBe("ready");
  const g = { grantId: current.grant!.id, grantRevision: current.grant!.revision };
  await expect(
    source.directory.read({
      ...g,
      scope: { ...request.scope, projectId, principalId },
      operationKey: "not-a-read",
    }),
  ).rejects.toThrow();

  if (!observeBeforeGrant) await refresh(2);

  async function sweep() {
    const task = host.harness.runService("bot-event-sweep");
    task.controller.abort();
    await task.done;
  }

  const count = (table: string) =>
    db.prepare<[], { n: number }>("SELECT count(*) n FROM " + table).get()!.n;

  const counts = () =>
    [
      "bot_connector_events",
      "bot_connector_requests",
      "bot_connector_admissions",
      "bot_event_receipts",
      "bot_connector_outbox",
    ].map(count);

  return {
    sweep,
    refresh,
    connectors: connectors!,
    auth,
    rpc,
    starts,
    counts,
    db,
    state,
    github,
    provider,
    registry,
    active,
    review,
    revoke: () => rpc("bot_access_revoke", { ...key, ...g }, auth),
  };
}

it("admits one private read-only event on the real grant owner, with no draft or send", async () => {
  const f = await setup();
  await f.sweep();
  await f.sweep();
  expect(f.counts()).toEqual([1, 1, 1, 1, 0]);
  expect(f.starts).toHaveBeenCalledOnce();
  expect(f.starts.mock.calls[0]![0]).toMatchObject({
    reference: { kind: "private" },
    mode: "diagnose",
  });
});

it("limits drafts to their owner and stops admitted work on grant withdrawal", async () => {
  const f = await setup();
  await f.sweep();

  const row = f.db
    .prepare<[], { request: string; source: string }>(
      "SELECT request,source FROM bot_connector_requests JOIN bot_connector_events USING(receipt)",
    )
    .get()!;

  expect(() => f.connectors.stage(JSON.parse(row.source))).toThrow();
  expect(f.connectors.pending()).toEqual([]);
  const replyId = f.connectors.draft(row.request, "Keep this private.");
  const reply = await f.rpc("bot_reply_read", { replyId }, f.auth);
  expect(reply).toMatchObject({ replyId });
  await expect(
    f.rpc(
      "bot_reply_read",
      { replyId },
      {
        ...f.auth,
        experimental_humanActionContext: {
          ...f.auth.experimental_humanActionContext,
          ownerKey: "other",
        },
      },
    ),
  ).rejects.toThrow();
  await f.revoke();
  expect(f.db.prepare("SELECT phase FROM bot_connector_requests").get()).toMatchObject({
    phase: "stopped",
  });
  expect(() => f.connectors.draft(row.request, "Another reply")).toThrow();
  await f.sweep();
  expect(f.starts).toHaveBeenCalledOnce();
});

it.each([
  "revoked",
  "host",
  "session",
  "role",
  "inactive",
  "drift",
  "expiry",
  "replacement",
  "handoff",
] as const)("holds when the connector authority changes at %s", async (mode) => {
  const f = await setup();

  switch (mode) {
    case "revoked":
      await f.revoke();
      break;
    case "host":
      f.state.policy = false;
      break;
    case "session":
      f.state.session = false;
      break;
    case "role":
      f.db.prepare("UPDATE bot_profiles SET role_revision=2").run();
      break;
    case "inactive":
      f.state.ready = false;
      break;
    case "drift":
      f.github.state.revoked = true;
      break;
    case "expiry":
      f.github.state.now += 41000;
      break;
    case "replacement": {
      const candidate = f.registry.candidate(f.provider, f.provider);
      candidate.directory.register(f.github.service.adapter);
      candidate.bind(candidate, "new-artifact");
      f.active.set(f.provider.id, candidate);
      break;
    }

    case "handoff":
      f.state.lateRevoke = true;
      break;
  }

  await f.sweep();
  expect(f.starts).not.toHaveBeenCalled();
  expect(f.counts()).toEqual(mode === "handoff" ? [1, 1, 1, 1, 0] : [0, 0, 0, 0, 0]);
});

it("does not backfill an observation from before grant approval", async () => {
  const f = await setup(true);
  await f.sweep();
  expect(f.counts()).toEqual([0, 0, 0, 0, 0]);
  expect(f.starts).not.toHaveBeenCalled();
  await f.refresh(3);
  await f.sweep();
  expect(f.counts()).toEqual([1, 1, 1, 1, 0]);
  expect(f.starts).toHaveBeenCalledOnce();
});

it("rolls back both admissions on a failed join, then admits once on retry", async () => {
  const f = await setup();
  f.db.exec(
    "CREATE TRIGGER reject_join BEFORE INSERT ON bot_connector_admissions BEGIN SELECT RAISE(ABORT,'interrupted'); END",
  );
  await f.sweep();
  expect(f.counts()).toEqual([0, 0, 0, 0, 0]);
  expect(f.starts).not.toHaveBeenCalled();
  f.db.exec("DROP TRIGGER reject_join");
  await f.sweep();
  expect(f.counts()).toEqual([1, 1, 1, 1, 0]);
  expect(f.starts).toHaveBeenCalledOnce();
});
