import type { PromptMentionResource } from "@omnyo/domain";
import type { IconName } from "@omnyo/shared-ui/icon";
import { cn } from "@omnyo/shared-ui/lib/utils";

type PromptCommandLike = Pick<
  Extract<PromptMentionResource, { kind: "command" }>,
  "name" | "source"
>;

export type PromptMentionPillVariant = "default" | "command" | "skill";

export interface PromptMentionPillParts {
  trigger: string | null;
  label: string;
  kindTag: string | null;
}

// INVARIANT: The null digest keeps an unverified draft bound to its source and fails the server's revision check.
export const PENDING_SKILL_REVISION = "0".repeat(64);

const CURATED_SKILL_PLUGIN_ID = "skill-discovery";

const CURATED_SKILL_ITEM_PREFIX = "curated-skill:";

const CURATED_SKILL_USE_ONCE_PREFIX = "Use once: ";

export const PROMPT_MENTION_PILL_CLASS = cn(
  "prompt-mention-pill inline-flex max-w-full items-baseline gap-0.5 rounded-full border py-0.5 pl-1 pr-1.5 text-xs leading-4",
  "align-baseline",
);

export function isCuratedSkillMentionResource(
  resource: PromptMentionResource,
): boolean {
  return (
    resource.kind === "plugin" &&
    resource.pluginId === CURATED_SKILL_PLUGIN_ID &&
    resource.itemId.startsWith(CURATED_SKILL_ITEM_PREFIX)
  );
}

export function promptMentionPillVariant(
  resource: PromptMentionResource,
): PromptMentionPillVariant {
  if (resource.kind === "command") {
    return resource.source === "skill" ? "skill" : "command";
  }

  if (isCuratedSkillMentionResource(resource)) {
    return "skill";
  }

  return "default";
}

export function promptMentionPillClassName(
  resource: PromptMentionResource,
  ...extra: Parameters<typeof cn>
): string {
  const variant = promptMentionPillVariant(resource);

  return cn(
    PROMPT_MENTION_PILL_CLASS,
    variant === "command" &&
      "prompt-mention-pill--command gap-1 rounded-md px-1.5 font-mono font-medium tracking-[-0.01em]",
    variant === "skill" &&
      "prompt-mention-pill--skill gap-1 rounded-md px-1.5 font-mono font-medium tracking-[-0.01em]",
    ...extra,
  );
}

export function promptMentionPillParts(
  resource: PromptMentionResource,
): PromptMentionPillParts {
  if (resource.kind === "command") {
    return {
      trigger: resource.label.startsWith(resource.trigger)
        ? null
        : resource.trigger,
      label: resource.skillSelection
        ? resource.label + " · " + resource.skillSelection.label
        : resource.label,
      kindTag: resource.source === "skill" ? "Skill" : "Command",
    };
  }

  if (isCuratedSkillMentionResource(resource)) {
    if (resource.label.startsWith(CURATED_SKILL_USE_ONCE_PREFIX)) {
      return {
        trigger: null,
        label: resource.label.slice(CURATED_SKILL_USE_ONCE_PREFIX.length),
        kindTag: "Skill · once",
      };
    }

    return {
      trigger: null,
      label: resource.label,
      kindTag: "Skill",
    };
  }

  return {
    trigger: null,
    label: resource.label,
    kindTag: null,
  };
}

function promptMentionIconLabel(resource: PromptMentionResource): string {
  if (resource.kind === "thread") {
    return "Thread";
  }

  if (resource.kind === "project") {
    return "Project";
  }

  if (resource.kind === "section") {
    return "Section";
  }

  if (resource.kind === "command") {
    return resource.source === "skill" ? "Skill" : "Command";
  }

  if (resource.kind === "plugin") {
    return "Plugin";
  }

  if (resource.kind === "attachment") {
    return "Attachment";
  }

  if (resource.source === "thread-storage") {
    return "Storage";
  }

  return resource.entryKind === "directory" ? "Folder" : "File";
}

export function promptMentionIconName(
  resource: PromptMentionResource,
): IconName {
  if (resource.kind === "thread") {
    return "UserRound";
  }

  if (resource.kind === "project") {
    return "Folder";
  }

  if (resource.kind === "section") {
    return "SectionAdd";
  }

  if (resource.kind === "command") {
    return promptCommandIconName(resource);
  }

  if (resource.kind === "plugin") {
    return "Zap";
  }

  if (resource.kind === "attachment") {
    return "Paperclip";
  }

  return resource.entryKind === "directory" ? "Folder" : "File";
}

export function promptCommandIconName(command: PromptCommandLike): IconName {
  if (command.source === "skill") {
    return "Zap";
  }

  if (command.name === "plan") {
    return "ListTodo";
  }

  if (command.name === "goal") {
    return "Target";
  }

  return "Terminal";
}

export function promptMentionDisplayLabel(
  resource: PromptMentionResource,
): string {
  return `${promptMentionIconLabel(resource)}: ${resource.label}`;
}

export function promptMentionTooltipLabel(
  resource: PromptMentionResource,
): string {
  if (resource.kind === "path") {
    return resource.source === "thread-storage"
      ? `thread-storage:${resource.path}`
      : resource.path;
  }

  if (resource.kind === "command") {
    if (resource.skillSelection)
      return (
        resource.trigger +
        resource.name +
        " · " +
        resource.skillSelection.label +
        " · " +
        (resource.skillSelection.revision === PENDING_SKILL_REVISION
          ? "Unverified"
          : resource.skillSelection.revision.slice(0, 8))
      );

    return `${resource.trigger}${resource.name}${resource.argumentHint ? ` ${resource.argumentHint}` : ""}`;
  }

  return promptMentionDisplayLabel(resource);
}
