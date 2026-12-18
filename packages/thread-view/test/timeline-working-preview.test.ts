import { describe, expect, it } from "vitest";
import type {
  TimelineCommandWorkRow,
  TimelineFileChangeWorkRow,
  TimelineFileReadWorkRow,
  TimelineSearchWorkRow,
} from "@omnyo/server-contract";
import type {
  ThreadTimelineViewRow,
  TimelineWorkSummaryChild,
} from "../src/index.js";
import {
  buildReasoningPreviewSnippet,
  buildWorkSummaryPreview,
  summarizeMiddleFoldedRows,
} from "../src/index.js";

function fileChangeChild(id: string, path: string): TimelineFileChangeWorkRow {
  return {
    id,
    threadId: "t",
    turnId: "turn",
    sourceSeqStart: 1,
    sourceSeqEnd: 1,
    startedAt: 1,
    createdAt: 1,
    kind: "work",
    workKind: "file-change",
    status: "completed",
    callId: `call-${id}`,
    change: {
      path,
      kind: "update",
      movePath: null,
      diff: null,
      diffStats: { added: 1, removed: 0 },
    },
    stdout: null,
    stderr: null,
    approvalStatus: null,
  };
}

function commandChild(id: string, command: string): TimelineCommandWorkRow {
  return {
    id,
    threadId: "t",
    turnId: "turn",
    sourceSeqStart: 4,
    sourceSeqEnd: 4,
    startedAt: 4,
    createdAt: 4,
    completedAt: 5,
    kind: "work",
    workKind: "command",
    status: "completed",
    callId: `call-${id}`,
    command,
    cwd: "/",
    source: null,
    output: "",
    exitCode: 0,
    approvalStatus: null,
    activityIntents: [],
  };
}

describe("timeline working preview helpers", () => {
  it("extracts a clean single-line reasoning snippet capped cleanly", () => {
    expect(buildReasoningPreviewSnippet(null)).toBeNull();
    expect(buildReasoningPreviewSnippet("  \n  ")).toBeNull();
    expect(
      buildReasoningPreviewSnippet(
        "\n## Plan\n- Check **`AGENTS.md`** via [docs](https://omnyohq.com/docs)\nMore text",
      ),
    ).toBe("Plan");
    expect(
      buildReasoningPreviewSnippet("Implementation requires `foo` & **bar**."),
    ).toBe("Implementation requires foo & bar.");
    expect(buildReasoningPreviewSnippet("x".repeat(120))?.length).toBe(90);
    expect(buildReasoningPreviewSnippet("x".repeat(120))?.endsWith("…")).toBe(
      true,
    );
  });

  it("keeps literal brackets and removes complete Markdown link destinations", () => {
    expect(
      buildReasoningPreviewSnippet(
        "[] [unfinished] [docs](https://omnyo.link) [more](elsewhere)",
      ),
    ).toBe("[] [unfinished] docs more");
  });

  it("summarizes file-only vs command work children cleanly", () => {
    const fileChildren: TimelineWorkSummaryChild[] = [
      fileChangeChild("w1", "src/macos-spotlight.ts"),
      fileChangeChild("w2", "src/index.ts"),
      fileChangeChild("w3", "src/commands.ts"),
    ];

    expect(buildWorkSummaryPreview(fileChildren)).toBe(
      "macos-spotlight.ts, index.ts, commands.ts",
    );

    const cmdChildren: TimelineWorkSummaryChild[] = [
      commandChild("c1", "mdutil -sav"),
      commandChild("c2", "git -C /repo status"),
    ];

    expect(buildWorkSummaryPreview(cmdChildren)).toBe(
      "mdutil -sav · git -C /repo status",
    );
  });

  it("flattens bundled children in summarizeMiddleFoldedRows", () => {
    const readRow: TimelineFileReadWorkRow = {
      id: "r1",
      threadId: "t",
      turnId: "turn",
      sourceSeqStart: 1,
      sourceSeqEnd: 1,
      startedAt: 1,
      createdAt: 1,
      completedAt: 2,
      kind: "work",
      workKind: "file-read",
      status: "completed",
      callId: "call-r1",
      path: "AGENTS.md",
      cmd: null,
    };

    const searchRow: TimelineSearchWorkRow = {
      id: "s1",
      threadId: "t",
      turnId: "turn",
      sourceSeqStart: 2,
      sourceSeqEnd: 2,
      startedAt: 2,
      createdAt: 2,
      completedAt: 3,
      kind: "work",
      workKind: "search",
      status: "completed",
      callId: "call-s1",
      mode: "content",
      query: "spotlight",
      path: null,
      cmd: null,
    };

    const bundle: ThreadTimelineViewRow = {
      id: "bundle-1",
      threadId: "t",
      turnId: "turn",
      sourceSeqStart: 1,
      sourceSeqEnd: 3,
      startedAt: 1,
      createdAt: 1,
      kind: "bundle-summary",
      status: "completed",
      children: [readRow, searchRow, commandChild("c1", "pnpm test")],
    };

    const thought: ThreadTimelineViewRow = {
      id: "thought-1",
      threadId: "t",
      turnId: "turn",
      sourceSeqStart: 4,
      sourceSeqEnd: 4,
      startedAt: 4,
      createdAt: 4,
      completedAt: 5,
      kind: "system",
      systemKind: "operation",
      operationKind: "reasoning",
      title: "Thought",
      detail: "Inspect files",
      status: "completed",
      reasoningId: "r-1",
    };

    expect(summarizeMiddleFoldedRows([bundle, thought])).toEqual({
      count: 4,
      breakdown: "1 read, 1 search, 1 command, 1 thought",
      label: "… 4 more actions (1 read, 1 search, 1 command, 1 thought) …",
    });
  });
});
