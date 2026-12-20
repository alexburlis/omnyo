import {
  normalizeSlackEmoji,
  replaceInlineSlackEmojis,
  unicodeToSlackEmojiName,
} from "./emoji-map";
import type { SlackMessageRecord } from "./zip-reader";

export { normalizeSlackEmoji, unicodeToSlackEmojiName };

export interface SlackMrkdwnUserTarget {
  teamChatUserId: string;
  handle: string;
  source: "omnyo" | "slack_import" | "slack_bot" | "slack_external";
}

export interface SlackMrkdwnContext {
  usersBySlackId: ReadonlyMap<string, SlackMrkdwnUserTarget>;
  channelSlugsBySlackId: ReadonlyMap<string, string>;
  userGroupsBySlackId?: ReadonlyMap<string, string>;
}

function decodeSlackEntities(text: string): string {
  return text
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&amp;/gu, "&");
}

function encodeSlackEntities(text: string): string {
  return text
    .replace(/&/gu, "&amp;")
    .replace(/</gu, "&lt;")
    .replace(/>/gu, "&gt;");
}

function formatSlackDateFallback(epochRaw: string): string {
  const seconds = Number.parseInt(epochRaw, 10);

  if (!Number.isFinite(seconds) || seconds <= 0) {
    return epochRaw;
  }

  return new Date(seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 16)
    .concat(" UTC");
}

function convertSlackBlockquotes(text: string): string {
  const withMultiLine = text.replace(
    /(^|\n)&gt;&gt;&gt;\s?([\s\S]*)$/gu,
    (_full, lead: string, rest: string) => {
      const quoted = rest
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");

      return `${lead}${quoted}`;
    },
  );

  return withMultiLine.replace(/(^|\n)&gt;\s?/gu, "$1> ");
}

function convertSlackInlineDelimiters(text: string): string {
  const boldBoundaryBefore = "(^|[\\s(>\\[\"'«「❰_~])";
  const boldBoundaryAfter = "(?=[\\s.,!?;:)\\]\"'»」❱_~<]|$)";

  const withBold = text.replace(
    new RegExp(
      `${boldBoundaryBefore}\\*([^\\s*][^*\\n]*?[^\\s*]|[^\\s*])\\*${boldBoundaryAfter}`,
      "gu",
    ),
    "$1**$2**",
  );

  const strikeBoundaryBefore = "(^|[\\s(>\\[\"'«「❰_*])";
  const strikeBoundaryAfter = "(?=[\\s.,!?;:)\\]\"'»」❱_*<]|$)";

  return withBold.replace(
    new RegExp(
      `${strikeBoundaryBefore}~([^\\s~][^~\\n]*?[^\\s~]|[^\\s~])~${strikeBoundaryAfter}`,
      "gu",
    ),
    "$1~~$2~~",
  );
}

