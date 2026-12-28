import type {
  ThreadProviderCommandsState,
  ThreadSessionOption,
  ThreadSessionOptionValue,
  ThreadSessionOptionsState,
} from "@omnyo/domain";
import type {
  AcpAvailableCommand,
  AcpBooleanConfigOption,
  AcpConfigOption,
  AcpSelectConfigOption,
} from "./session-types.js";

const MAX_COMMANDS = 500;

const MAX_COMMAND_DESCRIPTION_CHARS = 200;

const MAX_COMMAND_INPUT_HINT_CHARS = 200;

export const MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES = 60 * 1024;

const MAX_OPTIONS = 64;

const MAX_OPTION_VALUES = 1000;

const utf8Encoder = new TextEncoder();

function truncateText(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;

  const chars = Array.from(value);

  if (chars.length <= maxChars) return value;

  return `${chars.slice(0, maxChars - 1).join("")}…`;
}

function serializedByteLength(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength;
}

export function toThreadProviderCommandsState(
  commands: readonly AcpAvailableCommand[],
): ThreadProviderCommandsState {
  const entries = commands
    .filter((command) => command.name.trim() !== "")
    .slice(0, MAX_COMMANDS)
    .map((command) => {
      const description = truncateText(
        command.description,
        MAX_COMMAND_DESCRIPTION_CHARS,
      );

      const inputHint = command.inputHint
        ? truncateText(command.inputHint, MAX_COMMAND_INPUT_HINT_CHARS)
        : undefined;

      return {
        name: command.name,
        description,
        ...(inputHint ? { inputHint } : {}),
      };
    });

  // INVARIANT: exact UTF-8 JSON bytes = '{"commands":[' (13) + ']}' (2) + commas (n - 1).
  const entrySizes = entries.map((entry) => serializedByteLength(entry));

  let totalBytes =
    15 +
    entrySizes.reduce((sum, size) => sum + size, 0) +
    Math.max(0, entries.length - 1);

  if (totalBytes > MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES) {
    for (
      let index = entries.length - 1;
      index >= 0 && totalBytes > MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES;
      index -= 1
    ) {
      const entry = entries[index]!;

      if (entry.description === "") continue;
      const updated = { ...entry, description: "" };
      const nextSize = serializedByteLength(updated);
      totalBytes -= entrySizes[index]! - nextSize;
      entrySizes[index] = nextSize;
      entries[index] = updated;
    }

    for (
      let index = entries.length - 1;
      index >= 0 && totalBytes > MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES;
      index -= 1
    ) {
      const entry = entries[index]!;

      if (entry.inputHint === undefined) continue;
      const updated = { name: entry.name, description: entry.description };
      const nextSize = serializedByteLength(updated);
      totalBytes -= entrySizes[index]! - nextSize;
      entrySizes[index] = nextSize;
      entries[index] = updated;
    }

    while (
      entries.length > 0 &&
      totalBytes > MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES
    ) {
      entries.pop();
      const removed = entrySizes.pop()!;
      totalBytes -= removed + (entries.length > 0 ? 1 : 0);
    }
  }

  while (
    entries.length > 0 &&
    serializedByteLength({ commands: entries }) >
      MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES
  ) {
    entries.pop();
  }

  return { commands: entries };
}

function selectValues(
  option: AcpSelectConfigOption,
): ThreadSessionOptionValue[] {
  const groupNameByValue = new Map<string, string>();

  for (const group of option.groups) {
    for (const value of group.options) {
      groupNameByValue.set(value.value, group.name);
    }
  }

  return option.values
    .filter((value) => value.value !== "")
    .slice(0, MAX_OPTION_VALUES)
    .map((value) => {
      const group = groupNameByValue.get(value.value);

      return {
        id: value.value,
        label: value.name.trim() === "" ? value.value : value.name,
        ...(value.description ? { description: value.description } : {}),
        ...(group ? { group } : {}),
      };
    });
}

const BRIDGE_MANAGED_OPTION_CATEGORIES = new Set(["model", "thought_level"]);

const BRIDGE_MANAGED_SERVICE_TIER_OPTION_ID = "fast";

export interface ThreadSessionOptionFilterOptions {
  excludeMode?: boolean | undefined;
}

export function isUserSelectableSessionOption(
  option: AcpConfigOption,
  filter?: ThreadSessionOptionFilterOptions,
): option is AcpSelectConfigOption | AcpBooleanConfigOption {
  return (
    option.type !== "unsupported" &&
    !(
      option.category !== undefined &&
      BRIDGE_MANAGED_OPTION_CATEGORIES.has(option.category)
    ) &&
    !(
      option.type === "select" &&
      option.id === BRIDGE_MANAGED_SERVICE_TIER_OPTION_ID
    ) &&
    !(
      filter?.excludeMode === true &&
      (option.category === "mode" || option.id === "mode")
    )
  );
}

export function toThreadSessionOptionsState(
  options: readonly AcpConfigOption[],
  filter?: ThreadSessionOptionFilterOptions,
): ThreadSessionOptionsState {
  const sessionOptions: ThreadSessionOption[] = [];

  for (const option of options) {
    if (!isUserSelectableSessionOption(option, filter)) {
      continue;
    }

    const base = {
      id: option.id,
      label: option.name.trim() === "" ? option.id : option.name,
      ...(option.description ? { description: option.description } : {}),
      ...(option.category ? { category: option.category } : {}),
    };

    sessionOptions.push(
      option.type === "boolean"
        ? { ...base, type: "boolean", value: option.currentValue }
        : {
            ...base,
            type: "select",
            value: option.currentValue,
            values: selectValues(option),
          },
    );
  }

  return { options: sessionOptions.slice(0, MAX_OPTIONS) };
}
