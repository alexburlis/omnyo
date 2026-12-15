import { maintenanceAccountRevision } from "./workflow-allowance.js";
import { experimental_workflowModelV1 as workflow } from "@omnyo/plugin-sdk/workflow-model";
import { requirePoolOwner } from "./access.js";
import type {
  PluginApi,
  ExperimentalPluginRpcHandlerContext,
} from "@omnyo/plugin-sdk";
import type { AccountPoolHub } from "./hub.js";
import type { AccountStore, RoutingStore } from "./store.js";
import {
  CLAUDE_WORKFLOW_UNAVAILABLE,
  poolWorkflowContract,
  workflowHostContract,
} from "./workflow-contract.js";
import type {
  WorkflowModelCapabilities,
  WorkflowModelResult,
} from "./workflow-contract.js";

function requireMaintenanceOwner(
  ctx: ExperimentalPluginRpcHandlerContext,
  expected: "automations" | "provider-codex",
) {
  if (
    ctx.experimental_callerUser === null &&
    ctx.experimental_caller.kind === "plugin" &&
    ctx.callerSurface === "plugin" &&
    ctx.experimental_caller.pluginId === expected &&
    !ctx.experimental_signal.aborted &&
    ctx.experimental_maintenanceCaller === expected
  )
    return;
  requirePoolOwner(ctx);
}

export function registerMaintenanceAccount(
  api: PluginApi,
  accounts: Pick<AccountStore, "get">,
  routing: Pick<RoutingStore, "isProviderEnabled">,
) {
  api.rpc.register(
    {
      workflowMaintenanceAccount: {
        input: workflow.maintenanceAccount.pick({ accountId: true }),
        output: workflow.maintenanceAccount,
      },
    },
    {
      async workflowMaintenanceAccount({ accountId }, context) {
        requireMaintenanceOwner(context, "automations");
        const caller = context.experimental_caller;

        if (
          caller.kind !== "plugin" ||
          caller.pluginId !== "automations" ||
          !(await routing.isProviderEnabled("codex"))
        )
          throw new Error("Only Automations can review an enabled pool route.");
        const account = await accounts.get(accountId);
        requireMaintenanceOwner(context, "automations");

        if (
          !account ||
          account.ownerUserId !== "local-owner" ||
          !account.enabled ||
          account.provider !== "codex" ||
          account.kind !== "oauth" ||
          !account.codexAccountId
        )
          throw new Error("This Codex subscription is unavailable.");

        return {
          route: "pool" as const,
          accountId,
          accountRevision: maintenanceAccountRevision(account),
        };
      },
    },
  );
}

