import { experimental_useAppNavigate } from "@omnyo/plugin-sdk/app";
import { Fragment, memo, type ReactNode } from "react";
import type { CustomEmojiSummary } from "../contract-shared";
import { WELL_INSET_CLASS, WELL_INSET_SUBTLE_CLASS } from "./depth";

type InlineNode =
  | { kind: "text"; text: string }
  | { kind: "break" }
  | { kind: "code"; text: string }
  | { kind: "strong"; children: InlineNode[] }
  | { kind: "em"; children: InlineNode[] }
  | { kind: "strike"; children: InlineNode[] }
  | { kind: "link"; href: string; children: InlineNode[]; isAuto?: boolean }
  | { kind: "image"; src: string; alt: string }
  | { kind: "thread"; id: string }
  | { kind: "mention"; prefix: string; token: string }
  | { kind: "customEmoji"; raw: string; name: string };

type BlockNode =
  | { kind: "paragraph"; inlines: InlineNode[] }
  | { kind: "heading"; level: 1 | 2 | 3; inlines: InlineNode[] }
  | { kind: "codeblock"; lang: string; code: string }
  | { kind: "blockquote"; lines: InlineNode[][] }
  | { kind: "list"; ordered: boolean; items: InlineNode[][] };

const MAX_AST_CACHE_SIZE = 500;

const astCache = new Map<string, BlockNode[]>();

export function isSafeChatUrl(raw: string): boolean {
  const trimmed = raw.trim();

  if (!trimmed) return false;

  if (trimmed.startsWith("/api/v1/plugins/team-chat/http/")) {
    return true;
  }

  const lower = trimmed.toLowerCase();

  return (
    lower.startsWith("https://") ||
    lower.startsWith("http://") ||
    lower.startsWith("mailto:")
  );
}

function splitTextWithMentionsAndEmoji(text: string, out: InlineNode[]): void {
  const pattern =
    /(?:^|[\s(])@(thread:thr_[\w-]{1,120}|[a-zA-Z0-9._-]{1,48})|:([a-zA-Z0-9_+-]+):/gu;

  let lastIndex = 0;

  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    const full = match[0];

    if (match[1] !== undefined) {
      const atOffset = full.indexOf("@");
      const prefixStart = idx;
      const prefix = full.slice(0, atOffset);

      if (prefixStart > lastIndex) {
        out.push({ kind: "text", text: text.slice(lastIndex, prefixStart) });
      }

      if (match[1].startsWith("thread:")) {
        if (prefix) out.push({ kind: "text", text: prefix });
        out.push({ kind: "thread", id: match[1].slice("thread:".length) });
      } else out.push({ kind: "mention", prefix, token: match[1] });
      lastIndex = idx + full.length;
    } else if (match[2] !== undefined) {
      if (idx > lastIndex) {
        out.push({ kind: "text", text: text.slice(lastIndex, idx) });
      }

      out.push({ kind: "customEmoji", raw: full, name: match[2] });
      lastIndex = idx + full.length;
    }
  }

  if (lastIndex < text.length) {
    out.push({ kind: "text", text: text.slice(lastIndex) });
  }
}

function pushPlainSegment(segment: string, out: InlineNode[]): void {
  if (!segment) return;

  const lines = segment.split("\n");

  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) out.push({ kind: "break" });

    if (lines[i]!.length > 0) {
      splitTextWithMentionsAndEmoji(lines[i]!, out);
    }
  }
}

