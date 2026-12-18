import type { ComposerMention, PluginComposerApi } from "@omnyo/plugin-sdk/app";
import {
  nodeMentionItem,
  parseNodeMentionItem,
  selectionMentionProvider,
  type CanvasNode,
} from "../contract";

function selectionMention(mentions: readonly ComposerMention[], pluginId: string) {
  return mentions.find(
    (mention): mention is Extract<ComposerMention, { kind: "plugin" }> =>
      mention.kind === "plugin" &&
      mention.pluginId === pluginId &&
      mention.provider === selectionMentionProvider,
  );
}

export function draftNode(mentions: readonly ComposerMention[], pluginId: string, boardId: string) {
  const mention = selectionMention(mentions, pluginId);

  if (!mention) return null;
  const parsed = parseNodeMentionItem(mention.id);

  return parsed.threadId === boardId ? parsed.nodeId : null;
}

function shortLabel(node: CanvasNode) {
  const label = node.title?.trim().replace(/\s+/gu, " ") || node.id;
  const chars = Array.from(label);

  return chars.length <= 24 ? label : chars.slice(0, 23).join("").trimEnd() + "…";
}

export function setDraftNode(
  composer: PluginComposerApi,
  pluginId: string,
  boardId: string,
  node: CanvasNode | null,
) {
  composer.replace((draft) => {
    const previous = selectionMention(draft.mentions, pluginId);
    const id = node && nodeMentionItem(boardId, node.id);

    if (previous?.id === id || (!previous && !node)) return draft;

    const from = previous?.from ?? 0;
    const to = previous?.to ?? 0;
    const end = previous && !node && draft.text[to] === " " ? to + 1 : to;
    const label = node ? shortLabel(node) : "";
    const value = node ? `@${label}` : "";
    const replacement = previous ? value : value + " ";
    const delta = replacement.length - (end - from);

    const mentions: ComposerMention[] = [];

    for (const mention of draft.mentions) {
      if (mention === previous) continue;
      mentions.push(
        mention.from < end
          ? mention
          : {
              ...mention,
              from: mention.from + delta,
              to: mention.to + delta,
            },
      );
    }

    if (id) {
      mentions.push({
        kind: "plugin",
        pluginId,
        provider: selectionMentionProvider,
        id,
        label,
        icon: "GridView",
        from,
        to: from + value.length,
      });
      mentions.sort((a, b) => a.from - b.from);
    }

    return { text: draft.text.slice(0, from) + replacement + draft.text.slice(end), mentions };
  });
}
