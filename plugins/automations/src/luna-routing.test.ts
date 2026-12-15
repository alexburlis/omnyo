import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { installAutomations } from "./server.js";
import { confirm, routingFixture } from "./luna-routing-fixture.js";
import { routingContract, type RoutingLevel } from "./luna-routing-contract.js";
import { routeStore } from "./luna-routing-store.js";

const fixtures: ReturnType<typeof routingFixture>[] = [];

function scenario(level: RoutingLevel = "coordinate") {
  const f = routingFixture(level);
  fixtures.push(f);

  return f;
}

afterEach(() => {
  for (const f of fixtures.splice(0)) f.close();
});

function tie(f: ReturnType<typeof scenario>) {
  const second = { ...f.peer, id: "build", name: "Build guide" };
  f.frame.peers.push(second);
  f.frame.authority.recipients.push({
    id: second.id,
    name: second.name,
    model: second.model,
    hostId: second.hostId,
  });
}

const active = {
  kind: "active",
  path: "/threads/solver",
  actor: "Auto Solve",
} as const;

const scheduled = { origin: "scheduled", occurrenceId: "slot" } as const;

describe("Luna chooses one existing obligation", () => {
  it("installs one protected RPC and reconciles the subscribed worker through disposal", async () => {
    const host = createFakePluginHost({ pluginId: "automations" });
    const f = routingFixture("coordinate", Date.now());

    fixtures.push(f);
    host.harness.sdk.stub("system.config", async () => ({
      primaryHostId: "host_local",
    }));

    try {
      await installAutomations(host.api, undefined, undefined, {
        routing: f.platform,
      });
      expect([...host.harness.registrations.rpcMethods]).toContain(
        "luna_route",
      );
      await expect(
        host.harness.callRpc(
          "luna_route",
          { scope: f.scope, command: { kind: "open" } },
          {
            callerSurface: "app",
            experimental_callerUser: { userId: "owner", role: "owner" },
          },
        ),
      ).rejects.toThrow("owner session");

      f.control.preapproved = true;
      await f.events!.occurrence(f.scope, scheduled);
      expect(f.sent).toHaveLength(1);
      const operation = f.sent[0]!.operation;
      f.finish(operation);
      await f.events!.reconcile(operation);
      expect([...f.deliveries]).toEqual([operation]);
      expect(
        host.api.storage
          .database()
          .prepare("SELECT phase FROM luna_routes")
          .pluck()
          .get(),
      ).toBe("delivered");
    } finally {
      await host.harness.dispose();
    }

    expect(f.events).toBeUndefined();
  });

  for (const level of ["observe", "advise", "coordinate", "act"] as const) {
    for (const owner of [
      active,
      { kind: "unknown" },
      { kind: "free" },
    ] as const) {
      for (const peer of [true, false]) {
        for (const exact of [true, false]) {
          it(
            [level, owner.kind, "peer", peer, "rule", exact].join(" "),
            async () => {
              const f = scenario(level);
              f.frame.ownership = owner;
              f.peer.verified = peer;

              if (!exact) f.frame.rule!.revision = 2;
              const view = await f.call();

              const start =
                owner.kind === "free" &&
                peer &&
                (level === "coordinate" || (level === "act" && exact));

              if (owner.kind === "active")
                expect(view.result).toEqual({
                  kind: "follow",
                  path: owner.path,
                  actor: owner.actor,
                });
              else if (owner.kind === "unknown")
                expect(view.result.kind).toBe("hold");
              else if (level === "observe" || level === "advise")
                expect(view.result.kind).toBe(level);
              else expect(view.result.kind).toBe(start ? "preview" : "hold");

              if (start) {
                const command = confirm(view);
                const result = await f.call(command);
                expect(result.result).toMatchObject({
                  kind: "progress",
                  state: "running",
                  charged: 1,
                });
                await f.call(command);
                expect(f.sent[0]).toMatchObject({
                  kind: level === "act" ? "ci" : "peer",
                  target: "triage",
                  selection: "excerpt",
                });
              }

              expect(f.sent).toHaveLength(Number(start));
              expect(f.charges.size).toBe(Number(start));
            },
          );
        }
      }
    }
  }

  it("never routes from the off state, a caller-supplied identity or an agent", async () => {
    const f = scenario();
    f.control.enabled = false;
    await expect(f.call()).rejects.toThrow("unavailable");
    f.control.enabled = true;
    const input = { scope: f.scope, command: { kind: "open" as const } };

    expect(
      routingContract.luna_route.input.safeParse({ ...input, ownerId: "other" })
        .success,
    ).toBe(false);
    await expect(
      f.router.route(input, { ...f.caller, callerSurface: "agent" }),
    ).rejects.toThrow("owner session");
    await expect(
      f.router.route(input, {
        ...f.caller,
        experimental_callerUser: { role: "member", userId: "owner" },
      }),
    ).rejects.toThrow();
    expect(f.charges.size).toBe(0);
  });

  it("keeps a native question, conflict and independent worker while the human review is archived and restored", async () => {
    const f = scenario();
    f.frame.ownership = active;

    const task = {
      ...f.check,
      ref: "dependency",
      label: "Release",
      source: { kind: "work" as const },
    };

    const review = { ...task, link: "human-review" as const };

    const board = {
      ...f.check,
      ref: "canvas",
      label: "Checklist",
      claim: "ready" as const,
      source: {
        kind: "canvas" as const,
        sectionId: "launch",
        sectionRevision: "v1",
      },
    };

    const question = {
      ...f.check,
      ref: "question",
      label: "Owner decision",
      question: "/needs-you?q=1",
      source: { kind: "questions" as const },
    };

    f.frame.evidence.push(
      task,
      board,
      question,
      { ...task, projectId: "mobile", label: "Mobile private" },
      { ...task, obligation: "other-release", label: "Other title" },
      { ...task, link: "possible", label: "Loose match" },
    );

    for (const archived of [false, true, false]) {
      if (!archived) f.frame.evidence.push(review);
      const view = await f.call();
      expect(view.question).toBe(question.question);
      expect(view.evidence).toHaveLength(4);
      expect(JSON.stringify(view)).not.toMatch(
        /Mobile private|Other title|Loose match/u,
      );
      expect(view.result.kind).toBe("follow");

      if (!archived) f.frame.evidence.pop();
    }

    expect(f.charges.size).toBe(0);
    f.frame.ownership = { kind: "free" };
    expect((await f.call()).result.kind).toBe("hold");
    f.frame.evidence = [f.check, task];
    f.frame.requiredRefs.push(task.ref);
    const preview = await f.call();
    task.projectId = "mobile";
    expect((await f.call(confirm(preview))).result.kind).toBe("hold");
    expect(f.sent).toEqual([]);
  });

  it("chooses a tied peer once and keeps future preferences separate", async () => {
    const f = scenario();
    tie(f);
    f.control.preapproved = true;
    expect((await f.call()).result.kind).toBe("choose");
    await f.router.occurrence(f.scope, scheduled);
    const view = await f.call({ kind: "select", target: "build" });
    expect(f.charges.size).toBe(0);
    expect(view.result).toMatchObject({
      kind: "preview",
      target: { name: "Build guide" },
      excerpt: f.frame.selection.text,
    });

    await f.call(confirm(view));
    expect(f.sent.map((item) => item.target)).toEqual(["build"]);
    expect(f.frame.authority.preferred).toBeNull();
    expect(
      JSON.stringify(f.db.prepare("SELECT * FROM luna_routes").all()),
    ).not.toMatch(/Read check|Test failed|Build guide/u);
  });

  it("keeps a saved preference behind admin review and never runs it when saved", async () => {
    const f = scenario("advise");
    tie(f);
    const change = { level: "coordinate" as const, preferred: "build" };
    const proposed = await f.call({ kind: "authority", change });

    if (proposed.result.kind !== "authority")
      throw new Error("Missing authority review.");

    const command = {
      kind: "save" as const,
      change,
      review: proposed.result.review,
    };

    f.session.ownerAdminInteractive = false;
    await expect(f.call(command)).rejects.toThrow("owner session");
    f.session.ownerAdminInteractive = true;
    await expect(
      f.call({ ...command, change: { ...change, preferred: "triage" } }),
    ).rejects.toThrow("review changed");
    f.frame.audienceEpoch++;
    await expect(f.call(command)).rejects.toThrow("review changed");
    f.frame.audienceEpoch--;
    const saved = await f.call(command);
    expect(saved.result).toMatchObject({
      kind: "preview",
      target: { id: "build" },
    });
    expect(f.sent).toHaveLength(0);
    expect(f.charges.size).toBe(0);
    await expect(f.call(command)).rejects.toThrow("review changed");
  });

  it("closes only the derived suggestion and requires exact occurrence authorization", async () => {
    const f = scenario();

    await f.router.occurrence(f.scope, scheduled);
    expect(f.charges.size).toBe(0);
    f.frame.ownership = { kind: "resolved" };
    f.control.preapproved = true;
    await f.router.occurrence(f.scope, scheduled);
    expect(f.control.closed).toBe(1);
    expect(f.sent).toHaveLength(0);
  });

  it("rejects broader rules and mismatched account, action and target revisions", async () => {
    const f = scenario("act");
    const approved = f.frame.rule!;

    for (const patch of [
      { actionRevision: 2 },
      { generation: 2 },
      { principal: "other" },
      { privateThreadId: "room" },
      { audience: "shared" },
    ]) {
      f.frame.rule = { ...approved, ...patch };
      expect((await f.call()).result.kind).toBe("hold");
    }

    f.frame.rule = { ...approved, ceiling: "fix" };
    f.frame.authority.rule!.ceiling = "fix";
    expect((await f.call()).result.kind).toBe("hold");
    expect(f.sent).toHaveLength(0);
  });

  it("binds reviews to owner session, exact action, grant, source and rule", async () => {
    const f = scenario("act");
    const command = confirm(await f.call());

    f.session.sessionId = "another";
    await expect(f.call(command)).rejects.toThrow("review changed");
    f.session.sessionId = "tab";
    f.frame.selection.text = "Changed";
    await expect(f.call(command)).rejects.toThrow("review changed");
    f.frame.selection.text = "Read check attempt 2";
    f.frame.grantRevision++;
    await expect(f.call(command)).rejects.toThrow("review changed");
    f.frame.rule!.revision = 2;
    expect((await f.call(command)).result.kind).toBe("hold");
    expect(f.charges.size).toBe(0);
  });

  it("rejects broader work, cross-project peers, recursive children, stale and fabricated evidence", async () => {
    const f = scenario();

    for (const patch of [
      { actions: ["read", "edit"] },
      { remaining: 0 },
      { available: false },
      { projectId: "mobile" },
      { expiresAt: 999 },
      { maxCharacters: 2 },
    ]) {
      f.frame.peers = [{ ...f.peer, ...patch }];
      expect((await f.call()).result.kind).toBe("hold");
    }

    f.frame.peers = [f.peer];
    f.frame.root.kind = "child";
    expect((await f.call()).result.kind).toBe("hold");
    f.frame.root.kind = "root";
    f.frame.selection.projectId = "mobile";
    expect((await f.call()).result.kind).toBe("hold");
    f.frame.selection.projectId = "web";
    f.frame.evidence = [{ ...f.check, link: "possible" }];
    expect((await f.call()).result.kind).toBe("hold");
    f.frame.evidence = [{ ...f.check, generation: 2 }];
    expect((await f.call()).result.kind).toBe("hold");
    expect(f.charges.size).toBe(0);
  });

  it("checks a room subscription and section on scheduled work and withdraws a revoked request without a wake", async () => {
    const f = scenario();

    const room = {
      channelId: "team",
      generation: 1,
      membershipEpoch: "0".repeat(32),
      membershipGeneration: 1,
      principalId: "owner",
      fields: ["status"],
      readPolicy: "v1",
    };

    const subscription = { ...room, membershipEpoch: "1".repeat(32) };

    const board = {
      kind: "canvas" as const,
      sectionId: "launch",
      sectionRevision: "v1",
    };

    f.frame.evidence.push(
      { ...f.check, ref: "room", source: { kind: "room", room, subscription } },
      { ...f.check, ref: "canvas", source: board },
    );
    f.frame.requiredRefs.push("room", "canvas");
    f.control.preapproved = true;
    await f.router.occurrence(f.scope, scheduled);
    expect(f.sent).toHaveLength(0);
    subscription.membershipEpoch = room.membershipEpoch;
    board.sectionRevision = "";
    await f.router.occurrence(f.scope, scheduled);
    expect(f.sent).toHaveLength(0);
    board.sectionRevision = "v2";
    await f.router.occurrence(f.scope, scheduled);
    const operation = f.sent[0]!.operation;
    f.finish(operation);
    f.control.access = "revoked";
    await f.router.recover();
    expect([...f.withdrawals]).toEqual([operation]);
    expect([...f.stops]).toEqual([operation]);
    expect(f.deliveries.size).toBe(0);
    await expect(f.call()).rejects.toThrow("unavailable");
  });

  it("uses a single obligation across concurrent manual, scheduled and event requests", async () => {
    const f = scenario();
    const command = confirm(await f.call());
    f.control.preapproved = true;
    let release!: () => void;

    const reservation = new Promise<void>((resolve) => {
      release = resolve;
    });

    const reserve = f.platform.reserveOnce;
    f.platform.reserveOnce = async (row, guard, approval) => {
      await reservation;

      return reserve(row, guard, approval);
    };

    const pending = f.call(command);
    await Promise.all([
      f.call(command),
      f.router.occurrence(f.scope, scheduled),
      f.router.occurrence(f.scope, { origin: "event", occurrenceId: "event" }),
    ]);
    release();
    await pending;
    expect(f.charges.size).toBe(1);
    expect(f.sent).toHaveLength(1);
    expect(routeStore(f.db, Date.now).pending()).toHaveLength(1);
  });

  it("lets a competing watcher or manual claim win at the reservation boundary without sending an excerpt", async () => {
    const f = scenario();
    const reserve = f.platform.reserveOnce;
    f.platform.reserveOnce = (row, guard, approval) => {
      f.frame.ownership = active;

      return reserve(row, guard, approval);
    };

    expect((await f.call(confirm(await f.call()))).result.kind).toBe("follow");
    expect(f.charges.size).toBe(0);
    expect(f.sent).toHaveLength(0);
    expect(f.stops.size).toBe(0);
  });

  it("fences an expired grant after reserve", async () => {
    const f = scenario();
    const reserve = f.platform.reserveOnce;
    f.platform.reserveOnce = async (row, guard, approval) => {
      const receipt = await reserve(row, guard, approval);
      f.peer.expiresAt = f.control.time;

      return receipt;
    };

    await f.call(confirm(await f.call()));
    expect(f.charges.size).toBe(1);
    expect(f.stops.size).toBe(1);
    expect(f.sent).toHaveLength(0);
  });

  it.each(["reserve", "submit", "return"] as const)(
    "reconciles one receipt after losing the %s response",
    async (lost) => {
      const f = scenario();
      f.control.lost = lost;
      const launch = f.call(confirm(await f.call()));

      if (lost === "return") {
        await launch;
        f.finish(f.sent[0]!.operation);
        await expect(f.router.recover()).rejects.toThrow();
      } else await expect(launch).rejects.toThrow("Lost");

      expect((await f.call()).result).toMatchObject({
        kind: "progress",
        state: "unknown",
      });
      f.restart();
      f.control.lost = "none";
      await f.router.recover();

      if (lost !== "return") f.finish(f.sent[0]!.operation);
      await f.router.recover();
      f.restart();
      await f.router.recover();
      expect((await f.call()).result).toMatchObject({
        kind: "progress",
        state: "delivered",
      });
      expect(f.charges.size).toBe(1);
      expect(f.sent).toHaveLength(1);
      expect(f.deliveries.size).toBe(1);
    },
  );

  it("never submits a second time on a stale reserved receipt after an uncertain launch", async () => {
    const f = scenario();
    f.control.lost = "submit";
    await expect(f.call(confirm(await f.call()))).rejects.toThrow("Lost");
    const operation = f.sent[0]!.operation;
    const worker = f.workers.get(operation);

    if (!worker || !("receipt" in worker)) throw new Error("Missing worker.");
    f.workers.set(operation, { ...worker, state: "reserved" });
    f.restart();
    f.control.lost = "none";
    await f.router.recover();
    expect(f.sent).toHaveLength(1);
    expect((await f.call()).result).toMatchObject({ state: "unknown" });
  });

  it("revokes at the actual return and does not deliver on a stale preview", async () => {
    const f = scenario();
    await f.call(confirm(await f.call()));
    const operation = f.sent[0]!.operation;
    f.finish(operation);
    const deliver = f.platform.returnOnce;
    f.platform.returnOnce = async (row, guard) => {
      f.control.access = "revoked";

      return deliver(row, guard);
    };

    await f.router.recover();
    expect([...f.withdrawals]).toEqual([operation]);
    expect(f.deliveries.size).toBe(0);
    expect(f.sent).toHaveLength(1);
    expect(routeStore(f.db, Date.now).pending()).toEqual([]);
  });

  it("keeps a late answer from waking the private destination", async () => {
    const f = scenario();
    await f.call(confirm(await f.call()));
    f.control.time += 900_000;
    f.finish(f.sent[0]!.operation);
    await f.router.recover();
    expect((await f.call()).result).toMatchObject({ state: "timeout" });
    expect(f.deliveries.size).toBe(0);
  });

  it("does not stop an independent worker or release an unresolved host operation", async () => {
    const f = scenario();
    f.frame.ownership = active;
    await expect(
      f.call({ kind: "stop", operation: "solver" }),
    ).rejects.toThrow();
    expect(f.stops.size).toBe(0);
    f.frame.ownership = { kind: "free" };
    await f.call(confirm(await f.call()));
    const operation = f.sent[0]!.operation;
    f.finish(operation, ["command"]);
    await f.router.recover();
    expect(f.deliveries.size).toBe(0);
    await f.call({ kind: "stop", operation });
    f.restart();
    await f.router.recover();
    expect((await f.call()).result).toMatchObject({
      kind: "progress",
      state: "stopping",
      canStop: false,
    });
    f.finish(operation, [], "stopped");
    await f.router.recover();
    expect((await f.call()).result).toMatchObject({
      kind: "progress",
      state: "stopped",
    });
    expect([...f.stops]).toEqual([operation]);
    expect(f.sent).toHaveLength(1);
  });
});

