import type { SlackMessageRecord } from "./zip-reader";

export interface SlackMrkdwnUserTarget {
  teamChatUserId: string;
  handle: string;
  source: "omnyo" | "slack_import" | "slack_bot" | "slack_external";
}

export interface SlackMrkdwnContext {
  usersBySlackId: ReadonlyMap<string, SlackMrkdwnUserTarget>;
  channelSlugsBySlackId: ReadonlyMap<string, string>;
}

const SLACK_EMOJI_MAP = new Map<string, string>([
  ["+1", "👍"],
  ["thumbsup", "👍"],
  ["-1", "👎"],
  ["thumbsdown", "👎"],
  ["white_check_mark", "✅"],
  ["check", "✅"],
  ["heavy_check_mark", "✔️"],
  ["x", "❌"],
  ["heavy_multiplication_x", "✖️"],
  ["tada", "🎉"],
  ["party_popper", "🎉"],
  ["rocket", "🚀"],
  ["eyes", "👀"],
  ["heart", "❤️"],
  ["orange_heart", "🧡"],
  ["yellow_heart", "💛"],
  ["green_heart", "💚"],
  ["blue_heart", "💙"],
  ["purple_heart", "💜"],
  ["broken_heart", "💔"],
  ["joy", "😂"],
  ["rofl", "🤣"],
  ["sob", "😭"],
  ["smile", "😄"],
  ["grin", "😁"],
  ["sweat_smile", "😅"],
  ["slightly_smiling_face", "🙂"],
  ["wink", "😉"],
  ["sunglasses", "😎"],
  ["heart_eyes", "😍"],
  ["thinking_face", "🤔"],
  ["wave", "👋"],
  ["clap", "👏"],
  ["pray", "🙏"],
  ["raised_hands", "🙌"],
  ["ok_hand", "👌"],
  ["point_right", "👉"],
  ["point_up", "☝️"],
  ["muscle", "💪"],
  ["fire", "🔥"],
  ["100", "💯"],
  ["sparkles", "✨"],
  ["star", "⭐"],
  ["zap", "⚡"],
  ["bulb", "💡"],
  ["memo", "📝"],
  ["warning", "⚠️"],
  ["rotating_light", "🚨"],
  ["bug", "🐛"],
  ["wrench", "🔧"],
  ["hammer_and_wrench", "🛠️"],
  ["gear", "⚙️"],
  ["lock", "🔒"],
  ["unlock", "🔓"],
  ["key", "🔑"],
  ["mag", "🔍"],
  ["link", "🔗"],
  ["pushpin", "📌"],
  ["calendar", "📅"],
  ["clock", "🕒"],
  ["hourglass", "⏳"],
  ["trophy", "🏆"],
  ["confetti_ball", "🎊"],
  ["ship", "🚢"],
  ["coffee", "☕"],
  ["beer", "🍺"],
  ["question", "❓"],
  ["exclamation", "❗"],
  ["speech_balloon", "💬"],
  ["bell", "🔔"],
  ["mega", "📣"],
  ["loudspeaker", "📢"],
  ["chart_with_upwards_trend", "📈"],
  ["package", "📦"],
  ["bookmark", "🔖"],
  ["computer", "💻"],
  ["white_circle", "⚪"],
  ["red_circle", "🔴"],
  ["large_green_circle", "🟢"],
  ["large_yellow_circle", "🟡"],
]);

function decodeSlackEntities(text: string): string {
  return text
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&amp;/gu, "&");
}

export function normalizeSlackEmoji(rawName: string): string {
  const withoutSkinTone = rawName
    .trim()
    .toLowerCase()
    .replace(/::skin-tone-[2-6]$/u, "");

  const mapped = SLACK_EMOJI_MAP.get(withoutSkinTone);

  if (mapped) {
    return mapped;
  }

  const safeCustom = withoutSkinTone
    .replace(/[^a-z0-9_+-]/gu, "_")
    .slice(0, 30);

  return safeCustom.length > 0 ? `:${safeCustom}:` : "👍";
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
          replacement = `@${label || slackId}`;
        }
      } else if (inner.startsWith("#")) {
        const rest = inner.slice(1);
        const pipeIdx = rest.indexOf("|");
        const slackId = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
        const label = pipeIdx >= 0 ? rest.slice(pipeIdx + 1).trim() : "";
        const mappedSlug = context.channelSlugsBySlackId.get(slackId);

        replacement = `#${mappedSlug ?? (label || slackId)}`;
      } else if (inner.startsWith("!")) {
        const rest = inner.slice(1);
        const pipeIdx = rest.indexOf("|");
        const cmd = (pipeIdx >= 0 ? rest.slice(0, pipeIdx) : rest).trim();
        const fallback = pipeIdx >= 0 ? rest.slice(pipeIdx + 1).trim() : "";

        if (cmd === "channel" || cmd === "here" || cmd === "everyone") {
          onChannelMention();
          replacement = "@channel";
        } else if (cmd.startsWith("subteam^")) {
          replacement = fallback || "@group";
        } else if (cmd.startsWith("date^")) {
          replacement = fallback || cmd;
        } else {
          replacement = fallback || `@${cmd}`;
        }
      } else {
        const pipeIdx = inner.indexOf("|");
        const url = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
        const label = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";

        if (
          url.startsWith("http://") ||
          url.startsWith("https://") ||
          url.startsWith("mailto:")
        ) {
          replacement = label ? `[${decodeSlackEntities(label)}](${url})` : url;
        } else {
          replacement = decodeSlackEntities(label || url);
        }
      }

      const idx = placeholders.push(replacement) - 1;

      return `${tokenPrefix}${idx}\u0000`;
    },
  );

  const decoded = decodeSlackEntities(tokenized)
    .replace(
      /(^|[\s(>])\*([^\s*][^*]*?[^\s*]|[^\s*])\*(?=[\s.,!?;:)<]|$)/gu,
      "$1**$2**",
    )
    .replace(
      /(^|[\s(>])~([^\s~][^~]*?[^\s~]|[^\s~])~(?=[\s.,!?;:)<]|$)/gu,
      "$1~~$2~~",
    );

  return decoded.replace(
    new RegExp(`${tokenPrefix}(\\d+)\u0000`, "gu"),
    (_m, idxStr: string) => placeholders[Number.parseInt(idxStr, 10)] ?? "",
  );
}