function replaceSlackTokens(
  rawSegment: string,
  context: SlackMrkdwnContext,
  mentionUserIds: string[],
  mentionSet: Set<string>,
  onChannelMention: () => void,
): string {
  const placeholders: string[] = [];
  const tokenPrefix = "\u0000SLK";

  const tokenized = rawSegment.replace(
    /<([^>\n]+)>/gu,
    (_full, inner: string) => {
      let replacement = _full;

      if (inner.startsWith("@")) {
        const rest = inner.slice(1);
        const pipeIdx = rest.indexOf("|");
        const slackId = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
        const label = pipeIdx >= 0 ? rest.slice(pipeIdx + 1).trim() : "";

        if (slackId === "here" || slackId === "channel" || slackId === "everyone") {
          onChannelMention();
          replacement = `@${slackId}`;
        } else {
          const target = context.usersBySlackId.get(slackId);

          if (target) {
            replacement = `@${target.handle}`;

            if (
              target.source === "omnyo" &&
              !mentionSet.has(target.teamChatUserId)
            ) {
              mentionSet.add(target.teamChatUserId);
              mentionUserIds.push(target.teamChatUserId);
            }
          } else {
            replacement = `@${decodeSlackEntities(label) || slackId}`;
          }
        }
      } else if (inner.startsWith("#")) {
        const rest = inner.slice(1);
        const pipeIdx = rest.indexOf("|");
        const slackId = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
        const label = pipeIdx >= 0 ? rest.slice(pipeIdx + 1).trim() : "";
        const mappedSlug = context.channelSlugsBySlackId.get(slackId);

        replacement = `#${mappedSlug ?? (decodeSlackEntities(label) || slackId)}`;
      } else if (inner.startsWith("!")) {
        const rest = inner.slice(1);
        const pipeIdx = rest.indexOf("|");
        const cmd = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
        const fallback = pipeIdx >= 0 ? rest.slice(pipeIdx + 1).trim() : "";

        if (cmd === "channel" || cmd === "here" || cmd === "everyone") {
          onChannelMention();
          replacement = `@${cmd}`;
        } else if (cmd.startsWith("subteam^")) {
          const groupId = cmd.slice("subteam^".length).split("^", 1)[0]?.trim() ?? "";
          const mappedHandle = context.userGroupsBySlackId?.get(groupId);
          const cleanFallback = decodeSlackEntities(fallback).replace(/^@+/u, "");

          if (mappedHandle) {
            replacement = `@${mappedHandle}`;
          } else if (cleanFallback) {
            replacement = `@${cleanFallback}`;
          } else {
            replacement = "@group";
          }
        } else if (cmd.startsWith("date^")) {
          const epochPart = cmd.slice("date^".length).split("^", 1)[0] ?? "";

          replacement = fallback
            ? decodeSlackEntities(fallback)
            : formatSlackDateFallback(epochPart);
        } else {
          replacement = decodeSlackEntities(fallback) || `@${cmd}`;
        }
      } else {
        const pipeIdx = inner.indexOf("|");
        const rawUrl = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
        const rawLabel = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
        const url = decodeSlackEntities(rawUrl);
        const label = decodeSlackEntities(rawLabel);

        if (
          url.startsWith("http://") ||
          url.startsWith("https://") ||
          url.startsWith("mailto:") ||
          url.startsWith("ftp://") ||
          url.startsWith("tel:")
        ) {
          if (!label || label === url || (url.startsWith("mailto:") && label === url.slice(7))) {
            replacement = url;
          } else {
            replacement = `[${label}](${url})`;
          }
        } else {
          replacement = label || url;
        }
      }

      const idx = placeholders.push(replacement) - 1;

      return `${tokenPrefix}${idx}\u0000`;
    },
  );

  const quoted = convertSlackBlockquotes(tokenized);
  const decoded = decodeSlackEntities(quoted);
  const emojified = replaceInlineSlackEmojis(decoded);
  const formatted = convertSlackInlineDelimiters(emojified);

  return formatted.replace(
    new RegExp(`${tokenPrefix}(\\d+)\u0000`, "gu"),
    (_m, idxStr: string) => placeholders[Number.parseInt(idxStr, 10)] ?? "",
  );
}

function applyRichTextStyle(
  text: string,
  style: Record<string, unknown> | undefined,
): string {
  if (!style || text.length === 0) return text;

  let out = text;

  if (style.code === true) {
    return `\`${out}\``;
  }

  if (style.bold === true) {
    out = `*${out}*`;
  }

  if (style.italic === true) {
    out = `_${out}_`;
  }

  if (style.strike === true) {
    out = `~${out}~`;
  }

  return out;
}

