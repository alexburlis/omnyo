// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultResolvedCodeTheme } from "@omnyo/domain";
import { applyResolvedCodeTheme } from "@/lib/code-theme";
import type { SelectedLineRange } from "@pierre/diffs";
import { DiffReviewLine } from "@/components/git-diff/diff-review-selection";
import { parseGitDiffFiles } from "@/components/git-diff/git-diff-parsing";
import OmnyoDiff from "./OmnyoDiff";

interface RenderedOptions {
  theme: { dark: string; light: string };
  diffStyle: string;
  overflow: string;
  disableLineNumbers: boolean;
  disableFileHeader: boolean;
  expansionLineCount?: number;
  onLineSelectionEnd: (range: SelectedLineRange | null) => void;
  onGutterUtilityClick: (range: SelectedLineRange) => void;
}

const pierre = vi.hoisted(() => ({
  lastOptions: null as RenderedOptions | null,
  lastFileDiff: null as object | null,
  processFileCalls: 0,
}));

vi.mock("@pierre/diffs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@pierre/diffs")>();

  return {
    ...actual,
    processFile: (...args: Parameters<typeof actual.processFile>) => {
      pierre.processFileCalls += 1;

      return actual.processFile(...args);
    },
  };
});

vi.mock("@pierre/diffs/react", async () => {
  const React = await import("react");

  return {
    FileDiff: ({
      fileDiff,
      options,
    }: {
      fileDiff: object;
      options: RenderedOptions;
    }) => {
      pierre.lastFileDiff = fileDiff;
      pierre.lastOptions = options;

      return React.createElement("div", { "data-testid": "pierre-file-diff" });
    },
  };
});

const PATCH = [
  "diff --git a/src/app.ts b/src/app.ts",
  "--- a/src/app.ts",
  "+++ b/src/app.ts",
  "@@ -1,3 +1,3 @@",
  " const a = 1;",
  "-const b = 2;",
  "+const b = 3;",
  " const c = 4;",
  "",
].join("\n");

const FULL_FILE_CONTENTS = {
  old: {
    path: "src/app.ts",
    content: [
      "const a = 1;",
      "const b = 2;",
      "const c = 4;",
      "const oldTail = true;",
      "",
    ].join("\n"),
  },
  new: {
    path: "src/app.ts",
    content: [
      "const a = 1;",
      "const b = 3;",
      "const c = 4;",
      "const newTail = true;",
      "",
    ].join("\n"),
  },
};

function fixture() {
  const file = parseGitDiffFiles(PATCH)[0];

  if (file === undefined) throw new Error("fixture patch did not parse");

  return file;
}

beforeEach(() => {
  pierre.lastOptions = null;
  pierre.lastFileDiff = null;
  pierre.processFileCalls = 0;
  applyResolvedCodeTheme(defaultResolvedCodeTheme);
});

afterEach(() => {
  cleanup();
  applyResolvedCodeTheme(defaultResolvedCodeTheme);
  vi.restoreAllMocks();
});

