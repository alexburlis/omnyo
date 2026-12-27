// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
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

it("skips JSON.parse while streaming and switches to highlighted JSON on completion", () => {
  const parseSpy = vi.spyOn(JSON, "parse");
  const jsonOutput = '{"ok":true,"count":42}';

  try {
    const view = render(
      <TerminalOutputBlock
        commandLine=""
        exitCode={null}
        metadataLines={[]}
        output={jsonOutput}
        streaming={true}
      />,
    );

    expect(parseSpy).not.toHaveBeenCalled();
    expect(view.container.querySelector(".whitespace-pre")?.textContent).toBe(
      jsonOutput,
    );

    view.rerender(
      <TerminalOutputBlock
        commandLine=""
        exitCode={0}
        metadataLines={[]}
        output={jsonOutput}
        streaming={false}
      />,
    );

    expect(parseSpy).toHaveBeenCalledTimes(1);
    expect(
      view.container.querySelector("code.omnyo-code-highlight"),
    ).not.toBeNull();
  } finally {
    parseSpy.mockRestore();
  }
});

it("renders plain non-ANSI output as text without escaping bugs", () => {
  const text = "ok <script>alert(1)</script> & ready\nline 2";

  const { container } = render(
    <TerminalOutputBlock
      commandLine=""
      exitCode={0}
      metadataLines={[]}
      output={text}
      streaming={false}
    />,
  );

  expect(container.querySelector("script")).toBeNull();
  const outputNode = container.querySelector(".whitespace-pre");
  expect(outputNode?.textContent).toBe(text);
  expect(outputNode?.innerHTML).toContain("&lt;script&gt;");
});

function renderOutput(output: string): HTMLElement {
  const { container } = render(
    <TerminalOutputBlock
      commandLine=""
      exitCode={0}
      metadataLines={[]}
      output={output}
      streaming={false}
    />,
  );

  const outputNode = container.querySelector<HTMLElement>(".whitespace-pre");

  if (!outputNode) {
    throw new Error("Missing terminal output container");
  }

  return outputNode;
}

it.each(["", "\u001b[32m"])(
  "avoids background replacement passes for output without backgrounds (%j)",
  (prefix) => {
    const text = "build <ok> & ready\n".repeat(1_800);
    const replaceAll = vi.spyOn(String.prototype, "replaceAll");

    try {
      const outputNode = renderOutput(`${prefix}${text}`);

      expect(outputNode.textContent).toBe(text);
      expect(outputNode.innerHTML).toContain("&lt;ok&gt; &amp; ready");
      expect(
        replaceAll.mock.calls.filter(
          ([pattern]) =>
            typeof pattern === "string" &&
            pattern.startsWith("background-color:"),
        ),
      ).toHaveLength(0);
    } finally {
      replaceAll.mockRestore();
    }
  },
);

it.each(Array.from({ length: 16 }, (_, index) => index))(
  "keeps contrast foregrounds for ANSI background %i",
  (colorIndex) => {
    const code = colorIndex < 8 ? 40 + colorIndex : 100 + colorIndex - 8;
    const outputNode = renderOutput(`\u001b[${code}mreadable\u001b[0m`);

    expect(outputNode.textContent).toBe("readable");
    expect(outputNode.innerHTML).toContain(
      `background-color:var(--ansi-${colorIndex});color:var(--ansi-bg-fg-${colorIndex})`,
    );
  },
);

it("does not leak contrast foregrounds after resetting an ANSI background", () => {
  const outputNode = renderOutput("\u001b[41mred\u001b[49mdefault\u001b[0m");

  expect(outputNode.textContent).toBe("reddefault");
  expect(outputNode.innerHTML).toContain(
    '<span style="background-color:var(--ansi-1);color:var(--ansi-bg-fg-1)">red<span style="background-color:var(--background);color:var(--foreground)">default</span></span>',
  );
});
