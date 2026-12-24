import { describe, expect, it, vi } from "vitest";
import {
  createAutomation,
  claimAutomationScheduledRun,
  listAutomationRuns,
} from "./data.js";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { createBotEvents, type Effect } from "./bot-events.js";
import { installAutomations } from "./server.js";
import { event, owner, scope, eventFixture } from "./bot-event-fixture.js";

describe("reviewed bot events", () => {
  it("binds the owner workspace and preserves zero-valued status check identifiers", async () => {
    const f = eventFixture();
    f.patch.workspaceId = "another";
    expect(() => f.enable()).toThrow(/scope/);
    f.patch.workspaceId = "workspace";
    f.enable("notify");

    const wrongWorkspace = {
      ...owner.experimental_humanActionContext!,
      ownerKey: "other",
    };

    expect(() =>
      f.events.handle(
        { ...scope, command: { kind: "pause", revision: 1 } },
        { ...owner, experimental_humanActionContext: wrongWorkspace },
      ),
    ).toThrow(/changed/);
    f.host.advance(1);
    f.owners.observe = async () => ({
      kind: "complete",
      events: [
        { ...event, provider: "status", checkId: 0, runId: 0, attempt: 0 },
      ],
    });
    await f.events.sweep();
    f.restart();
    await f.events.sweep();
    expect(f.rows()).toMatchObject([{ phase: "done" }]);
    expect(f.view().lastReceipt?.event).toMatchObject({
      provider: "status",
      checkId: 0,
      attempt: 0,
    });
    expect(f.actions).toEqual([]);
  });

  it.each(["notify", "investigate"] as const)(
    "recovers a reviewed %s rule and authorizes only the live private attempt",
    async (mode) => {
      const attempts: boolean[] = [];
      const after: Array<() => boolean> = [];
      const f = eventFixture();
      let host = createFakePluginHost({ pluginId: "automations" });
      const occurredAt = Date.now();
      f.patch.expiresAt = occurredAt + 60000;
      f.owners.observe = async () => ({
        kind: "complete",
        events: [{ ...event, occurredAt }],
      });

      const register = (api: typeof host.api) => {
        return installAutomations(api, (current) => {
          expect(current("not-issued")).toBeNull();

          return {
            ...f.owners,
            start: (input, check) => {
              const live = current(input.reference.requestId);
              after.push(() => current(input.reference.requestId) === null);
              attempts.push(
                live?.reference.requestId === input.reference.requestId &&
                  live?.policy.workspaceId === input.policy.workspaceId,
              );

              return f.owners.start(input, check);
            },
          };
        });
      };

      try {
        await register(host.api);

        const review = createBotEvents(
          host.api.storage.database(),
          f.owners,
          f.sources,
          f.host.time,
        );

        const view = review.handle(
          { ...scope, command: { kind: "view" } },
          owner,
        );

        const digest = view.choices.find((c) => c.level === mode)!.digest!;
        review.handle(
          {
            ...scope,
            command: { kind: "enable", level: mode, revision: 0, digest },
          },
          owner,
        );

        host = await host.harness.lifecycle.reload(register);
        await expect(
          host.harness.behavior.callRpc("bot_event_rule", {
            ...scope,
            command: { kind: "view" },
          }),
        ).rejects.toThrow(/interactive owner/);
        const service = host.harness.behavior.runService("bot-event-sweep");

        const receipts = host.api.storage
          .database()
          .prepare("SELECT phase,detail FROM bot_event_receipts");

        await vi.waitFor(() =>
          expect(receipts.all()).toMatchObject([
            {
              phase: "done",
              detail: expect.stringMatching(
                mode === "notify" ? /finding/ : /report/,
              ),
            },
          ]),
        );
        service.controller.abort();
        await service.done;
        expect(f.actions).toEqual(mode === "notify" ? [] : ["diagnose"]);
        expect(attempts).toEqual(mode === "notify" ? [] : [true]);
        expect(after.map((read) => read())).toEqual(
          mode === "notify" ? [] : [true],
        );
      } finally {
        await host.harness.lifecycle.dispose();
      }
    },
  );

  it("stops a queued receipt when a revision returns with conflicting content", async () => {
    const f = eventFixture();
    f.patch.condition = {
      family: "host",
      target: "host",
      revision: 1,
      grant: { id: "read", revision: 1 },
    };
    f.enable();
    f.host.advance(5);
    f.sources.check = async () => "unavailable";
    await f.events.sweep();
    expect(f.rows()).toMatchObject([{ phase: "staged" }]);
    f.restart();
    f.owners.observe = async () => ({
      kind: "complete",
      events: [{ ...event, conclusion: "timed_out" }],
    });
    f.sources.check = async () => "met";
    await f.events.sweep();
    expect(f.actions).toEqual([]);
    expect(f.rows()).toMatchObject([{ phase: "closed" }]);
    expect(f.view().status).toMatch(/conflict/i);
  });

  it("keeps a scheduled slot independent of a matching event on the same action", async () => {
    const f = eventFixture();
    const id = "review";
    const now = event.occurredAt;
    createAutomation(f.database, {
      id,
      projectId: scope.projectId,
      name: "Scheduled check",
      enabled: true,
      trigger: { triggerType: "schedule", cron: "* * * * *", timezone: "UTC" },
      runMode: "agent",
      execution: {
        mode: "agent",
        prompt: "Schedule only",
        providerId: "codex",
        model: "gpt-5",
        reasoningLevel: "medium",
        permissionMode: "accept-edits",
        environment: { type: "project-default" },
      },
      origin: "human",
      createdByThreadId: null,
      nextRunAt: now,
    });
    f.enable("notify");
    f.host.advance(1);

    const claim = () =>
      claimAutomationScheduledRun(f.database, {
        automationId: id,
        expectedNextRunAt: now,
        newNextRunAt: now + 60000,
        now,
      });

    expect(claim().advanced).toBe(true);
    await f.events.sweep();
    f.restart();
    expect(claim().advanced).toBe(false);
    await f.events.sweep();
    expect(
      listAutomationRuns(f.database, { automationId: id, limit: 10 }),
    ).toHaveLength(1);
    expect(f.rows()).toMatchObject([{ phase: "done" }]);
    expect(f.actions).toEqual([]);
  });
  it("does not start if the attempt changes just before handoff", async () => {
    const f = eventFixture();
    f.enable();
    const start = f.owners.start;
    f.owners.start = async (input, current) => {
      f.owners.verify = () => "changed";

      return start(input, current);
    };

    f.host.advance(1);
    await f.events.sweep();
    expect(f.actions).toEqual([]);
    expect(f.rows()).toMatchObject([{ phase: "held" }]);
  });

  it("rejects a stale source read after a new revision replaces the rule", async () => {
    const f = eventFixture();
    f.enable();
    f.host.advance(1);
    f.owners.observe = async () => {
      f.enable("notify");

      return { kind: "complete", events: [event] };
    };

    await f.events.sweep();
    expect(f.view().revision).toBe(2);
    expect(f.rows()).toEqual([]);
    expect(f.actions).toEqual([]);
  });

  it.each(["notify", "investigate", "fix"] as const)(
    "limits %s to the reviewed private effect",
    async (level) => {
      const f = eventFixture();
      expect(f.view().enabledAt).toBeNull();
      f.enable(level);
      f.host.advance(2);
      await f.events.sweep();
      f.restart();
      await f.events.sweep();
      expect(f.actions).toEqual(
        level === "notify" ? [] : [level === "fix" ? "fix" : "diagnose"],
      );
      expect(f.rows()).toMatchObject([
        {
          phase: "done",
          detail: expect.stringMatching(
            level === "fix"
              ? /patch/
              : level === "notify"
                ? /finding/
                : /report/,
          ),
        },
      ]);
    },
  );

  it("keeps the previous revision when a stronger response is held or stale", async () => {
    const f = eventFixture();
    const v = f.enable("notify");

    const command = {
      kind: "enable",
      level: "fix",
      revision: v.revision,
      digest: v.choices.find((c) => c.level === "fix")!.digest!,
    } as const;

    expect(() =>
      f.events.handle(
        { ...scope, command },
        { ...owner, callerSurface: "agent" },
      ),
    ).toThrow(/owner admin/);
    f.patch.edit = null;
    expect(() => f.events.handle({ ...scope, command }, owner)).toThrow(
      /Grant/,
    );
    expect(f.view().effective?.level).toBe("notify");
    expect(
      f.view().choices.find((c) => c.level === "draft")?.digest,
    ).toBeNull();
    f.patch.accountRevision = "replacement";
    expect(() =>
      f.events.handle(
        { ...scope, command: { ...command, level: "notify" } },
        owner,
      ),
    ).toThrow(/scope/);
    expect(f.view().revision).toBe(1);
  });

  it("invalidates an outstanding replacement preview when the owner pauses", () => {
    const f = eventFixture();
    const v = f.enable("notify");
    const digest = v.choices.find((c) => c.level === "investigate")!.digest!;
    f.events.handle(
      { ...scope, command: { kind: "pause", revision: v.revision } },
      owner,
    );
    expect(() =>
      f.events.handle(
        {
          ...scope,
          command: {
            kind: "enable",
            level: "investigate",
            revision: v.revision,
            digest,
          },
        },
        owner,
      ),
    ).toThrow(/reviewed scope/);
    expect(f.view().enabledAt).toBeNull();
    expect(f.enable().revision).toBe(2);
  });

  it("rejects initial imports, changed heads, wrong filters and expired events", async () => {
    const f = eventFixture();
    f.enable();
    f.owners.observe = async () => ({
      kind: "complete",
      events: [
        { ...event, occurredAt: 1000000 },
        { ...event, head: "b".repeat(40) },
        { ...event, name: "other" },
        { ...event, ready: false },
        { ...event, conclusion: "success" },
      ],
    });
    f.host.advance(2);
    await f.events.sweep();
    expect(f.rows()).toEqual([]);
    f.host.advance(100000);
    f.owners.observe = async () => ({ kind: "complete", events: [event] });
    await f.events.sweep();
    expect(f.rows()).toMatchObject([{ phase: "expired" }]);
    expect(f.actions).toEqual([]);
  });

  it.each(["false", "failed", "unavailable", "expired"] as const)(
    "a %s condition does not dispatch",
    async (state) => {
      const f = eventFixture();
      f.patch.condition = {
        family: "file",
        target: "host:/done",
        revision: 1,
        grant: { id: "read", revision: 1 },
      };
      f.sources.check = async () => state;
      f.enable();
      f.host.advance(2);
      await f.events.sweep();
      expect(f.actions).toEqual([]);
      expect(f.view().status).toContain(state);
      f.sources.check = async () => "met";
      f.restart();
      await f.events.sweep();
      expect(f.actions.length).toBe(state === "unavailable" ? 1 : 0);
    },
  );

  it("uses one receipt per trigger, preserves distinct IDs in order, and reconciles uncertain starts", async () => {
    const f = eventFixture();
    f.enable();
    f.enable("notify", { ...scope, triggerId: "second" });
    f.host.advance(4);
    f.owners.observe = async () => ({
      kind: "complete",
      events: [
        event,
        { ...event, revision: "next", attempt: 3, occurredAt: 1000003 },
      ],
    });
    const started: string[] = [];
    f.owners.start = async ({ reference }) => {
      started.push(reference.requestId);
      throw new Error("reply lost");
    };

    f.owners.lookup = async ({ reference }) => ({
      kind: "report",
      reportId: reference.requestId,
    });
    await Promise.all([f.events.sweep(), f.events.sweep()]);
    f.restart();
    await f.events.sweep();
    expect(started).toHaveLength(1);
    expect(started[0]).toMatch(
      /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/,
    );
    expect(
      f.database
        .prepare(
          "SELECT request_id FROM bot_event_receipts WHERE phase='done' AND request_id=?",
        )
        .pluck()
        .get(started[0]),
    ).toBe(started[0]);

    for (let i = 0; i < 5; i++) await f.events.sweep();
    expect(f.rows()).toMatchObject([
      { phase: "done" },
      { phase: "done" },
      { phase: "done" },
      { phase: "done" },
    ]);
    expect(started).toHaveLength(2);
    expect(new Set(started).size).toBe(2);
  });

  it("honors the shared claim and never reissues a manual owner's investigation", async () => {
    const f = eventFixture();
    f.enable();
    f.host.advance(2);

    const claim = vi.fn(async (): Promise<Effect> => ({
      kind: "follow",
    }));

    f.owners.start = claim;
    await f.events.sweep();
    f.restart();
    await f.events.sweep();
    expect(claim).toHaveBeenCalledTimes(1);
    expect(f.rows()).toMatchObject([
      { phase: "done", detail: expect.stringMatching(/existing/) },
    ]);
    expect(f.actions).toEqual([]);
  });
});

