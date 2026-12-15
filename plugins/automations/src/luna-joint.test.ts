import { expect, it, vi } from "vitest";
import { handoffFixture } from "./bot-handoff-fixture.js";
import { peerBinding } from "./bot-handoff.js";
import { sourceCandidate } from "./bot-suggestion-sources.js";
import { migrations, discoveryMigration } from "./data.js";
import { draft, github, monday, fact } from "./discovery/fixtures.test-data.js";
import { mandateSchema, nextChecks } from "./discovery/policy.js";
import {
  openDigest,
  runDiscovery,
  type DiscoveryRuntime,
} from "./discovery/runtime.js";
import { discoveryControls } from "./discovery/store.js";
import { lunaCards, sourceKey } from "./luna-cards.js";
import type { LunaFact, LunaPolicy } from "./luna-contract.js";
import {
  createLunaHandlers,
  lunaMigration,
  lunaScopeKey,
  type LunaPlatform,
} from "./luna.js";
import { confirm, routingFixture } from "./luna-routing-fixture.js";

const head = "a".repeat(40);

const check = {
  kind: "check",
  repositoryId: "1",
  pr: 84,
  head,
  checkId: "web-test",
  attempt: 2,
} as const;

const evidence: LunaFact = {
  id: "failure",
  revision: "attempt-2",
  observedAt: monday,
  title: "Tests failed",
  actor: "Reviewer",
  status: "Blocked",
  kind: "blocked",
  path: "/plugins/github",
  link: "Attempt 2",
  obligation: check,
};

it("keeps the same obligation in suggestions, the private brief and discovery until the source is revoked", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(monday);
  const f = routingFixture("advise", monday);

  try {
    const item = sourceCandidate(
      "GitHub",
      {
        ...check,
        repositoryId: 1,
        prNumber: check.pr,
        stream: check.checkId,
        repo: "o/r",
        objectId: evidence.id,
        reference: "ref-watch",
        revision: evidence.revision,
        observedAt: monday,
        changedAt: monday,
        title: evidence.title,
        link: "https://github.com/o/r/pull/84",
        watchId: "watch",
        epoch: 1,
        name: "web",
        latest: true,
        pending: false,
        currentHead: head,
        dismissed: false,
        conclusion: "failure",
        offer: "investigate",
      },
      false,
      new Set(),
    );

    expect(item).toBeTruthy();
    const { db, frame, caller } = f;

    for (const sql of [...migrations, lunaMigration, discoveryMigration])
      db.exec(sql);

    const { projectId, assignmentId, generation, audienceId, audienceEpoch } =
      frame;

    const grant = {
      key: sourceKey({ kind: "github" }),
      grantId: frame.grantId,
      grantRevision: 1,
      connectionRevision: github.connectionRevision,
    };

    let included = true;

    const platform: LunaPlatform = {
      workspaceId: frame.workspaceId,
      review: async () => "approved",
      apply: () => ({
        profileId: frame.profileId,
        assignments: [
          {
            projectId,
            assignmentId,
            generation,
            assignmentRevision: 1,
            audienceId,
            audienceEpoch,
            grants: [grant],
          },
        ],
      }),
      onInvalidated: () => () => {},
      current: (scope) =>
        included &&
        scope.assignment.audienceEpoch === 0 &&
        scope.grant.grantId === frame.grantId,
      read: async (scope) => ({
        state: "ready",
        scopeKey: lunaScopeKey(scope),
        expiresAt: frame.expiresAt,
        project: () => ({ kind: "github", facts: [evidence] }),
      }),
    };

    const luna = createLunaHandlers(db, platform, vi.fn());

    const policy: LunaPolicy = {
      state: "active",
      level: "advise",
      projects: [{ projectId, sources: [{ kind: "github" }] }],
    };

    const update = { revision: 0, policy };
    await luna.luna_confirm(
      { ...update, review: await luna.luna_review(update, caller) },
      caller,
    );
    const open = () => luna.luna_open({ projectId }, caller);
    const brief = await open();
    const cards = lunaCards(brief.evidence, brief.settings.policy.level);
    expect(cards).toHaveLength(1);
    expect(cards[0]!.key).toBe(item!.obligation);

    const source = {
      ...github,
      projectId,
      assignmentId,
      generation,
      audience: audienceId,
      audienceEpoch,
      grantRevision: String(grant.grantRevision),
    };

    const mandate = mandateSchema.parse({
      ...draft,
      botId: frame.profileId,
      mode: "luna",
      sources: [source],
    });

    let time = monday - 1000;

    const editor = discoveryControls(db, {
      now: () => time,
      mayManage: () => true,
      included: () => included,
      bind: vi.fn(),
      stop: async () => "stopped",
    });

    for (const action of ["save", "enable"] as const) {
      const change = editor.review(caller, "routine", action, mandate);
      await editor.apply(caller, change, change.weeklyKey);
    }

    time = monday;
    const obs = fact(source, evidence.revision);
    obs.ref.obligation = cards[0]!.key;
    obs.ref.objectId = evidence.id;
    obs.fact = evidence.title;
    let batch = "";

    const runtime: DiscoveryRuntime = {
      now: () => time,
      current: () => true,
      subscription: () => included,
      included: () => included,
      claim: (rule) => ({ nextAt: nextChecks(rule.mandate, time)[0] }),
      reserve: async () => ({
        chargeRead: async () => true,
        read: async () => ({
          kind: "page",
          upper: "r2",
          next: null,
          references: [obs.ref],
        }),
        settle: vi.fn(),
        complete: async () => {
          throw new Error("Checks only.");
        },
      }),
      resolve: () => obs,
      record: () => [
        {
          key: obs.ref.obligation,
          material: obs.ref.revision,
          refs: [obs.ref],
          blocking: true,
        },
      ],
      project: () => ({
        ref: obs.ref,
        ownerRunId: null,
        title: obs.fact,
        nextCheck: "Inspect",
      }),
      notify: async (link, guard) => {
        expect(guard()).toBe(true);
        batch = link.batch;

        return "confirmed";
      },
    };

    expect(
      await runDiscovery(db, runtime, {
        id: "routine",
        version: 2,
        receipt: "slot-1",
        at: time,
        trigger: "timer",
      }),
    ).toBe("complete");
    const digest = () => openDigest(db, runtime, "routine", batch, caller);
    expect(digest()).toMatchObject([
      { ref: { obligation: item!.obligation }, title: evidence.title },
    ]);
    included = false;
    expect(digest()).toEqual([]);
    expect(await open()).toMatchObject({
      evidence: [],
      problems: [{ reason: "revoked" }],
    });
    expect(f.charges.size).toBe(0);
  } finally {
    f.close();
    vi.useRealTimers();
  }
});

