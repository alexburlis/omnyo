import type { TimelineRow } from "@omnyo/server-contract";
import { hasRememberedMermaidDiagramHeight } from "@/components/ui/markdown-mermaid-render-cache";

const OPENING_MERMAID_FENCE_PATTERN =
  /^([ \t>]*)(`{3,}|~{3,})[ \t]*mermaid(?:\s|$)/iu;

function stripBlockquotePrefix(line: string, depth: number): string {
  let remaining = line;

  for (let index = 0; index < depth; index += 1) {
    const match = /^ {0,3}> ?/u.exec(remaining);

    if (!match) break;
    remaining = remaining.slice(match[0].length);
  }

  return remaining;
}

function extractMermaidSources(text: string): string[] {
  if (!text.toLowerCase().includes("mermaid")) return [];

  const sources: string[] = [];
  const lines = text.split(/\r?\n/u);
  let index = 0;

  while (index < lines.length) {
    const line = lines[index]!;
    const opening = OPENING_MERMAID_FENCE_PATTERN.exec(line);

    if (!opening) {
      index += 1;
      continue;
    }

    const prefix = opening[1] ?? "";
    const fence = opening[2]!;
    const fenceChar = fence[0]!;
    const fenceLength = fence.length;
    const depth = (prefix.match(/>/gu) ?? []).length;

    const closingPattern = new RegExp(
      `^[ \\t>]*${fenceChar}{${fenceLength},}[ \\t]*$`,
      "u",
    );

    const bodyLines: string[] = [];
    index += 1;

    while (index < lines.length) {
      const candidate = lines[index]!;
      index += 1;

      if (closingPattern.test(candidate)) break;
      bodyLines.push(stripBlockquotePrefix(candidate, depth));
    }

    const source = bodyLines.join("\n").replace(/\n$/u, "");

    if (source.length > 0) sources.push(source);
  }

  return sources;
}

function textHasUnmeasuredMermaid(text: string | null | undefined): boolean {
  if (!text) return false;

  return extractMermaidSources(text).some(
    (source) => !hasRememberedMermaidDiagramHeight(source),
  );
}

function rowsHaveUnmeasuredMermaid(rows: readonly TimelineRow[]): boolean {
  for (const row of rows) {
    if (row.kind === "conversation") {
      if (textHasUnmeasuredMermaid(row.text)) return true;
    } else if (row.kind === "turn" && row.children !== null) {
      if (rowsHaveUnmeasuredMermaid(row.children)) return true;
    } else if (row.kind === "work" && row.workKind === "delegation") {
      if (
        (row.childRows !== null && rowsHaveUnmeasuredMermaid(row.childRows)) ||
        textHasUnmeasuredMermaid(row.output)
      ) {
        return true;
      }
    }
  }

  return false;
}

export function timelineTailHasUnmeasuredMermaid(
  rows: readonly TimelineRow[] | undefined,
  tailCount = 6,
): boolean {
  if (!rows || rows.length === 0 || tailCount <= 0) return false;

  return rowsHaveUnmeasuredMermaid(rows.slice(-tailCount));
}