describe("OmnyoDiff", () => {
  it("preserves Add to chat beside a draft action for the exact selected side", async () => {
    const draft = vi.fn();
    const add = vi.fn();
    const range: SelectedLineRange = { start: 2, end: 2, side: "deletions" };

    render(
      <DiffReviewLine.Provider value={draft}>
        <OmnyoDiff
          file={fixture()}
          view="unified"
          overflow="scroll"
          showLineNumbers
          fullFileContents={null}
          onSelectionAddToChat={add}
        />
      </DiffReviewLine.Provider>,
    );
    await screen.findByTestId("pierre-file-diff");
    act(() => pierre.lastOptions!.onLineSelectionEnd(range));
    expect(screen.queryByText("Draft note")).toBeNull();
    act(() => pierre.lastOptions!.onGutterUtilityClick(range));
    expect(await screen.findByText("Add to chat")).toBeTruthy();
    fireEvent.click(screen.getByText("Draft note"));
    expect(draft).toHaveBeenCalledWith(range);
    expect(add).not.toHaveBeenCalled();
    act(() => pierre.lastOptions!.onGutterUtilityClick(range));
    fireEvent.click(await screen.findByText("Add to chat"));
    expect(add).toHaveBeenCalledWith(expect.stringContaining("-const b = 2;"));
    expect(draft).toHaveBeenCalledTimes(1);
  });

  it("follows the resolved code theme without any consumer watching the DOM", async () => {
    render(
      <OmnyoDiff
        file={fixture()}
        view="unified"
        overflow="scroll"
        showLineNumbers
        fullFileContents={null}
      />,
    );
    await screen.findByTestId("pierre-file-diff");
    expect(pierre.lastOptions?.theme.dark).toBe(defaultResolvedCodeTheme.dark);

    act(() => {
      applyResolvedCodeTheme({
        dark: "custom-dark",
        light: "custom-light",
        files: {},
      });
    });

    expect(pierre.lastOptions?.theme).toEqual({
      dark: "custom-dark",
      light: "custom-light",
    });
  });

  it("enriches matching full contents and enables context expansion", async () => {
    render(
      <OmnyoDiff
        file={fixture()}
        patchText={PATCH}
        view="unified"
        overflow="scroll"
        showLineNumbers
        fullFileContents={FULL_FILE_CONTENTS}
      />,
    );
    await screen.findByTestId("pierre-file-diff");

    expect(pierre.lastOptions?.expansionLineCount).toBe(30);
    expect(pierre.lastFileDiff).toMatchObject({
      isPartial: false,
      additionLines: expect.arrayContaining(["const newTail = true;\n"]),
    });
  });

  it("rejects full contents that do not match the patch", async () => {
    const file = fixture();
    render(
      <OmnyoDiff
        file={file}
        patchText={PATCH}
        view="unified"
        overflow="scroll"
        showLineNumbers
        fullFileContents={{
          old: { path: "src/app.ts", content: "not the old file\n" },
          new: { path: "src/app.ts", content: "not the new file\n" },
        }}
      />,
    );
    await screen.findByTestId("pierre-file-diff");

    expect(pierre.lastFileDiff).toBe(file);
    expect(pierre.lastOptions).not.toHaveProperty("expansionLineCount");
  });

  it("does not reparse when a new wrapper carries the same primitive contents", async () => {
    const file = fixture();

    const { rerender } = render(
      <OmnyoDiff
        file={file}
        patchText={PATCH}
        view="unified"
        overflow="scroll"
        showLineNumbers
        fullFileContents={FULL_FILE_CONTENTS}
      />,
    );

    await screen.findByTestId("pierre-file-diff");
    const firstResolvedFile = pierre.lastFileDiff;
    expect(pierre.processFileCalls).toBe(1);

    rerender(
      <OmnyoDiff
        file={file}
        patchText={PATCH}
        view="unified"
        overflow="scroll"
        showLineNumbers
        fullFileContents={{
          old: { ...FULL_FILE_CONTENTS.old },
          new: { ...FULL_FILE_CONTENTS.new },
        }}
      />,
    );

    expect(pierre.lastFileDiff).toBe(firstResolvedFile);
    expect(pierre.processFileCalls).toBe(1);
  });

  it("maps semantic presentation onto the renderer's options", async () => {
    render(
      <OmnyoDiff
        file={fixture()}
        view="split"
        overflow="wrap"
        showLineNumbers={false}
        fullFileContents={null}
      />,
    );
    await screen.findByTestId("pierre-file-diff");

    expect(pierre.lastOptions?.diffStyle).toBe("split");
    expect(pierre.lastOptions?.overflow).toBe("wrap");
    expect(pierre.lastOptions?.disableLineNumbers).toBe(true);
    expect(pierre.lastOptions?.disableFileHeader).toBe(true);
  });
});
