import {
  automationDetailReadResultSchema,
  automationDetailResponseSchema,
  automationListResponseSchema,
  automationResponseSchema,
  automationRunListResponseSchema,
  automationRunRpcResponseSchema,
  automationRunsInputSchema,
  automationsOverviewResponseSchema,
  botsListInputSchema,
  botsListResponseSchema,
  createAutomationInputSchema,
  listAutomationsInputSchema,
  projectAutomationInputSchema,
  runAutomationInputSchema,
  threadAutomationSchedulesInputSchema,
  threadAutomationSchedulesSchema,
  updateAutomationInputSchema,
} from "./rpc-types.js";
import { z } from "zod";
import {
  defineRpcContract,
  type ExperimentalPluginRpcHandlerContext,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { verifiedBotOwner } from "./bot-profile.js";
import { handoffCommand, handoffView } from "./bot-handoff-contract.js";
import type { BotsReader } from "./bots.js";
import type { AutomationService } from "./service.js";
import type { ScriptMachines } from "./script-machine.js";

export const handoffRpcContract = defineRpcContract({
  bot_handoff: { input: handoffCommand, output: handoffView },
});

export const automationRpcContract = defineRpcContract({
  automations_overview: {
    input: z.null(),
    output: automationsOverviewResponseSchema,
  },
  automations_list: {
    input: listAutomationsInputSchema,
    output: automationListResponseSchema,
  },
  automations_threadSchedules: {
    input: threadAutomationSchedulesInputSchema,
    output: threadAutomationSchedulesSchema,
  },
  automations_get: {
    input: projectAutomationInputSchema,
    output: automationDetailReadResultSchema,
  },
  automations_create: {
    input: createAutomationInputSchema,
    output: automationDetailResponseSchema,
  },
  automations_update: {
    input: updateAutomationInputSchema,
    output: automationDetailResponseSchema,
  },
  automations_delete: {
    input: projectAutomationInputSchema,
    output: z.object({ ok: z.literal(true) }).strict(),
  },
  automations_pause: {
    input: projectAutomationInputSchema,
    output: automationResponseSchema,
  },
  automations_resume: {
    input: projectAutomationInputSchema,
    output: automationResponseSchema,
  },
  automations_run: {
    input: runAutomationInputSchema,
    output: automationRunRpcResponseSchema,
  },
  automations_runs: {
    input: automationRunsInputSchema,
    output: automationRunListResponseSchema,
  },
  bots_pause: {
    input: z.strictObject({ requestId: z.string().min(1) }),
    output: z.null(),
  },
  bots_list: {
    input: botsListInputSchema,
    output: botsListResponseSchema,
  },
});

export function createRpcHandlers(
  service: AutomationService,
  bots: BotsReader,
  runs?: PluginApi["experimental_botRuns"],
  machines?: ScriptMachines,
) {
  return {
    automations_overview() {
      return service.overview();
    },
    automations_list(input: z.output<typeof listAutomationsInputSchema>) {
      return service.list(input);
    },
    automations_threadSchedules(
      input: z.output<typeof threadAutomationSchedulesInputSchema>,
    ) {
      return service.threadSchedules(input);
    },
    async automations_get(
      input: z.output<typeof projectAutomationInputSchema>,
      ctx?: ExperimentalPluginRpcHandlerContext,
    ) {
      const detail = await service.get(input);

      if (
        !machines ||
        ctx?.experimental_caller.kind !== "client" ||
        ctx.callerSurface !== "app" ||
        ctx.experimental_callerUser?.role !== "owner"
      )
        return detail;

      return machines.review(detail, ctx);
    },
    automations_create(input: z.output<typeof createAutomationInputSchema>) {
      return service.create(input);
    },
    automations_update(input: z.output<typeof updateAutomationInputSchema>) {
      return service.update(input);
    },
    automations_delete(input: z.output<typeof projectAutomationInputSchema>) {
      return service.delete(input);
    },
    automations_pause(input: z.output<typeof projectAutomationInputSchema>) {
      return service.pause(input);
    },
    automations_resume(input: z.output<typeof projectAutomationInputSchema>) {
      return service.resume(input);
    },
    automations_run(input: z.output<typeof runAutomationInputSchema>) {
      return service.run(input);
    },
    automations_runs(input: z.output<typeof automationRunsInputSchema>) {
      return service.runs(input);
    },
    bots_pause(
      input: { requestId: string },
      ctx: ExperimentalPluginRpcHandlerContext,
    ) {
      verifiedBotOwner(ctx);

      if (!runs) throw new Error("Update Omnyo to pause this assignment.");
      runs.pause(input.requestId);

      return null;
    },
    async bots_list(
      input: z.output<typeof botsListInputSchema>,
      ctx?: ExperimentalPluginRpcHandlerContext,
    ) {
      const current = await bots.list(input);

      if (!runs || !ctx?.experimental_humanActionContext?.ownerInteractive)
        return current;
      verifiedBotOwner(ctx);
      const protectedRuns = runs.list(input.projectId);

      return protectedRuns.length ? { ...current, protectedRuns } : current;
    },
  };
}
