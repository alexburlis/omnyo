import { z } from "zod";
import {
  promptMentionResourceSchema,
  type PromptMentionCommandTrigger,
  type PromptMentionResource,
  type PromptTextMention,
} from "@omnyo/domain";
import type { JSONContent } from "@tiptap/react";
import {
  Fragment,
  Slice,
  type Node as ProseMirrorNode,
  type Schema,
} from "@tiptap/pm/model";
import type { Selection } from "@tiptap/pm/state";
import type {
  PromptMentionSuggestion,
  ProviderCommandSuggestion,
} from "@omnyo/client-core";

export interface PromptEditorValue {
  text: string;
  mentions: PromptTextMention[];
}

export interface PromptEditorOffsetSegment {
  textFrom: number;
  textTo: number;
  docFrom: number;
  docTo: number;
  kind: "text" | "mention";
}

interface PromptEditorSerialization extends PromptEditorValue {
  offsetMapping: PromptEditorOffsetSegment[];
}

interface PromptEditorContentValue {
  text: string;
  mentions: readonly PromptTextMention[];
}

interface PromptEditorMentionAttrs {
  resource: PromptMentionResource;
  serializedText: string;
}

const promptEditorMentionAttrsSchema = z.object({
  resource: promptMentionResourceSchema,
  serializedText: z.string().min(1),
});

const parsedMentionAttrsCache = new WeakMap<
  object,
  PromptEditorMentionAttrs | null
>();

export function parsePromptEditorMentionAttrs(
  attrs: ProseMirrorNode["attrs"],
): PromptEditorMentionAttrs | null {
  if (typeof attrs !== "object" || attrs === null) {
    return null;
  }

  const cached = parsedMentionAttrsCache.get(attrs);

  if (cached !== undefined) {
    return cached;
  }

  const result = promptEditorMentionAttrsSchema.safeParse(attrs);
  const parsed = result.success ? result.data : null;
  parsedMentionAttrsCache.set(attrs, parsed);

  return parsed;
}

const WORD_CHARACTER_AT_START = /^[\p{L}\p{N}]/u;

const WORD_CHARACTER_AT_END = /[\p{L}\p{N}]$/u;

function needsMentionSeparator(
  previous: ProseMirrorNode | null,
  next: ProseMirrorNode,
): boolean {
  if (previous === null) return false;

  if (next.type.name === "mention") {
    return (
      previous.type.name === "mention" ||
      (previous.isText && WORD_CHARACTER_AT_END.test(previous.text ?? ""))
    );
  }

  return (
    previous.type.name === "mention" &&
    next.isText &&
    WORD_CHARACTER_AT_START.test(next.text ?? "")
  );
}

function splitTextContent(text: string): JSONContent[] {
  if (text.length === 0) {
    return [];
  }

  const nodes: JSONContent[] = [];
  const parts = text.split("\n");

  for (const [index, part] of parts.entries()) {
    if (index > 0) {
      nodes.push({ type: "hardBreak" });
    }

    if (part.length > 0) {
      nodes.push({ type: "text", text: part });
    }
  }

  return nodes;
}

function normalizeMentions(
  value: PromptEditorContentValue,
): PromptTextMention[] {
  return value.mentions
    .filter(
      (mention) =>
        mention.start >= 0 &&
        mention.end > mention.start &&
        mention.end <= value.text.length,
    )
    .sort((left, right) => left.start - right.start || left.end - right.end);
}

function isQuoteLine(line: string): boolean {
  return line === ">" || line.startsWith("> ");
}

function isBlankLine(line: string): boolean {
  return line.length === 0;
}

function stripQuotePrefix(line: string): string {
  if (line.startsWith("> ")) return line.slice(2);

  if (line === ">") return "";

  return line;
}

interface StrippedLineSpan {
  contentStart: number;
  contentEnd: number;
  innerStart: number;
}

function rebaseMentionsToSpan(
  value: PromptEditorContentValue,
  lineSpans: readonly StrippedLineSpan[],
): PromptTextMention[] {
  const rebased: PromptTextMention[] = [];

  for (const mention of value.mentions) {
    for (const span of lineSpans) {
      if (
        mention.start >= span.contentStart &&
        mention.end <= span.contentEnd
      ) {
        const delta = span.innerStart - span.contentStart;
        rebased.push({
          ...mention,
          start: mention.start + delta,
          end: mention.end + delta,
        });
        break;
      }
    }
  }

  return rebased;
}