function extractRichTextNodes(nodes: unknown, listPrefix = ""): string {
  if (!Array.isArray(nodes)) return "";
  const parts: string[] = [];

  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const rec = node as Record<string, unknown>;
    const type = typeof rec.type === "string" ? rec.type : "";

    const style =
      rec.style && typeof rec.style === "object"
        ? (rec.style as Record<string, unknown>)
        : undefined;

    if (type === "text" && typeof rec.text === "string") {
      parts.push(applyRichTextStyle(rec.text, style));
    } else if (type === "link" && typeof rec.url === "string") {
      const label = typeof rec.text === "string" ? rec.text : rec.url;
      const md = `[${label}](${rec.url})`;
      parts.push(applyRichTextStyle(md, style));
    } else if (type === "user" && typeof rec.user_id === "string") {
      parts.push(`<@${rec.user_id}>`);
    } else if (type === "channel" && typeof rec.channel_id === "string") {
      parts.push(`<#${rec.channel_id}>`);
    } else if (type === "usergroup" && typeof rec.usergroup_id === "string") {
      parts.push(`<!subteam^${rec.usergroup_id}>`);
    } else if (type === "broadcast" && typeof rec.range === "string") {
      parts.push(`<!${rec.range}>`);
    } else if (type === "date" && typeof rec.timestamp === "number") {
      const fallback =
        typeof rec.fallback === "string" && rec.fallback.length > 0
          ? rec.fallback
          : formatSlackDateFallback(String(rec.timestamp));

      parts.push(fallback);
    } else if (type === "emoji" && typeof rec.name === "string") {
      parts.push(normalizeSlackEmoji(rec.name));
    } else if (type === "color" && typeof rec.value === "string") {
      parts.push(`\`${rec.value}\``);
    } else if (Array.isArray(rec.elements)) {
      if (type === "rich_text_preformatted") {
        const inner = extractRichTextNodes(rec.elements);
        parts.push(`\n\`\`\`\n${inner}\n\`\`\`\n`);
      } else if (type === "rich_text_quote") {
        const inner = extractRichTextNodes(rec.elements);
        parts.push(
          inner
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n") + "\n",
        );
      } else if (type === "rich_text_list") {
        const isOrdered = rec.style === "ordered";
        const indentNum = typeof rec.indent === "number" ? Math.min(4, rec.indent) : 0;
        const pad = "  ".repeat(indentNum);

        const items = rec.elements
          .map((item, idx) => {
            const marker = isOrdered ? `${idx + 1}.` : "-";
            const text = extractRichTextNodes([item], listPrefix).trim();

            return `${pad}${marker} ${text}`;
          })
          .join("\n");

        parts.push(`\n${items}\n`);
      } else {
        parts.push(extractRichTextNodes(rec.elements, listPrefix));
      }
    }
  }

  return parts.join("");
}

function extractBlockElementText(el: unknown): string {
  if (!el || typeof el !== "object") return "";
  const rec = el as Record<string, unknown>;
  const type = typeof rec.type === "string" ? rec.type : "";

  if (typeof rec.text === "string") {
    return rec.text;
  }

  if (
    rec.text &&
    typeof rec.text === "object" &&
    "text" in rec.text &&
    typeof (rec.text as Record<string, unknown>).text === "string"
  ) {
    return String((rec.text as Record<string, unknown>).text);
  }

  if (type === "image" && typeof rec.image_url === "string") {
    const alt = typeof rec.alt_text === "string" ? rec.alt_text : "image";

    return `![${alt}](${rec.image_url})`;
  }

  return "";
}

function extractBlocksFallback(
  blocks: readonly Record<string, unknown>[] | undefined,
): { text: string; hasStructuredBlocks: boolean } {
  if (!blocks || blocks.length === 0) {
    return { text: "", hasStructuredBlocks: false };
  }

  const sections: string[] = [];
  let hasStructuredBlocks = false;

  for (const block of blocks) {
    const type = typeof block.type === "string" ? block.type : "";

    if (type === "header" || type === "section") {
      hasStructuredBlocks = true;
      const textObj = block.text as Record<string, unknown> | undefined;

      if (textObj && typeof textObj.text === "string") {
        sections.push(type === "header" ? `**${textObj.text}**` : textObj.text);
      }

      if (Array.isArray(block.fields)) {
        for (const f of block.fields) {
          if (
            f &&
            typeof f === "object" &&
            "text" in f &&
            typeof f.text === "string"
          ) {
            sections.push(f.text);
          }
        }
      }
    } else if (type === "context" && Array.isArray(block.elements)) {
      hasStructuredBlocks = true;

      const ctxParts = block.elements
        .map(extractBlockElementText)
        .filter((s) => s.length > 0);

      if (ctxParts.length > 0) {
        sections.push(ctxParts.join(" · "));
      }
    } else if (type === "image" && typeof block.image_url === "string") {
      hasStructuredBlocks = true;

      const alt =
        typeof block.alt_text === "string" && block.alt_text.length > 0
          ? block.alt_text
          : "image";

      sections.push(`[${alt}](${block.image_url})`);
    } else if (type === "video" && typeof block.video_url === "string") {
      hasStructuredBlocks = true;

      const title =
        block.title &&
        typeof block.title === "object" &&
        "text" in block.title &&
        typeof (block.title as Record<string, unknown>).text === "string"
          ? String((block.title as Record<string, unknown>).text)
          : "video";

      sections.push(`[${title}](${block.video_url})`);
    } else if (type === "rich_text") {
      const rich = extractRichTextNodes(block.elements).trim();

      if (rich) sections.push(rich);
    } else if (type === "divider") {
      hasStructuredBlocks = true;
      sections.push("---");
    }
  }

  return { text: sections.join("\n").trim(), hasStructuredBlocks };
}

