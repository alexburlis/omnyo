import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PluginApi } from "@omnyo/plugin-sdk";
import { experimental_workflowModelV1 as workflow } from "@omnyo/plugin-sdk/workflow-model";
import type { z } from "zod";

export type TextRequest = z.infer<typeof workflow.maintenanceInput>;

type Check = z.infer<typeof workflow.maintenanceCheck>;

type Phase = Check["phase"];

export function digest(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function registerMaintenanceText(api: PluginApi) {
  const active = new Map<string, (input: Check) => Promise<boolean>>();
  api.rpc.register(
    {
      bot_maintenance_check: {
        input: workflow.maintenanceCheck,
        output: workflow.maintenanceDecision,
      },
    },
    {
      async bot_maintenance_check(input, context) {
        const caller = context.experimental_caller;

        if (caller.kind !== "plugin" || caller.pluginId !== "account-pool")
          throw new Error("Only Account Pool can validate maintenance.");
        const validate = active.get(input.maintenance.attemptId);

        return { allowed: validate ? await validate(input) : false };
      },
    },
  );

  return {
    async pin(accountId: string) {
      const pin = await api.sdk.plugins.callRpc({
        pluginId: "account-pool",
        method: "workflowMaintenanceAccount",
        input: { accountId },
        outputSchema: workflow.maintenanceAccount,
      });

      if (pin.accountId !== accountId)
        throw new Error("Selected account changed.");

      return pin;
    },
    async complete(
      request: TextRequest,
      check: (phase: Phase) => Promise<boolean>,
      signal: AbortSignal,
    ) {
      const { hostId, model, maintenance, attemptId } = request;

      if (active.has(attemptId))
        throw new Error("Maintenance attempt in progress.");

      const state: { expected: Phase | "checking" | "complete" } = {
        expected: "prepare",
      };

      active.set(attemptId, async ({ phase, ...binding }) => {
        if (
          phase !== state.expected ||
          signal.aborted ||
          !isDeepStrictEqual(binding, { hostId, model, maintenance })
        )
          return false;
        state.expected = "checking";

        if (!(await check(phase)) || signal.aborted) return false;
        state.expected =
          phase === "prepare"
            ? "handoff"
            : phase === "handoff"
              ? "result"
              : "complete";

        return true;
      });

      try {
        const result = await api.sdk.plugins.callRpc({
          pluginId: "state-machines",
          method: "bot_text_maintenance",
          input: request,
          outputSchema: workflow.resultSchema,
          signal,
        });

        if (result.ok && state.expected !== "complete")
          throw new Error("Missing handoff receipt");

        return result;
      } finally {
        active.delete(attemptId);
      }
    },
  };
}

export type MaintenanceText = ReturnType<typeof registerMaintenanceText>;
