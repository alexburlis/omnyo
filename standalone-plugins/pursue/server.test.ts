import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import {
  createFakePluginHost,
  makePluginAgentConfigurationContext,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import plugin from "./server.ts";

const ownerId = "thr_owner";

const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

test("plans and waits never inject instructions or skills", async (t) => {
  const host = createFakePluginHost({ pluginId: "pursue" });
  t.after(() => host.harness.lifecycle.dispose());
  await plugin(host.api);

  for (const id of ["codex", "claude-code", "pi", "acp"]) {
    const config = await host.harness.behavior.resolveAgentConfiguration(
      makePluginAgentConfigurationContext({ provider: { id } }),
    );

    assert.equal(config.instructions, null);
    assert.deepEqual(config.skills, []);
  }
});

test("retirement preserves history, ends only the old check and never sends work", async (t) => {
  const host = createFakePluginHost({ pluginId: "pursue" });
  t.after(() => host.harness.lifecycle.dispose());

  const active = {
    threadId: ownerId,
    status: "active",
    producerId: "producer_1",
    objective: "Finish the checks",
    iterations: 2,
  };

  const stopped = { ...active, threadId: "other", status: "stopped" };
  await host.api.storage.kv.set("goals", { [ownerId]: active, other: stopped });
  host.harness.sdk.stub("experimental_inbox.settleProducer", async () => ({
    producer: { status: "ended" },
  }));
  await plugin(host.api);
  host.harness.behavior.runService("reconcile");
  await flush();
  assert.deepEqual(await host.api.storage.kv.get("goals"), {
    [ownerId]: { ...active, status: "stopped" },
    other: stopped,
  });
  assert.equal(host.harness.sdk.callsTo("experimental_inbox.settleProducer").length, 1);
  assert.equal(host.harness.sdk.callsTo("threads.send").length, 0);
  assert.equal(host.harness.sdk.callsTo("threads.spawn").length, 0);
  assert.equal(
    (await host.harness.behavior.runCli(["goal", "Verify"], { threadId: ownerId })).exitCode,
    1,
  );
});

test("only previously bound workspaces are released after a busy turn ends", async (t) => {
  const host = createFakePluginHost({ pluginId: "pursue" });
  t.after(() => host.harness.lifecycle.dispose());
  const key = "judge-workspace-releases";
  const binding = { environmentId: "env_old", turnRequestSequence: 42, status: "pending" };
  const stale = { ...binding, status: "stale" };
  await host.api.storage.kv.set(key, { old: binding, stale });
  let busy = true;
  host.harness.sdk.stub("threads.experimental_releaseWorkspace", async () =>
    busy ? "busy" : "released",
  );
  await plugin(host.api);
  host.harness.behavior.runService("reconcile");
  await flush();
  busy = false;
  await host.harness.behavior.emitThreadEvent("thread.idle", {
    thread: makeThreadResponse({ id: "old" }),
    lastAssistantText: null,
  });
  assert.deepEqual(await host.api.storage.kv.get(key), { stale });
  assert.deepEqual(
    host.harness.sdk.callsTo("threads.experimental_releaseWorkspace").map((args) => args[0]),
    Array(2).fill({ threadId: "old", environmentId: "env_old", turnRequestSequence: 42 }),
  );
});

interface FakeWait {
  id: string;
  key: string;
  status: "live" | "dispatched" | "closed";
  checkCount: number;
  nextCheckAt: number | null;
  closedReason: string | null;
}

interface Registration {
  key: string;
  for: string;
  check: { what: string; at: number };
  resume: string;
  by: number;
}

interface LegacyLoopRecord {
  threadId: string;
  prompt: string;
  intervalMs: number;
  nextAtMs: number;
  iterations: number;
  maxIterations: number | null;
  createdAt: string;
}

async function setupLoop(t: TestContext, stored?: LegacyLoopRecord) {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });

  const waits = new Map<string, FakeWait>();

  const registered: Registration[] = [];

  const cancelled: string[] = [];

  const host = createFakePluginHost({ pluginId: "pursue" });

  host.harness.sdk.stub("threads.experimental_publishWork", async () => ({}));
  host.harness.sdk.stub(
    "experimental_inbox.registerWait",
    async ({ wait }: { threadId: string; wait: Registration }) => {
      const id = `wait_${waits.size + 1}`;
      waits.set(id, {
        id,
        key: wait.key,
        status: "live",
        checkCount: 0,
        nextCheckAt: wait.check.at,
        closedReason: null,
      });
      registered.push(wait);

      return { wait: { id } };
    },
  );
  host.harness.sdk.stub("experimental_inbox.wait", async ({ waitId }: { waitId: string }) => {
    const wait = waits.get(waitId);

    if (wait === undefined) throw new Error(`no wait ${waitId}`);

    return { wait, closedReason: wait.closedReason };
  });
  host.harness.sdk.stub("experimental_inbox.waits", async () => ({
    waits: [...waits.values()].filter((wait) => wait.status !== "closed"),
  }));
  host.harness.sdk.stub("experimental_inbox.cancelWait", async ({ waitId }: { waitId: string }) => {
    const wait = waits.get(waitId);

    if (wait !== undefined) Object.assign(wait, { status: "closed", closedReason: "agent-cancel" });
    cancelled.push(waitId);

    return {};
  });
  await plugin(host.api);

  if (stored !== undefined) await host.api.storage.kv.set("loops", { [ownerId]: stored });
  t.after(() => host.harness.lifecycle.dispose());
  host.harness.behavior.runService("reconcile");
  await flush();

  return {
    host,
    waits,
    registered,
    cancelled,
    cli(argv: string[]) {
      return host.harness.behavior.runCli(argv, { threadId: ownerId });
    },
    idle() {
      return host.harness.behavior.emitThreadEvent("thread.idle", {
        thread: makeThreadResponse({ id: ownerId }),
        lastAssistantText: null,
      });
    },
    wait(id: string) {
      const wait = waits.get(id);

      if (wait === undefined) throw new Error(`no wait ${id}`);

      return wait;
    },
    work() {
      return host.harness.sdk.callsTo("threads.experimental_publishWork").at(-1)?.[0];
    },
    async stored() {
      return (
        await host.api.storage.kv.get<Record<string, { iterations: number; waitId?: string }>>(
          "loops",
        )
      )?.[ownerId];
    },
  };
}

