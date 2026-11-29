import { readCliUsageConsent, saveCliUsageConsent } from "../usage-consent.js";
import { Command } from "commander";
import {
  AI_TASKS,
  AI_TEXT_TASKS,
  aiTaskSchema,
  aiTextTaskSchema,
  keyboardCommandIdSchema,
  keyboardPlatformSchema,
  appShortcutSchema,
  appSettingsSchema,
  completedTurnDisplaySchema,
  describeUiPreference,
  experimentKeySchema,
  isUiPreferenceKey,
  parseUiPreferenceValue,
  UI_PREFERENCE_KEYS,
  type AiServiceSelection,
  type AiTask,
  type AppSettings,
  type AppShortcut,
  type CompletedTurnDisplay,
  type ExperimentUpdates,
  type UiPreferenceKey,
  type UiPreferenceValue,
} from "@omnyo/domain";
import { OmnyoHttpError } from "@omnyo/sdk";
import type {
  SystemAiServicesResponse,
  SystemProviderInfo,
} from "@omnyo/server-contract";
import { columnWidths, printBorderlessTable } from "../table.js";
import { outputJson, renderResult, sdkAction } from "./helpers.js";
import { resolveMachineHostId, resolveMachineTargetOption } from "./machine.js";

interface JsonOptions {
  json?: boolean;
}

interface AiServiceSetOptions extends JsonOptions {
  plugin?: string;
}

function requireAiTask(input: string): AiTask {
  const task = aiTaskSchema.safeParse(input);

  if (!task.success) {
    throw new Error(`Unknown task '${input}'. Tasks: ${AI_TASKS.join(", ")}`);
  }

  return task.data;
}

function resolveAiServiceChoice(
  view: SystemAiServicesResponse,
  args: { task: AiTask; choice: string; pluginId: string | undefined },
): AiServiceSelection {
  const { task, choice, pluginId } = args;

  if (choice === "automatic" || choice === "off") {
    if (pluginId !== undefined) {
      throw new Error(`--plugin applies only to a service id, not ${choice}.`);
    }

    return { mode: choice };
  }

  const eligible = view.services.filter((candidate) =>
    candidate.tasks.includes(task),
  );

  const matches = eligible.filter(
    (candidate) =>
      candidate.id === choice &&
      (pluginId === undefined || candidate.pluginId === pluginId),
  );

  const [service] = matches;

  if (service === undefined) {
    const ids = [...new Set(eligible.map((candidate) => candidate.id))];
    const from = pluginId === undefined ? "" : ` from plugin '${pluginId}'`;
    throw new Error(
      `No AI service '${choice}'${from} handles ${task}. Choose automatic, off${ids.length > 0 ? `, or one of: ${ids.join(", ")}` : ""}.`,
    );
  }

  if (matches.length > 1) {
    throw new Error(
      `Several plugins register AI service '${choice}': ${matches.map((candidate) => candidate.pluginId).join(", ")}. Pass --plugin <plugin-id>.`,
    );
  }

  return { mode: "service", pluginId: service.pluginId, serviceId: service.id };
}

function automaticAiServiceFor(
  view: SystemAiServicesResponse,
  task: AiTask,
): SystemAiServicesResponse["services"][number] | null {
  return (
    view.services
      .filter(
        (service) =>
          service.automaticRank !== null &&
          service.tasks.includes(task) &&
          service.status.ready,
      )
      .sort((a, b) => (a.automaticRank ?? 0) - (b.automaticRank ?? 0))[0] ??
    null
  );
}

function describeAiSelection(
  view: SystemAiServicesResponse,
  selection: AiServiceSelection,
): string {
  if (selection.mode === "off") return "Off";

  if (selection.mode === "service") {
    const service = view.services.find(
      (candidate) =>
        candidate.id === selection.serviceId &&
        candidate.pluginId === selection.pluginId,
    );

    return service === undefined
      ? `${selection.serviceId} (unavailable plugin ${selection.pluginId})`
      : service.displayName;
  }

  return "Automatic";
}

