import type { PluginApi } from "@omnyo/plugin-sdk";
import { z } from "zod";
import { registerBotWait } from "./src/bot-wait.js";
import { createStateMachineService } from "./src/service.js";
import {
  createOmnyoStateMachineAdapter,
  ensureHomeThreadActive,
  homeMetadataSchema,
  workerMetadataSchema,
} from "./src/actions/omnyo-adapter.js";
import { actionResultSchema } from "./src/contracts/result.js";
import { registerStateMachineRpc } from "./src/rpc.js";
import { registerStateMachineCli } from "./src/cli.js";
import { ImportedWorkflowService } from "./src/imported/service.js";
import { createImportedTextRunner } from "./src/imported/provider.js";
import { registerImportedWorkflows } from "./src/imported/rpc.js";
import { HomeQuestions } from "./src/home-questions.js";
import { HomeWorkSync } from "./src/home-work.js";
import type { Actor } from "./src/runtime/adapter.js";

function homeInstructions(instanceId: string): string {
  return `This chat is the home of State Machines run ${instanceId}. Each step's chat nests under it and reports here when it ends: acknowledge each report in one short line and take no other action. The run's decisions open as forms in this chat; never answer or resolve them yourself. If a step chat asks you a question, relay it to the owner with your question tool instead of answering it. When the owner asks about the run, inspect ${instanceId} with omnyo_state_machines.`;
}