it("Luna boundary fences a scheduled occurrence withdrawn after reservation", async () => {
  const f = scenario();
  f.control.preapproved = true;
  const reserve = f.platform.reserveOnce;
  f.platform.reserveOnce = async (row, guard, approval) => {
    const obs = await reserve(row, guard, approval);
    f.control.preapproved = false;

    return obs;
  };

  await f.router.occurrence(f.scope, scheduled);
  expect(f.charges.size).toBe(1);
  expect(f.sent).toEqual([]);
  expect(f.stops.size).toBe(1);
});

it("Luna boundary rejects a stale scope during the return write after restart", async () => {
  const f = scenario();
  await f.call(confirm(await f.call()));
  const operation = f.sent[0]!.operation;
  f.finish(operation);
  f.restart();
  const deliver = f.platform.returnOnce;
  f.platform.returnOnce = (row, guard) => {
    f.check.grantRevision = "withdrawn";

    return deliver(row, guard);
  };

  await f.router.recover();
  expect(f.deliveries.size).toBe(0);
  expect([...f.withdrawals]).toEqual([operation]);
});

it("Luna boundary never accepts a synthetic room epoch as a verified join", async () => {
  const f = scenario();

  const room = {
    channelId: "team",
    generation: 1,
    membershipEpoch: "old",
    membershipGeneration: 0,
    principalId: "owner",
    fields: ["status"],
    readPolicy: "v1",
  };

  f.frame.evidence.push({
    ...f.check,
    ref: "room",
    source: { kind: "room", room, subscription: { ...room } },
  });
  f.frame.requiredRefs.push("room");
  f.control.preapproved = true;
  await f.router.occurrence(f.scope, scheduled);
  expect(f.charges.size).toBe(0);
  expect(f.sent).toEqual([]);
});

