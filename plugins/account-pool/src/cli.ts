import type { PoolTelemetry } from "./telemetry.js";
import {
  PluginCliError,
  cliCommand,
  defineCli as defineOwnerCli,
  experimental_cliJsonOption,
  experimental_cliOutput,
  experimental_withCliError,
  type PluginApi,
  type PluginCliResult,
  type PluginCliContext,
} from "@omnyo/plugin-sdk";
import { setTimeout as wait } from "node:timers/promises";
import {
  accountAddInputSchema,
  accountIdInputSchema,
  accountPriorityInputSchema,
  accountReorderInputSchema,
  accountPoolConfigSetInputSchema,
  bypassInputSchema,
  codexLoginPollInputSchema,
  CLAUDE_POOL_LOGIN_RETIRED,
  modelFamilySchema,
  parentModeSchema,
  tokenRotateInputSchema,
  routingSetInputSchema,
  type AccountPoolConfig,
  type AccountPoolConfigController,
  type AccountPoolConfigSetInput,
  type AccountSummary,
  type FamilyQuota,
  type LimitWindow,
  type LoginTarget,
  type ModelFamily,
  type PoolProvider,
  type PoolStatus,
  type PoolStatusReport,
} from "./contracts.js";
import type { PoolOperations } from "./operations.js";
import type { CodexDeviceLogin } from "./codex-device-login.js";
import type { AccountPoolHub } from "./hub.js";
import { codexRedeemResetInputSchema } from "./codex-reset-contract.js";

function defineCli(spec: Parameters<typeof defineOwnerCli>[0]) {
  const registration = defineOwnerCli(spec);

  return {
    ...registration,
    run(argv: string[], context: PluginCliContext) {
      if (
        context.experimental_callerUser?.userId !== "local-owner" ||
        context.experimental_callerUser.role !== "owner"
      )
        throw new Error(
          "Account Pooler requires the owner's authenticated session.",
        );

      return registration.run(argv, context);
    },
  };
}

const DESCRIPTION = [
  "Accounts run sequentially by priority, then order added. The current fallback stays active until unavailable.",
  "When this Omnyo server runs inside another Omnyo server's thread, parent proxy routes its pooled traffic through that parent; isolate neutralises the inherited routing.",
  "Reorder includes every account for the provider and changes the next failover sequence; existing conversations stay pinned.",
].join("\n");

const PROVIDER_OPTION = {
  type: "enum",
  values: ["claude", "codex"],
  required: true,
  aliases: ["vendor"],
  description: "Provider this account belongs to",
} as const;

const SESSION_OPTION = {
  type: "string",
  required: true,
  placeholder: "id",
  aliases: ["session-id", "sessionId"],
  description:
    "Session ID printed by `omnyo pool account add --login` or `omnyo pool account login`",
} as const;

const ACCOUNT_ID_POSITIONAL = {
  name: "id",
  description: "Account UUID from `omnyo pool account list`",
  required: true,
} as const;

function formatReset(value: number | null): string {
  return value === null ? "-" : new Date(value).toISOString();
}

function formatUtilization(value: number | null): string {
  return value === null ? "-" : `${Math.round(value * 100)}%`;
}

function familyLabel(family: ModelFamily): string {
  return family[0]?.toUpperCase() + family.slice(1);
}

function formatWindowLabel(window: LimitWindow): string {
  if (window.windowMinutes === null) return window.slot;

  if (window.windowMinutes % 1_440 === 0)
    return `${window.windowMinutes / 1_440}d`;

  if (window.windowMinutes % 60 === 0) return `${window.windowMinutes / 60}h`;

  return `${window.windowMinutes}m`;
}

function formatLimitWindows(windows: readonly LimitWindow[]): string {
  if (windows.length === 0) return "-";

  return windows
    .map(
      (window) =>
        `${formatWindowLabel(window)}=${formatUtilization(window.utilization)} ${formatReset(window.resetAt)}`,
    )
    .join("; ");
}

function formatFamilyQuota(quota: FamilyQuota | null): string {
  if (quota === null) return "-";

  return [
    formatUtilization(quota.utilization),
    quota.status ?? "-",
    formatReset(quota.resetAt),
    quota.source,
  ].join(" ");
}

