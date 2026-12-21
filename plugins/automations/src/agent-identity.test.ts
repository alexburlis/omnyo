import {
  createFakePluginHost,
  makeThreadResponse,
} from "@omnyo/plugin-sdk/testing";
import { expect, it } from "vitest";
import {
  agentIdentityMigration,
  agentIdentityReader,
} from "./agent-identity.js";
import {
  claimAutomationScheduledRun,
  closeAutomationRun,
  createAutomation,
  createManualRun,
  migrations,
  updateAutomation,
} from "./data.js";
import { executeAgentRun, type AgentRunApi } from "./run.js";

it.each(["spawn", "send"])(
  "binds a stable schedule identity to %s, including manual runs",
  async (mode) => {
    const threadId = "thr_example";

    const host = createFakePluginHost({
      pluginId: "automations",
      sdk: {
        providers: { list: () => [] },
        threads: {
          spawn: () => makeThreadResponse({ id: threadId }),
          get: () => makeThreadResponse({ id: threadId }),
          send: () => ({ ok: true, delivery: "sent" }),
        },
        experimental_inbox: {
          waits: () => ({ waits: [] }),
          registerWait: () => ({}),
        },
      },
    });

    try {
      const api: AgentRunApi = {
        ...host.api,
        experimental_agentAutomations: {
          register() {},
          createRequestId: () => "creq_2222222222",
          spawnRequestId: () => "creq_3333333333",
        },
      };

      const db = host.api.storage.database();

      for (const migration of [...migrations, agentIdentityMigration])
        db.exec(migration);
      const reader = agentIdentityReader(db);

      const execution = {
        mode: "agent",
        prompt: "Do the scheduled task",
        model: "test-model",
        reasoningLevel: "medium",
        providerId: "test",
        permissionMode: "accept-edits",
        environment: {
          type: "host",
          hostId: "source",
          workspace: { type: "personal" },
        },
        ...(mode === "send" && { targetThreadId: threadId }),
      } as const;

      const automation = createAutomation(db, {
        projectId: "project",
        name: "Example",
        enabled: true,
        origin: "human",
        runMode: "agent",
        createdByThreadId: null,
        nextRunAt: 100,
        trigger: {
          triggerType: "schedule",
          cron: "* * * * *",
          timezone: "UTC",
        },
        execution,
      });

      const before = reader.list()[0]!;
      expect(before).toEqual({
        name: "Example",
        projectId: "project",
        automationId: automation.id,
        fingerprint: expect.stringMatching(/^[0-9a-f]{64}$/),
        source:
          mode === "send"
            ? { type: "thread", threadId }
            : { type: "host", hostId: "source" },
      });

      const scheduled = claimAutomationScheduledRun(db, {
        automationId: automation.id,
        expectedNextRunAt: 100,
        newNextRunAt: 200,
        now: 100,
      });

      if (!scheduled.advanced) throw new Error("Schedule did not dispatch");

      const onFailure = (error: unknown) => {
        throw error;
      };

      await executeAgentRun(api, db, {
        automation,
        execution,
        run: scheduled.run,
        onFailure,
      });
      const requestId = mode === "send" ? "creq_2222222222" : "creq_3333333333";

      if (mode === "send")
        expect(host.harness.sdk.callsTo("threads.send")[0]?.[0]).toMatchObject({
          threadId,
          requestId,
          mode: "steer-if-active",
        });
      expect(reader.active(threadId)).toMatchObject({
        automationId: automation.id,
        fingerprint: before.fingerprint,
        requestId,
        runId: scheduled.run.id,
      });
      closeAutomationRun(db, {
        runId: scheduled.run.id,
        now: 101,
        status: "succeeded",
      });
      expect(reader.active(threadId)).toBeNull();

      const { run } = createManualRun(db, {
        automationId: automation.id,
        runMode: "agent",
        now: 102,
      });

      await executeAgentRun(api, db, { automation, execution, run, onFailure });
      expect(agentIdentityReader(db).active(threadId)).toMatchObject({
        fingerprint: before.fingerprint,
        runId: run.id,
      });

      for (const prompt of ["A different task", execution.prompt]) {
        updateAutomation(
          db,
          { values: () => undefined },
          {
            projectId: automation.projectId,
            automationId: automation.id,
            patch: { execution: { ...execution, prompt } },
          },
        );
        expect(reader.list()[0]?.fingerprint).not.toEqual(before.fingerprint);
        expect(reader.active(threadId)).toBe("unavailable");
      }
    } finally {
      await host.harness.dispose();
    }
  },
);
