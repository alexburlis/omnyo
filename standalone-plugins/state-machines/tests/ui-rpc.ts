import type { PluginRpcTestHandlers } from "@omnyo/plugin-sdk/testing/app";
import { type RpcEnvironment, stateMachinesRpc } from "../src/contracts/rpc.js";
import { createStateMachineRpcHandlers } from "../src/rpc.js";
import type { StateMachineService } from "../src/service.js";
import { ownerRpcContext } from "./rpc-context.js";

export function buildUiRpc(
  service: StateMachineService,
  environment: RpcEnvironment,
): PluginRpcTestHandlers<typeof stateMachinesRpc> {
  const handlers = createStateMachineRpcHandlers(service, {
    listEnvironments: async () => [environment],
  });

  return {
    sm_machine_list: async (input) =>
      stateMachinesRpc.sm_machine_list.output.parse(
        await handlers.sm_machine_list(
          stateMachinesRpc.sm_machine_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_sidebar_list: async (input) =>
      stateMachinesRpc.sm_sidebar_list.output.parse(
        await handlers.sm_sidebar_list(
          stateMachinesRpc.sm_sidebar_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_create: async (input) =>
      stateMachinesRpc.sm_machine_create.output.parse(
        await handlers.sm_machine_create(
          stateMachinesRpc.sm_machine_create.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_draft_get: async (input) =>
      stateMachinesRpc.sm_machine_draft_get.output.parse(
        await handlers.sm_machine_draft_get(
          stateMachinesRpc.sm_machine_draft_get.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_draft_save: async (input) =>
      stateMachinesRpc.sm_machine_draft_save.output.parse(
        await handlers.sm_machine_draft_save(
          stateMachinesRpc.sm_machine_draft_save.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_validate: async (input) =>
      stateMachinesRpc.sm_machine_validate.output.parse(
        await handlers.sm_machine_validate(
          stateMachinesRpc.sm_machine_validate.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_publish: async (input) =>
      stateMachinesRpc.sm_machine_publish.output.parse(
        await handlers.sm_machine_publish(
          stateMachinesRpc.sm_machine_publish.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_versions: async (input) =>
      stateMachinesRpc.sm_machine_versions.output.parse(
        await handlers.sm_machine_versions(
          stateMachinesRpc.sm_machine_versions.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_version_get: async (input) =>
      stateMachinesRpc.sm_machine_version_get.output.parse(
        await handlers.sm_machine_version_get(
          stateMachinesRpc.sm_machine_version_get.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_machine_export: async (input) =>
      stateMachinesRpc.sm_machine_export.output.parse(
        await handlers.sm_machine_export(
          stateMachinesRpc.sm_machine_export.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_list: async (input) =>
      stateMachinesRpc.sm_instance_list.output.parse(
        await handlers.sm_instance_list(
          stateMachinesRpc.sm_instance_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_start: async (input) =>
      stateMachinesRpc.sm_instance_start.output.parse(
        await handlers.sm_instance_start(
          stateMachinesRpc.sm_instance_start.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_inspect: async (input) =>
      stateMachinesRpc.sm_instance_inspect.output.parse(
        await handlers.sm_instance_inspect(
          stateMachinesRpc.sm_instance_inspect.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_control: async (input) =>
      stateMachinesRpc.sm_instance_control.output.parse(
        await handlers.sm_instance_control(
          stateMachinesRpc.sm_instance_control.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_instance_signal: async (input) =>
      stateMachinesRpc.sm_instance_signal.output.parse(
        await handlers.sm_instance_signal(
          stateMachinesRpc.sm_instance_signal.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_attention_list: async (input) =>
      stateMachinesRpc.sm_attention_list.output.parse(
        await handlers.sm_attention_list(
          stateMachinesRpc.sm_attention_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_attention_resolve: async (input) =>
      stateMachinesRpc.sm_attention_resolve.output.parse(
        await handlers.sm_attention_resolve(
          stateMachinesRpc.sm_attention_resolve.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_history_list: async (input) =>
      stateMachinesRpc.sm_history_list.output.parse(
        await handlers.sm_history_list(
          stateMachinesRpc.sm_history_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_state_history: async (input) =>
      stateMachinesRpc.sm_state_history.output.parse(
        await handlers.sm_state_history(
          stateMachinesRpc.sm_state_history.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_events_catalog: async (input) =>
      stateMachinesRpc.sm_events_catalog.output.parse(
        await handlers.sm_events_catalog(
          stateMachinesRpc.sm_events_catalog.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_log_read: async (input) =>
      stateMachinesRpc.sm_log_read.output.parse(
        await handlers.sm_log_read(
          stateMachinesRpc.sm_log_read.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_environment_list: async (input) =>
      stateMachinesRpc.sm_environment_list.output.parse(
        await handlers.sm_environment_list(
          stateMachinesRpc.sm_environment_list.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_exception_dismiss: async (input) =>
      stateMachinesRpc.sm_exception_dismiss.output.parse(
        await handlers.sm_exception_dismiss(
          stateMachinesRpc.sm_exception_dismiss.input.parse(input),
          ownerRpcContext,
        ),
      ),
    sm_cycle_inspect: async (input) =>
      stateMachinesRpc.sm_cycle_inspect.output.parse(
        await handlers.sm_cycle_inspect(
          stateMachinesRpc.sm_cycle_inspect.input.parse(input),
          ownerRpcContext,
        ),
      ),
  };
}