it("uses the reviewed private excerpt for one read-only handoff and blocks both returns after revocation", async () => {
  const h = handoffFixture();
  const f = routingFixture("advise", h.options.now);

  try {
    const { frame, peer } = f;
    h.options.transfers = 1;
    h.options.targetLimit = 1;
    frame.root.correlation = "existing-root";
    frame.root.budgetId = "accounting";
    frame.root.privateDestination = frame.authority.destination =
      h.options.destination;
    frame.assignmentId =
      frame.selection.assignmentId =
      f.check.assignmentId =
        "A";
    frame.grantId = "grant-A";
    frame.selection.id = "log";
    frame.selection.text = h.options.selection;
    peer.operation = frame.authority.responsibility = "Classify logs";
    peer.name = "triage";
    peer.hostId = "host-triage";
    frame.authority.recipients = [
      { id: peer.id, name: peer.name, hostId: peer.hostId, model: peer.model },
    ];
    let valid = true;
    const resolve = h.core.resolve;
    const bindings = new Map<string, ReturnType<typeof peerBinding>>();
    h.core.resolve = async (thread, request) => {
      const authority = (await resolve(thread, request))!;

      for (const party of [
        authority.source,
        ...authority.recipients.map((r) => r.peer),
      ]) {
        party.scope = {
          workspaceId: frame.workspaceId,
          projectId: frame.projectId,
          principalId: frame.ownerId,
          membershipGeneration: frame.audienceEpoch,
          audienceId: frame.audienceId,
          room: null,
        };
        bindings.set(party.grantId, peerBinding(party));
      }

      for (const { edge } of authority.recipients) {
        edge.actions = ["read"];
        edge.audienceId = frame.audienceId;
      }

      return authority;
    };

    h.core.handoffPeer = (user, id, revision) =>
      valid && user === frame.ownerId && revision === 1
        ? (bindings.get(id) ?? null)
        : null;
    h.core.current = async () => (valid ? "current" : "revoked");
    const service = h.service();
    const send = f.platform.handoffOnce;
    f.platform.handoffOnce = async (row, request, limits, guard) => {
      expect(guard()).toBe(true);
      expect(limits).toEqual({ remaining: 0, actions: ["read"] });
      await service.request(frame.assignmentId, request);

      return send(row, request, limits, guard);
    };

    const change = { level: "coordinate" as const, preferred: peer.id };
    const result = (await f.call({ kind: "authority", change })).result;

    if (result.kind !== "authority")
      throw new Error("Expected an authority preview.");

    const review = await f.call({
      kind: "save",
      change,
      review: result.review,
    });

    expect(h.started).toEqual([]);
    await f.call(confirm(review));
    expect(h.started).toEqual([peer.id]);
    expect(h.messages).toEqual([frame.selection.text]);
    const batch = [...h.charges.values()][0]!;
    expect(batch.lineage[0]).toMatchObject({
      correlation: frame.root.correlation,
      budgetId: frame.root.budgetId,
      permissions: [["read"]],
      allowance: 1,
    });
    expect(
      h.db.prepare("SELECT remaining FROM bot_handoff_roots").pluck().get(),
    ).toBe(0);
    const operation = f.sent[0]!.operation;
    h.finish(peer.id, "Sensitive result");
    f.finish(operation);
    valid = false;
    f.check.grantRevision = "revoked";
    f.restart();
    await service.recover();
    await f.router.recover();
    expect(h.deliveries.size).toBe(0);
    expect(f.deliveries.size).toBe(0);
    expect([...f.withdrawals]).toEqual([operation]);
    expect(h.started).toEqual([peer.id]);
  } finally {
    f.close();
    h.close();
  }
});