function blockquoteFromLines(
  value: PromptEditorContentValue,
  lines: readonly string[],
  lineGlobalStarts: readonly number[],
): JSONContent {
  const strippedLines = lines.map((line) => stripQuotePrefix(line));
  const innerText = strippedLines.join("\n");

  const lineSpans: StrippedLineSpan[] = [];
  let innerCursor = 0;

  for (const [index, line] of lines.entries()) {
    const prefixLength = line.length - strippedLines[index]!.length;
    const contentStart = lineGlobalStarts[index]! + prefixLength;
    const contentEnd = lineGlobalStarts[index]! + line.length;
    lineSpans.push({
      contentStart,
      contentEnd,
      innerStart: innerCursor,
    });
    innerCursor += strippedLines[index]!.length + 1;
  }

  const innerMentions = rebaseMentionsToSpan(value, lineSpans);

  return {
    type: "blockquote",
    content: [
      {
        type: "paragraph",
        content: promptEditorInlineContentFromValue({
          text: innerText,
          mentions: innerMentions,
        }),
      },
    ],
  };
}

function paragraphFromSpan(
  value: PromptEditorContentValue,
  spanStart: number,
  spanEnd: number,
): JSONContent {
  return {
    type: "paragraph",
    content: promptEditorInlineContentFromSourceSpan({
      sourceEnd: spanEnd,
      sourceStart: spanStart,
      value,
    }),
  };
}

function promptEditorContentValueFromSourceSpan({
  sourceEnd,
  sourceStart,
  value,
}: {
  sourceEnd: number;
  sourceStart: number;
  value: PromptEditorContentValue;
}): PromptEditorContentValue {
  const subText = value.text.slice(sourceStart, sourceEnd);

  const subMentions = value.mentions.flatMap((mention) =>
    mention.start >= sourceStart && mention.end <= sourceEnd
      ? [
          {
            ...mention,
            start: mention.start - sourceStart,
            end: mention.end - sourceStart,
          },
        ]
      : [],
  );

  return { text: subText, mentions: subMentions };
}

function promptEditorInlineContentFromSourceSpan({
  sourceEnd,
  sourceStart,
  value,
}: {
  sourceEnd: number;
  sourceStart: number;
  value: PromptEditorContentValue;
}): JSONContent[] {
  return promptEditorInlineContentFromValue(
    promptEditorContentValueFromSourceSpan({
      sourceEnd,
      sourceStart,
      value,
    }),
  );
}

export function promptEditorContentFromValue(
  value: PromptEditorContentValue,
): JSONContent {
  if (value.text.length === 0) {
    return {
      type: "doc",
      content: [{ type: "paragraph", content: [] }],
    };
  }

  const lines = value.text.split("\n");
  const lineGlobalStarts: number[] = [];
  let offset = 0;

  for (const line of lines) {
    lineGlobalStarts.push(offset);
    offset += line.length + 1;
  }

  const blocks: JSONContent[] = [];
  let index = 0;

  while (index < lines.length) {
    const quote = isQuoteLine(lines[index]!);
    let end = index;

    while (end < lines.length && isQuoteLine(lines[end]!) === quote) {
      end += 1;
    }

    const groupLines = lines.slice(index, end);
    const groupStarts = lineGlobalStarts.slice(index, end);

    if (quote) {
      blocks.push(blockquoteFromLines(value, groupLines, groupStarts));

      if (
        isBlankLine(lines[end] ?? "") &&
        end + 1 < lines.length &&
        !isQuoteLine(lines[end + 1]!)
      ) {
        end += 1;
      }
    } else {
      const spanStart = groupStarts[0]!;
      const lastLine = groupLines[groupLines.length - 1]!;
      const spanEnd = groupStarts[groupStarts.length - 1]! + lastLine.length;
      blocks.push(paragraphFromSpan(value, spanStart, spanEnd));
    }

    index = end;
  }

  if (blocks.length === 0) {
    blocks.push({ type: "paragraph", content: [] });
  }

  return { type: "doc", content: blocks };
}

export function promptEditorInlineContentFromValue(
  value: PromptEditorContentValue,
): JSONContent[] {
  const content: JSONContent[] = [];
  let cursor = 0;

  for (const mention of normalizeMentions(value)) {
    if (mention.start < cursor) {
      continue;
    }

    content.push(...splitTextContent(value.text.slice(cursor, mention.start)));
    content.push({
      type: "mention",
      attrs: {
        resource: mention.resource,
        serializedText: value.text.slice(mention.start, mention.end),
      } satisfies PromptEditorMentionAttrs,
    });
    cursor = mention.end;
  }

  content.push(...splitTextContent(value.text.slice(cursor)));

  return content;
}

