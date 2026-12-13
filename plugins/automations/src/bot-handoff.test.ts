import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ask,
  broadcast,
  handoffFixture,
  member,
  owner,
} from "./bot-handoff-fixture.js";
import { readHandoff, transfersLeft } from "./bot-handoff-store.js";
import { handoffAuthority, handoffRequest } from "./bot-handoff-contract.js";

const cleanup: (() => void)[] = [];

afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "bot-handoff-"));
  const f = handoffFixture(join(dir, "handoffs.db"));
  cleanup.push(() => {
    f.close();
    rmSync(dir, { recursive: true });
  });

  return f;
}

describe("handoff membership", () => {
  it("preserves an opaque join epoch and workspace generation zero across a restart", async () => {
    const f = setup();
    const { id } = await f.service().request("A", ask("B"));
    const next = f.reopen();
    const { authority } = readHandoff(f.db, id).plan;

    expect(authority.source.scope).toMatchObject({
      membershipGeneration: 0,
      room: { generation: 1, membershipEpoch: f.options.membershipEpoch },
    });
    expect(authority.recipients[0]!.peer.scope).toEqual(authority.source.scope);
    await expect(
      next.command({ id, action: "read" }, member),
    ).resolves.toMatchObject({ phase: "active" });
  });

  it("rejects malformed epochs and invalid generations without coercion", async () => {
    const f = setup();
    const authority = (await f.core.resolve("A", ask("B")))!;
    const { scope } = authority.source;
    const room = scope.room!;

    const valid = (overrides: object) =>
      handoffAuthority.safeParse({
        ...authority,
        source: { ...authority.source, scope: { ...scope, ...overrides } },
      }).success;

    for (const membershipEpoch of [
      2,
      null,
      "",
      "a".repeat(31),
      "a".repeat(33),
      "F".repeat(32),
      "g".repeat(32),
      room.membershipEpoch + " ",
    ])
      expect(valid({ room: { ...room, membershipEpoch } })).toBe(false);

    for (const membershipGeneration of [-1, 0.5, "0"])
      expect(valid({ membershipGeneration })).toBe(false);

    for (const generation of [0, -1, 1.5, "1"])
      expect(valid({ room: { ...room, generation } })).toBe(false);
    expect(valid({ room: null })).toBe(true);
  });

  it("requires a fresh review after leaving and rejoining the same room", async () => {
    const f = setup();
    f.options.review = true;
    const prior = await f.service().request("A", ask("B"));
    f.options.membershipEpoch = "fedcba9876543210fedcba9876543210";
    const next = f.reopen();

    await expect(
      next.command({ id: prior.id, action: "send" }, owner),
    ).rejects.toThrow("access changed");
    expect(readHandoff(f.db, prior.id).phase).toBe("revoked");
    expect(f.charges.size).toBe(0);
    expect(f.started).toEqual([]);

    const fresh = await next.request("A", ask("B"));
    expect(fresh.id).not.toBe(prior.id);
    await next.command({ id: fresh.id, action: "send" }, owner);
    expect(f.started).toEqual(["B"]);
  });

  it("rejects a prior workspace membership even when the room epoch matches", async () => {
    const f = setup();
    f.options.review = true;
    const { id } = await f.service().request("A", ask("B"));
    f.options.membershipGeneration++;
    await expect(
      f.reopen().command({ id, action: "send" }, owner),
    ).rejects.toThrow("access changed");
    expect(f.charges.size).toBe(0);
  });

  it("prevents a rejoined member from inheriting the old peer's transfers or reply", async () => {
    const f = setup();
    const { id } = await f.service().request("A", ask("B"));
    f.options.membershipEpoch = "fedcba9876543210fedcba9876543210";
    const next = f.reopen();
    await expect(next.request("B", ask("C"))).rejects.toThrow("origin changed");
    f.finish("B", "earlier membership");
    await next.recover();
    await expect(next.command({ id, action: "read" }, member)).rejects.toThrow(
      "access changed",
    );
    expect(f.started).toEqual(["B"]);
    expect(f.deliveries.size).toBe(0);
  });
});

