import { defineRpcContract, type PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import type { StateMachineService } from "./service.js";

const id = z.string().min(1).max(256);

const digest = z.string().regex(/^[0-9a-f]{64}$/u);

const time = z.int().nonnegative();

export const waitRequest = z.strictObject({
  binding: z.strictObject({
    instanceId: id,
    versionId: id,
    entryId: id,
    subscriptionId: id,
    epoch: z.int().positive(),
    eventType: id,
    threadId: id,
    projectId: id,
    principal: id,
    intent: digest,
    deadline: time,
  }),
  event: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("tick") }),
    z.strictObject({ kind: z.literal("close") }),
    z.strictObject({ kind: z.literal("accept"), receiptId: digest, digest }),
  ]),
});

export const waitDecision = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("pending") }),
  z.strictObject({ kind: z.literal("accepted"), receiptId: digest, digest, at: time }),
  z.strictObject({ kind: z.literal("expired"), at: time }),
  z.strictObject({ kind: z.literal("closed"), at: time }),
]);

export type WaitRequest = z.infer<typeof waitRequest>;

export type WaitDecision = z.infer<typeof waitDecision>;

export function registerBotWait(api: PluginApi, service: StateMachineService) {
  api.rpc.register(
    defineRpcContract({
      sm_bot_choices: {
        input: z.strictObject({ principal: id, projectId: id }),
        output: z.array(
          waitRequest.shape.binding.omit({
            deadline: true,
            principal: true,
            projectId: true,
            intent: true,
          }),
        ),
      },
      sm_bot_wait: { input: waitRequest, output: waitDecision },
    }),
    {
      sm_bot_choices(input, ctx) {
        const caller = ctx.experimental_caller;

        if (
          caller.kind !== "plugin" ||
          caller.pluginId !== "automations" ||
          ctx.callerSurface !== "plugin" ||
          (ctx.experimental_callerUser && ctx.experimental_callerUser.userId !== input.principal)
        )
          throw new Error("Select the owner’s assignment.");

        return service.botChoices(input);
      },
      sm_bot_wait(input, context) {
        const caller = context.experimental_caller;

        if (
          caller.kind !== "plugin" ||
          context.callerSurface !== "plugin" ||
          caller.pluginId !== "automations" ||
          context.experimental_callerUser
        )
          throw new Error("A bot wait requires the bound Automations caller.");

        return service.botWait(input);
      },
    },
    { experimental_discoverable: false },
  );
}
