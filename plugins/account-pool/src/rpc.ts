import { traceListSchema, type RequestTraces } from "./traces.js";
import { requirePoolOwner, requirePoolActor } from "./access.js";
import {
  defineRpcContract,
  type ExperimentalPluginRpcHandlerContext,
  type ExperimentalPluginRpcHandlersWithContext,
  type PluginApi,
} from "@omnyo/plugin-sdk";
import { z } from "zod";
import {
  accountAddInputSchema,
  accountAccessInputSchema,
  accountPoolConfigSchema,
  accountPoolConfigSetInputSchema,
  accountIdInputSchema,
  accountPriorityInputSchema,
  accountReorderInputSchema,
  accountSchema,
  accountSummarySchema,
  bypassInputSchema,
  codexLoginCancelSchema,
  codexLoginPollInputSchema,
  codexLoginPollSchema,
  codexLoginStartSchema,
  hubTokenSummarySchema,
  loginTargetSchema,
  routedThreadStatusListSchema,
  statusSchema,
  tokenRotateInputSchema,
  routingSetInputSchema,
  type AccountPoolConfigController,
} from "./contracts.js";
import type { PoolOperations } from "./operations.js";
import type { CodexDeviceLogin } from "./codex-device-login.js";
import { codexResetRpcContract } from "./codex-reset-contract.js";
import type { AccountPoolHub } from "./hub.js";

const ACCOUNT_USAGE_CALLERS = new Set(["omnyo--account-usage"]);

const STATUS_READ_CALLERS = new Set(["omnyo--account-usage", "stats"]);

function requireClient(context: ExperimentalPluginRpcHandlerContext): void {
  requirePoolActor(context);

  if (context.experimental_caller.kind !== "client")
    throw new Error("Account Pooler caller is not authorized");
}

function requireClientOrPlugin(
  context: ExperimentalPluginRpcHandlerContext,
  allowedPlugins: ReadonlySet<string>,
): void {
  requirePoolActor(context);

  if (
    context.experimental_caller.kind === "client" ||
    (context.experimental_caller.kind === "plugin" &&
      allowedPlugins.has(context.experimental_caller.pluginId))
  )
    return;
  throw new Error("Account Pooler caller is not authorized");
}

export function registerCodexResetRpc(
  api: PluginApi,
  hub: AccountPoolHub,
): void {
  const authorize = (context: ExperimentalPluginRpcHandlerContext) => {
    requirePoolOwner(context);

    if (
      context.experimental_caller.kind !== "plugin" ||
      context.experimental_caller.pluginId !== "omnyo--account-usage"
    )
      throw new Error("Codex resets caller is not authorized");
  };

  api.rpc.register(codexResetRpcContract, {
    "experimental_codex-resets.v1.credits": (input, context) => {
      authorize(context);

      return hub.codexResetCredits(input.accountId);
    },
    "experimental_codex-resets.v1.redeem": (input, context) => {
      authorize(context);

      return hub.codexRedeemReset(input);
    },
  });
}

export const accountPoolRpcContract = defineRpcContract({
  "account.add": {
    input: accountAddInputSchema,
    output: accountSchema,
  },
  "account.list": {
    input: z.null(),
    output: z.array(accountSummarySchema),
  },
  "account.remove": {
    input: accountIdInputSchema,
    output: z.object({ removed: z.boolean() }).strict(),
  },
  "account.enable": {
    input: accountIdInputSchema,
    output: z.object({ account: accountSchema.nullable() }).strict(),
  },
  "account.disable": {
    input: accountIdInputSchema,
    output: z.object({ account: accountSchema.nullable() }).strict(),
  },
  "account.setPriority": {
    input: accountPriorityInputSchema,
    output: z.object({ account: accountSchema.nullable() }).strict(),
  },
  "account.setAccess": {
    input: accountAccessInputSchema,
    output: z.object({ account: accountSchema.nullable() }).strict(),
  },
  "account.reorder": {
    input: accountReorderInputSchema,
    output: z.null(),
  },
  "account.refreshUsage": {
    input: z.object({ accountId: z.string().uuid() }).strict(),
    output: z.object({ account: accountSummarySchema.nullable() }).strict(),
  },
  "routing.set": {
    input: routingSetInputSchema,
    output: z
      .object({ provider: z.enum(["claude", "codex"]), enabled: z.boolean() })
      .strict(),
  },
  "config.get": {
    input: z.null(),
    output: accountPoolConfigSchema,
  },
  "config.set": {
    input: accountPoolConfigSetInputSchema,
    output: accountPoolConfigSchema,
  },
  "codexLogin.start": {
    input: loginTargetSchema,
    output: codexLoginStartSchema,
  },
  "codexLogin.poll": {
    input: codexLoginPollInputSchema,
    output: codexLoginPollSchema,
  },
  "codexLogin.cancel": {
    input: codexLoginPollInputSchema,
    output: codexLoginCancelSchema,
  },
  "traces.list": { input: z.null(), output: traceListSchema },
  "status.get": {
    input: z.null(),
    output: statusSchema,
  },
  "status.routedThreads": {
    input: z.null(),
    output: routedThreadStatusListSchema,
  },
  "token.rotate": {
    input: tokenRotateInputSchema,
    output: hubTokenSummarySchema,
  },
  "bypass.set": {
    input: bypassInputSchema,
    output: bypassInputSchema,
  },
});