export function registerWorkflowService(
  api: PluginApi,
  hub: Pick<
    AccountPoolHub,
    "workflowAccount" | "prepareWorkflow" | "hasWorkflowAccounts"
  >,
  routing: Pick<RoutingStore, "isProviderEnabled">,
): void {
  const host = api.hosts.experimental_client({
    contract: workflowHostContract,
  });

  const authorized = (
    context: ExperimentalPluginRpcHandlerContext,
    providerId: string,
    maintenance: boolean,
  ) => {
    if (providerId === "codex" && maintenance)
      requireMaintenanceOwner(context, "provider-codex");
    else requirePoolOwner(context);

    return (
      context.experimental_caller.kind === "plugin" &&
      context.experimental_caller.pluginId === `provider-${providerId}`
    );
  };

  const denial = {
    code: "caller_not_allowed" as const,
    message: "Workflow inference must be requested by the selected provider.",
  };

  const validate = async (input: { hostId: string; model: string }) => {
    const machine = await api.sdk.hosts.get({ hostId: input.hostId });

    if (machine.status !== "connected" || machine.lifecycle.phase !== "active")
      throw new Error("The selected machine is unavailable.");

    if (
      api.server.experimental_appUrl === null &&
      (await api.sdk.system.config()).primaryHostId !== input.hostId
    )
      throw new Error(
        "The selected remote machine cannot reach this Account Pooler.",
      );

    const models = await api.sdk.providers.models({
      hostId: input.hostId,
      providerId: "codex",
    });

    if (
      !models.models.some(
        (model) =>
          model.model === input.model &&
          (model.routeProviderId ?? "codex") === "codex",
      )
    )
      throw new Error("The selected model is unavailable on this machine.");
  };

  const hasConfiguredPool = async () =>
    (await routing.isProviderEnabled("codex")) &&
    (await hub.hasWorkflowAccounts("codex"));

  const claudeDenial = {
    code: "allowance_unavailable" as const,
    message: CLAUDE_WORKFLOW_UNAVAILABLE,
  };

  api.rpc.register(poolWorkflowContract, {
    workflowModelCapabilities: async (
      input,
      context,
    ): Promise<WorkflowModelCapabilities> => {
      if (!authorized(context, input.providerId, !!input.maintenance))
        return { available: false, ...denial };

      if (input.providerId === "claude-code")
        return { available: false, ...claudeDenial };

      try {
        await validate(input);

        if (await hasConfiguredPool()) {
          if (input.maintenance)
            requireMaintenanceOwner(context, "provider-codex");
          await hub.workflowAccount(
            "codex",
            context.experimental_signal,
            "local-owner",
            input.maintenance,
          );

          if (input.maintenance)
            requireMaintenanceOwner(context, "provider-codex");

          return { available: true };
        }

        if (input.maintenance)
          throw new Error("The reviewed pool is unavailable.");

        return await host.call("workflowModelCapabilities", input, {
          hostId: input.hostId,
          signal: context.experimental_signal,
          timeoutMs: 15000,
        });
      } catch (error) {
        return {
          available: false,
          code: "allowance_unavailable",
          message:
            error instanceof Error
              ? error.message
              : "Included subscription allowance is unavailable.",
        };
      }
    },
    workflowModelComplete: async (
      input,
      context,
    ): Promise<WorkflowModelResult> => {
      if (!authorized(context, input.providerId, !!input.maintenance))
        return { ok: false, attemptId: input.attemptId, ...denial };

      if (input.providerId === "claude-code")
        return { ok: false, attemptId: input.attemptId, ...claudeDenial };

      const signal = AbortSignal.any([
        context.experimental_signal,
        AbortSignal.timeout(input.timeoutMs),
      ]);

      try {
        await validate(input);

        if (!(await hasConfiguredPool())) {
          if (input.maintenance)
            throw new Error("The reviewed pool is unavailable.");

          return await host.call(
            "workflowModelComplete",
            { ...input, route: { kind: "native" } },
            { hostId: input.hostId, signal, timeoutMs: input.timeoutMs },
          );
        }

        const { maintenance, hostId, model } = input;

        if (maintenance) requireMaintenanceOwner(context, "provider-codex");

        const lease = await hub.prepareWorkflow(
          input,
          signal,
          "local-owner",
          maintenance
            ? async (phase) => {
                if (!(await routing.isProviderEnabled("codex")))
                  throw new Error("Pool routing is disabled.");

                requireMaintenanceOwner(context, "provider-codex");

                const decision = await api.sdk.plugins.callRpc({
                  pluginId: "automations",
                  method: "bot_maintenance_check",
                  input: { maintenance, hostId, model, phase },
                  signal,
                  outputSchema: workflow.maintenanceDecision,
                });

                requireMaintenanceOwner(context, "provider-codex");

                if (!workflow.maintenanceDecision.parse(decision).allowed)
                  throw new Error("Maintenance source changed.");
              }
            : undefined,
        );

        try {
          const baseUrl = `${(api.server.experimental_appUrl ?? api.server.loopbackBaseUrl).replace(/\/+$/u, "")}/api/v1/plugins/account-pool/http/v1`;

          const result = await host.call(
            "workflowModelComplete",
            {
              ...input,
              route: { kind: "pool", baseUrl, capability: lease.capability },
            },
            { hostId: input.hostId, signal, timeoutMs: input.timeoutMs },
          );

          if (
            maintenance &&
            result.ok &&
            (result.attemptId !== input.attemptId ||
              !lease.verified(result.text))
          )
            return {
              ok: false,
              attemptId: input.attemptId,
              code: "invalid_response",
              message: "Unverified maintenance result.",
            };

          return result;
        } finally {
          lease.revoke();
        }
      } catch {
        return {
          ok: false,
          attemptId: input.attemptId,
          code: context.experimental_signal.aborted
            ? "cancelled"
            : signal.aborted
              ? "timeout"
              : "allowance_unavailable",
          message:
            "The selected machine, model, or included subscription allowance is unavailable.",
        };
      }
    },
  });
}