const INLINE_TOKEN_RE =
  /`([^`\n]+)`|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|~~([^~\n]+?)~~|\*([^*\n]+?)\*|(https?:\/\/[^\s<>()[\]"']+)/gu;

function trimTrailingUrlPunctuation(url: string): {
  href: string;
  trailing: string;
} {
  let end = url.length;

  while (end > 0) {
    const ch = url[end - 1]!;

    if (
      ch === "." ||
      ch === "," ||
      ch === ";" ||
      ch === ":" ||
      ch === "!" ||
      ch === "?"
    ) {
      end -= 1;
      continue;
    }

    break;
  }

  return {
    href: url.slice(0, end),
    trailing: url.slice(end),
  };
}

function parseInline(text: string, depth = 0): InlineNode[] {
  if (!text) return [];

  if (depth > 4) {
    const fallback: InlineNode[] = [];
    pushPlainSegment(text, fallback);

    return fallback;
  }

  const out: InlineNode[] = [];
  let lastIndex = 0;
  const re = new RegExp(INLINE_TOKEN_RE.source, "gu");

  for (const match of text.matchAll(re)) {
    const idx = match.index ?? 0;

    if (idx > lastIndex) {
      pushPlainSegment(text.slice(lastIndex, idx), out);
    }

    if (match[1] !== undefined) {
      out.push({ kind: "code", text: match[1] });
    } else if (match[2] !== undefined && match[3] !== undefined) {
      if (isSafeChatUrl(match[3])) {
        out.push({ kind: "image", alt: match[2], src: match[3] });
      } else {
        pushPlainSegment(match[0], out);
      }
    } else if (match[4] !== undefined && match[5] !== undefined) {
      if (isSafeChatUrl(match[5])) {
        out.push({
          kind: "link",
          href: match[5],
          children: parseInline(match[4], depth + 1),
        });
      } else {
        pushPlainSegment(match[4], out);
      }
    } else if (match[6] !== undefined || match[7] !== undefined) {
      const inner = match[6] ?? match[7] ?? "";
      out.push({ kind: "strong", children: parseInline(inner, depth + 1) });
    } else if (match[8] !== undefined) {
      out.push({ kind: "strike", children: parseInline(match[8], depth + 1) });
    } else if (match[9] !== undefined) {
      out.push({ kind: "em", children: parseInline(match[9], depth + 1) });
    } else if (match[10] !== undefined) {
      const { href, trailing } = trimTrailingUrlPunctuation(match[10]);

      if (isSafeChatUrl(href)) {
        out.push({
          kind: "link",
          href,
          children: [{ kind: "text", text: href }],
          isAuto: true,
        });

        if (trailing) pushPlainSegment(trailing, out);
      } else {
        pushPlainSegment(match[0], out);
      }
    }

    lastIndex = idx + match[0].length;
  }

  if (lastIndex < text.length) {
    pushPlainSegment(text.slice(lastIndex), out);
  }

  return out;
}

function parseMarkdownBlocks(content: string): BlockNode[] {
  const cached = astCache.get(content);

  if (cached !== undefined) {
    astCache.delete(content);
    astCache.set(content, cached);

    return cached;
  }

  const lines = content.replace(/\r\n?/gu, "\n").split("\n");
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;

    if (line.trim() === "") {
      i += 1;
      continue;
    }

    const fenceMatch = /^```([^\s`]*)\s*$/u.exec(line);

    if (fenceMatch) {
      const lang = fenceMatch[1] ?? "";
      const codeLines: string[] = [];
      i += 1;

      while (i < lines.length && !/^```\s*$/u.test(lines[i]!)) {
        codeLines.push(lines[i]!);
        i += 1;
      }

      if (i < lines.length) i += 1;

      blocks.push({ kind: "codeblock", lang, code: codeLines.join("\n") });
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/u.exec(line);

    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3;
      blocks.push({
        kind: "heading",
        level,
        inlines: parseInline(headingMatch[2]!),
      });
      i += 1;
      continue;
    }

    if (/^>\s?/u.test(line)) {
      const quoteLines: InlineNode[][] = [];

      while (i < lines.length && /^>\s?/u.test(lines[i]!)) {
        quoteLines.push(parseInline(lines[i]!.replace(/^>\s?/u, "")));
        i += 1;
      }

      blocks.push({ kind: "blockquote", lines: quoteLines });
      continue;
    }

    if (/^[-*]\s+/u.test(line)) {
      const items: InlineNode[][] = [];

      while (i < lines.length && /^[-*]\s+/u.test(lines[i]!)) {
        items.push(parseInline(lines[i]!.replace(/^[-*]\s+/u, "")));
        i += 1;
      }

      blocks.push({ kind: "list", ordered: false, items });
      continue;
    }

    if (/^\d+\.\s+/u.test(line)) {
      const items: InlineNode[][] = [];

      while (i < lines.length && /^\d+\.\s+/u.test(lines[i]!)) {
        items.push(parseInline(lines[i]!.replace(/^\d+\.\s+/u, "")));
        i += 1;
      }

      blocks.push({ kind: "list", ordered: true, items });
      continue;
    }

    const paraLines: string[] = [];

    while (
      i < lines.length &&
      lines[i]!.trim() !== "" &&
      !/^```/u.test(lines[i]!) &&
      !/^#{1,3}\s+/u.test(lines[i]!) &&
      !/^>\s?/u.test(lines[i]!) &&
      !/^[-*]\s+/u.test(lines[i]!) &&
      !/^\d+\.\s+/u.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!);
      i += 1;
    }

    blocks.push({
      kind: "paragraph",
      inlines: parseInline(paraLines.join("\n")),
    });
  }

  if (astCache.size >= MAX_AST_CACHE_SIZE) {
    const oldest = astCache.keys().next().value;

    if (oldest !== undefined) {
      astCache.delete(oldest);
    }
  }

  astCache.set(content, blocks);

  return blocks;
}

function ThreadReference({ id }: { id: string }) {
  const navigate = experimental_useAppNavigate();

  return (
    <button
      type="button"
      className="font-medium text-timeline-accent underline underline-offset-2"
      onClick={() =>
        navigate.toThread(id, { experimental_userInitiated: true })
      }
    >
      @thread:{id}
    </button>
  );
}

function renderInlines(
  nodes: readonly InlineNode[],
  mentionHandles: ReadonlySet<string> | undefined,
  customEmojisByName: ReadonlyMap<string, CustomEmojiSummary> | undefined,
): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.kind) {
      case "text":
        return <Fragment key={index}>{node.text}</Fragment>;
      case "break":
        return <br key={index} />;
      case "code":
        return (
          <code
            key={index}
            className={`rounded-md bg-surface-recessed px-1.5 py-0.5 font-mono text-xs text-foreground ${WELL_INSET_SUBTLE_CLASS}`}
          >
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={index} className="font-semibold">
            {renderInlines(node.children, mentionHandles, customEmojisByName)}
          </strong>
        );
      case "em":
        return (
          <em key={index} className="italic">
            {renderInlines(node.children, mentionHandles, customEmojisByName)}
          </em>
        );
      case "strike":
        return (
          <del key={index} className="line-through text-muted-foreground">
            {renderInlines(node.children, mentionHandles, customEmojisByName)}
          </del>
        );
      case "link": {
        const external =
          node.href.startsWith("https://") || node.href.startsWith("http://");

        return (
          <a
            key={index}
            href={node.href}
            {...(external
              ? { target: "_blank", rel: "noopener noreferrer" }
              : {})}
            className="font-medium text-timeline-accent underline underline-offset-2 hover:opacity-80"
          >
            {renderInlines(node.children, mentionHandles, customEmojisByName)}
          </a>
        );
      }

      case "image":
        return (
          <img
            key={index}
            src={node.src}
            alt={node.alt}
            loading="lazy"
            decoding="async"
            className="inline-block max-h-60 max-w-xs rounded-lg object-contain align-middle"
          />
        );

      case "thread":
        return <ThreadReference key={index} id={node.id} />;
      case "mention": {
        const lower = node.token.toLowerCase();

        const isValid =
          lower === "channel" ||
          lower === "here" ||
          lower === "everyone" ||
          mentionHandles?.has(lower) === true;

        if (!isValid) {
          return (
            <Fragment key={index}>
              {node.prefix}@{node.token}
            </Fragment>
          );
        }

        return (
          <Fragment key={index}>
            {node.prefix}
            <span className="rounded-md bg-surface-selected px-1 py-0.5 font-semibold text-foreground">
              @{node.token}
            </span>
          </Fragment>
        );
      }

      case "customEmoji": {
        const custom = customEmojisByName?.get(node.name.toLowerCase());

        if (!custom) {
          return <Fragment key={index}>{node.raw}</Fragment>;
        }

        return (
          <img
            key={index}
            src={custom.imageUrl}
            alt={`:${custom.name}:`}
            title={`:${custom.name}:`}
            loading="lazy"
            decoding="async"
            className="inline-block size-4 align-text-bottom object-contain"
          />
        );
      }
    }
  });
}

export const ChatMarkdown = memo(function ChatMarkdown({
  content,
  mentionHandles,
  customEmojisByName,
}: {
  content: string;
  mentionHandles?: ReadonlySet<string>;
  customEmojisByName?: ReadonlyMap<string, CustomEmojiSummary>;
}) {
  if (!content) return null;

  const blocks = parseMarkdownBlocks(content);

  return (
    <div className="space-y-2 break-words text-sm leading-relaxed text-foreground">
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case "paragraph":
            return (
              <p key={idx} className="m-0">
                {renderInlines(
                  block.inlines,
                  mentionHandles,
                  customEmojisByName,
                )}
              </p>
            );
          case "heading": {
            const cls =
              block.level === 1
                ? "text-base font-semibold"
                : block.level === 2
                  ? "text-sm font-semibold"
                  : "text-sm font-medium";

            return (
              <p key={idx} className={cls}>
                {renderInlines(
                  block.inlines,
                  mentionHandles,
                  customEmojisByName,
                )}
              </p>
            );
          }

          case "codeblock":
            return block.lang ? (
              <div
                key={idx}
                className={`rounded-lg bg-surface-recessed p-3 ${WELL_INSET_CLASS}`}
              >
                <div className="mb-1.5 font-mono text-2xs uppercase tracking-wider text-muted-foreground">
                  {block.lang}
                </div>
                <pre className="overflow-x-auto font-mono text-xs leading-relaxed text-foreground">
                  <code data-lang={block.lang} className="whitespace-pre">
                    {block.code}
                  </code>
                </pre>
              </div>
            ) : (
              <pre
                key={idx}
                className={`overflow-x-auto rounded-lg bg-surface-recessed p-3 font-mono text-xs leading-relaxed text-foreground ${WELL_INSET_CLASS}`}
              >
                <code className="whitespace-pre">{block.code}</code>
              </pre>
            );

          case "blockquote":
            return (
              <blockquote
                key={idx}
                className="border-l-2 border-border pl-3 text-foreground"
              >
                {block.lines.map((lineInlines, li) => (
                  <p key={li} className="m-0">
                    {renderInlines(
                      lineInlines,
                      mentionHandles,
                      customEmojisByName,
                    )}
                  </p>
                ))}
              </blockquote>
            );

          case "list": {
            const Tag = block.ordered ? "ol" : "ul";

            const listCls = block.ordered
              ? "list-decimal pl-5 space-y-0.5"
              : "list-disc pl-5 space-y-0.5";

            return (
              <Tag key={idx} className={listCls}>
                {block.items.map((itemInlines, li) => (
                  <li key={li}>
                    {renderInlines(
                      itemInlines,
                      mentionHandles,
                      customEmojisByName,
                    )}
                  </li>
                ))}
              </Tag>
            );
          }
        }
      })}
    </div>
  );
});
