import type { z } from "zod";
import { createStateMachineRpcHandlers } from "../../state-machines/src/rpc";
import { stateMachinesRpc } from "../../state-machines/src/contracts/rpc";

export function stateMachineDispatch(
  service: Parameters<typeof createStateMachineRpcHandlers>[0],
  signal?: AbortSignal,
) {
  const handlers = createStateMachineRpcHandlers(service, {
    listEnvironments: async () => [],
  });

  return async (
    request: { method: string; input?: unknown },
    mismatchPrincipal?: () => boolean,
  ) => {
    const caller = {
      experimental_caller: { kind: "plugin", pluginId: "sentry" },
      experimental_callerUser: null,
      callerSurface: "plugin",
      experimental_signal: signal ?? new AbortController().signal,
    } as const;

    const call = async <I, O>(
      schema: z.ZodType<I>,
      fn: (arg: I, context: typeof caller) => Promise<O> | O,
    ) => await fn(schema.parse(request.input), caller);

    switch (request.method) {
      case "sm_machine_create":
        return call(stateMachinesRpc.sm_machine_create.input, handlers.sm_machine_create);
      case "sm_machine_draft_get":
        return call(stateMachinesRpc.sm_machine_draft_get.input, handlers.sm_machine_draft_get);
      case "sm_machine_draft_save":
        return call(stateMachinesRpc.sm_machine_draft_save.input, handlers.sm_machine_draft_save);
      case "sm_machine_validate":
        return call(stateMachinesRpc.sm_machine_validate.input, handlers.sm_machine_validate);
      case "sm_machine_publish":
        return call(stateMachinesRpc.sm_machine_publish.input, handlers.sm_machine_publish);
      case "sm_machine_versions":
        return call(stateMachinesRpc.sm_machine_versions.input, handlers.sm_machine_versions);
      case "sm_machine_version_get":
        return call(stateMachinesRpc.sm_machine_version_get.input, handlers.sm_machine_version_get);
      case "sm_instance_start":
        return call(stateMachinesRpc.sm_instance_start.input, handlers.sm_instance_start);
      case "sm_instance_inspect": {
        const response = await handlers.sm_instance_inspect(
          stateMachinesRpc.sm_instance_inspect.input.parse(request.input),
          caller,
        );

        if (response.ok && mismatchPrincipal?.())
          response.value.principal = {
            userId: "another-user",
            role: "member",
            callerSurface: "plugin",
          };

        return response;
      }

      case "sm_instance_control":
        return call(stateMachinesRpc.sm_instance_control.input, handlers.sm_instance_control);
      default:
        throw new Error(`Unexpected method ${request.method}`);
    }
  };
}
