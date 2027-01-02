import type { PromptInput } from "@omnyo/domain";
import type { EventProjectionUserMessage } from "./event-projection-message.js";
import { isHumanThreadInput } from "./user-message-source.js";

function readComment(text: string) {
  const match =
    /^Context for @(([1-9]\d*)\. ([^\n]{1,200})) \(resolved by plugin "agent-annotations"\):\n\n# Browser annotation (\d+)\n\nThe user selected an element on [^\n]+ and commented on it\.\n\n## Comment\n\n/u.exec(
      text,
    );

  if (!match || match[2] !== match[4]) return null;

  const end = text.indexOf(
    "\n\n## Element\n\n- Element: `" + match[3] + "`\n- Selector: `",
    match[0].length,
  );

  if (end < 0 || end - match[0].length > 4000) return null;
  const comment = text.slice(match[0].length, end).trim();

  if (comment.includes("\n\n## Element\n\n- Element:")) return null;

  return comment ? { label: match[1]!, comment } : null;
}

export function attachBrowserAnnotations(
  messages: EventProjectionUserMessage[],
  groups: readonly (readonly PromptInput[])[],
) {
  const labels = new Map<
    string,
    {
      owners: Map<string, Set<EventProjectionUserMessage>>;
      comments: string[];
    }
  >();

  for (const message of messages) {
    if (!message.mentions.length || !isHumanThreadInput(message)) continue;

    for (const { resource } of message.mentions) {
      if (
        resource.kind !== "plugin" ||
        resource.pluginId !== "agent-annotations" ||
        !/^annotation:[^:]+$/u.test(resource.itemId)
      )
        continue;

      let label = labels.get(resource.label);

      if (!label) {
        label = { owners: new Map(), comments: [] };
        labels.set(resource.label, label);
      }

      const owners =
        label.owners.get(resource.itemId) ??
        new Set<EventProjectionUserMessage>();

      owners.add(message);
      label.owners.set(resource.itemId, owners);
    }
  }

  if (!labels.size) return;

  for (const group of groups) {
    for (const part of group) {
      if (part.type !== "text" || part.visibility !== "agent-only") continue;
      const note = readComment(part.text);

      if (note) labels.get(note.label)?.comments.push(note.comment);
    }
  }

  // INVARIANT: Grouped contexts share the last group and follow unique mention order.
  for (const { owners, comments } of labels.values()) {
    if (owners.size !== comments.length) continue;
    let index = 0;

    for (const [itemId, rows] of owners) {
      const comment = comments[index++]!;

      for (const row of rows)
        (row.browserAnnotations ??= []).push({ itemId, comment });
    }
  }
}
