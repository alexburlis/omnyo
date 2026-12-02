import { describe, expect, it } from "vitest";
import { isOmnyoBridgeToolPermission } from "./omnyo-bridge-permission.js";

describe("isOmnyoBridgeToolPermission", () => {
  const toolNames = ["check_ui", "ui_examples"];

  it("matches single- and double-underscore omnyo-bridge tool names", () => {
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
  });

  it("rejects title-only matches, spoofed commands, bare names, non-bridge tools, unknown tools, non-other kinds, and empty tool lists", () => {
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: {
          title: "Run mcp_omnyo-bridge_check_ui",
          kind: "other",
        } as { name?: unknown; kind?: string },
        toolNames,
      }),
    ).toBe(false);
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: {
          title: "sh mcp_omnyo-bridge_check_ui",
          kind: "other",
        } as { name?: unknown; kind?: string },
        toolNames,
      }),
    ).toBe(false);
    expect(
      isOmnyoBridgeToolPermission({
        toolCall: { name: "check_ui", kind: "other" },
        toolNames,
      }),
    ).toBe(false);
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