export function createRpcHandlers(
  operations: PoolOperations,
  codexLogin: CodexDeviceLogin,
  config: AccountPoolConfigController,
  traces: RequestTraces,
): ExperimentalPluginRpcHandlersWithContext<typeof accountPoolRpcContract> {
  return {
    "account.add": (input, context) => {
      requireClient(context);

      return operations.add(input, requirePoolActor(context));
    },
    "account.list": (_input, context) => {
      requireClient(context);

      return operations.list(requirePoolActor(context));
    },
    "account.remove": async ({ id }, context) => {
      requireClient(context);

      return {
        removed: await operations.remove(id, requirePoolActor(context)),
      };
    },
    "account.enable": async ({ id }, context) => {
      requireClient(context);

      return {
        account: await operations.enable(id, requirePoolActor(context)),
      };
    },
    "account.disable": async ({ id }, context) => {
      requireClient(context);

      return {
        account: await operations.disable(id, requirePoolActor(context)),
      };
    },
    "account.setPriority": async ({ accountId, priority }, context) => {
      requireClient(context);

      return {
        account: await operations.setPriority(
          accountId,
          priority,
          requirePoolActor(context),
        ),
      };
    },
    "account.refreshUsage": async ({ accountId }, context) => {
      requireClientOrPlugin(context, ACCOUNT_USAGE_CALLERS);

      return {
        account: await operations.refreshUsage(
          accountId,
          requirePoolActor(context),
        ),
      };
    },
    "account.setAccess": async ({ accountId, ...access }, context) => {
      requireClient(context);

      return {
        account: await operations.setAccess(
          accountId,
          access,
          requirePoolActor(context),
        ),
      };
    },
    "account.reorder": async ({ provider, accountIds }, context) => {
      requireClient(context);
      await operations.reorder(provider, accountIds, requirePoolActor(context));

      return null;
    },
    "routing.set": async ({ provider, enabled }, context) => {
      requireClient(context);
      requirePoolOwner(context);
      await operations.setRouting(provider, enabled);

      return { provider, enabled };
    },
    "config.get": (_input, context) => {
      requireClientOrPlugin(context, ACCOUNT_USAGE_CALLERS);
      requirePoolOwner(context);

      return config.get();
    },
    "config.set": (input, context) => {
      requireClient(context);
      requirePoolOwner(context);

      return config.set(input);
    },
    "codexLogin.start": (target, context) => {
      requireClientOrPlugin(context, ACCOUNT_USAGE_CALLERS);

      return codexLogin.start(target, requirePoolActor(context));
    },
    "codexLogin.poll": (input, context) => {
      requireClientOrPlugin(context, ACCOUNT_USAGE_CALLERS);

      return codexLogin.poll(input, requirePoolActor(context));
    },
    "codexLogin.cancel": (input, context) => {
      requireClientOrPlugin(context, ACCOUNT_USAGE_CALLERS);

      return { cancelled: codexLogin.cancel(input, requirePoolActor(context)) };
    },
    "traces.list": (_input, context) => {
      requireClient(context);
      requirePoolOwner(context);

      return traces.list();
    },
    "status.get": (_input, context) => {
      requireClientOrPlugin(context, STATUS_READ_CALLERS);

      return operations.status(requirePoolActor(context));
    },
    "status.routedThreads": (_input, context) => {
      requireClient(context);
      requirePoolOwner(context);

      return operations.routedThreadsWithoutLocalLogin();
    },
    "token.rotate": ({ machine }, context) => {
      requireClient(context);
      requirePoolOwner(context);

      return operations.rotateToken(machine);
    },
    "bypass.set": ({ threadId, bypassed }, context) => {
      requireClient(context);
      requirePoolOwner(context);

      return operations.setBypass(threadId, bypassed);
    },
  };
}