describe("Automations and the durable State Machines subscription", () => {
  async function fixture() {
    const { machineEventFixture } = await vi.importActual<{
      machineEventFixture: () => Promise<
        ReturnType<typeof eventFixture> & {
          deadline: number;
          decisions: () => unknown[];
          adapter: { starts: unknown[] };
        }
      >;
    }>(
      new URL(
        "../../../standalone-plugins/state-machines/tests/bot-wait-fixture.ts",
        import.meta.url,
      ).pathname,
    );

    return machineEventFixture();
  }

  it.each([9, 10, 11])(
    "persists one winner at tick %i across restarts",
    async (tick) => {
      const f = await fixture();
      f.enable();
      f.host.advance(tick);
      await f.events.sweep();
      f.host.advance(20);
      f.restart();
      await f.events.sweep();
      await f.events.sweep();
      expect(f.decisions()).toHaveLength(1);
      expect(f.view().decision).toMatchObject({
        kind: tick < 10 ? "accepted" : "expired",
        at: 1000000 + tick,
      });
      expect(f.actions).toEqual(tick < 10 ? ["diagnose"] : []);
      expect(f.rows()).toHaveLength(1);
      expect(f.adapter.starts).toHaveLength(0);
    },
  );

  it("expires a staged event if acceptance reaches equality", async () => {
    const f = await fixture();
    f.enable();
    const transition = f.sources.transition;
    f.sources.transition = (binding, e) => {
      if (e.kind === "accept") f.host.advance(1);

      return transition(binding, e);
    };

    f.host.advance(9);
    await f.events.sweep();
    expect(f.view().decision).toEqual({ kind: "expired", at: f.deadline });
    expect(f.actions).toEqual([]);
  });

  it("preserves acceptance if the reply is lost and the timer runs first after restart", async () => {
    const f = await fixture();
    f.enable();
    f.host.advance(9);
    const transition = f.sources.transition;
    f.sources.transition = async (binding, e) => {
      await transition(binding, e);
      throw new Error("transport lost");
    };

    await f.events.sweep();
    expect(f.actions).toEqual([]);
    f.restart();
    f.host.advance(5);
    f.sources.transition = transition;
    await f.events.sweep();
    expect(f.view().decision).toMatchObject({
      kind: "accepted",
      at: f.deadline - 1,
    });
    expect(f.actions).toEqual(["diagnose"]);
    expect(f.decisions()).toHaveLength(1);
  });

  it("queues overlapping luna.wake and sweep calls in both orders without dropping either", async () => {
    const f = eventFixture();
    f.enable();

    const row = f.database
      .prepare("SELECT key, revision FROM bot_event_rules LIMIT 1")
      .get() as { key: string; revision: number };

    let observeCalls = 0;
    let gate1!: () => void;
    let gate2!: () => void;
    let hold1 = true;
    let hold2 = false;
    const origObserve = f.owners.observe;

    f.owners.observe = async (...args) => {
      observeCalls += 1;

      if (hold1) {
        hold1 = false;
        await new Promise<void>((r) => (gate1 = r));
      } else if (hold2) {
        hold2 = false;
        await new Promise<void>((r) => (gate2 = r));
      }

      return origObserve(...args);
    };

    const unbind = f.events.luna.bind({
      current: () => true,
      recover: async () => {},
      submit: async () => ({ kind: "report", reportId: "r" }),
      settled: async () => {},
    });

    try {
      const sw1 = f.events.sweep();
      await vi.waitFor(() => expect(observeCalls).toBe(1));

      const wk1 = f.events.luna.wake(
        row.key,
        row.revision,
        "attempt-2",
        () => true,
        async () => {},
      );

      gate1();
      await Promise.all([sw1, wk1]);
      expect(observeCalls).toBe(2);

      hold2 = true;

      const wk2 = f.events.luna.wake(
        row.key,
        row.revision,
        "attempt-2",
        () => true,
        async () => {},
      );

      await vi.waitFor(() => expect(observeCalls).toBe(3));
      const sw2 = f.events.sweep();
      gate2();
      await Promise.all([wk2, sw2]);
      expect(observeCalls).toBe(4);
    } finally {
      unbind();
    }
  });

  it("stays active across repeated sweeps while lookup returns active, then completes", async () => {
    const f = eventFixture();
    f.enable("investigate");

    let lookupCalls = 0;
    f.owners.start = async () => ({ kind: "active" });
    f.owners.lookup = async () => {
      lookupCalls += 1;

      return lookupCalls <= 2
        ? { kind: "active" }
        : { kind: "report", reportId: "done-1" };
    };

    f.host.advance(1);
    await f.events.sweep();
    await f.events.sweep();
    await f.events.sweep();
    expect(f.rows()).toMatchObject([
      { phase: "active", detail: "Private worker running." },
    ]);
    expect(f.view().status).toBe("Private worker running.");

    await f.events.sweep();
    expect(f.rows()).toMatchObject([{ phase: "done" }]);
  });
});
