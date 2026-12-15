import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";
import { connectorFixture } from "./bot-connector-fixture.js";
import type { DeliveryEvidence } from "./bot-connectors.js";

const cleanup: (() => void)[] = [];

afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "bot-reply-"));
  const file = join(dir, "outbox.db");
  const f = connectorFixture();
  let db = new Database(file);
  db.exec(f.connectorMigration);
  cleanup.push(() => {
    db.close();
    rmSync(dir, { recursive: true });
  });
  let service = f.open(db);

  const restart = () => {
    db.close();
    db = new Database(file);
    service = f.open(db);

    return service;
  };

  return {
    ...f,
    service,
    restart,
    get db() {
      return db;
    },
  };
}

it("denies replies to a different workspace of the same owner", async () => {
  const f = fixture();
  const replyId = f.service.seed();

  const ctx = {
    ...f.context,
    experimental_humanActionContext: {
      ...f.context.experimental_humanActionContext!,
      ownerKey: "other",
    },
  };

  await expect(async () =>
    f.service.handlers.bot_reply_read({ replyId }, ctx),
  ).rejects.toThrow();
  await expect(async () =>
    f.service.handlers.bot_reply_diagnostics({ replyId }, ctx),
  ).rejects.toThrow();
  expect(f.calls).toEqual([]);
});

type Service = ReturnType<typeof fixture>["service"];

async function approve(service: Service, replyId: string) {
  const view = await service.read(replyId);

  return service.change({
    action: "approve",
    replyId,
    version: view.version,
    digest: view.review!.digest,
  });
}

async function send(service: Service, replyId: string) {
  const view = await service.read(replyId);

  return service.change({
    action: "send",
    replyId,
    version: view.version,
    digest: view.review?.digest ?? "c".repeat(64),
  });
}

describe("connector receipts", () => {
  it("acknowledges a durable reference only once across transports and admits it once after restart", () => {
    const f = fixture();
    const id = f.service.stage(f.event);
    const after = f.restart();
    expect(after.stage(f.event)).toBe(id);
    expect(after.stage({ ...f.event, eventId: "poll" })).toBe(id);
    expect(() => after.stage({ ...f.event, digest: "f".repeat(64) })).toThrow(
      "conflict",
    );
    expect(() => after.stage({ ...f.event, reference: "" })).toThrow();
    expect(() =>
      after.stage({ ...f.event, rootId: "different-thread" }),
    ).toThrow("conflict");
    expect(() =>
      after.stage({ ...f.event, reference: "different-message" }),
    ).toThrow("conflict");
    expect(() =>
      after.stage({ ...f.event, installationId: "other" }),
    ).toThrow();
    expect(f.starts).toEqual([]);
    const [request] = after.pending();
    expect(after.dispatch(request!)).toBe("admitted");
    expect(f.restart().dispatch(request!)).toBe("admitted");
    expect(f.starts).toEqual([request]);
  });

  it.each([
    "disconnect",
    "pause",
    "ambiguous",
    "reassign",
    "revoke",
    "actor",
    "closed",
    "unavailable",
    "expired",
  ])("holds a staged request on %s", (reason) => {
    const f = fixture();
    f.service.stage(f.event);
    const [id] = f.service.pending();

    switch (reason) {
      case "disconnect":
        f.current.status = "disconnected";
        expect(f.service.dispatch(id!)).toBe("held");
        f.current.status = "ready";
        f.route.connectionRevision = "new";
        f.current.kinds = [];
        break;
      case "pause":
        f.current.status = "paused";
        break;
      case "ambiguous":
        f.routes.push(f.current);
        break;
      case "reassign":
        f.route.generation++;
        break;
      case "revoke":
        f.revoked.add("read");
        break;
      case "actor":
        f.route.actorId = "other";
        break;
      case "closed":
        f.current.conversation = "other";
        break;
      case "unavailable":
        f.current.execution = "unavailable";
        break;
      case "expired":
        f.advance(800);
        break;
    }

    expect(f.restart().dispatch(id!)).toBe("held");
    expect(f.starts).toEqual([]);
    expect(f.calls).toEqual([]);
  });

  it("keeps explicitly selected routes independent on the same installation", async () => {
    const f = fixture();
    const other = structuredClone(f.current);
    other.route.assignmentId = "second";
    other.route.profileId = "triage";
    other.route.projectId = "mobile";
    other.route.intake.id = "other-read";
    other.destination!.grant.id = "other-send";
    f.routes.push(other);
    expect(() => f.service.stage(f.event)).toThrow();
    f.access.verifiedInstallation = () => ({
      routes: [f.route, other.route],
      selection: "reviewed-list",
    });
    f.service.stage(f.event);
    f.revoked.add("read");
    const [first, second] = f.service.pending();
    expect(f.service.dispatch(first!)).toBe("held");
    expect(f.service.dispatch(second!)).toBe("admitted");
    const reply = f.service.draft(second!, "private");
    expect((await f.service.read(reply)).route.projectId).toBe("mobile");
    other.route.actorId = "another";
    expect(() => f.service.read(reply)).toThrow("unavailable");
    expect(f.starts).toEqual([second]);
  });

  it.each(["github", "linear", "webhook"] as const)(
    "never publishes a %s message",
    async (connector) => {
      const f = fixture();
      f.event.connector = connector;
      f.route.intake.operation = connector + ".events.receive";

      if (connector === "webhook") expect(() => f.service.seed()).toThrow();
      else {
        const reply = f.service.seed();
        expect((await f.service.read(reply)).review).toBeNull();
        await expect(
          f.service.change({
            action: "approve",
            replyId: reply,
            version: 1,
            digest: "a".repeat(64),
          }),
        ).rejects.toThrow();
      }

      expect(f.calls).toEqual([]);
    },
  );
});

