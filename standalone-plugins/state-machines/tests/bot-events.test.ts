import { z } from "zod";
import { createHmac } from "node:crypto";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { describe, expect, it } from "vitest";
import { WorkflowWebhook } from "../../sentry/src/workflow-webhook.js";
import { owner, scope, eventFixture } from "../../../plugins/automations/src/bot-event-fixture.js";
import { caller, machineEventFixture as fixture } from "./bot-wait-fixture.js";

describe("subscription acceptance uses the State Machines commit clock", () => {
  it("uses the deadline when the rule and subscription expire on the same tick", async () => {
    const f = await fixture();
    f.patch.expiresAt = f.deadline;
    f.enable();
    f.host.advance(10);
    await f.events.sweep();
    f.restart();
    await f.events.sweep();
    expect(f.view().decision).toEqual({ kind: "expired", at: f.deadline });
    expect(f.decisions()).toHaveLength(1);
    expect(f.actions).toEqual([]);
  });

  it("reconciles an unconfirmed event before the timer without dropping the receipt", async () => {
    const f = await fixture();
    f.enable();
    const transition = f.sources.transition;
    f.sources.transition = async (binding, event) => {
      const result = await transition(binding, event);

      if (event.kind === "accept") return { kind: "pending" };

      return result;
    };

    f.host.advance(9);
    await f.events.sweep();
    f.restart();
    f.sources.transition = transition;
    f.host.advance(10);
    await f.events.sweep();
    await f.events.sweep();
    expect(f.view().decision).toMatchObject({ kind: "accepted", at: f.deadline - 1 });
    expect(f.rows()).toMatchObject([{ phase: "done" }]);
    expect(f.actions).toEqual(["diagnose"]);
    expect(f.decisions()).toHaveLength(1);
  });

  it.each(["time", "digest"])("never dispatches a mismatched acceptance %s", async (field) => {
    const f = await fixture();
    f.enable();
    const transition = f.sources.transition;
    f.sources.transition = async (binding, event) => {
      const result = await transition(binding, event);

      if (result.kind === "accepted")
        return field === "time"
          ? { ...result, at: binding.deadline }
          : { ...result, digest: "f".repeat(64) };

      return result;
    };

    f.host.advance(9);
    await f.events.sweep();
    expect(f.actions).toEqual([]);
    expect(f.view().decision).toBeNull();
    f.restart();
    f.host.advance(2);
    f.sources.transition = transition;
    await f.events.sweep();
    expect(f.view().decision).toMatchObject({ kind: "accepted", at: f.deadline - 1 });
    expect(f.actions).toEqual(["diagnose"]);
  });

  it("lists only unclaimed waits for the reviewed owner and project", async () => {
    const f = await fixture();

    const list = (projectId: string) =>
      f.intake.callRpc("sm_bot_choices", { principal: "local-owner", projectId }, caller);

    expect(await list("other")).toEqual([]);
    expect(await list("project")).toEqual([
      expect.objectContaining({ subscriptionId: f.patch.wait!.subscriptionId }),
    ]);
    f.enable();
    await f.events.sweep();
    expect(await list("project")).toEqual([]);
  });

  it("refuses a generic caller or another home before recording a wait", async () => {
    const f = await fixture();

    const binding = {
      ...f.patch.wait!,
      principal: "local-owner",
      projectId: "project",
      intent: "a".repeat(64),
    };

    const request = { binding, event: { kind: "tick" } };
    await expect(f.intake.callRpc("sm_bot_wait", request)).rejects.toThrow(/Automations/);
    await expect(
      f.intake.callRpc(
        "sm_bot_wait",
        { ...request, binding: { ...binding, threadId: "other" } },
        caller,
      ),
    ).rejects.toThrow(/home/);
    await expect(
      f.intake.callRpc(
        "sm_bot_wait",
        { ...request, binding: { ...binding, eventType: "person.approved" } },
        caller,
      ),
    ).rejects.toThrow(/person/);
    expect(f.decisions()).toHaveLength(0);
  });

  it("does not start a condition at the wait deadline", async () => {
    const f = await fixture();
    f.patch.condition = {
      family: "file",
      target: "host:/done",
      grant: { id: "read", revision: 1 },
      revision: 1,
    };
    f.enable();
    let reads = 0;
    f.sources.check = async () => {
      reads++;

      return "met";
    };

    f.host.advance(10);
    await f.events.sweep();
    expect(reads).toBe(0);
    expect(f.view().decision).toMatchObject({ kind: "expired" });
    expect(f.actions).toEqual([]);
  });

  it("closes on a timer before a late failure and never changes the winner", async () => {
    const f = await fixture();
    f.enable();
    const observe = f.owners.observe;
    f.owners.observe = async () => ({ kind: "incomplete" });
    f.host.advance(10);
    await f.events.sweep();
    f.restart();
    f.owners.observe = observe;
    await f.events.sweep();
    expect(f.view().decision).toMatchObject({ kind: "expired" });
    expect(f.actions).toEqual([]);
  });
  it("keeps a missing plugin visible and a revoked wait closed", async () => {
    const f = await fixture();
    f.enable();
    const transition = f.sources.transition;
    f.sources.transition = async () => {
      throw new Error("plugin offline");
    };

    f.host.advance(2);
    await f.events.sweep();
    expect(f.view().status).toMatch(/unavailable/);
    f.owners.verify = () => "revoked";
    f.sources.transition = transition;
    await f.events.sweep();
    expect(f.view().decision?.kind).toBe("closed");
    expect(f.actions).toEqual([]);
  });
});

