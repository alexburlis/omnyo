import {
  defineRpcContract,
  type PluginApi,
  type ExperimentalPluginRpcHandlersWithContext,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import { experimental_workflowModelV1 as workflow } from "@omnyo/plugin-sdk/workflow-model";
import { runBotTextMaintenance } from "./provider.js";
import {
  admitInputSchema,
  bindingSchema,
  importInputSchema,
  importRecordSchema,
  lookupInputSchema,
  runSchema,
  reviseInputSchema,
  exportSchema,
  reconcileInputSchema,
} from "./contracts.js";
import type { ImportedWorkflowService } from "./service.js";

export const importedWorkflowRpc = defineRpcContract({
  bot_text_maintenance: {
    input: workflow.maintenanceInput,
    output: workflow.resultSchema,
  },
  sm_workflow_preflight: {
    input: bindingSchema,
    output: z.strictObject({
      available: z.boolean(),
      reviewedVersion: z.literal(1).optional(),
      code: z.string().optional(),
      message: z.string().optional(),
    }),
  },
  sm_workflow_reconcile: { input: reconcileInputSchema, output: runSchema },
  sm_workflow_export: { input: lookupInputSchema, output: exportSchema },
  sm_workflow_revise: { input: reviseInputSchema, output: importRecordSchema },
  sm_workflow_import: { input: importInputSchema, output: importRecordSchema },
  sm_workflow_admit: { input: admitInputSchema, output: runSchema },
  sm_workflow_lookup: {
    input: lookupInputSchema,
    output: z.strictObject({ graph: importRecordSchema, run: runSchema.nullable() }).nullable(),
  },
  sm_workflow_execute: { input: lookupInputSchema, output: runSchema },
});

export function importedWorkflowHandlers(
  service: ImportedWorkflowService,
  api?: PluginApi,
): ExperimentalPluginRpcHandlersWithContext<typeof importedWorkflowRpc> {
  function authorize(
    context: Parameters<
      ExperimentalPluginRpcHandlersWithContext<typeof importedWorkflowRpc>["sm_workflow_import"]
    >[1],
  ): void {
    if (
      context.experimental_caller.kind !== "plugin" ||
      context.experimental_caller.pluginId !== "automations" ||
      (context.experimental_callerUser != null &&
        (context.experimental_callerUser.userId !== "local-owner" ||
          context.experimental_callerUser.role !== "owner"))
    )
      throw new Error("Only the coordinator workflow owner can access imported execution");
  }

  return {
    bot_text_maintenance(input, context) {
      authorize(context);

      if (!api) throw new Error("Maintenance provider unavailable");

      return runBotTextMaintenance(api, input, context.experimental_signal);
    },
    sm_workflow_preflight(input, context) {
      authorize(context);

      return service
        .preflight(input)
        .then((result) =>
          service.supportsReviewedRuns() ? { ...result, reviewedVersion: 1 as const } : result,
        );
    },
    sm_workflow_reconcile(input, context) {
      authorize(context);

      if (input.bot)
        return service.verify(input, "reconcile").then(() => service.reconcileRun(input));

      return service.reconcileRun(input);
    },
    sm_workflow_export(input, context) {
      authorize(context);

      if (input.bot) return service.verify(input, "export").then(() => service.export(input));

      return service.export(input);
    },
    sm_workflow_revise(input, context) {
      authorize(context);

      return service.revise(input);
    },
    sm_workflow_import(input, context) {
      authorize(context);

      return service.import(input);
    },
    sm_workflow_admit(input, context) {
      authorize(context);

      if (input.bot) return service.verify(input, "admit").then(() => service.admit(input));

      return service.admit(input);
    },
    sm_workflow_lookup(input, context) {
      authorize(context);

      if (input.bot) return service.verify(input, "lookup").then(() => service.lookup(input));

      return service.lookup(input);
    },
    sm_workflow_execute(input, context) {
      authorize(context);

      return service.execute(input, context.experimental_signal);
    },
  };
}

export function registerImportedWorkflows(api: PluginApi, service: ImportedWorkflowService): void {
  api.rpc.register(importedWorkflowRpc, importedWorkflowHandlers(service, api));
}