it("returns a verified result after the last slot was consumed", async () => {
  const f = scenario();
  await f.call(confirm(await f.call()));
  const operation = f.sent[0]!.operation;
  f.finish(operation);
  f.restart();
  f.peer.available = false;
  f.peer.remaining = 0;
  f.frame.root.remaining = 0;
  f.frame.ownership = { kind: "active", actor: "triage", path: "/triage" };
  await f.router.recover();
  expect([...f.deliveries]).toEqual([operation]);
});

it("denies mismatched audience epochs at preview and return", async () => {
  const f = scenario();
  f.peer.audienceEpoch = 1;
  expect((await f.call()).result.kind).toBe("hold");
  f.peer.audienceEpoch = 0;
  await f.call(confirm(await f.call()));
  const operation = f.sent[0]!.operation;
  f.finish(operation);
  f.frame.audienceEpoch++;
  await f.router.recover();
  expect(f.deliveries.size).toBe(0);
  expect([...f.withdrawals]).toEqual([operation]);
});

it("checks scheduled occurrence identity after restart while host work is pending", async () => {
  const f = scenario();
  f.control.preapproved = true;
  await f.router.occurrence(f.scope, scheduled);
  const operation = f.sent[0]!.operation;
  f.finish(operation, ["host"]);
  f.restart();
  const calls: string[] = [];
  f.platform.authorizedOccurrence = (trigger) => {
    calls.push(trigger.occurrenceId);

    return false;
  };

  await f.router.recover();
  expect(calls).toEqual(["slot"]);
  expect([...f.withdrawals]).toEqual([operation]);
  expect([...f.stops]).toEqual([operation]);
  expect(f.sent).toHaveLength(1);
  expect(f.deliveries.size).toBe(0);
});

