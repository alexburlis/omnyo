import {
  Fragment,
  cloneElement,
  createElement,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";

export const STREAMING_WORD_ATTRIBUTE = "data-streaming-word";

export const STREAMING_WORD_LIMIT = 16;

const STREAMING_WORD_BLOCK_TAGS = new Set([
  "blockquote",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "ol",
  "p",
  "ul",
]);

const STREAMING_WORD_INLINE_TAGS = new Set([
  "b",
  "del",
  "em",
  "i",
  "s",
  "strong",
]);

type StreamingWordDescent = "block" | "fragment" | "inline" | "opaque";

interface StreamingWordElementProps {
  children?: ReactNode;
  node?: unknown;
}

interface StreamingWordCursor {
  count: number;
  inWord: boolean;
}

function elementTagName(
  element: ReactElement<StreamingWordElementProps>,
): string | null {
  if (typeof element.type === "string") return element.type;

  const node = element.props.node;

  if (typeof node !== "object" || node === null || !("tagName" in node)) {
    return null;
  }

  return typeof node.tagName === "string" ? node.tagName : null;
}

function streamingWordDescent(
  element: ReactElement<StreamingWordElementProps>,
): StreamingWordDescent {
  if (element.type === Fragment) return "fragment";
  const tagName = elementTagName(element);

  if (tagName === null) return "opaque";

  if (STREAMING_WORD_BLOCK_TAGS.has(tagName)) return "block";

  return STREAMING_WORD_INLINE_TAGS.has(tagName) ? "inline" : "opaque";
}

function countStreamingWords(
  node: ReactNode,
  cursor: StreamingWordCursor,
): void {
  if (typeof node === "string" || typeof node === "number") {
    wrapStreamingWordText(String(node), cursor, Infinity);

    return;
  }

  if (Array.isArray(node)) {
    for (const child of node) countStreamingWords(child, cursor);

    return;
  }

  if (!isValidElement<StreamingWordElementProps>(node)) return;
  const descent = streamingWordDescent(node);

  if (descent === "opaque") {
    cursor.inWord = false;

    return;
  }

  if (descent === "block") cursor.inWord = false;
  countStreamingWords(node.props.children, cursor);

  if (descent === "block") cursor.inWord = false;
}

function wrapStreamingWordText(
  text: string,
  cursor: StreamingWordCursor,
  firstWrapped: number,
): ReactNode {
  if (!text) return text;

  if (cursor.inWord && /^\S/u.test(text)) cursor.count -= 1;

  const words = /\S+/gu;
  let end = 0;

  while (cursor.count < firstWrapped) {
    if (!words.test(text)) {
      cursor.inWord = end === text.length;

      return text;
    }

    cursor.count += 1;
    end = words.lastIndex;
  }

  let match = words.exec(text);

  if (!match) {
    cursor.inWord = end === text.length;

    return text;
  }

  const parts: ReactNode[] = [];
  let plainStart = 0;

  while (match) {
    if (plainStart < match.index)
      parts.push(text.slice(plainStart, match.index));
    const ordinal = cursor.count++;
    parts.push(
      createElement(
        "span",
        { key: ordinal, [STREAMING_WORD_ATTRIBUTE]: ordinal },
        match[0],
      ),
    );
    plainStart = words.lastIndex;
    match = words.exec(text);
  }

  cursor.inWord = plainStart === text.length;

  if (!cursor.inWord) parts.push(text.slice(plainStart));

  return parts;
}

function wrapStreamingWordNode(
  node: ReactNode,
  cursor: StreamingWordCursor,
  firstWrapped: number,
): ReactNode {
  if (typeof node === "string" || typeof node === "number") {
    return wrapStreamingWordText(String(node), cursor, firstWrapped);
  }

  if (Array.isArray(node)) {
    let changed = false;

    const children = node.map((child: ReactNode) => {
      const next = wrapStreamingWordNode(child, cursor, firstWrapped);

      if (next !== child) changed = true;

      return next;
    });

    return changed ? children : node;
  }

  if (!isValidElement<StreamingWordElementProps>(node)) return node;
  const descent = streamingWordDescent(node);

  if (descent === "opaque") {
    cursor.inWord = false;

    return node;
  }

  if (descent === "block") cursor.inWord = false;
  const children = node.props.children;
  const nextChildren = wrapStreamingWordNode(children, cursor, firstWrapped);

  if (descent === "block") cursor.inWord = false;

  return nextChildren === children
    ? node
    : cloneElement(node, undefined, nextChildren);
}

export function wrapStreamingTailWords(node: ReactNode): ReactNode {
  const counted: StreamingWordCursor = { count: 0, inWord: false };
  countStreamingWords(node, counted);

  if (counted.count === 0) return node;

  return wrapStreamingWordNode(
    node,
    { count: 0, inWord: false },
    Math.max(0, counted.count - STREAMING_WORD_LIMIT),
  );
}