test("a loop is one Omnyo check wait: a silent rearm keeps it, a reported check opens the next", async (t) => {
  const f = await setupLoop(t);
  const set = await f.cli(["loop", "5m", "Check", "whether", "CI", "passed."]);
  assert.equal(set.exitCode, 0);
  assert.deepEqual(f.registered, [
    {
      key: "pursue-loop",
      for: "Loop: Check whether CI passed.",
      check: { what: "Check whether CI passed.", at: 300_000 },
      resume: "Check whether CI passed.",
      by: 30 * 86_400_000,
    },
  ]);

  f.wait("wait_1").checkCount = 1;
  await f.idle();
  assert.equal(f.registered.length, 1);

  t.mock.timers.tick(60_000);
  Object.assign(f.wait("wait_1"), { status: "closed", closedReason: "resumed" });
  await f.idle();
  assert.equal(f.registered.length, 2);
  assert.equal(f.registered[1]?.check.at, 360_000);
  assert.deepEqual(await f.stored(), {
    ...(await f.stored()),
    iterations: 2,
    waitId: "wait_2",
  });
});

test("--max ends the loop once its checks are used, cancelling the live wait", async (t) => {
  const f = await setupLoop(t);
  await f.cli(["loop", "30s", "Poll", "the", "deploy.", "--max", "2"]);
  f.wait("wait_1").checkCount = 1;
  await f.idle();
  assert.deepEqual(f.cancelled, []);
  f.wait("wait_1").checkCount = 2;
  await f.idle();
  assert.deepEqual(f.cancelled, ["wait_1"]);
  assert.equal(await f.stored(), undefined);
});

for (const reason of ["deadline", "archived", "owner-cancel"]) {
  test(`a loop whose wait closed for ${reason} ends without a new check`, async (t) => {
    const f = await setupLoop(t);
    await f.cli(["loop", "1m", "Look", "again."]);
    Object.assign(f.wait("wait_1"), { status: "closed", closedReason: reason });
    await f.idle();
    assert.equal(f.registered.length, 1);
    assert.equal(await f.stored(), undefined);
  });
}

test("a loop from before Omnyo waits becomes a check wait at startup", async (t) => {
  const f = await setupLoop(t, {
    threadId: ownerId,
    prompt: "Check whether the release finished.",
    intervalMs: 30_000,
    nextAtMs: 0,
    iterations: 3,
    maxIterations: null,
    createdAt: "2026-10-23T22:23:00.000Z",
  });

  assert.equal(f.registered[0]?.check.at, 1_000);
  assert.deepEqual(
    { iterations: (await f.stored())?.iterations, waitId: (await f.stored())?.waitId },
    { iterations: 3, waitId: "wait_1" },
  );
});

function loopWork(waits: unknown[]) {
  return {
    threadId: ownerId,
    pluginId: "pursue",
    contribution: {
      kind: "signals",
      signals: {
        complete: true,
        validUntil: null,
        activity: [],
        waits,
        failures: [],
        postponement: null,
      },
    },
  };
}

test("a live loop reports itself as its chat's next owner until it is stopped", async (t) => {
  const f = await setupLoop(t);
  await f.cli(["loop", "20m", "Check", "the", "queue."]);
  assert.deepEqual(
    f.work(),
    loopWork([
      {
        id: `pursue-loop:${ownerId}`,
        reason: "This chat's loop checks in again by itself.",
        actor: { kind: "agent", id: ownerId, label: "This chat's loop" },
      },
    ]),
  );
  const stopped = await f.cli(["loop", "stop"]);
  assert.equal(stopped.stdout, "Loop stopped.");
  assert.deepEqual(f.cancelled, ["wait_1"]);
  assert.deepEqual(f.work(), loopWork([]));
});
