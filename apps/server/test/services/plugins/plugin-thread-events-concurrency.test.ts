import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { emitPluginThreadEvents } from "../../../src/services/plugins/plugin-thread-events.js";
import { seedThreadFixture } from "../../helpers/seed.js";
import {
  createTestAppHarness,
  type TestAppHarness,
} from "../../helpers/test-app.js";

interface RecordedDelivery {
  threadId: string;
  eventTypes: string[] | undefined;
  coveredSequence: { from: number; to: number } | undefined;
}

const globals = globalThis as Record<string, unknown>;

async function setUpPluginHarness(serverSource: string): Promise<{
  harness: TestAppHarness;
  cleanup(): Promise<void>;
}> {
  const harness = await createTestAppHarness();
  const workDir = await mkdtemp(join(tmpdir(), "omnyo-plugin-conc-"));
  const rootDir = join(workDir, "omnyo-plugin-conc-observer");
  await mkdir(rootDir, { recursive: true });
  await writeFile(
    join(rootDir, "package.json"),
    JSON.stringify({
      name: "omnyo-plugin-conc-observer",
      version: "0.1.0",
      omnyo: {
        name: "Concurrency observer",
        description: "Thread events concurrency fixture.",
        branding: { icon: "Zap" },
        server: "./server.ts",
      },
    }),
  );
  await writeFile(join(rootDir, "server.ts"), serverSource);
  const entry = await harness.pluginService.installPath(rootDir);
  expect(entry.status).toBe("running");

  return {
    harness,
    async cleanup() {
      await harness.pluginService.stop();
      await rm(workDir, { recursive: true, force: true });
      await harness.cleanup();
    },
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;

  const promise = new Promise<void>((res) => {
    resolve = res;
  });

  return { promise, resolve };
}

async function flushImmediateAndMicrotasks(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));

  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