function formatAccounts(accounts: readonly AccountSummary[]): string {
  if (accounts.length === 0) return "No accounts configured.";

  const families = modelFamilySchema.options.filter((family) =>
    accounts.some((account) => account.familyWeekly[family] !== null),
  );

  return [
    [
      "ID",
      "Label",
      "Email",
      "Provider",
      "Kind",
      "Enabled",
      "Priority",
      "5h",
      "5h reset",
      "7d",
      "7d reset",
      "Windows",
      "Extra usage",
      ...families.map(familyLabel),
      "Status",
    ].join("\t"),
    ...accounts.map((account) =>
      [
        account.id,
        account.label,
        account.email ?? "-",
        account.provider,
        account.kind,
        String(account.enabled),
        String(account.priority),
        formatUtilization(account.fiveHourUtilization),
        formatReset(account.fiveHourResetAt),
        formatUtilization(account.sevenDayUtilization),
        formatReset(account.sevenDayResetAt),
        formatLimitWindows(account.limitWindows),
        account.extraUsage?.status ?? "-",
        ...families.map((family) =>
          formatFamilyQuota(account.familyWeekly[family]),
        ),
        account.status,
      ].join("\t"),
    ),
  ].join("\n");
}

function formatStatus(status: PoolStatusReport): string {
  return [
    `Route: ${status.route}`,
    `Accepting: ${status.accepting}`,
    `Enabled accounts: ${status.enabledAccountCount}`,
    `In flight: ${status.inFlight}`,
    "",
    "Machine tokens:",
    ...(status.hosts.length === 0
      ? ["None minted."]
      : status.hosts.map(
          (host) =>
            `${host.hostName ?? host.hostId}\t${new Date(host.mintedAt).toISOString()}\t${host.lastUsedAt === null ? "never" : new Date(host.lastUsedAt).toISOString()}`,
        )),
    "",
    "Recently routed threads without a local Claude login:",
    ...(status.routedThreadsWithoutLocalLogin.length === 0
      ? ["None."]
      : status.routedThreadsWithoutLocalLogin.map(
          (thread) =>
            `${thread.threadId}\t${thread.hostName ?? thread.hostId}\t${thread.localClaudeStatus}`,
        )),
    "",
    formatAccounts(status.accounts),
  ].join("\n");
}

function formatConfig(config: AccountPoolConfig): string {
  return [
    `anthropicUpstreamBaseUrl: ${config.anthropicUpstreamBaseUrl}`,
    `codexUpstreamBaseUrl: ${config.codexUpstreamBaseUrl}`,
    `switchThreshold: ${config.switchThreshold}`,
    `parentMode: ${config.parentMode}`,
  ].join("\n");
}

function formatParent(parent: PoolStatus["parent"]): string {
  if (parent === null) {
    return "No parent Omnyo server Account Pooler was detected for this instance.";
  }

  return [
    `parent: ${parent.baseUrl}`,
    `mode: ${parent.mode}`,
    `parentServes.claude: ${parent.availability.claude}`,
    `parentServes.codex: ${parent.availability.codex}`,
  ].join("\n");
}

function parseConfigUpdate(
  key: string,
  value: string,
): AccountPoolConfigSetInput {
  if (key === "anthropicUpstreamBaseUrl") {
    return accountPoolConfigSetInputSchema.parse({
      anthropicUpstreamBaseUrl: value,
    });
  }

  if (key === "codexUpstreamBaseUrl") {
    return accountPoolConfigSetInputSchema.parse({
      codexUpstreamBaseUrl: value,
    });
  }

  if (key === "switchThreshold") {
    return accountPoolConfigSetInputSchema.parse({
      switchThreshold: Number(value),
    });
  }

  if (key === "parentMode") {
    return accountPoolConfigSetInputSchema.parse({ parentMode: value });
  }

  throw new PluginCliError(
    "Config key must be anthropicUpstreamBaseUrl, codexUpstreamBaseUrl, switchThreshold, or parentMode.",
    { code: "invalid_value" },
  );
}

function attempt(
  work: () => Promise<PluginCliResult>,
): Promise<PluginCliResult> {
  return experimental_withCliError(work, { code: "pool_command_failed" });
}

function cliOut(
  jsonFlag: boolean | undefined,
  data: unknown,
  text: () => string,
): PluginCliResult {
  return experimental_cliOutput(data, { json: jsonFlag, text });
}

function accountIdCommand(
  summary: string,
  runAction: (
    id: string,
    jsonFlag: boolean | undefined,
  ) => Promise<PluginCliResult>,
  options?: { aliases?: readonly string[] },
) {
  return cliCommand({
    summary,
    ...(options?.aliases ? { aliases: options.aliases } : {}),
    positionals: [ACCOUNT_ID_POSITIONAL],
    options: { json: experimental_cliJsonOption },
    run: (input) =>
      attempt(async () => {
        const { id } = accountIdInputSchema.parse({
          id: input.positionals.id,
        });

        return runAction(id, input.options.json);
      }),
  });
}

