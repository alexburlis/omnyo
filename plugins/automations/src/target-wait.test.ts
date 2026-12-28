import { describe, expect, it, vi } from "vitest";
import { createFakePluginHost } from "@omnyo/plugin-sdk/testing";
import { createAutomation, migrations } from "./data.js";
import { recoverTargetWaits, syncTargetWait } from "./target-wait.js";

function seedAutomationWithTarget(
  db: ReturnType<
    ReturnType<typeof createFakePluginHost>["api"]["storage"]["database"]
  >,
  args: { name: string; targetThreadId: string },
) {
  for (const migration of migrations) db.exec(migration);

  const row = createAutomation(db, {
    projectId: "proj_1",
    name: args.name,
    enabled: true,
    trigger: { triggerType: "schedule", cron: "0 9 * * *", timezone: "UTC" },
    runMode: "agent",
    execution: {
      mode: "agent",
      prompt: "check",
      providerId: "codex",
      model: "gpt-5",
      reasoningLevel: "high",
      permissionMode: "accept-edits",
      environment: { type: "project-default" },
    },
    origin: "human",
    createdByThreadId: null,
    nextRunAt: Date.now() + 60_000,
  });

  db.prepare("UPDATE automations SET target_thread_id = ? WHERE id = ?").run(
    args.targetThreadId,
    row.id,
  );

  return row;
}

describe("target wait retry classification", () => {
  it("treats HTTP 409 archived thread responses as terminal and stops retrying", async () => {
    const host = createFakePluginHost({ pluginId: "automations" });
    const db = host.api.storage.database();

    const row = seedAutomationWithTarget(db, {
      name: "Archived target",
      targetThreadId: "thr_archived",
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

    const row = seedAutomationWithTarget(db, {
      name: "Transient target",
      targetThreadId: "thr_live",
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
