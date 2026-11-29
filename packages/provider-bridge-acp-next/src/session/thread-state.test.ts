import { describe, expect, it } from "vitest";
import type { AcpConfigOption } from "./session-types.js";
import {
  isUserSelectableSessionOption,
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