function serializePromptEditorNode(
  doc: ProseMirrorNode,
  rootPosition: number,
): PromptEditorSerialization {
  let text = "";
  let previousSerializedBlockWasBlockquote: boolean | null = null;
  const mentions: PromptTextMention[] = [];
  const offsetMapping: PromptEditorOffsetSegment[] = [];
  let previousInline: ProseMirrorNode | null = null;

  const appendInlineText = (
    value: string,
    docFrom: number,
    docTo: number,
    kind: PromptEditorOffsetSegment["kind"],
  ): { end: number; start: number } => {
    const start = text.length;
    text += value;
    offsetMapping.push({
      textFrom: start,
      textTo: text.length,
      docFrom,
      docTo,
      kind,
    });

    return { start, end: text.length };
  };

  const appendBlockBoundary = (blockIsBlockquote: boolean) => {
    previousInline = null;

    if (previousSerializedBlockWasBlockquote !== null) {
      text +=
        previousSerializedBlockWasBlockquote && !blockIsBlockquote
          ? "\n\n"
          : "\n";
    }

    previousSerializedBlockWasBlockquote = blockIsBlockquote;
  };

  const appendInline = (node: ProseMirrorNode, nodePosition: number) => {
    if (node.type.name === "text") {
      const value = node.text ?? "";

      if (value.length === 0) {
        return;
      }

      if (needsMentionSeparator(previousInline, node)) {
        text += " ";
      }

      previousInline = node;

      appendInlineText(
        value,
        nodePosition,
        nodePosition + node.nodeSize,
        "text",
      );

      return;
    }

    if (node.type.name === "hardBreak") {
      text += "\n";
      previousInline = null;

      return;
    }

    if (node.type.name === "mention") {
      const attrs = parsePromptEditorMentionAttrs(node.attrs);

      if (attrs) {
        if (needsMentionSeparator(previousInline, node)) {
          text += " ";
        }

        previousInline = node;

        const span = appendInlineText(
          attrs.serializedText,
          nodePosition,
          nodePosition + node.nodeSize,
          "mention",
        );

        mentions.push({
          start: span.start,
          end: span.end,
          resource: attrs.resource,
        });
      }

      return;
    }

    appendChildren(node, nodePosition);
  };

  const appendBlockquote = (node: ProseMirrorNode, nodePosition: number) => {
    const inner = serializePromptEditorNode(node, nodePosition);
    const lines = inner.text.split("\n");
    const prefixedLines: string[] = [];
    const lineEnds: number[] = [];
    const prefixDeltas: number[] = [];
    let lineStart = 0;
    let prefixDelta = 0;

    for (const line of lines) {
      const prefixedLine = line.length > 0 ? `> ${line}` : ">";
      prefixedLines.push(prefixedLine);
      lineEnds.push(lineStart + line.length);
      prefixDelta += prefixedLine.length - line.length;
      prefixDeltas.push(prefixDelta);
      lineStart += line.length + 1;
    }

    const blockStart = text.length;

    text += prefixedLines.join("\n");

    const prefixedOffset = (offset: number): number => {
      let low = 0;
      let high = lines.length - 1;

      while (low < high) {
        const middle = (low + high) >>> 1;

        if (offset <= lineEnds[middle]!) {
          high = middle;
        } else {
          low = middle + 1;
        }
      }

      return offset + prefixDeltas[low]!;
    };

    for (const segment of inner.offsetMapping) {
      offsetMapping.push({
        ...segment,
        textFrom: blockStart + prefixedOffset(segment.textFrom),
        textTo: blockStart + prefixedOffset(segment.textTo),
      });
    }

    for (const innerMention of inner.mentions) {
      mentions.push({
        ...innerMention,
        start: blockStart + prefixedOffset(innerMention.start),
        end: blockStart + prefixedOffset(innerMention.end),
      });
    }
  };

  const appendNode = (node: ProseMirrorNode, nodePosition: number) => {
    if (
      node.type.name === "text" ||
      node.type.name === "hardBreak" ||
      node.type.name === "mention"
    ) {
      appendInline(node, nodePosition);

      return;
    }

    if (node.type.name === "blockquote") {
      appendBlockBoundary(true);
      appendBlockquote(node, nodePosition);

      return;
    }

    if (node.isBlock && node.type.name !== "doc") {
      appendBlockBoundary(false);
      appendChildren(node, nodePosition);

      return;
    }

    appendChildren(node, nodePosition);
  };

  const appendChildren = (node: ProseMirrorNode, nodePosition: number) => {
    let childPosition =
      node.type.name === "doc" ? nodePosition : nodePosition + 1;

    for (let index = 0; index < node.childCount; index += 1) {
      const child = node.child(index);
      appendNode(child, childPosition);
      childPosition += child.nodeSize;
    }
  };

  appendChildren(doc, rootPosition);

  return { text, mentions, offsetMapping };
}

