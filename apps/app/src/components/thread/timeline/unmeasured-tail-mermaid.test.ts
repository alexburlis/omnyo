// @vitest-environment jsdom

import type { TimelineRow } from "@omnyo/server-contract";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearMermaidHeightMemoryForTest,
  rememberMermaidDiagramHeight,
} from "@/components/ui/markdown-mermaid-render-cache";
import { timelineTailHasUnmeasuredMermaid } from "./unmeasured-tail-mermaid";

function conversationRow(id: string, text: string): TimelineRow {
  return {
    id,
    threadId: "thr_1",
    turnId: "turn_1",
    sourceSeqStart: 1,
    sourceSeqEnd: 1,
    startedAt: 1,
    createdAt: 1,
    kind: "conversation",
    messageSeq: 1,
    role: "assistant",
    text,
    attachments: null,
    turnRequest: null,
    turnGit: null,
  };
}

function turnRow(id: string, children: TimelineRow[]): TimelineRow {
  return {
    id,
    threadId: "thr_1",
    turnId: id,
    sourceSeqStart: 1,
    sourceSeqEnd: 2,
    startedAt: 1,
    createdAt: 1,
    kind: "turn",
    status: "completed",
    title: "Turn",
    summary: null,
    children,
    completedAt: 2,
    durationMs: 1,
    turnGit: null,
    warnings: [],
    active: false,
  } as unknown as TimelineRow;
}

const SAMPLE_MERMAID = "graph TD\n  A[Start] --> B[End]";

afterEach(() => {
  clearMermaidHeightMemoryForTest();
});

describe("timelineTailHasUnmeasuredMermaid", () => {
  it("returns false when rows are missing, empty, or plain text", () => {
    expect(timelineTailHasUnmeasuredMermaid(undefined)).toBe(false);
    expect(timelineTailHasUnmeasuredMermaid([])).toBe(false);
    expect(
      timelineTailHasUnmeasuredMermaid([
        conversationRow("r1", "Plain message with mermaid word only."),
      ]),
    ).toBe(false);
  });

  it("returns true for unmeasured mermaid fences in top-level and nested turn rows", () => {
    expect(
      timelineTailHasUnmeasuredMermaid([
        conversationRow(
          "r1",
          `Intro\n\n\`\`\`mermaid\n${SAMPLE_MERMAID}\n\`\`\``,
        ),
      ]),
    ).toBe(true);

    expect(
      timelineTailHasUnmeasuredMermaid([
        turnRow("t1", [
          conversationRow(
            "r2",
            "> ```mermaid\n> graph TD\n>   A[Start] --> B[End]\n> ```",
          ),
        ]),
      ]),
    ).toBe(true);
  });

  it("returns false once diagram height is remembered", () => {
    rememberMermaidDiagramHeight(SAMPLE_MERMAID, 640, 240);

    expect(
      timelineTailHasUnmeasuredMermaid([
        conversationRow("r1", `\`\`\`mermaid\n${SAMPLE_MERMAID}\n\`\`\``),
      ]),
    ).toBe(false);
  });

  it("ignores unmeasured mermaid fences older than tailCount", () => {
    const rows: TimelineRow[] = [
      conversationRow("r0", `\`\`\`mermaid\n${SAMPLE_MERMAID}\n\`\`\``),
      conversationRow("r1", "plain 1"),
      conversationRow("r2", "plain 2"),
      conversationRow("r3", "plain 3"),
    ];

    expect(timelineTailHasUnmeasuredMermaid(rows, 3)).toBe(false);
    expect(timelineTailHasUnmeasuredMermaid(rows, 4)).toBe(true);
  });
});
