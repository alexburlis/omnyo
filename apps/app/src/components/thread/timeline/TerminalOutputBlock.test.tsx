// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ExpandableTimelineRow } from "./ExpandableTimelineRow";
import { TerminalOutputBlock } from "./TerminalOutputBlock";

afterEach(cleanup);

it("reveals the complete command with the outer timeline row", () => {
  const commandLine = [
    "$ run-task \\",
    "  --first-option alpha \\",
    "  --second-option beta \\",
    "  --third-option gamma",
  ].join("\n");

  render(
    <ExpandableTimelineRow
      title={{
        segments: [],
        decorations: [],
        tone: "default",
        action: null,
        plain: "Ran command",
      }}
      titleContent="Ran command"
      renderBody={() => (
        <TerminalOutputBlock
          commandLine={commandLine}
          exitCode={null}
          metadataLines={[]}
          output="done"
          streaming={false}
        />
      )}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Ran command" }));

  const renderedCommand = screen.getByText(
    (_, element) =>
      element?.tagName === "CODE" && element.textContent === commandLine,
  );

  expect(renderedCommand.closest("button")).toBeNull();
  expect(renderedCommand.className).not.toContain("max-h-[2lh]");
  expect(renderedCommand.style.webkitLineClamp).toBe("");
});

it("adds contrast styling only to ANSI span attributes without mutating literal output text", () => {
  const literalText =
    "background-color:var(--ansi-1) and background-color:var(--background)";

  const { container } = render(
    <TerminalOutputBlock
      commandLine=""
      exitCode={0}
      metadataLines={[]}
      output={`\u001b[41mstyled\u001b[0m ${literalText}`}
      streaming={false}
    />,
  );

  const outputNode = container.querySelector(".whitespace-pre");
  expect(outputNode).not.toBeNull();
  expect(outputNode?.textContent).toBe(`styled ${literalText}`);
  const styledSpan = outputNode?.querySelector("span");
  expect(styledSpan?.getAttribute("style")).toBe(
    "background-color:var(--ansi-1);color:var(--ansi-bg-fg-1)",
  );
});
