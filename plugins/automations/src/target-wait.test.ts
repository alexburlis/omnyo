import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { createAutomation } from "./data.js";
import { recoverTargetWaits, syncTargetWait } from "./target-wait.js";

describe("target wait retry classification", () => {
  it("treats HTTP 409 archived thread responses as terminal and stops retrying", async () => {
    const host = createFakePluginHost({ pluginId: "automations" });
    const db = host.api.storage.database();

    const row = createAutomation(db, {
      projectId: "proj_1",
      name: "Archived target",
      enabled: true,
      triggerType: "once",
      intervalMs: null,
      cronExpression: null,
      timezone: null,
      nextRunAt: Date.now() + 60_000,
      prompt: "check",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      environmentTargetJson: JSON.stringify({ type: "project-default" }),
      targetThreadId: "thr_archived",
      origin: "human",
    });

    const waits = vi.fn(async () => ({ waits: [] }));

    const registerWait = vi.fn(async () => {
      throw Object.assign(new Error("Thread is archived"), { status: 409 });
    });

    const cancelWait = vi.fn(async () => ({ ok: true }));

    const api = {
      log: { warn: vi.fn() },
      sdk: {
        experimental_inbox: { waits, registerWait, cancelWait },
      },
    };

    await syncTargetWait(api as never, db, row.id);
    expect(registerWait).toHaveBeenCalledTimes(1);

    await recoverTargetWaits(api as never, db);
    expect(registerWait).toHaveBeenCalledTimes(1);

    await host.harness.dispose();
  });

  it("retries transient non-400/409 errors on recovery", async () => {
    const host = createFakePluginHost({ pluginId: "automations" });
    const db = host.api.storage.database();

    const row = createAutomation(db, {
      projectId: "proj_1",
      name: "Transient target",
      enabled: true,
      triggerType: "once",
      intervalMs: null,
      cronExpression: null,
      timezone: null,
      nextRunAt: Date.now() + 60_000,
      prompt: "check",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      environmentTargetJson: JSON.stringify({ type: "project-default" }),
      targetThreadId: "thr_live",
      origin: "human",
    });

    const waits = vi.fn(async () => ({ waits: [] }));

    const registerWait = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error("temporary"), { status: 503 }),
      )
      .mockResolvedValueOnce({ wait: { id: "wait_1" } });

    const api = {
      log: { warn: vi.fn() },
      sdk: {
        experimental_inbox: {
          waits,
          registerWait,
          cancelWait: vi.fn(async () => ({ ok: true })),
        },
      },
    };

    await syncTargetWait(api as never, db, row.id);
    expect(registerWait).toHaveBeenCalledTimes(1);

    await recoverTargetWaits(api as never, db);
    expect(registerWait).toHaveBeenCalledTimes(2);

    await host.harness.dispose();
  });
});