describe("experimental_thread.events concurrency isolation", () => {
  it("bounds same-thread flushes to 1 in-flight and coalesces adjacent batches", async () => {
    let active = 0;
    let maxActive = 0;
    const deliveries: RecordedDelivery[] = [];
    const gates: Array<ReturnType<typeof deferred>> = [];

    globals.__concState = {
      async handle(payload: {
        thread: { id: string };
        experimental_eventTypes?: string[];
        experimental_coveredSequence?: { from: number; to: number };
      }) {
        active += 1;
        maxActive = Math.max(maxActive, active);
        deliveries.push({
          threadId: payload.thread.id,
          eventTypes: payload.experimental_eventTypes,
          coveredSequence: payload.experimental_coveredSequence,
        });
        const gate = deferred();
        gates.push(gate);
        await gate.promise;
        active -= 1;
      },
    };

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("experimental_thread.events", async (payload: any) => {
          await (globalThis as any).__concState.handle(payload);
        });
      }
    `);

    try {
      const { thread } = seedThreadFixture(harness);
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      emitPluginThreadEvents(thread.id, {
        eventTypes: ["item/agentMessage/delta"],
        eventSequenceRange: { from: 1, to: 1 },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await flushImmediateAndMicrotasks();

      expect(deliveries).toHaveLength(1);
      expect(maxActive).toBe(1);

      for (let seq = 2; seq <= 10; seq += 1) {
        emitPluginThreadEvents(thread.id, {
          eventTypes:
            seq % 2 === 0
              ? ["item/agentMessage/delta"]
              : ["item/commandExecution/outputDelta"],
          eventSequenceRange: { from: seq, to: seq },
        });
        await vi.advanceTimersByTimeAsync(1000);
        await flushImmediateAndMicrotasks();
      }

      expect(deliveries).toHaveLength(1);
      expect(maxActive).toBe(1);

      gates[0]?.resolve();
      await flushImmediateAndMicrotasks();

      expect(deliveries).toHaveLength(2);
      expect(maxActive).toBe(1);
      expect(deliveries[1]).toEqual({
        threadId: thread.id,
        eventTypes: [
          "item/agentMessage/delta",
          "item/commandExecution/outputDelta",
        ],
        coveredSequence: { from: 2, to: 10 },
      });

      gates[1]?.resolve();
      await flushImmediateAndMicrotasks();
      expect(active).toBe(0);
    } finally {
      vi.useRealTimers();
      delete globals.__concState;
      await cleanup();
    }
  });

  it("resets coalesced batch metadata to full reconciliation on gaps or prior handler failure", async () => {
    const deliveries: RecordedDelivery[] = [];
    const gates: Array<ReturnType<typeof deferred>> = [];
    let shouldFailFirst = false;

    globals.__concResetState = {
      async handle(payload: {
        thread: { id: string };
        experimental_eventTypes?: string[];
        experimental_coveredSequence?: { from: number; to: number };
      }) {
        deliveries.push({
          threadId: payload.thread.id,
          eventTypes: payload.experimental_eventTypes,
          coveredSequence: payload.experimental_coveredSequence,
        });
        const callIndex = deliveries.length - 1;
        const gate = deferred();
        gates.push(gate);
        await gate.promise;

        if (callIndex === 0 && shouldFailFirst) {
          throw new Error("handler boom");
        }
      },
    };

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("experimental_thread.events", async (payload: any) => {
          await (globalThis as any).__concResetState.handle(payload);
        });
      }
    `);

    try {
      const { thread: gapThread } = seedThreadFixture(harness);
      const { thread: failThread } = seedThreadFixture(harness);

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      emitPluginThreadEvents(gapThread.id, {
        eventTypes: ["item/agentMessage/delta"],
        eventSequenceRange: { from: 1, to: 1 },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await flushImmediateAndMicrotasks();

      emitPluginThreadEvents(gapThread.id, {
        eventTypes: ["item/agentMessage/delta"],
        eventSequenceRange: { from: 2, to: 3 },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await flushImmediateAndMicrotasks();

      emitPluginThreadEvents(gapThread.id, {
        eventTypes: ["turn/completed"],
        eventSequenceRange: { from: 6, to: 7 },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await flushImmediateAndMicrotasks();

      gates[0]?.resolve();
      await flushImmediateAndMicrotasks();

      expect(deliveries[1]).toEqual({
        threadId: gapThread.id,
        eventTypes: undefined,
        coveredSequence: undefined,
      });

      gates[1]?.resolve();
      await flushImmediateAndMicrotasks();

      deliveries.length = 0;
      gates.length = 0;
      shouldFailFirst = true;

      emitPluginThreadEvents(failThread.id, {
        eventTypes: ["item/agentMessage/delta"],
        eventSequenceRange: { from: 1, to: 1 },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await flushImmediateAndMicrotasks();

      emitPluginThreadEvents(failThread.id, {
        eventTypes: ["item/agentMessage/delta"],
        eventSequenceRange: { from: 2, to: 2 },
      });
      await vi.advanceTimersByTimeAsync(1000);
      await flushImmediateAndMicrotasks();

      gates[0]?.resolve();
      await flushImmediateAndMicrotasks();

      expect(deliveries).toHaveLength(2);
      expect(deliveries[1]).toEqual({
        threadId: failThread.id,
        eventTypes: undefined,
        coveredSequence: undefined,
      });

      gates[1]?.resolve();
      await flushImmediateAndMicrotasks();
    } finally {
      vi.useRealTimers();
      delete globals.__concResetState;
      await cleanup();
    }
  });

  it("allows different threads to dispatch concurrently", async () => {
    let active = 0;
    let maxActive = 0;
    const gates: Array<ReturnType<typeof deferred>> = [];

    globals.__concCrossThread = {
      async handle() {
        active += 1;
        maxActive = Math.max(maxActive, active);
        const gate = deferred();
        gates.push(gate);
        await gate.promise;
        active -= 1;
      },
    };

    const { harness, cleanup } = await setUpPluginHarness(`
      export default function plugin(api: any) {
        api.events.on("experimental_thread.events", async (payload: any) => {
          await (globalThis as any).__concCrossThread.handle(payload);
        });
      }
    `);

    try {
      const { thread: threadA } = seedThreadFixture(harness);
      const { thread: threadB } = seedThreadFixture(harness);

      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

      emitPluginThreadEvents(threadA.id, {
        eventTypes: ["item/agentMessage/delta"],
        eventSequenceRange: { from: 1, to: 1 },
      });
      emitPluginThreadEvents(threadB.id, {
        eventTypes: ["item/agentMessage/delta"],
        eventSequenceRange: { from: 1, to: 1 },
      });

      await vi.advanceTimersByTimeAsync(1000);
      await flushImmediateAndMicrotasks();

      expect(gates).toHaveLength(2);
      expect(maxActive).toBe(2);

      for (const gate of gates) gate.resolve();
      await flushImmediateAndMicrotasks();
      expect(active).toBe(0);
    } finally {
      vi.useRealTimers();
      delete globals.__concCrossThread;
      await cleanup();
    }
  });
});