describe("Bot subscription recovery", () => {
  it("accepts a wait while another occurrence owns the action and dispatches it after settlement", async () => {
    const f = await fixture();
    const wait = f.patch.wait;
    f.patch.wait = null;
    f.enable();
    f.patch.wait = wait;
    const second = { ...scope, triggerId: "waiting" };
    f.enable("investigate", second);
    const start = f.owners.start;
    const launches: string[] = [];
    f.owners.start = async (input, current) => {
      launches.push(input.policy.triggerId);

      return launches.length === 1 ? { kind: "active" } : start(input, current);
    };

    f.host.advance(9);
    await f.events.sweep();
    expect(f.view(second).decision).toMatchObject({
      kind: "accepted",
      at: f.deadline - 1,
    });
    expect(launches).toEqual(["web"]);
    f.restart();
    f.host.advance(2);
    f.owners.lookup = async () => ({ kind: "report", reportId: "settled" });
    await f.events.sweep();
    await f.events.sweep();
    expect(launches).toEqual(["web", "waiting"]);
    expect(f.rows()).toMatchObject([{ phase: "done" }, { phase: "done" }]);
  });

  it("keeps the previous winner if the same receipt returns with changed content", async () => {
    const f = await fixture();
    const transition = f.sources.transition;
    let retry: (() => ReturnType<typeof transition>) | undefined;
    f.sources.transition = async (binding, e) => {
      if (e.kind === "accept") retry = () => transition(binding, { ...e, digest: "f".repeat(64) });

      return transition(binding, e);
    };

    f.enable();
    f.host.advance(5);
    await f.events.sweep();
    f.restart();
    await expect(retry?.()).rejects.toThrow(/changed/);
    expect(f.actions).toEqual(["diagnose"]);
    expect(f.decisions()).toHaveLength(1);
  });

  it("fences an edited subscription and a changed grant during an asynchronous condition", async () => {
    const f = await fixture();
    f.patch.condition = {
      family: "host",
      target: "host",
      revision: 1,
      grant: { id: "check", revision: 1 },
    };
    f.enable();
    f.host.advance(2);
    f.sources.check = async (receipt, c, expires) => {
      expect(f.events.conditionAllowed(receipt, c, expires)).toBe(true);
      expect(f.events.conditionAllowed(receipt, { ...c, revision: 2 }, expires)).toBe(false);
      f.events.handle({ ...scope, command: { kind: "pause", revision: 1 } }, owner);
      expect(f.events.conditionAllowed(receipt, c, expires)).toBe(false);

      return "met";
    };

    await f.events.sweep();
    expect(f.actions).toEqual([]);
    expect(f.view().decision?.kind).toBe("closed");
    expect(f.rows()).toMatchObject([{ phase: "closed" }]);
  });

  it("never dispatches the signed Sentry wake itself or consumes a partial issue scan", async () => {
    const f = eventFixture();
    const host = createFakePluginHost({ pluginId: "sentry" });

    try {
      const filter = {
        kind: "sentry",
        organization: "org",
        projectId: "42",
      } as const;

      f.patch.filter = filter;
      f.enable("notify");
      f.host.advance(4);

      const issue = {
        ...filter,
        id: "7",
        lastSeen: new Date(1000002).toISOString(),
        status: "unresolved",
        substatus: "new",
        level: "error",
      };

      const scan = {
        kind: "issues" as const,
        connection: "app",
        accountRevision: "account",
      };

      const receiver = () =>
        new WorkflowWebhook(
          host.api,
          async () => "fixture",
          async () => {},
        );

      let webhook = receiver();
      webhook.registerBotWake();
      await expect(
        host.harness.behavior.callRpc("bot_project_wake", { projectId: "42" }),
      ).rejects.toThrow(/Automations/);
      f.sources.wake = (projectId) =>
        host.harness.behavior.callRpcParsed(
          "bot_project_wake",
          { projectId },
          { ...caller, schema: z.string().nullable() },
        );

      const send = async (id: string, issueId: string) => {
        const body = JSON.stringify({
          action: "created",
          data: { issue: { id: issueId, project: { id: "42" } } },
        });

        const response = await webhook.receive(
          new Request("http://localhost/webhook", {
            method: "POST",
            body,
            headers: {
              "request-id": id,
              "sentry-hook-signature": createHmac("sha256", "fixture").update(body).digest("hex"),
            },
          }),
        );

        await webhook.drain();

        return response.status;
      };

      expect(await send("one", "1")).toBe(202);
      f.owners.observe = async () => ({ kind: "incomplete" });
      await f.events.sweep();
      expect(f.rows()).toHaveLength(0);
      expect(f.view().lastRevision).toBeNull();
      f.restart();
      webhook = receiver();
      expect(await send("one", "2")).toBe(409);
      expect(await send("alias", "1")).toBe(202);
      expect(await send("alias", "2")).toBe(409);
      f.owners.observe = async () => ({ ...scan, issues: [issue] });
      await f.events.sweep();
      expect(await send("two", "2")).toBe(202);
      await f.events.sweep();
      expect(f.rows()).toMatchObject([{ phase: "done", detail: expect.stringMatching(/finding/) }]);
      const cursor = f.view().lastRevision;
      f.owners.observe = async () => ({
        ...scan,
        issues: [{ ...issue, level: "fatal" }],
      });
      expect(await send("three", "3")).toBe(202);
      await f.events.sweep();
      expect(f.view().status).toMatch(/conflict/i);
      expect(f.view().lastRevision).toBe(cursor);
      expect(f.rows()).toHaveLength(1);
      expect(f.view().enabledAt).toBeNull();
      f.enable("notify");
      f.host.advance(4);
      f.owners.observe = async () => ({
        ...scan,
        issues: [{ ...issue, lastSeen: new Date(1000006).toISOString() }],
      });
      expect(await send("four", "4")).toBe(202);
      await f.events.sweep();
      expect(f.view().lastRevision).not.toBe(cursor);
      expect(f.rows()).toMatchObject([{ phase: "done" }, { phase: "done" }]);
      expect(f.actions).toEqual([]);
    } finally {
      await host.harness.lifecycle.dispose();
    }
  });
});