it("checks the live session after reservation and before handoff", async () => {
  const f = scenario();
  const reserve = f.platform.reserveOnce;
  f.platform.reserveOnce = async (row, guard, approval) => {
    const receipt = await reserve(row, guard, approval);
    f.session.sessionId = "different";

    return receipt;
  };

  await f.call(confirm(await f.call()));
  expect(f.sent).toEqual([]);
  expect(f.stops.size).toBe(1);
});

it("rejects replaced owner workspaces before exposing a route", async () => {
  const f = scenario();
  f.session.ownerKey = "foreign";
  await expect(f.call()).rejects.toThrow();
  expect(f.charges.size).toBe(0);
  expect(f.sent).toEqual([]);
});

it("checks workspace identity after reservation before handing off", async () => {
  const f = scenario();
  const reserve = f.platform.reserveOnce;
  f.platform.reserveOnce = async (row, guard, approval) => {
    const receipt = await reserve(row, guard, approval);
    f.session.ownerKey = "foreign";

    return receipt;
  };

  await expect(f.call(confirm(await f.call()))).rejects.toThrow();
  expect(f.sent).toEqual([]);
  expect(f.stops.size).toBe(1);
});

it.each(["changed", "expired"])(
  "never resumes a lost reservation against %s approval",
  async (state) => {
    const f = scenario();
    f.control.lost = "reserve";
    await expect(f.call(confirm(await f.call()))).rejects.toThrow("Lost");
    f.restart();
    f.control.lost = "none";

    if (state === "changed") f.session.ownerKey = "other";
    else f.control.time += 61000;
    await f.router.recover();
    expect(f.charges.size).toBe(1);
    expect(f.sent).toEqual([]);
    expect(f.stops.size).toBe(1);
  },
);

it("checks occurrence access before reading evidence or closing a suggestion", async () => {
  const f = scenario();
  f.frame.ownership = { kind: "resolved" };
  const project = vi.spyOn(f.platform, "project");
  await f.router.occurrence(f.scope, scheduled);
  expect(project).not.toHaveBeenCalled();
  expect(f.control.closed).toBe(0);
  expect(f.charges.size).toBe(0);
});

it("withdraws an occurrence whose read grant disappears after reservation", async () => {
  const f = scenario();
  f.control.preapproved = true;
  const reserve = f.platform.reserveOnce;
  f.platform.reserveOnce = async (...args) => {
    const receipt = await reserve(...args);
    f.platform.mayProjectOccurrence = () => false;

    return receipt;
  };

  await f.router.occurrence(f.scope, scheduled);
  expect(f.sent).toEqual([]);
  expect(f.stops.size).toBe(1);
  expect(f.withdrawals.size).toBe(1);
});
