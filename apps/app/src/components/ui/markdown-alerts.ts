import type { Blockquote, Nodes } from "mdast";
import type {} from "mdast-util-to-hast";
import { visit } from "unist-util-visit";

export const MARKDOWN_ALERT_KINDS = [
  "note",
  "tip",
  "important",
  "warning",
  "caution",
] as const;

export type MarkdownAlertKind = (typeof MARKDOWN_ALERT_KINDS)[number];

export const MARKDOWN_ALERT_PROPERTY = "dataMarkdownAlert";

/** GitHub alert marker, alone on the blockquote's first line. */
const MARKDOWN_ALERT_MARKER =
  /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\r?\n|$)/iu;

export function readMarkdownAlertKind(
  value: unknown,
): MarkdownAlertKind | null {
  return typeof value === "string" &&
    (MARKDOWN_ALERT_KINDS as readonly string[]).includes(value)
    ? (value as MarkdownAlertKind)
    : null;
}

function markBlockquoteAlert(node: Blockquote): void {
  const paragraph = node.children[0];

  if (paragraph?.type !== "paragraph") return;
  const first = paragraph.children[0];

  if (first?.type !== "text") return;
  const match = MARKDOWN_ALERT_MARKER.exec(first.value);
  const kind = readMarkdownAlertKind(match?.[1]?.toLowerCase());

  if (match === null || kind === null) return;
  first.value = first.value.slice(match[0].length);

  if (first.value === "") {
    paragraph.children.shift();

    // INVARIANT: remark-breaks turns the marker line's newline into a break.
    if (paragraph.children[0]?.type === "break") paragraph.children.shift();
  }

  if (paragraph.children.length === 0) node.children.shift();

  node.data = {
    ...node.data,
    hProperties: {
      ...node.data?.hProperties,
      [MARKDOWN_ALERT_PROPERTY]: kind,
    },
  };
}

export function remarkMarkdownAlerts() {
  return (tree: Nodes, file: { value: unknown }): void => {
    if (typeof file.value === "string" && !file.value.includes("[!")) return;

    visit(tree, "blockquote", markBlockquoteAlert);
  };
}