describe("live handoff permissions", () => {
  it.each(["grant-A", "grant-B"])(
    "rejects stale assignment revisions for %s before review",
    async (grantId) => {
      const f = setup();
      f.options.review = true;
      const current = f.core.handoffPeer;
      f.core.handoffPeer = (...args) => {
        const peer = current(...args);

        if (peer?.grantId === grantId) peer.assignmentRevision++;

        return peer;
      };

      await expect(f.service().request("A", ask("B"))).rejects.toThrow(
        "unavailable",
      );
      expect(f.decisions.size).toBe(0);
      expect(f.charges.size).toBe(0);
      expect(f.messages).toEqual([]);
    },
  );

  it("denies a reviewer whose interactive session is no longer an owner", async () => {
    const f = setup();
    f.options.review = true;
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    f.core.access = async () => "reviewer";

    const caller = {
      ...owner,
      experimental_callerUser: member.experimental_callerUser,
    };

    await expect(s.command({ id, action: "send" }, caller)).rejects.toThrow();
    expect(f.charges.size).toBe(0);
    expect(f.messages).toEqual([]);
  });

  it("rechecks the selected fields after pending review even with unchanged peer scopes", async () => {
    const f = setup();
    f.options.review = true;
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    f.options.selection = "replaced";
    await expect(s.command({ id, action: "send" }, owner)).rejects.toThrow();
    expect(f.charges.size).toBe(0);
    expect(f.messages).toEqual([]);
  });

  it("fences an in-flight dispatch at the last write and withdraws after restart", async () => {
    const f = setup();
    const submit = f.core.submitOnce;
    const current = f.core.handoffPeer;
    f.core.submitOnce = async (input) => {
      expect(input.authorize({ ...input, excerpt: "wider excerpt" })).toBe(
        false,
      );
      expect(input.authorize({ ...input, actions: ["publish"] })).toBe(false);
      expect(input.authorize(input)).toBe(true);
      f.core.handoffPeer = (member, id, revision) =>
        id === "grant-B" ? null : current(member, id, revision);

      return submit(input);
    };

    await expect(f.service().request("A", ask("B"))).rejects.toThrow(
      "Access changed",
    );
    f.options.stop = "stopped";
    await f.reopen().recover();
    expect(f.withdrawn.size).toBe(1);
    expect(f.stops).toHaveLength(1);
    expect(f.charges.size).toBe(1);
    expect(f.messages).toEqual([]);
  });

  it("checks partial broadcast answers before revealing them to the requester", async () => {
    const f = setup();
    f.options.transfers = 3;
    const s = f.service();
    const { id } = await s.request("A", broadcast);
    await s.command({ id, action: "send" }, owner);
    f.core.allowsTransfer = (_, results) =>
      results.every((r) => !("text" in r.outcome));
    f.finish("B", "private partial answer");
    await s.recover();
    await expect(s.command({ id, action: "read" }, member)).rejects.toThrow(
      "unavailable",
    );
    expect(f.deliveries.size).toBe(0);
  });

  it("requires explicit return field authority before delivery and history reads", async () => {
    const f = setup();
    const { id } = await f.service().request("A", ask("B"));
    f.core.allowsTransfer = (_, results) =>
      results.every((r) => !("text" in r.outcome));
    f.finish("B", "private answer");
    await f.reopen().recover();
    await expect(
      f.service().command({ id, action: "read" }, member),
    ).rejects.toThrow();
    expect(f.withdrawn.has(id)).toBe(true);
    expect(f.deliveries.size).toBe(0);
  });
});

