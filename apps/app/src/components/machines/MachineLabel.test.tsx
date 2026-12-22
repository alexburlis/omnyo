// @vitest-environment jsdom

import { render, screen } from "@testing-library/react";
import { makeHost } from "@omnyo/test-helpers/domain-fixtures";
import { describe, expect, it } from "vitest";
import { MachineLabel } from "./MachineLabel";

describe("MachineLabel", () => {
  it.each([
    ["wsl", "WSL"],
    ["linux", "Linux"],
    ["win32", "Windows"],
    ["darwin", "macOS"],
  ] as const)(
    "uses the reported %s logo regardless of name",
    (platform, label) => {
      const { container } = render(
        <MachineLabel host={makeHost({ name: "GPU", platform })} />,
      );

      expect(
        screen.getByRole("img", { name: label }).getAttribute("data-platform"),
      ).toBe(platform);
      expect(container.querySelectorAll("svg")).toHaveLength(1);
    },
  );

  it("uses a neutral icon until a machine reports its platform", () => {
    const { container } = render(
      <MachineLabel host={makeHost({ name: "MacBook Pro" })} />,
    );

    expect(screen.getByText("MacBook Pro")).toBeTruthy();
    expect(container.querySelector('[data-icon="Laptop"]')).not.toBeNull();
  });

  it("uses a registered icon for an ephemeral machine whose provider is not loaded", () => {
    const { container } = render(
      <MachineLabel
        host={makeHost({
          name: "Sandbox ugxe6e",
          type: "ephemeral",
          machineProviderId: "unloaded-provider",
        })}
      />,
    );

    expect(
      container.querySelector('[data-icon="ComputerCloud"]'),
    ).not.toBeNull();
    expect(container.querySelector('[data-icon="Zap"]')).toBeNull();
  });
});