function printAiServices(view: SystemAiServicesResponse): void {
  for (const task of AI_TASKS) {
    const selection = view.selections[task];

    const automatic =
      selection.mode === "automatic" ? automaticAiServiceFor(view, task) : null;

    const using =
      selection.mode !== "automatic"
        ? ""
        : automatic === null
          ? " (nothing ready)"
          : ` (using ${automatic.displayName})`;

    console.log(
      `${task.padEnd(16)}${describeAiSelection(view, selection)}${using}`,
    );
  }

  console.log("");

  if (view.services.length === 0) {
    console.log("No plugin registers an AI service.");

    return;
  }

  console.log("Services:");

  for (const service of view.services) {
    const status = service.status.ready
      ? "ready"
      : `not ready: ${service.status.message}`;

    const automatic =
      service.automaticRank === null
        ? ""
        : `  Automatic #${service.automaticRank + 1}`;

    console.log(
      `  ${service.id}  ${service.displayName}  plugin ${service.pluginId}  [${service.tasks.join(", ")}]${automatic}  ${status}`,
    );
  }
}

interface ProviderCompletedTurnDisplayEntry {
  providerId: string;
  displayName: string;
  completedTurnDisplay: CompletedTurnDisplay;
  providerDefault: CompletedTurnDisplay;
  source: "setting" | "provider-default";
}

interface UsageOptions extends JsonOptions {
  refresh?: boolean;
  host?: string;
  machine?: string;
}

function parseBoolean(value: string): boolean {
  if (value === "true" || value === "on") return true;

  if (value === "false" || value === "off") return false;
  throw new Error("value must be true, false, on, or off.");
}

function parseShortcut(value: string): AppShortcut {
  const parts = value
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);

  const key = parts.pop();

  if (key === undefined) throw new Error("shortcut must include a key.");
  const modifiers = new Set(parts.map((part) => part.toLowerCase()));

  for (const modifier of modifiers) {
    if (
      !["mod", "meta", "control", "ctrl", "alt", "shift"].includes(modifier)
    ) {
      throw new Error(`Unknown shortcut modifier '${modifier}'.`);
    }
  }

  return appShortcutSchema.parse({
    key,
    mod: modifiers.has("mod"),
    meta: modifiers.has("meta"),
    control: modifiers.has("control") || modifiers.has("ctrl"),
    alt: modifiers.has("alt"),
    shift: modifiers.has("shift"),
  });
}

function generalSettingValueCandidates(value: string): unknown[] {
  if (value === "on") return [true, value];

  if (value === "off") return [false, value];

  try {
    return [JSON.parse(value), value];
  } catch {
    return [value];
  }
}

function updateGeneralSetting(
  settings: AppSettings,
  key: string,
  value: string,
): AppSettings {
  const settingKey = appSettingsSchema.keyof().safeParse(key);

  if (!settingKey.success) {
    throw new Error(
      `Unknown general setting '${key}'. Known settings: ${appSettingsSchema
        .keyof()
        .options.join(", ")}.`,
    );
  }

  for (const candidate of generalSettingValueCandidates(value)) {
    const updated = appSettingsSchema.strip().safeParse({
      ...settings,
      [settingKey.data]: candidate,
    });

    if (updated.success) return updated.data;
  }

  throw new Error(
    `Invalid value '${value}' for '${settingKey.data}'. Booleans take true, false, on, or off, null clears a nullable setting, and structured values take JSON.`,
  );
}

function describeProviderCompletedTurnDisplay(
  settings: AppSettings,
  provider: SystemProviderInfo,
): ProviderCompletedTurnDisplayEntry {
  const override = settings.providerCompletedTurnDisplay[provider.id];

  return {
    providerId: provider.id,
    displayName: provider.displayName,
    completedTurnDisplay: override ?? provider.completedTurnDisplay,
    providerDefault: provider.completedTurnDisplay,
    source: override === undefined ? "provider-default" : "setting",
  };
}

function printCompletedTurnDisplayTable(
  entries: readonly ProviderCompletedTurnDisplayEntry[],
): void {
  const rows = entries.map((entry) => [
    entry.providerId,
    entry.displayName,
    entry.completedTurnDisplay,
    entry.source === "setting" ? "setting" : "provider default",
  ]);

  printBorderlessTable(
    {
      head: ["ID", "Name", "Finished turns", "Source"],
      colWidths: columnWidths(rows, [2, 4, 14, 6]),
      trimTrailingWhitespace: true,
    },
    rows,
  );
}

