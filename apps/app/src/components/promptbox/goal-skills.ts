import { goalSkillTokens, type PromptTextMention } from "@omnyo/domain";
import type { ProviderCommandSuggestion } from "@omnyo/client-core";

export function goalSkillMentions(
  text: string,
  catalog: readonly Omit<ProviderCommandSuggestion, "kind">[],
): PromptTextMention[] {
  const mentions: PromptTextMention[] = [];

  if (!catalog.length || !/[/$]/u.test(text)) return mentions;

  const skills = new Map(
    catalog
      .filter((item) => item.source === "skill")
      .map((item) => [item.name, item]),
  );

  for (const match of goalSkillTokens(text)) {
    const skill = skills.get(match[2]!);

    if (!skill) continue;
    const end = match.index + match[0].length;
    mentions.push({
      start: end - skill.name.length - 1,
      end,
      resource: {
        kind: "command",
        source: "skill",
        name: skill.name,
        label: skill.name,
        trigger: match[1] === "$" ? "$" : "/",
        origin: skill.origin,
        argumentHint: skill.argumentHint,
      },
    });
  }

  return mentions;
}