function extractAttachmentsFallback(
  attachments: SlackMessageRecord["attachments"],
): string {
  if (!attachments || attachments.length === 0) return "";
  const chunks: string[] = [];

  for (const att of attachments) {
    const lines: string[] = [];

    if (att.pretext) lines.push(att.pretext);

    if ((att.is_msg_unfurl || att.is_share) && (att.author_name || att.channel_name)) {
      const who = att.author_name ? `**${att.author_name}**` : "Shared message";
      const where = att.channel_name ? ` in #${att.channel_name}` : "";

      lines.push(
        att.from_url ? `[${who}${where}](${att.from_url})` : `${who}${where}`,
      );
    } else if (att.author_name) {
      lines.push(
        att.author_link
          ? `[${att.author_name}](${att.author_link})`
          : `**${att.author_name}**`,
      );
    }

    if (att.title) {
      lines.push(
        att.title_link
          ? `**[${att.title}](${att.title_link})**`
          : `**${att.title}**`,
      );
    }

    if (att.text) lines.push(att.text);
    else if (!att.title && att.fallback) lines.push(att.fallback);

    if (Array.isArray(att.blocks) && att.blocks.length > 0) {
      const nested = extractBlocksFallback(att.blocks).text;

      if (nested && nested !== att.text) {
        lines.push(nested);
      }
    }

    for (const f of att.fields ?? []) {
      if (f.title || f.value) {
        lines.push(
          `${f.title ? `**${f.title}:** ` : ""}${f.value ?? ""}`.trim(),
        );
      }
    }

    if (att.image_url) {
      lines.push(`[image](${att.image_url})`);
    }

    const footerParts: string[] = [];

    if (att.footer) footerParts.push(att.footer);

    if (att.ts !== undefined && att.ts !== null) {
      const tsSec =
        typeof att.ts === "number"
          ? att.ts
          : Number.parseInt(String(att.ts), 10);

      if (Number.isFinite(tsSec) && tsSec > 1_000_000_000) {
        footerParts.push(formatSlackDateFallback(String(tsSec)));
      }
    }

    if (footerParts.length > 0) {
      lines.push(`_${footerParts.join(" · ")}_`);
    }

    if (lines.length > 0) {
      chunks.push(
        lines
          .join("\n")
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n"),
      );
    }
  }

  return chunks.join("\n\n").trim();
}