const promptEditorSerializationCache = new WeakMap<
  ProseMirrorNode,
  PromptEditorSerialization
>();

export function promptEditorSerializationFromDoc(
  doc: ProseMirrorNode,
): PromptEditorSerialization {
  const cached = promptEditorSerializationCache.get(doc);

  if (cached !== undefined) {
    return cached;
  }

  const serialized = serializePromptEditorNode(doc, 0);
  promptEditorSerializationCache.set(doc, serialized);

  return serialized;
}

export function promptEditorValueFromDoc(
  doc: ProseMirrorNode,
): PromptEditorValue {
  const { text, mentions } = promptEditorSerializationFromDoc(doc);

  return { text, mentions };
}

export function promptEditorValueFromSlice(
  slice: Slice,
  schema: Schema,
): PromptEditorValue {
  const doc = schema.topNodeType.createAndFill(null, slice.content);

  if (doc) {
    return promptEditorValueFromDoc(doc);
  }

  return {
    text: slice.content.textBetween(0, slice.content.size, "\n"),
    mentions: [],
  };
}

function selectionCoversWholeLines({ $from, $to }: Selection): boolean {
  const startsLine =
    $from.parentOffset === 0 || $from.nodeBefore?.type.name === "hardBreak";

  const endsLine =
    $to.parentOffset === $to.parent.content.size ||
    $to.nodeAfter?.type.name === "hardBreak";

  return startsLine && endsLine;
}

export function promptEditorCopiedSlice(
  slice: Slice,
  selection: Selection,
): Slice {
  if (selectionCoversWholeLines(selection)) {
    return slice;
  }

  const schema = selection.$from.doc.type.schema;
  let { content, openStart, openEnd } = slice;
  let result = slice;

  while (openStart > 0 && openEnd > 0 && content.childCount === 1) {
    const ancestor = content.firstChild!;

    if (ancestor.isTextblock) {
      return new Slice(
        Fragment.from(schema.nodes.paragraph!.create(null, ancestor.content)),
        1,
        1,
      );
    }

    content = ancestor.content;
    openStart -= 1;
    openEnd -= 1;

    if (schema.topNodeType.validContent(content)) {
      result = new Slice(content, openStart, openEnd);
    }
  }

  return result;
}

export function promptEditorClipboardTextFromSlice(
  slice: Slice,
  schema: Schema,
): string {
  return promptEditorValueFromSlice(slice, schema).text;
}

export function promptMentionResourceFromSuggestion(
  suggestion: PromptMentionSuggestion,
): PromptMentionResource {
  if (suggestion.kind === "thread") {
    return {
      kind: "thread",
      threadId: suggestion.threadId,
      projectId: suggestion.projectId,
      label: suggestion.title?.trim() || suggestion.threadId,
    };
  }

  if (suggestion.kind === "project") {
    return {
      kind: "project",
      projectId: suggestion.projectId,
      label: suggestion.name.trim() || suggestion.projectId,
    };
  }

  if (suggestion.kind === "section") {
    return {
      kind: "section",
      sectionId: suggestion.sectionId,
      label: suggestion.name.trim() || suggestion.sectionId,
    };
  }

  if (suggestion.kind === "plugin") {
    return {
      kind: "plugin",
      pluginId: suggestion.pluginId,
      icon: suggestion.icon,
      itemId: suggestion.itemId,
      label: suggestion.title.trim() || suggestion.itemId,
    };
  }

  if (suggestion.kind === "attachment") {
    return {
      kind: "attachment",
      path: suggestion.path,
      label: suggestion.name,
    };
  }

  return {
    kind: "path",
    source: suggestion.source,
    entryKind: suggestion.entryKind,
    path: suggestion.path,
    label: suggestion.name,
  };
}

interface PromptCommandResourceFromSuggestionArgs {
  suggestion: ProviderCommandSuggestion;
  trigger: PromptMentionCommandTrigger;
}

export function promptCommandResourceFromSuggestion({
  suggestion,
  trigger,
}: PromptCommandResourceFromSuggestionArgs): PromptMentionResource {
  return {
    kind: "command",
    trigger,
    name: suggestion.name,
    source: suggestion.source,
    origin: suggestion.origin,
    label: suggestion.name,
    ...(suggestion.skillSelection
      ? { skillSelection: suggestion.skillSelection }
      : {}),
    argumentHint: suggestion.argumentHint,
  };
}