export default async function plugin(api: PluginApi) {
  let changed = () => {};

  function nativeActor(threadId: string): Actor {
    const userId = api.experimental_team?.getThreadOwnerUserId(threadId);

    const role =
      userId === "local-owner"
        ? "owner"
        : api.experimental_team?.listMembers().find((member) => member.userId === userId)?.role;

    if (!userId || !role)
      throw new Error("FORBIDDEN: this chat has no authenticated workflow principal");

    return { kind: "client", principal: { userId, role, callerSurface: "agent" } };
  }

  registerImportedWorkflows(
    api,
    new ImportedWorkflowService(api.storage.database(), createImportedTextRunner(api)),
  );

  const service = createStateMachineService({
    database: api.storage.database(),
    adapter: createOmnyoStateMachineAdapter(api),
    onChange(change) {
      api.realtime.publish("state-machines.changed", change);
      changed();
    },
  });

  registerBotWait(api, service);

  const questions = new HomeQuestions(api.ui, api.log, service, Date.now, (threadId) =>
    ensureHomeThreadActive(api, threadId),
  );

  const homeWork = new HomeWorkSync(api.sdk, api.log, service, Date.now);

  changed = () => {
    questions.schedule();
    homeWork.schedule();
  };

  const rpcHandlers = registerStateMachineRpc(api, service, {
    async listEnvironments(projectId) {
      const environments = await api.sdk.environments.list({ projectId });

      return environments.map((item) => ({
        environmentId: item.id,
        label: item.name ?? item.path ?? item.id,
        hostId: item.hostId,
        available: item.status === "ready" && item.lifecycle.phase === "active",
        persistent:
          !item.managed && item.lifecycle.phase === "active" && item.lifecycle.retireAt === null,
      }));
    },
    async acknowledgeThreadFailure(threadId, reason) {
      const { failures } = await api.sdk.experimental_inbox.failures({ threadId });

      for (const failure of failures) {
        if (failure.state === "resolved" || failure.turnId === null) continue;
        await api.sdk.experimental_inbox.acknowledgeFailure({
          threadId,
          failureId: failure.id,
          turnId: failure.turnId,
          reason,
        });
      }
    },
    onDismissException() {
      homeWork.schedule();
    },
  });

  registerStateMachineCli(api, rpcHandlers);

  api.agents.registerTool({
    name: "omnyo_state_machine_result",
    description:
      "Submit the structured result of this exact owned State Machines step, then end the turn. The engine waits for actual worker quiescence before advancing.",
    parameters: z.preprocess(
      (rawInput) => actionResultSchema.parse(rawInput),
      z.strictObject({
        outcome: z.string().min(1).max(128),
        payload: z.record(z.string(), z.unknown()),
      }),
    ),
    async execute(rawInput, context) {
      const input = actionResultSchema.parse(rawInput);
      const actor = nativeActor(context.threadId);

      const metadata = workerMetadataSchema.parse(
        await api.sdk.threads.getPluginMetadata({ threadId: context.threadId }),
      );

      if (
        !service
          .inspectInstance({ instanceId: metadata.instanceId }, actor)
          .steps.some(
            (step) => step.attemptId === metadata.attemptId && step.threadId === context.threadId,
          )
      )
        throw new Error("SCOPE_MISMATCH: this result belongs to another step");

      return JSON.stringify(
        service.submitResult(
          { ...metadata, result: input },
          { ...actor, kind: "worker", threadId: context.threadId },
        ),
      );
    },
  });

  const controlInput = z.discriminatedUnion("operation", [
    z.object({ operation: z.literal("list"), projectId: z.string() }).strict(),
    z.object({ operation: z.literal("inspect"), instanceId: z.string() }).strict(),
    z
      .object({
        operation: z.enum(["pause", "resume", "stop"]),
        instanceId: z.string(),
        expectedControlRevision: z.number().int(),
        requestId: z.string(),
      })
      .strict(),
  ]);

  api.agents.registerTool({
    name: "omnyo_state_machines",
    description:
      "Inspect durable state machines, or pause/resume/stop an instance when authorized by the current task. This cannot grant release authority or resolve human effect approvals.",
    parameters: controlInput,
    execute(input, context) {
      const actor = nativeActor(context.threadId);

      if (!context.projectId)
        throw new Error("SCOPE_MISMATCH: omnyo_state_machines requires a project context");

      if (input.operation === "list") {
        if (input.projectId !== context.projectId)
          throw new Error("SCOPE_MISMATCH: cannot list state machines for another project");

        return JSON.stringify(
          service.listMachines({ projectId: context.projectId, limit: 25 }, actor).map((item) => ({
            machineId: item.machineId,
            name: item.name,
            publishedVersionId: item.publishedVersionId,
          })),
        );
      }

      const inspected = service.inspectInstance({ instanceId: input.instanceId }, actor);

      if (inspected.projectId !== context.projectId)
        throw new Error("SCOPE_MISMATCH: this instance belongs to another project");

      const instance =
        input.operation === "inspect"
          ? inspected
          : service.controlInstance({ ...input, operation: input.operation }, actor);

      return JSON.stringify({
        instanceId: instance.instanceId,
        revision: instance.revision,
        controlRevision: instance.controlRevision,
        lifecycle: instance.lifecycle,
        phase: instance.phase,
        stateId: instance.stateId,
        entryId: instance.entryId,
        versionId: instance.versionId,
        pendingResultCount: instance.pendingResultCount,
        steps: instance.steps.slice(0, 5),
        detail: `omnyo state-machines status ${instance.instanceId}`,
      });
    },
  });

  api.agents.configure((context) => {
    const worker = workerMetadataSchema.safeParse(context.pluginMetadata);

    if (worker.success)
      return {
        tools: ["omnyo_state_machine_result"],
        skills: [],
        instructions:
          "You are one finite State Machines worker. Submit a schema-valid result through omnyo_state_machine_result and end immediately. Do not leave background work, create follow-up messages, approve effects or expand the action scope.",
      };

    const home = homeMetadataSchema.safeParse(context.pluginMetadata);

    if (home.success)
      return {
        tools: ["omnyo_state_machines"],
        skills: ["state-machines"],
        instructions: homeInstructions(home.data.instanceId),
      };

    return { tools: ["omnyo_state_machines"], skills: ["state-machines"] };
  });

  api.events.on("thread.idle", ({ thread }) => {
    service.wakeForThread(thread.id);
  });
  api.events.on("thread.failed", ({ thread }) => {
    service.wakeForThread(thread.id);
  });
  api.events.on("thread.archived", ({ thread }) => {
    service.wakeForThread(thread.id);
  });
  api.events.on(
    "experimental_thread.events",
    ({ thread }) => {
      service.wakeForThread(thread.id);
    },
    {
      experimental_eventTypes: [
        "turn/completed",
        "item/backgroundTask/completed",
        "item/delegation/completed",
        "provider/error",
        "system/error",
        "system/thread/interrupted",
        "system/interaction/lifecycle",
        "system/permissionGrant/lifecycle",
        "system/userQuestion/lifecycle",
      ],
    },
  );
  api.background.service("state-machine-dispatcher", {
    start(signal) {
      return service.run(signal);
    },
  });
  api.background.service("state-machine-home-questions", {
    start(signal) {
      return questions.run(signal);
    },
  });
  api.background.service("state-machine-home-work", {
    start(signal) {
      return homeWork.run(signal);
    },
  });
}