export function convertSlackMessageContent(
  msg: SlackMessageRecord,
  context: SlackMrkdwnContext,
): {
  body: string;
  mentionUserIds: string[];
  mentionsChannel: boolean;
  isDeleted: boolean;
  broadcastToChannel: boolean;
} {
  if (msg.subtype === "tombstone") {
    return {
      body: "",
      mentionUserIds: [],
      mentionsChannel: false,
      isDeleted: true,
      broadcastToChannel: false,
    };
  }

  let rawText = typeof msg.text === "string" ? msg.text.trim() : "";

  if (
    msg.subtype === "file_comment" &&
    msg.comment?.comment &&
    msg.comment.comment.trim().length > 0
  ) {
    rawText = msg.comment.comment.trim();
  }

  if (
    msg.subtype === "file_share" &&
    msg.file?.initial_comment?.comment &&
    /^<@[^>]+> uploaded a file:/u.test(rawText)
  ) {
    rawText = msg.file.initial_comment.comment.trim();
  }

  const attachmentText = extractAttachmentsFallback(msg.attachments);
  const blocksExtracted = extractBlocksFallback(msg.blocks);

  let combined = rawText;

  if (blocksExtracted.text.length > 0) {
    if (
      rawText.length === 0 ||
      rawText === "This content can't be displayed."
    ) {
      combined = blocksExtracted.text;
    } else if (blocksExtracted.hasStructuredBlocks) {
      const normRaw = rawText.replace(/\s+/gu, " ");
      const normBlocks = blocksExtracted.text.replace(/\s+/gu, " ");

      combined = normBlocks.includes(normRaw)
        ? blocksExtracted.text
        : `${rawText}\n\n${blocksExtracted.text}`;
    }
  }

  if (msg.subtype === "me_message" && combined.length > 0) {
    combined = `_${combined}_`;
  }

  if (attachmentText) {
    combined = combined ? `${combined}\n\n${attachmentText}` : attachmentText;
  }

  const mentionUserIds: string[] = [];
  const mentionSet = new Set<string>();
  let mentionsChannel = false;

  const converted = combined
    .split(/(```[\s\S]*?```|`[^`\n]+`)/gu)
    .map((part, index) => {
      if (index % 2 === 1) {
        return decodeSlackEntities(part);
      }

      return replaceSlackTokens(
        part,
        context,
        mentionUserIds,
        mentionSet,
        () => {
          mentionsChannel = true;
        },
      );
    })
    .join("");

  return {
    body: converted,
    mentionUserIds,
    mentionsChannel,
    isDeleted: false,
    broadcastToChannel: msg.subtype === "thread_broadcast",
  };
}

export interface SlackMrkdwnExportContext {
  slackUserIdByHandle: ReadonlyMap<string, string>;
  slackChannelIdBySlug: ReadonlyMap<string, string>;
  slackUserGroupIdByHandle?: ReadonlyMap<string, string>;
}

function convertMarkdownSegmentToSlack(
  segment: string,
  context: SlackMrkdwnExportContext,
): string {
  const placeholders: string[] = [];
  const tokenPrefix = "\u0000EXP";

  const stash = (value: string): string => {
    const idx = placeholders.push(value) - 1;

    return `${tokenPrefix}${idx}\u0000`;
  };

  let out = segment.replace(
    /\[([^\]\n]+)\]\((https?:\/\/[^)\s]+|mailto:[^)\s]+)\)/gu,
    (_full, label: string, url: string) =>
      stash(`<${url}|${encodeSlackEntities(label)}>`),
  );

  out = out.replace(
    /(^|[\s(>])(https?:\/\/[^\s<>)]+)/gu,
    (_full, prefix: string, url: string) => `${prefix}${stash(`<${url}>`)}`,
  );

  out = out.replace(
    /(^|[\s(>])@(?!thread:thr_[\w-])([a-zA-Z0-9._-]{1,48})/gu,
    (full, prefix: string, rawToken: string) => {
      const lower = rawToken.toLowerCase();

      if (lower === "channel" || lower === "here" || lower === "everyone") {
        return `${prefix}${stash(`<!${lower}>`)}`;
      }

      const uid = context.slackUserIdByHandle.get(lower);

      if (uid) {
        return `${prefix}${stash(`<@${uid}>`)}`;
      }

      const gid = context.slackUserGroupIdByHandle?.get(lower);

      if (gid) {
        return `${prefix}${stash(`<!subteam^${gid}|@${rawToken}>`)}`;
      }

      return full;
    },
  );

  out = out.replace(
    /(^|[\s(>])#([a-zA-Z0-9._-]{1,64})/gu,
    (full, prefix: string, rawSlug: string) => {
      const cid = context.slackChannelIdBySlug.get(rawSlug.toLowerCase());

      if (cid) {
        return `${prefix}${stash(`<#${cid}|${rawSlug}>`)}`;
      }

      return full;
    },
  );

  out = out.replace(/(^|\n)> ?/gu, "$1\u0001QUOTE\u0001");
  out = encodeSlackEntities(out);
  out = out.replace(/\u0001QUOTE\u0001/gu, "&gt; ");
  out = out.replace(/\*\*([^*\n]+?)\*\*/gu, "*$1*");
  out = out.replace(/~~([^~\n]+?)~~/gu, "~$1~");

  return out.replace(
    new RegExp(`${tokenPrefix}(\\d+)\u0000`, "gu"),
    (_m, idxStr: string) => placeholders[Number.parseInt(idxStr, 10)] ?? "",
  );
}

export function convertMarkdownToSlackMrkdwn(
  body: string,
  context: SlackMrkdwnExportContext,
): string {
  return body
    .split(/(```[\s\S]*?```|`[^`\n]+`)/gu)
    .map((part, index) =>
      index % 2 === 1
        ? encodeSlackEntities(part)
        : convertMarkdownSegmentToSlack(part, context),
    )
    .join("");
}
