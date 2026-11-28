import { describe, expect, it } from "vitest";
import { isOmnyoBridgeToolPermission } from "./omnyo-bridge-permission.js";

describe("isOmnyoBridgeToolPermission", () => {
  const toolNames = ["check_ui", "ui_examples"];

  it("matches single- and double-underscore omnyo-bridge tool names and titles", () => {
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { name: "mcp_omnyo-bridge_check_ui", kind: "other" },
        toolNames,
      }),
    ).toBe(true);
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { name: "mcp__omnyo-bridge__ui_examples" },
        toolNames,
      }),
    ).toBe(true);
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { title: "Run mcp_omnyo-bridge_check_ui", kind: "other" },
        toolNames,
      }),
    ).toBe(true);
  });

  it("rejects non-bridge tools, unknown tools, non-other kinds, and empty tool lists", () => {
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { name: "mcp_other_check_ui" },
        toolNames,
      }),
    ).toBe(false);
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { name: "mcp_omnyo-bridge_unknown_tool" },
        toolNames,
      }),
    ).toBe(false);
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { name: "mcp_omnyo-bridge_check_ui", kind: "execute" },
        toolNames,
      }),
    ).toBe(false);
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { name: "mcp_omnyo-bridge_check_ui" },
        toolNames: [],
      }),
    ).toBe(false);
  });
});