function extractRichTextNodes(nodes: unknown): string {
  if (!Array.isArray(nodes)) return "";
  const parts: string[] = [];

  for (const node of nodes) {
    if (!node || typeof node !== "object") continue;
    const rec = node as Record<string, unknown>;
    const type = typeof rec.type === "string" ? rec.type : "";

    if (type === "text" && typeof rec.text === "string") {
      parts.push(rec.text);
    } else if (type === "link" && typeof rec.url === "string") {
      const label = typeof rec.text === "string" ? rec.text : rec.url;
      parts.push(`[${label}](${rec.url})`);
    } else if (type === "user" && typeof rec.user_id === "string") {
      parts.push(`<@${rec.user_id}>`);
    } else if (type === "channel" && typeof rec.channel_id === "string") {
      parts.push(`<#${rec.channel_id}>`);
    } else if (type === "broadcast" && typeof rec.range === "string") {
      parts.push(`<!${rec.range}>`);
    } else if (type === "emoji" && typeof rec.name === "string") {
      parts.push(normalizeSlackEmoji(rec.name));
    } else if (Array.isArray(rec.elements)) {
      const inner = extractRichTextNodes(rec.elements);

      if (type === "rich_text_preformatted") {
        parts.push(`\n\`\`\`\n${inner}\n\`\`\`\n`);
      } else if (type === "rich_text_quote") {
        parts.push(
          inner
            .split("\n")
            .map((line) => `> ${line}`)
            .join("\n") + "\n",
        );
      } else if (type === "rich_text_list") {
        const items = rec.elements
          .map((item) => `- ${extractRichTextNodes([item]).trim()}`)
          .join("\n");

        parts.push(`\n${items}\n`);
      } else {
        parts.push(inner);
      }
    }
  }

  return parts.join("");
}

function extractBlocksFallback(
  blocks: readonly Record<string, unknown>[] | undefined,
): string {
  if (!blocks || blocks.length === 0) return "";
  const sections: string[] = [];

  for (const block of blocks) {
    const type = typeof block.type === "string" ? block.type : "";

    if (type === "header" || type === "section") {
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
      const ctxParts: string[] = [];

      for (const el of block.elements) {
        if (
          el &&
          typeof el === "object" &&
          "text" in el &&
          typeof el.text === "string"
        ) {
          ctxParts.push(el.text);
        }
      }

      if (ctxParts.length > 0) {
        sections.push(ctxParts.join(" · "));
      }
    } else if (type === "rich_text") {
      const rich = extractRichTextNodes(block.elements).trim();

      if (rich) sections.push(rich);
    } else if (type === "divider") {
      sections.push("---");
    }
  }

  return sections.join("\n").trim();
}

function extractAttachmentsFallback(
  attachments: SlackMessageRecord["attachments"],
): string {
  if (!attachments || attachments.length === 0) return "";
  const chunks: string[] = [];

  for (const att of attachments) {
    const lines: string[] = [];

    if (att.pretext) lines.push(att.pretext);

    if (att.title) {
      lines.push(
        att.title_link
          ? `**[${att.title}](${att.title_link})**`
          : `**${att.title}**`,
      );
    }

    if (att.text) lines.push(att.text);
    else if (!att.title && att.fallback) lines.push(att.fallback);

    for (const f of att.fields ?? []) {
      if (f.title || f.value) {
        lines.push(
          `${f.title ? `**${f.title}:** ` : ""}${f.value ?? ""}`.trim(),
        );
      }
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

  const rawText = typeof msg.text === "string" ? msg.text.trim() : "";
  const attachmentText = extractAttachmentsFallback(msg.attachments);

  const blocksText =
    rawText.length === 0 ? extractBlocksFallback(msg.blocks) : "";

  let combined = rawText || blocksText;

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