export function registerPoolCli(
  api: Pick<PluginApi, "cli">,
  operations: PoolOperations,
  codexLogin: CodexDeviceLogin,
  config: AccountPoolConfigController,
  hub: AccountPoolHub,
  telemetry: PoolTelemetry,
): void {
  async function startLogin(
    provider: PoolProvider,
    target: LoginTarget,
    asJson: boolean,
  ): Promise<PluginCliResult> {
    if (provider === "claude")
      throw new PluginCliError(CLAUDE_POOL_LOGIN_RETIRED, {
        code: "claude_pool_login_retired",
      });

    const started = await codexLogin.start(target);

    return cliOut(asJson, { ok: true, login: started }, () =>
      [
        "Open this URL to sign in to Codex:",
        started.verificationUri,
        "",
        `Enter this code: ${started.userCode}`,
        `Session ID: ${started.sessionId}`,
        "",
        "After authorizing, wait for the login to be saved with:",
        `omnyo pool account login-poll --session ${started.sessionId}`,
      ].join("\n"),
    );
  }

  api.cli.register(
    defineCli({
      name: "pool",
      summary:
        "Manage Claude and Codex accounts and inspect the Account Pooler hub",
      description: DESCRIPTION,
      commands: {
        "account add": cliCommand({
          summary: "Sign in to Codex or add an Anthropic API key",
          description:
            "--login prints the Codex device step and exits. Finish it with `omnyo pool account login-poll`. For a Claude subscription, sign in directly in Claude Code.",
          unexpectedPositionalHint:
            "the provider belongs in --provider <claude|codex>, not a bare argument",
          options: {
            provider: PROVIDER_OPTION,
            login: {
              type: "boolean",
              aliases: ["signin", "sign-in"],
              description:
                "Start a Codex device-code login and print the next command",
            },
            "api-key": {
              type: "string",
              placeholder: "key",
              stdin: true,
              aliases: ["apikey", "key"],
              description:
                "API key for the selected provider. Unsafe: exposes the key in process arguments, shell history, and agent transcripts",
            },
            label: {
              type: "string",
              placeholder: "text",
              aliases: ["name"],
              description:
                "Label shown in listings; defaults to a provider-derived label",
            },
            priority: {
              type: "integer",
              min: -1_000_000,
              max: 1_000_000,
              default: 100,
              placeholder: "n",
              aliases: ["order"],
              description:
                "Failover position; lower numbers run first, ties keep the order added",
            },
            json: experimental_cliJsonOption,
          },
          constraints: [{ kind: "exactly-one", options: ["login", "api-key"] }],
          run: (input) =>
            attempt(async () => {
              const provider = input.options.provider;

              if (input.options.login) {
                return startLogin(
                  provider,
                  {
                    kind: "add",
                    label: input.options.label ?? null,
                    priority: input.options.priority,
                  },
                  input.options.json === true,
                );
              }

              const parsed = accountAddInputSchema.parse({
                provider,
                apiKey: input.options["api-key"],
                label: input.options.label ?? null,
                priority: input.options.priority,
              });

              const account = await operations.add(parsed);

              return cliOut(
                input.options.json,
                { ok: true, account },
                () => `Added ${account.label} (${account.id}).`,
              );
            }),
        }),
        "account login": cliCommand({
          summary:
            "Sign in again to an existing Codex account, keeping its settings and pinned conversations",
          description:
            "Prints the Codex device step and exits. Finish it with `omnyo pool account login-poll`. Sign in to the same ChatGPT account and workspace.",
          aliases: ["account relogin", "account reauth"],
          positionals: [ACCOUNT_ID_POSITIONAL],
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const { id } = accountIdInputSchema.parse({
                id: input.positionals.id,
              });

              const account = (await operations.list()).find(
                (candidate) => candidate.id === id,
              );

              if (account === undefined) {
                throw new PluginCliError(`Account ${id} does not exist.`, {
                  code: "account_not_found",
                });
              }

              return startLogin(
                account.provider,
                { kind: "relogin", accountId: id },
                input.options.json === true,
              );
            }),
        }),
        "account login-poll": cliCommand({
          summary: "Wait for a Codex device-code login to complete",
          description:
            "Blocks until the Codex authorization finishes, fails, or the invocation is cancelled.",
          options: {
            session: SESSION_OPTION,
            json: experimental_cliJsonOption,
          },
          run: (input, ctx) =>
            attempt(async () => {
              const parsed = codexLoginPollInputSchema.parse({
                sessionId: input.options.session,
              });

              const signal = ctx.signal;
              const cancel = () => codexLogin.cancel(parsed);
              signal?.addEventListener("abort", cancel, { once: true });

              try {
                if (signal?.aborted) {
                  cancel();
                  throw (
                    signal.reason ?? new Error("Codex login was cancelled.")
                  );
                }

                while (true) {
                  await wait(
                    codexLogin.nextPollDelayMs(parsed.sessionId),
                    undefined,
                    { signal },
                  );
                  const result = await codexLogin.poll(parsed);

                  if (signal?.aborted) {
                    throw (
                      signal.reason ?? new Error("Codex login was cancelled.")
                    );
                  }

                  if (result.status === "complete") {
                    return cliOut(
                      input.options.json,
                      { ok: true, account: result.account },
                      () =>
                        `Signed in ${result.account.label} (${result.account.id}).`,
                    );
                  }

                  if (result.status === "error") {
                    throw new PluginCliError(result.message, {
                      code: "codex_login_failed",
                    });
                  }
                }
              } catch (error) {
                if (signal?.aborted) codexLogin.cancel(parsed);
                throw error;
              } finally {
                signal?.removeEventListener("abort", cancel);
              }
            }),
        }),
        "account list": cliCommand({
          summary: "List pool accounts and observed quota",
          aliases: ["account ls"],
          suggestFor: ["accounts", "list", "ls"],
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const accounts = await operations.list();

              return cliOut(input.options.json, { accounts }, () =>
                formatAccounts(accounts),
              );
            }),
        }),
        "account remove": accountIdCommand(
          "Remove an account and its secret token file",
          async (id, asJson) => {
            if (!(await operations.remove(id))) {
              throw new PluginCliError(`Account ${id} does not exist.`, {
                code: "account_not_found",
              });
            }

            return cliOut(
              asJson,
              { ok: true, removed: id },
              () => `Removed ${id}.`,
            );
          },
          { aliases: ["account rm", "account delete"] },
        ),
        "account enable": accountIdCommand(
          "Enable an account",
          async (id, asJson) => {
            const account = await operations.enable(id);

            if (account === null) {
              throw new PluginCliError(`Account ${id} does not exist.`, {
                code: "account_not_found",
              });
            }

            return cliOut(
              asJson,
              { ok: true, account },
              () => `Enabled ${id}.`,
            );
          },
        ),
        "account disable": accountIdCommand(
          "Disable an account",
          async (id, asJson) => {
            const account = await operations.disable(id);

            if (account === null) {
              throw new PluginCliError(`Account ${id} does not exist.`, {
                code: "account_not_found",
              });
            }

            return cliOut(
              asJson,
              { ok: true, account },
              () => `Disabled ${id}.`,
            );
          },
        ),
        "account priority": cliCommand({
          summary: "Set an account's position in the failover priority order",
          positionals: [
            ACCOUNT_ID_POSITIONAL,
            {
              name: "priority",
              description: "Whole number; lower numbers run first",
              required: true,
            },
          ],
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const raw = input.positionals.priority;

              if (!/^-?\d+$/.test(raw.trim())) {
                throw new PluginCliError(
                  `invalid value '${raw}' for <priority>. Expected a whole number`,
                  { code: "invalid_value" },
                );
              }

              const parsed = accountPriorityInputSchema.parse({
                accountId: input.positionals.id,
                priority: Number(raw),
              });

              const account = await operations.setPriority(
                parsed.accountId,
                parsed.priority,
              );

              if (account === null) {
                throw new PluginCliError("Account not found.", {
                  code: "account_not_found",
                });
              }

              return cliOut(
                input.options.json,
                { ok: true, account },
                () => `Set ${account.label} priority to ${account.priority}.`,
              );
            }),
        }),
        "account reorder": cliCommand({
          summary: "Set the complete failover order for one provider",
          description:
            "List every account for the provider, including disabled ones, in the order they should be tried.",
          positionals: [
            {
              name: "provider",
              description: "claude or codex",
              required: true,
            },
            {
              name: "account-id",
              description: "Every account UUID for that provider, in order",
              required: true,
              variadic: true,
            },
          ],
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const parsed = accountReorderInputSchema.parse({
                provider: input.positionals.provider,
                accountIds: input.positionals["account-id"],
              });

              await operations.reorder(parsed.provider, parsed.accountIds);

              return cliOut(
                input.options.json,
                {
                  ok: true,
                  provider: parsed.provider,
                  accountIds: parsed.accountIds,
                },
                () => `Updated ${parsed.provider} account order.`,
              );
            }),
        }),
        "account reset-credits": accountIdCommand(
          "List this Codex account's reset credits without using one",
          async (id, asJson) => {
            const result = await hub.codexResetCredits(id);

            return cliOut(
              asJson,
              result,
              () =>
                `${result.availableCount} resets available for ${id}.\n${result.credits.map((credit) => `${credit.id}\t${credit.status}\t${credit.expiresAt ?? "-"}`).join("\n")}`,
            );
          },
        ),
        "account reset": cliCommand({
          summary:
            "Use one Codex reset; requires explicit confirmation and an idempotent request UUID",
          description:
            "This consumes an existing reset credit. After an uncertain failure, retry the identical account, credit and --request-id. No purchases or checkout.",
          positionals: [ACCOUNT_ID_POSITIONAL],
          options: {
            json: experimental_cliJsonOption,
            confirm: {
              type: "boolean",
              description: "Confirm consumption of one existing reset credit",
            },
            "request-id": {
              type: "string",
              required: true,
              description:
                "Fresh UUID for this attempt; reuse on uncertain retries",
            },
            "credit-id": {
              type: "string",
              description:
                "Provider credit identifier from reset-credits; omit for provider selection",
            },
          },
          run: (input) =>
            attempt(async () => {
              if (input.options.confirm !== true)
                throw new PluginCliError(
                  "Use --confirm to consume one Codex reset credit.",
                  { code: "reset_confirmation_required" },
                );

              const parsed = codexRedeemResetInputSchema.parse({
                accountId: input.positionals.id,
                creditId: input.options["credit-id"],
                redeemRequestId: input.options["request-id"],
              });

              const result = await hub.codexRedeemReset(parsed);

              return cliOut(
                input.options.json,
                result,
                () =>
                  `${result.code}${result.usageRefreshError === null ? "" : `\n${result.usageRefreshError}`}`,
              );
            }),
        }),
        "account refresh": accountIdCommand(
          "Refresh one account's observed usage; retries an errored OAuth login and clears the error on success",
          async (id, asJson) => {
            const account = await operations.refreshUsage(id);

            if (account === null) {
              throw new PluginCliError("Account not found.", {
                code: "account_not_found",
              });
            }

            return cliOut(asJson, { ok: true, account }, () =>
              account.error === null
                ? `Refreshed usage for ${id}.`
                : `Account ${id} is still in error: ${account.error}`,
            );
          },
        ),
        traffic: cliCommand({
          summary:
            "Show this UTC month’s Codex request body bytes by chat and route",
          options: { json: experimental_cliJsonOption },
          run: () =>
            attempt(async () => cliOut(true, telemetry.uploads(), () => "")),
        }),
        telemetry: cliCommand({
          summary:
            "Report observed account throughput and quota windows over 30 days",
          options: { json: experimental_cliJsonOption },
          run: () =>
            attempt(async () => cliOut(true, telemetry.report(null), () => "")),
        }),
        status: cliCommand({
          summary: "Show hub, machine token, routing, and account status",
          suggestFor: ["info", "hub"],
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const [poolStatus, routedThreadsWithoutLocalLogin] =
                await Promise.all([
                  operations.status(),
                  operations.routedThreadsWithoutLocalLogin(),
                ]);

              const status: PoolStatusReport = {
                ...poolStatus,
                routedThreadsWithoutLocalLogin,
              };

              return cliOut(input.options.json, status, () =>
                formatStatus(status),
              );
            }),
        }),
        routing: cliCommand({
          summary: "Enable or disable pooled routing for one provider",
          positionals: [
            {
              name: "provider",
              description: "claude or codex",
              required: true,
            },
          ],
          options: {
            off: {
              type: "boolean",
              aliases: ["disable"],
              description: "Disable pooled routing instead of enabling it",
            },
            json: experimental_cliJsonOption,
          },
          run: (input) =>
            attempt(async () => {
              const parsed = routingSetInputSchema.parse({
                provider: input.positionals.provider,
                enabled: !input.options.off,
              });

              await operations.setRouting(parsed.provider, parsed.enabled);

              return cliOut(
                input.options.json,
                {
                  ok: true,
                  provider: parsed.provider,
                  enabled: parsed.enabled,
                },
                () =>
                  `${parsed.enabled ? "Enabled" : "Disabled"} ${parsed.provider} Account Pooler routing.`,
              );
            }),
        }),
        config: cliCommand({
          summary: "Show Account Pooler routing configuration",
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const current = config.get();

              return cliOut(
                input.options.json,
                { ok: true, config: current },
                () => formatConfig(current),
              );
            }),
        }),
        "config set": cliCommand({
          summary: "Update one Account Pooler routing configuration value",
          positionals: [
            {
              name: "key",
              description:
                "anthropicUpstreamBaseUrl, codexUpstreamBaseUrl, switchThreshold, or parentMode",
              required: true,
            },
            {
              name: "value",
              description:
                "Use an HTTP(S) URL, a threshold above 0 and at most 1, or proxy or isolate for parentMode",
              required: true,
            },
          ],
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const next = await config.set(
                parseConfigUpdate(
                  input.positionals.key,
                  input.positionals.value,
                ),
              );

              return cliOut(
                input.options.json,
                { ok: true, config: next },
                () => formatConfig(next),
              );
            }),
        }),
        parent: cliCommand({
          summary:
            "Show or set how this instance uses a parent Omnyo server's Account Pooler",
          positionals: [
            {
              name: "mode",
              description:
                "proxy routes pooled traffic through the parent; isolate neutralises the inherited routing. Omit to report the detected parent",
            },
          ],
          options: { json: experimental_cliJsonOption },
          run: (input) =>
            attempt(async () => {
              const mode = input.positionals.mode;

              if (mode === undefined) {
                const status = await operations.status();

                return cliOut(
                  input.options.json,
                  { ok: true, parent: status.parent },
                  () => formatParent(status.parent),
                );
              }

              const parentMode = parentModeSchema.parse(mode);
              const next = await config.set({ parentMode });

              return cliOut(
                input.options.json,
                { ok: true, parentMode: next.parentMode },
                () =>
                  `Set the Account Pooler parent mode to ${next.parentMode}.`,
              );
            }),
        }),
        "token rotate": cliCommand({
          summary: "Rotate one machine's Account Pooler bearer token",
          description:
            "The previous token keeps working for ten minutes. Tokens are never printed.",
          suggestFor: ["rotate", "token"],
          options: {
            machine: {
              type: "string",
              required: true,
              placeholder: "id-or-name",
              aliases: ["host", "host-id", "machine-id"],
              description:
                "Enrolled machine name or host ID from `omnyo pool status`",
            },
            json: experimental_cliJsonOption,
          },
          run: (input) =>
            attempt(async () => {
              const { machine } = tokenRotateInputSchema.parse({
                machine: input.options.machine,
              });

              const token = await operations.rotateToken(machine);

              return cliOut(
                input.options.json,
                { ok: true, token },
                () =>
                  `Rotated the Account Pooler token for ${token.hostName ?? token.hostId}.`,
              );
            }),
        }),
        bypass: cliCommand({
          summary: "Bypass Account Pooler routing for one thread",
          positionals: [
            {
              name: "thread-id",
              description:
                "Thread that should use its own provider credentials",
            },
          ],
          options: {
            off: {
              type: "boolean",
              aliases: ["disable"],
              description: "Restore pooled routing for the thread",
            },
            json: experimental_cliJsonOption,
          },
          run: (input, ctx) =>
            attempt(async () => {
              const threadId = input.positionals["thread-id"];

              if (threadId === undefined) {
                throw new PluginCliError(
                  "missing required arguments: <thread-id>",
                  {
                    code: "missing_required",
                    ...(ctx.threadId === undefined
                      ? {}
                      : {
                          hint: `This thread is ${ctx.threadId}; re-run with omnyo pool bypass ${ctx.threadId}`,
                        }),
                  },
                );
              }

              const parsed = bypassInputSchema.parse({
                threadId,
                bypassed: !input.options.off,
              });

              const result = await operations.setBypass(
                parsed.threadId,
                parsed.bypassed,
              );

              return cliOut(
                input.options.json,
                {
                  ok: true,
                  threadId: result.threadId,
                  bypassed: result.bypassed,
                },
                () =>
                  `${result.bypassed ? "Enabled" : "Disabled"} Account Pooler bypass for ${result.threadId}.`,
              );
            }),
        }),
      },
    }),
  );
}