describe("logical reply", () => {
  it("keeps a private draft if the sender is not installed and rejects noninteractive review", async () => {
    const f = fixture();
    const id = f.service.seed();
    const view = await f.service.read(id);

    const input = {
      action: "approve",
      replyId: id,
      version: view.version,
      digest: view.review!.digest,
    } as const;

    for (const context of [
      { ...f.context, experimental_humanActionContext: null },
      { ...f.context, callerSurface: "agent" as const },
      {
        ...f.context,
        experimental_caller: {
          kind: "plugin" as const,
          pluginId: "automations",
        },
      },
      {
        ...f.context,
        experimental_callerUser: { userId: "other", role: "owner" as const },
      },
    ])
      await expect(
        f.service.handlers.bot_reply_change(input, context),
      ).rejects.toThrow();
    delete f.access.send;
    const after = f.restart();
    expect(await after.read(id)).toMatchObject({
      hold: "unavailable",
      review: null,
      body: view.body,
    });
    await expect(after.change(input)).rejects.toThrow();
    expect(f.calls).toEqual([]);
  });

  it("retires the reviewed revision when a draft is edited before dispatch", async () => {
    const f = fixture();
    const replyId = f.service.seed();
    const approved = await approve(f.service, replyId);

    const edit = await f.service.change({
      action: "save",
      replyId,
      version: approved.version,
      body: "different text",
    });

    expect(edit.delivery.phase).toBe("draft");
    await expect(
      f.service.change({
        action: "send",
        replyId,
        version: edit.version,
        digest: approved.review!.digest,
      }),
    ).rejects.toThrow();
    await approve(f.service, replyId);
    f.access.send = async (attempt, authorize) => {
      authorize();
      f.calls.push(attempt);

      return f.evidence(0, "delivered");
    };

    expect((await send(f.service, replyId)).delivery.phase).toBe("delivered");
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.intent.body).toBe("different text");
  });
  it("disconnects only the reviewed assignment and withdraws its unsent approval", async () => {
    const f = fixture();
    const id = f.service.seed();
    await approve(f.service, id);

    for (const grant of [f.route.intake, f.target.grant]) {
      f.revoked.add(grant.id);
      f.service.withdraw(grant.id);
    }

    expect(f.revoked).toEqual(new Set(["read", "send"]));
    expect(f.stops).toEqual(f.starts);
    expect((await f.restart().read(id)).delivery.phase).toBe("draft");
    expect(f.calls).toEqual([]);
  });

  it("requires authoritative reconciliation after contradictory callbacks", async () => {
    const f = fixture();
    const id = f.service.seed();
    await approve(f.service, id);
    await send(f.service, id);
    f.service.settle(id, f.evidence(0, "known-failure"));
    f.service.settle(id, f.evidence(0, "delivered"));
    f.service.settle(id, f.evidence(0, "known-failure"));
    const held = await f.service.read(id);
    expect(held.delivery).toMatchObject({
      phase: "uncertain",
      reason: "conflict",
    });
    await expect(send(f.service, id)).rejects.toThrow();
    f.outcomes.push(f.evidence(0, "delivered"));
    await f.service.change({
      action: "check",
      replyId: id,
      version: held.version,
    });
    expect((await f.restart().read(id)).delivery.phase).toBe("delivered");
    expect(f.calls).toHaveLength(1);
  });
  it.each(["delivered", "known-failure"] as const)(
    "ignores late evidence and accepts only %s for the held attempt",
    async (outcome) => {
      const f = fixture();
      const replyId = f.service.seed();
      const review = await approve(f.service, replyId);
      expect(f.calls).toHaveLength(0);
      f.access.send = async (attempt, authorize) => {
        authorize();
        f.calls.push(attempt);

        if (f.calls.length === 1) return f.evidence(0, "known-failure");
        throw new Error("provider unreachable");
      };

      const rejection = await send(f.service, replyId);
      expect(rejection.retry).toBe(true);
      expect(rejection.delivery).toMatchObject({
        phase: "known-failure",
        receipt: "receipt-0",
      });
      expect((await send(f.service, replyId)).delivery.phase).toBe("uncertain");
      const after = f.restart();

      for (const result of ["known-failure", "delivered"] as const) {
        after.settle(replyId, f.evidence(0, result));
        await expect(send(after, replyId)).rejects.toThrow();
      }

      const held = await after.read(replyId);
      expect(held.delivery).toMatchObject({
        phase: "uncertain",
        attempt: { key: { number: 2 } },
      });
      expect(f.calls).toHaveLength(2);
      expect(f.calls[0]!.key.attemptId).not.toBe(f.calls[1]!.key.attemptId);
      expect(f.calls[1]!.intent).toEqual(f.calls[0]!.intent);
      expect(f.calls[1]!.intent).toMatchObject({
        body: review.body,
        destination: f.target,
      });
      f.outcomes.push(f.evidence(1, outcome));

      const checked = await after.change({
        action: "check",
        replyId,
        version: held.version,
      });

      expect(checked.delivery.phase).toBe(outcome);

      if (outcome === "delivered") {
        after.settle(replyId, f.evidence(1, "known-failure"));
        await expect(send(after, replyId)).rejects.toThrow();
        expect((await f.restart().read(replyId)).delivery.phase).toBe(
          "delivered",
        );
        expect(f.calls).toHaveLength(2);
      } else {
        await Promise.allSettled([send(after, replyId), send(after, replyId)]);
        expect(f.calls).toHaveLength(3);
        expect(f.calls[2]!.key.number).toBe(3);
      }
    },
  );

  it("holds the original destination and exact approved body across edits, replacement and ambiguous evidence", async () => {
    const f = fixture();
    const replyId = f.service.seed();
    const original = await approve(f.service, replyId);
    const lost = await send(f.service, replyId);
    f.service.close();
    const service = f.restart();
    expect(service.stage(f.event)).toBe(
      service.stage({ ...f.event, eventId: "retry" }),
    );
    expect(service.draft(f.starts[0]!, "other")).toBe(replyId);

    const edit = await service.change({
      action: "save",
      replyId,
      version: lost.version,
      body: "changed",
    });

    f.target.recipient = "elsewhere";
    f.route.connectionRevision = "new";
    await expect(
      service.change({
        action: "approve",
        replyId,
        version: edit.version,
        digest: original.review!.digest,
      }),
    ).rejects.toThrow();
    await expect(send(service, replyId)).rejects.toThrow();
    const attempt = f.calls[0]!;

    for (const key of [
      { ...attempt.key, connectionRevision: "new" },
      { ...attempt.key, intentDigest: "b".repeat(64) },
      { ...attempt.key, attemptId: crypto.randomUUID() },
      { ...attempt.key, replyId: crypto.randomUUID() },
    ])
      service.settle(replyId, {
        outcome: "known-failure",
        key,
        receipt: "other",
      });
    service.settle(replyId, { outcome: "conflict" });
    const held = await service.read(replyId);
    expect(held.delivery).toMatchObject({
      phase: "uncertain",
      attempt: {
        intent: {
          body: original.body,
          destination: { recipient: "#releases" },
        },
      },
    });
    expect(held.body).toBe("changed");
    expect(
      await service.handlers.bot_reply_diagnostics({ replyId }, f.context),
    ).toEqual({ stage: "uncertain", correlationId: replyId, attempts: 1 });
    f.outcomes.push(f.evidence(0, "delivered"));
    expect(
      (
        await service.change({
          action: "check",
          replyId,
          version: held.version,
        })
      ).delivery.phase,
    ).toBe("delivered");
    expect(f.calls).toHaveLength(1);
  });

  it("records sending before the provider call, fences replacement and recovers after interruption", async () => {
    const f = fixture();
    const replyId = f.service.seed();
    const approved = await approve(f.service, replyId);
    let finish!: (evidence: DeliveryEvidence) => void;
    f.access.send = (attempt, authorize) => {
      authorize();
      f.calls.push(attempt);

      return new Promise((resolve) => {
        finish = resolve;
      });
    };

    const first = f.service.change({
      action: "send",
      version: approved.version,
      replyId,
      digest: approved.review!.digest,
    });

    expect((await f.service.read(replyId)).delivery.phase).toBe("sending");
    await expect(send(f.service, replyId)).rejects.toThrow();
    f.host.ready = false;
    expect(() => f.service.stage(f.event)).toThrow();
    f.service.close();
    finish(f.evidence(0, "delivered"));
    await expect(first).rejects.toThrow("unavailable");
    expect(() => f.service.read(replyId)).toThrow("unavailable");
    const after = f.restart();
    expect((await after.read(replyId)).delivery.phase).toBe("uncertain");
    f.host.ready = true;
    await expect(send(after, replyId)).rejects.toThrow();
    expect(f.calls).toHaveLength(1);
  });

  it.each([
    "revoked",
    "one-time",
    "no-route",
    "paused",
    "audience",
    "destination",
    "sender",
    "expiry",
    "session",
    "inactive",
    "revision",
  ])("withdraws sending on %s", async (reason) => {
    const f = fixture();
    const replyId = f.service.seed();
    await approve(f.service, replyId);

    switch (reason) {
      case "no-route":
        f.current.execution = "unavailable";
        break;
      case "one-time": {
        const resolve = f.access.liveGrant;
        f.access.liveGrant = (id) => ({ ...resolve(id)!, duration: "once" });
        break;
      }

      case "revoked":
        f.revoked.add("send");
        break;
      case "paused":
        f.current.status = "paused";
        break;
      case "audience":
        f.target.audience = "public";
        break;
      case "destination":
        f.target.thread = "other";
        break;
      case "sender":
        f.target.sender = "different";
        break;
      case "expiry":
        f.advance(700);
        break;
      case "session":
        f.advance(2000);
        break;
      case "inactive":
        f.host.ready = false;
        break;
      case "revision":
        f.route.assignmentRevision++;
        break;
    }

    await expect(send(f.restart(), replyId)).rejects.toThrow();
    expect(f.calls).toEqual([]);
  });

  it("rechecks revocation at the exact handoff, even after preparing an attempt", async () => {
    const f = fixture();
    const replyId = f.service.seed();
    await approve(f.service, replyId);
    f.access.send = async (attempt, authorize) => {
      f.revoked.add("read");
      authorize();
      f.calls.push(attempt);

      return f.evidence(0, "delivered");
    };

    expect((await send(f.service, replyId)).delivery.phase).toBe("uncertain");
    expect(f.calls).toHaveLength(0);
  });

  it("rejects stale reviews and cancels an approved reply before handoff", async () => {
    const f = fixture();
    const replyId = f.service.seed();
    const initial = await f.service.read(replyId);

    const draft = await f.service.change({
      replyId,
      action: "save",
      version: initial.version,
      body: "Edit",
    });

    await expect(
      f.service.change({
        action: "approve",
        replyId,
        version: draft.version,
        digest: initial.review!.digest,
      }),
    ).rejects.toThrow();
    const approved = await approve(f.service, replyId);
    expect(
      (
        await f.service.change({
          replyId,
          action: "stop",
          version: approved.version,
        })
      ).delivery.phase,
    ).toBe("cancelled");
    expect(f.stops).toEqual(f.starts);
    await expect(send(f.service, replyId)).rejects.toThrow();
    expect(f.calls).toEqual([]);
  });
});