function parseCompletedTurnDisplayInput(
  value: string,
): CompletedTurnDisplay | null {
  if (value === "default") return null;
  const parsed = completedTurnDisplaySchema.safeParse(value);

  if (!parsed.success) {
    throw new Error(
      `Invalid finished turn display '${value}'. Use collapse, flat, or default.`,
    );
  }

  return parsed.data;
}

function updateProviderCompletedTurnDisplay(
  settings: AppSettings,
  providerId: string,
  display: CompletedTurnDisplay | null,
): AppSettings {
  const remaining = Object.fromEntries(
    Object.entries(settings.providerCompletedTurnDisplay).filter(
      ([id]) => id !== providerId,
    ),
  );

  return appSettingsSchema.strip().parse({
    ...settings,
    providerCompletedTurnDisplay:
      display === null ? remaining : { ...remaining, [providerId]: display },
  });
}

function requireKnownProvider(
  providers: readonly SystemProviderInfo[],
  providerId: string,
): SystemProviderInfo {
  const provider = providers.find((candidate) => candidate.id === providerId);

  if (provider !== undefined) return provider;
  throw new Error(
    `Unknown provider '${providerId}'. Known providers: ${providers
      .map((candidate) => candidate.id)
      .join(", ")}.`,
  );
}

function experimentUpdate(key: string, value: string): ExperimentUpdates {
  const enabled = parseBoolean(value);
  const experimentKey = experimentKeySchema.safeParse(key);

  if (!experimentKey.success) {
    throw new Error(`Unknown experiment '${key}'.`);
  }

  return { [experimentKey.data]: enabled };
}

function requireUiPreferenceKey(key: string): UiPreferenceKey {
  if (isUiPreferenceKey(key)) return key;
  throw new Error(
    `Unknown UI preference '${key}'. Known preferences: ${UI_PREFERENCE_KEYS.join(", ")}.`,
  );
}

function uiPreferenceValueCandidates(value: string): unknown[] {
  try {
    return [JSON.parse(value), value];
  } catch {
    return [value];
  }
}

function parseUiPreferenceInput<Key extends UiPreferenceKey>(
  key: Key,
  value: string,
): UiPreferenceValue<Key> {
  let message = "";

  for (const candidate of uiPreferenceValueCandidates(value)) {
    const parsed = parseUiPreferenceValue(key, candidate);

    if (parsed.success) return parsed.value;
    message = parsed.message;
  }

  throw new Error(
    `Invalid value '${value}' for '${key}': ${message}. Lists, objects, numbers and null take JSON; plain strings may be unquoted.`,
  );
}

function isUiPreferenceConflict(error: unknown): boolean {
  return error instanceof OmnyoHttpError && error.status === 409;
}

