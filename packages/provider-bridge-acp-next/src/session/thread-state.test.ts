import { describe, expect, it } from "vitest";
import type { AcpConfigOption } from "./session-types.js";
import {
  isUserSelectableSessionOption,
  MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES,
  toThreadProviderCommandsState,
  toThreadSessionOptionsState,
} from "./thread-state.js";

const OPTIONS: readonly AcpConfigOption[] = [
  {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    setMethod: "session/set_config_option",
    currentValue: "default",
    values: [{ value: "default", name: "Default" }],
    groups: [],
  },
  {
    id: "custom_mode",
    name: "Custom Mode",
    category: "mode",
    type: "select",
    setMethod: "session/set_config_option",
    currentValue: "normal",
    values: [{ value: "normal", name: "Normal" }],
    groups: [],
  },
  {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    setMethod: "session/set_config_option",
    currentValue: "m1",
    values: [{ value: "m1", name: "M1" }],
    groups: [],
  },
  {
    id: "web",
    name: "Web search",
    type: "boolean",
    setMethod: "session/set_config_option",
    currentValue: true,
  },
];

describe("toThreadSessionOptionsState", () => {
  it("keeps mode options by default while excluding bridge-managed categories", () => {
    expect(
      toThreadSessionOptionsState(OPTIONS).options.map((option) => option.id),
    ).toEqual(["mode", "custom_mode", "web"]);
  });

  it("excludes mode options when excludeMode is true", () => {
    expect(
      toThreadSessionOptionsState(OPTIONS, { excludeMode: true }).options.map(
        (option) => option.id,
      ),
    ).toEqual(["web"]);
    expect(
      isUserSelectableSessionOption(OPTIONS[0]!, { excludeMode: true }),
    ).toBe(false);
    expect(
      isUserSelectableSessionOption(OPTIONS[1]!, { excludeMode: true }),
    ).toBe(false);
    expect(
      isUserSelectableSessionOption(OPTIONS[3]!, { excludeMode: true }),
    ).toBe(true);
  });
});

describe("toThreadProviderCommandsState", () => {
  const utf8Length = (value: unknown) =>
    new TextEncoder().encode(JSON.stringify(value)).byteLength;

  it("truncates individual description and inputHint strings to 200 characters", () => {
    const state = toThreadProviderCommandsState([
      {
        name: "search",
        description: "a".repeat(350),
        inputHint: "🚀".repeat(250),
      },
    ]);

    expect(state.commands).toHaveLength(1);
    expect(Array.from(state.commands[0]!.description)).toHaveLength(200);
    expect(state.commands[0]!.description.endsWith("…")).toBe(true);
    expect(Array.from(state.commands[0]!.inputHint!)).toHaveLength(200);
    expect(state.commands[0]!.inputHint!.endsWith("…")).toBe(true);
  });

  it("keeps a >140 KB command list under 64 KiB by shedding descriptions first", () => {
    const commands = Array.from({ length: 500 }, (_, index) => ({
      name: `command-${index}`,
      description: `Detailed description for command ${index}: ${"x".repeat(260)}`,
      inputHint: `hint-${index}`,
    }));

    expect(utf8Length({ commands })).toBeGreaterThan(140 * 1024);

    const state = toThreadProviderCommandsState(commands);
    const bytes = utf8Length(state);

    expect(bytes).toBeLessThanOrEqual(MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES);
    expect(bytes).toBeLessThan(64 * 1024);
    expect(state.commands).toHaveLength(500);
    expect(state.commands.map((command) => command.name)).toEqual(
      commands.map((command) => command.name),
    );
    expect(state.commands.some((command) => command.description === "")).toBe(
      true,
    );
  });

  it("trims tail entries when command names alone exceed the byte budget", () => {
    const commands = Array.from({ length: 400 }, (_, index) => ({
      name: `cmd-${index}-${"k".repeat(220)}`,
      description: "desc",
    }));

    const state = toThreadProviderCommandsState(commands);
    const bytes = utf8Length(state);

    expect(bytes).toBeLessThanOrEqual(MAX_PROVIDER_COMMANDS_PAYLOAD_BYTES);
    expect(bytes).toBeLessThan(64 * 1024);
    expect(state.commands.length).toBeGreaterThan(0);
    expect(state.commands.length).toBeLessThan(commands.length);
  });
});