describe("bounded handoff", () => {
  it("intersects each authority and preserves the root clock, lineage and charge", async () => {
    const f = setup();
    const s = f.service();
    const root = await s.request("A", ask("B"));
    f.options.now += 60_000;
    await expect(s.request("B", ask("A"))).rejects.toThrow("loop");
    expect(
      (await s.command({ id: root.id, action: "read" }, member)).blocked,
    ).toBe("loop");
    const child = await s.request("B", ask("C"));

    expect(f.started).toEqual(["B", "C"]);
    expect(f.messages).toEqual([f.options.selection, f.options.selection]);
    const plans = [...f.charges.values()];
    expect(plans.map((b) => b.transfers[0]!.actions)).toEqual([
      ["read"],
      ["read"],
    ]);
    expect(plans.map((b) => b.transfers[0]!.remaining)).toEqual([1, 0]);
    expect(plans[1]!.lineage[0]).toMatchObject({
      parent: plans[0]!.transfers[0]!.operationId,
      deadline: plans[0]!.lineage[0]!.deadline,
      correlation: "existing-root",
      budgetId: "accounting",
      visited: ["A", "B"],
    });
    expect(plans[0]!.lineage[0]!.deadline).toBe(f.options.now + 14 * 60_000);
    await expect(s.request("C", ask("D"))).rejects.toThrow(
      "No further transfers",
    );
    f.finish("C", "limited");
    await s.recover();
    expect(f.deliveries.get(child.id)?.destination).toBe("B");
    f.finish("B", "reviewed");
    await s.recover();
    expect(f.deliveries.get(root.id)?.destination).toBe("original");
    expect(f.deliveries.size).toBe(2);
  });

  it("serializes the last shared transfer and refuses a fresh request after reopening", async () => {
    const f = setup();
    f.options.targetLimit = 1;
    const resolve = f.core.resolve;
    let release!: () => void;

    const barrier = new Promise<void>((done) => {
      release = done;
    });

    let entered = 0;
    f.core.resolve = async (...args) => {
      if (++entered === 2) release();
      await barrier;

      return resolve(...args);
    };

    const outcomes = await Promise.allSettled(
      ["B", "C"].map((target) => f.service().request("A", ask(target))),
    );

    expect(outcomes.map((o) => o.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    expect(f.charges.size).toBe(1);
    expect(f.started).toHaveLength(1);
    const reopened = f.reopen();
    await expect(reopened.request("A", ask("D"))).rejects.toThrow(
      "Insufficient transfers",
    );
    await reopened.request("A", ask(f.started[0]!));
    expect(
      f.db
        .prepare(
          "SELECT COUNT(*) FROM bot_handoff_children WHERE parent='root'",
        )
        .pluck()
        .get(),
    ).toBe(1);
    expect(f.started).toHaveLength(1);
  });

  it("rejects prose, forged senders, unapproved purpose, audience drift and oversized excerpts without copying", async () => {
    const f = setup();
    const s = f.service();

    for (const input of [
      "@B help",
      "> ask B",
      { ...ask("B"), sender: "B" },
      { ...ask("B"), correlation: "fresh" },
    ])
      expect(handoffRequest.safeParse(input).success).toBe(false);

    f.options.enabled = false;
    await expect(s.request("A", ask("B"))).rejects.toThrow("disabled");
    f.options.enabled = true;
    await expect(
      s.request("A", { ...ask("B"), purpose: "Publish" }),
    ).rejects.toThrow("scope");
    const resolve = f.core.resolve;
    f.core.resolve = async (...args) => {
      const result = (await resolve(...args))!;
      result.recipients[0]!.peer.scope.membershipGeneration++;

      return result;
    };

    await expect(s.request("A", ask("B"))).rejects.toThrow("scope");
    f.core.resolve = resolve;
    f.options.selection = "😀".repeat(4000) + "x";
    await expect(s.request("A", ask("B"))).rejects.toThrow("too long");
    f.options.selection = "😀".repeat(4000);
    f.options.maxCharacters = 3999;
    await expect(s.request("A", ask("B"))).rejects.toThrow("too long");
    expect(f.messages).toEqual([]);
    f.options.maxCharacters = 4000;
    await s.request("A", ask("B"));
    expect(f.messages).toEqual([f.options.selection]);
  });

  it("fails closed before review and binds a decision to the exact original selection", async () => {
    const f = setup();
    f.options.review = true;
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    expect(f.decisions.size).toBe(1);
    await expect(s.command({ id, action: "send" }, member)).rejects.toThrow(
      "Owner",
    );
    await expect(
      s.command(
        { id, action: "send" },
        { ...owner, experimental_humanActionContext: null },
      ),
    ).rejects.toThrow();
    await expect(
      s.command(
        { id, action: "read" },
        {
          ...member,
          experimental_callerUser: { role: "member", userId: "other" },
        },
      ),
    ).rejects.toThrow();
    expect(f.started).toEqual([]);
    const declined = await s.command({ id, action: "decline" }, owner);
    expect(declined.phase).toBe("declined");
    await s.command({ id, action: "send" }, owner);
    expect(f.charges.size).toBe(0);
    f.options.selection = "a new selection";
    const next = await s.request("A", ask("B"));
    expect(next.id).not.toBe(id);
    f.options.current = "revoked";
    await expect(
      s.command({ id: next.id, action: "send" }, owner),
    ).rejects.toThrow();
    expect(f.messages).toEqual([]);
  });

  it("requires the whole reviewed set and closes one ordered broadcast after reverse completion and a lost acknowledgment", async () => {
    const f = setup();
    const s = f.service();
    await expect(s.request("A", broadcast)).rejects.toThrow("Insufficient");
    expect(
      f.db.prepare("SELECT COUNT(*) FROM bot_handoff_children").pluck().get(),
    ).toBe(0);
    expect(f.charges.size).toBe(0);
    f.options.transfers = 3;
    await expect(
      s.request("A", { ...broadcast, kind: "broadcast", targets: ["B", "B"] }),
    ).rejects.toThrow("distinct");
    await expect(
      s.request("A", {
        ...broadcast,
        kind: "broadcast",
        targets: ["B", "C", "D", "E"],
      }),
    ).rejects.toThrow();

    const { id } = await s.request("A", broadcast);
    expect(f.started).toEqual([]);
    const reserve = f.core.reserveBatchOnce;
    f.core.reserveBatchOnce = async (batch) => {
      await reserve(batch);
      throw new Error("lost reservation");
    };

    await expect(s.command({ id, action: "send" }, owner)).rejects.toThrow(
      "lost reservation",
    );
    const next = f.reopen();
    await next.command({ id, action: "send" }, owner);
    expect(f.started).toEqual(["B", "C", "D"]);
    expect(f.charges.size).toBe(1);
    expect(f.charges.get(id)?.transfers.map((t) => t.remaining)).toEqual([
      0, 0, 0,
    ]);

    for (const worker of f.started)
      await expect(next.request(worker, ask("E"))).rejects.toThrow();
    f.finish("D", "third");
    await next.recover();
    f.finish("C", "second");
    await next.recover();
    expect(f.deliveries.size).toBe(0);
    f.finish("B", "first");
    const deliver = f.core.deliverOnce;
    f.core.deliverOnce = async (input) => {
      await deliver(input);
      throw new Error("lost callback");
    };

    await expect(next.recover()).rejects.toThrow("lost callback");
    await f.reopen().recover();
    expect(f.deliveries.get(id)?.results.map((r) => r.target)).toEqual([
      "B",
      "C",
      "D",
    ]);
    expect(f.deliveries.size).toBe(1);
    expect(readHandoff(f.db, id).phase).toBe("delivered");
  });

  it("attaches after a lost dispatch and keeps an unavailable and a late sibling out of subsequent wakes", async () => {
    const f = setup();
    f.options.transfers = 3;
    const s = f.service();
    const { id } = await s.request("A", broadcast);
    const submit = f.core.submitOnce;
    f.core.submitOnce = async (input) => {
      const row = await submit(input);

      if (row.workerId === "B") throw new Error("disconnected");

      return row;
    };

    await expect(s.command({ id, action: "send" }, owner)).rejects.toThrow(
      "disconnected",
    );
    const next = f.reopen();
    f.workers.get("C")!.state = "unavailable";
    f.finish("D", "diagnosis");
    await next.recover();
    expect(f.started).toEqual(["B", "C", "D"]);
    f.options.now += 15 * 60_000;
    await next.recover();
    expect(f.deliveries.get(id)?.results.map((r) => r.outcome.kind)).toEqual([
      "timeout",
      "unavailable",
      "answer",
    ]);
    expect(f.stops).toEqual([f.workers.get("B")!.operationId]);
    f.finish("B", "late");
    await next.recover();
    await f.reopen().recover();
    expect(readHandoff(f.db, id).children[0]?.receipt?.reply).toEqual({
      kind: "answer",
      text: "late",
    });
    expect(f.deliveries.size).toBe(1);
    expect(f.deliveries.get(id)?.results[0]?.outcome.kind).toBe("timeout");
  });

  it("holds the requester stop across restart and distinguishes unknown from confirmed exit", async () => {
    const f = setup();
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    const stopping = await s.command({ id, action: "stop" }, member);
    expect(stopping.recipients[0]?.state).toBe("stopping");
    f.options.stop = "unknown";
    await f.reopen().recover();
    const item = readHandoff(f.db, id);
    expect(item.children[0]?.state).toBe("unknown");
    expect(transfersLeft(f.db, item.plan)).toBe(1);
    await expect(f.service().request("A", ask("C"))).rejects.toThrow(
      "existing handoff",
    );
    expect(f.started).toEqual(["B"]);
    f.options.stop = "stopped";
    await f.service().recover();
    expect(readHandoff(f.db, id).children[0]?.state).toBe("stopped");
    expect(f.deliveries.size).toBe(0);
  });

  it("lets a verified requester review and stop without releasing an owned command on a stop acknowledgment", async () => {
    const f = setup();
    f.options.review = true;
    const service = f.service();
    const { id } = await service.request("A", ask("B"));

    const reviewer = {
      ...owner,
      experimental_callerUser: { role: "owner" as const, userId: "mia" },
    };

    f.core.access = async () => "requester-reviewer";
    await expect(
      service.command({ id, action: "send" }, owner),
    ).rejects.toThrow();
    await expect(
      service.command({ id, action: "send" }, member),
    ).rejects.toThrow();
    expect(f.started).toEqual([]);
    const active = await service.command({ id, action: "send" }, reviewer);
    expect(active.canStop).toBe(true);
    const worker = f.workers.get("B")!;
    worker.pendingOperations = ["owned-command"];
    f.options.stop = "stopped";
    const stopped = await service.command({ id, action: "stop" }, reviewer);
    expect(stopped.recipients[0]).toMatchObject({
      state: "stopping",
      pendingOperations: 1,
    });
    worker.state = "failed";
    worker.pendingOperations = [];
    await f.reopen().recover();
    expect(readHandoff(f.db, id).children[0]?.state).toBe("failed");
    expect(f.deliveries.size).toBe(0);
  });

  it("holds an uncorrelated observation, then returns one decision through the original route", async () => {
    const f = setup();
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    const worker = f.workers.get("B")!;
    const invocation = worker.invocationId;
    worker.invocationId = "different";
    worker.reply = { kind: "decision", text: "Use another log?" };
    worker.state = "completed";
    await expect(s.recover()).rejects.toThrow("Unrelated");
    expect(f.deliveries.size).toBe(0);
    worker.invocationId = invocation;
    await f.reopen().recover();
    expect(f.deliveries.get(id)).toMatchObject({
      destination: "original",
      results: [
        {
          target: "B",
          outcome: { kind: "decision", text: "Use another log?" },
        },
      ],
    });
    expect(f.started).toEqual(["B"]);
  });

  it("blocks an unreviewed parallel sibling and permits the second transfer once the peer declines", async () => {
    const f = setup();
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    await expect(s.request("A", ask("C"))).rejects.toThrow("existing handoff");
    const worker = f.workers.get("B")!;
    worker.state = "completed";
    worker.reply = { kind: "declined" };
    await s.recover();
    expect(f.deliveries.get(id)?.results[0]?.outcome.kind).toBe("declined");
    await s.request("A", ask("C"));
    expect(f.started).toEqual(["B", "C"]);
  });

  it("recovers an interrupted callback withdrawal even after the host stops", async () => {
    const f = setup();
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    const withdraw = f.core.withdrawOnce;
    f.options.stop = "stopped";
    f.core.withdrawOnce = async () => {
      throw new Error("interrupted");
    };

    await expect(s.command({ id, action: "stop" }, member)).rejects.toThrow(
      "interrupted",
    );
    f.core.withdrawOnce = withdraw;
    await f.reopen().recover();
    expect(f.withdrawn.has(id)).toBe(true);
    expect(f.stops).toHaveLength(1);
    expect(f.deliveries.size).toBe(0);
  });

  it("blocks both an in-flight reply and a revoked audience read", async () => {
    const f = setup();
    const s = f.service();
    const { id } = await s.request("A", ask("B"));
    f.options.current = "revoked";
    await s.recover();
    f.finish("B", "private");
    await s.recover();
    await expect(s.command({ id, action: "read" }, member)).rejects.toThrow();
    expect(f.stops).toHaveLength(1);
    expect(f.deliveries.size).toBe(0);
  });
});