export function registerSettingsCommands(
  program: Command,
  getUrl: () => string,
): void {
  const settings = program
    .command("settings")
    .description("Inspect and update Omnyo settings");

  settings
    .command("show")
    .description("Show server-backed settings and feature state")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        renderResult(opts, await sdk.system.config());
      }),
    );

  const aiServices = settings
    .command("ai-services")
    .description(
      "Choose which plugin AI service writes thread titles, commit messages, and voice transcripts",
    );

  aiServices
    .command("show", { isDefault: true })
    .description("Show each task's selection and every registered AI service")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        renderResult(opts, await sdk.system.aiServices(), printAiServices);
      }),
    );
  aiServices
    .command("set <task> <choice>")
    .description(
      `Set the service for a task (${AI_TASKS.join(", ")}): automatic, off, or a service id`,
    )
    .option(
      "--plugin <plugin-id>",
      "Plugin that registers the service, when several plugins use the same service id",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (
          sdk,
          taskInput: string,
          choice: string,
          opts: AiServiceSetOptions,
        ) => {
          const task = requireAiTask(taskInput);
          const current = await sdk.system.aiServices();

          const result = await sdk.system.setAiServiceSelection({
            task,
            selection: resolveAiServiceChoice(current, {
              task,
              choice,
              pluginId: opts.plugin,
            }),
          });

          renderResult(opts, result, (value) => {
            console.log(
              `${task}: ${describeAiSelection(value, value.selections[task])}`,
            );
          });
        },
      ),
    );
  aiServices
    .command("test <task>")
    .description(
      `Run a sample through the current choice for ${AI_TEXT_TASKS.join(" or ")}`,
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, taskInput: string, opts: JsonOptions) => {
        const task = aiTextTaskSchema.safeParse(taskInput);

        if (!task.success) {
          throw new Error(
            `Unknown task '${taskInput}'. Testable tasks: ${AI_TEXT_TASKS.join(", ")}`,
          );
        }

        const result = await sdk.system.testAiService({ task: task.data });

        renderResult(opts, result, (value) => {
          if (value.ok) {
            console.log(
              `${value.displayName} (${value.durationMs}ms): ${value.text}`,
            );

            return;
          }

          console.log(`Failed after ${value.durationMs}ms: ${value.message}`);
          process.exitCode = 1;
        });
      }),
    );

  const usage = settings
    .command("usage")
    .description(
      "Manage weekly count and this CLI client’s separate product analytics consent",
    );

  const usageOutputOptions = (opts: JsonOptions): JsonOptions => ({
    ...opts,
    json: opts.json ?? usage.opts<JsonOptions>().json,
  });

  usage.hook("preAction", (_parent, command) => {
    if (usage.opts<JsonOptions>().json) command.setOptionValue("json", true);
  });
  usage
    .command("status")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        renderResult(
          usageOutputOptions(opts),
          await sdk.system.experimental_usageStatus(),
        );
      }),
    );

  for (const purpose of ["count", "analytics"] as const)
    usage
      .command(`${purpose} <choice>`)
      .description(
        purpose === "count"
          ? "Set the installation-wide weekly count: on or off"
          : "Consent to product analytics for interactive use from this CLI: on or off",
      )
      .option("--json", "Print machine-readable JSON output")
      .action(
        sdkAction(getUrl, async (sdk, choice: string, opts: JsonOptions) => {
          if (choice !== "on" && choice !== "off")
            throw new Error("Choose on or off");
          const baseUrl = getUrl();
          const stored = readCliUsageConsent(baseUrl);

          if (purpose === "analytics" && choice === "off")
            await saveCliUsageConsent(baseUrl, { ...stored, active: null });

          const result = await sdk.system.experimental_usageConsent({
            purpose: purpose === "analytics" ? "product" : "count",
            choice: choice === "on" ? "granted" : "declined",
            source: "cli",
            ...(stored.active ? { proof: stored.active } : {}),
          });

          if (result.proof) {
            try {
              await saveCliUsageConsent(baseUrl, {
                active: result.proof,
                proofs: [...new Set([...stored.proofs, result.proof])].slice(
                  -64,
                ),
              });
            } catch (error) {
              await sdk.system.experimental_usageConsent({
                purpose: "product",
                choice: "declined",
                source: "cli",
                proof: result.proof,
              });
              throw error;
            }
          }

          renderResult(usageOutputOptions(opts), result.status);
        }),
      );
  usage
    .command("preview")
    .description("Preview allowed synthetic payloads without sending a report")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        renderResult(
          usageOutputOptions(opts),
          await sdk.system.experimental_usagePreview(),
        );
      }),
    );
  usage
    .command("erase")
    .description(
      "Withdraw this CLI client and erase its recorded analytics; retry pending erasure",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        const baseUrl = getUrl();
        const stored = readCliUsageConsent(baseUrl);
        await saveCliUsageConsent(baseUrl, { ...stored, active: null });
        let pending = false;

        for (const proof of stored.proofs) {
          const result =
            await sdk.system.experimental_eraseUsageAnalytics(proof);

          if (result.product.erasure === "pending") pending = true;
        }

        if (!pending)
          await saveCliUsageConsent(
            baseUrl,
            { active: null, proofs: [] },
            stored.proofs,
          );
        const result = { erasure: pending ? "pending" : "complete" };

        renderResult(usageOutputOptions(opts), result, () => {
          console.log(
            pending
              ? "Erasure is pending. Run this command again to retry with the saved proof."
              : "This CLI client’s analytics was erased.",
          );
        });
      }),
    );

  settings
    .command("general <key> <value>")
    .description("Set a Settings → General preference")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (sdk, key: string, value: string, opts: JsonOptions) => {
          const config = await sdk.system.config();

          const result = await sdk.system.updateGeneralSettings(
            updateGeneralSetting(config.generalSettings, key, value),
          );

          renderResult(opts, result, () => {
            console.log(`${key} updated`);
          });
        },
      ),
    );

  settings
    .command("replay-onboarding")
    .description("Show the first-run setup guide again")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        const config = await sdk.system.config();

        const result = await sdk.system.updateGeneralSettings({
          ...config.generalSettings,
          onboardingCompletedAt: null,
        });

        renderResult(opts, result, () => {
          console.log("The setup guide is showing again");
        });
      }),
    );

  settings
    .command("completed-turns [providerId] [display]")
    .description(
      "Show or set whether each provider's finished turns collapse or stay flat (collapse, flat, or default)",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (
          sdk,
          providerId: string | undefined,
          display: string | undefined,
          opts: JsonOptions,
        ) => {
          const [config, providers] = await Promise.all([
            sdk.system.config(),
            sdk.providers.list(),
          ]);

          if (providerId === undefined) {
            const entries = providers.map((provider) =>
              describeProviderCompletedTurnDisplay(
                config.generalSettings,
                provider,
              ),
            );

            if (outputJson(opts, entries)) return;

            if (entries.length === 0) {
              console.log("No providers available");

              return;
            }

            printCompletedTurnDisplayTable(entries);

            return;
          }

          const provider = requireKnownProvider(providers, providerId);

          if (display === undefined) {
            const entry = describeProviderCompletedTurnDisplay(
              config.generalSettings,
              provider,
            );

            renderResult(opts, entry, (value) => {
              printCompletedTurnDisplayTable([value]);
            });

            return;
          }

          const updated = await sdk.system.updateGeneralSettings(
            updateProviderCompletedTurnDisplay(
              config.generalSettings,
              provider.id,
              parseCompletedTurnDisplayInput(display),
            ),
          );

          const entry = describeProviderCompletedTurnDisplay(updated, provider);

          renderResult(opts, entry, (value) => {
            console.log(
              `${provider.id} finished turns: ${value.completedTurnDisplay} (${
                value.source === "setting" ? "setting" : "provider default"
              })`,
            );
          });
        },
      ),
    );

  const ui = settings
    .command("ui")
    .description(
      "Manage server-synced UI preferences such as sidebar layout, navigation and model picker favorites",
    );

  ui.command("list")
    .description("List every UI preference with its value and revision")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        renderResult(opts, await sdk.system.uiPreferences.list(), (result) => {
          for (const key of UI_PREFERENCE_KEYS) {
            const entry = result.preferences[key];
            console.log(
              `${key}  ${JSON.stringify(entry.value)}  (revision ${entry.revision})`,
            );
            console.log(`  ${describeUiPreference(key)}`);
          }
        });
      }),
    );
  ui.command("get <key>")
    .description("Show one UI preference")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, keyInput: string, opts: JsonOptions) => {
        const key = requireUiPreferenceKey(keyInput);
        const { preferences } = await sdk.system.uiPreferences.list();
        const entry = preferences[key];

        renderResult(opts, { key, ...entry }, () => {
          console.log(JSON.stringify(entry.value));
        });
      }),
    );
  ui.command("set <key> <value>")
    .description(
      "Set a UI preference; lists, objects, numbers and null take JSON",
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (sdk, keyInput: string, value: string, opts: JsonOptions) => {
          const key = requireUiPreferenceKey(keyInput);
          const parsedValue = parseUiPreferenceInput(key, value);

          const write = async () => {
            const { preferences } = await sdk.system.uiPreferences.list();

            return sdk.system.uiPreferences.set({
              expectedRevision: preferences[key].revision,
              key,
              value: parsedValue,
            });
          };

          let result;

          try {
            result = await write();
          } catch (error) {
            if (!isUiPreferenceConflict(error)) throw error;
            result = await write();
          }

          renderResult(opts, result, () => {
            console.log(`${key} updated`);
          });
        },
      ),
    );
  ui.command("reset <key>")
    .description("Reset a UI preference to its default")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, keyInput: string, opts: JsonOptions) => {
        const key = requireUiPreferenceKey(keyInput);
        const result = await sdk.system.uiPreferences.reset({ key });

        renderResult(opts, result, () => {
          console.log(`${key} reset`);
        });
      }),
    );

  settings
    .command("experiment <key> <value>")
    .description("Set an experiment value")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (sdk, key: string, value: string, opts: JsonOptions) => {
          const result = await sdk.system.updateExperiments(
            experimentUpdate(key, value),
          );

          renderResult(opts, result, () => {
            console.log(`${key} updated`);
          });
        },
      ),
    );

  const keyboard = settings
    .command("keyboard")
    .description("Manage keyboard settings and shortcut overrides");

  keyboard
    .command("hints <value>")
    .description("Show or hide held-modifier shortcut hints")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, value: string, opts: JsonOptions) => {
        const config = await sdk.system.config();

        const result = await sdk.system.updateGeneralSettings(
          updateGeneralSetting(
            config.generalSettings,
            "showKeyboardHints",
            value,
          ),
        );

        renderResult(opts, result, () => {
          console.log("Keyboard hint visibility updated");
        });
      }),
    );
  keyboard
    .command("list")
    .description("List effective keybindings and overrides")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        const config = await sdk.system.config();

        renderResult(opts, {
          bindings: config.keybindings,
          overrides: config.keybindingOverrides,
        });
      }),
    );
  keyboard
    .command("set <command> <shortcut>")
    .description("Set a command shortcut; use 'disabled' to clear it")
    .option(
      "--platform <platform>",
      "Scope to mac, windows, or linux",
      (value: string) => keyboardPlatformSchema.parse(value),
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (
          sdk,
          commandInput: string,
          shortcut: string,
          opts: JsonOptions & { platform?: "mac" | "windows" | "linux" },
        ) => {
          const command = keyboardCommandIdSchema.parse(commandInput);
          const config = await sdk.system.config();

          const next = config.keybindingOverrides.filter(
            (item) =>
              item.command !== command || item.platform !== opts.platform,
          );

          next.push({
            command,
            ...(opts.platform === undefined ? {} : { platform: opts.platform }),
            shortcut: shortcut === "disabled" ? null : parseShortcut(shortcut),
          });
          const result = await sdk.system.updateKeyboardSettings(next);

          renderResult(opts, result, () => {
            console.log(`Shortcut for ${command} updated`);
          });
        },
      ),
    );
  keyboard
    .command("reset [command]")
    .description("Reset one command override or all keyboard overrides")
    .option(
      "--platform <platform>",
      "Scope to mac, windows, or linux",
      (value: string) => keyboardPlatformSchema.parse(value),
    )
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (
          sdk,
          commandInput: string | undefined,
          opts: JsonOptions & { platform?: "mac" | "windows" | "linux" },
        ) => {
          const config = await sdk.system.config();

          const command =
            commandInput === undefined
              ? undefined
              : keyboardCommandIdSchema.parse(commandInput);

          const next = config.keybindingOverrides.filter(
            (item) =>
              (command !== undefined && item.command !== command) ||
              (opts.platform !== undefined && item.platform !== opts.platform),
          );

          const result = await sdk.system.updateKeyboardSettings(next);

          renderResult(opts, result, () => {
            console.log(
              commandInput
                ? `Shortcut for ${commandInput} reset`
                : "Keyboard overrides reset",
            );
          });
        },
      ),
    );

  usage
    .description("Show provider usage limits or manage usage privacy")
    .option("--refresh", "Fetch fresh usage instead of a cached result")
    .option(
      "--machine <id-or-name>",
      "Machine whose provider usage should be shown",
    )
    .option("--host <id-or-name>", "Alias for --machine")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: UsageOptions) => {
        const target = resolveMachineTargetOption(opts);

        const hostId =
          target === undefined
            ? undefined
            : await resolveMachineHostId({
                serverUrl: getUrl(),
                target,
              });

        const result = await sdk.system.usageLimits({
          hostId,
          refresh: opts.refresh,
        });

        renderResult(opts, result);
      }),
    );

  settings
    .command("version")
    .description("Check the running and latest Omnyo versions")
    .option("--force", "Bypass the latest-version cache")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(
        getUrl,
        async (sdk, opts: JsonOptions & { force?: boolean }) => {
          renderResult(opts, await sdk.system.version({ force: opts.force }));
        },
      ),
    );

  settings
    .command("reload")
    .description("Reload Omnyo's managed configuration")
    .option("--json", "Print machine-readable JSON output")
    .action(
      sdkAction(getUrl, async (sdk, opts: JsonOptions) => {
        renderResult(opts, await sdk.system.reloadConfig(), () => {
          console.log("Configuration reloaded");
        });
      }),
    );
}
